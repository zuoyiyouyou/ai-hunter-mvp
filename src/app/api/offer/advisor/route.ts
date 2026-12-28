// AI Hunter · 工具 #6 API
// POST /api/offer/advisor
// Body: { candidateId, projectId, otherOffers?, clientContext? }
// Response: { ok: true, advice: {...决策包} } | { error, message }
//
// 流程:
//   1) 入参校验 (validateInput)
//   2) prisma 查 candidate (期望薪资) + project (预算) + 简历关键字段
//   3) 调 adviseOffer 业务函数 (1 次 LLM 调用 + 后处理矩阵)
//   4) 返回 { ok: true, advice }
//   5) T2.2 飞书做深 (D1 #9 v2.0 升级): Offer 决策后自动推飞书卡片给候选人 owner
//      - silent, 失败不阻塞主 HTTP 200

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
// skills 列历史上有 JSON 串/逗号串/斜杠串多种写法, 统一走 parseStringList
import { parseStringList } from "@/lib/ingest-fields";
import {
  adviseOffer,
  validateInput,
  OfferAdvisorError,
  type SessionUser,
} from "@/lib/offer-advisor";
import { getUsageSnapshot } from "@/lib/llm";
import { getSession } from "@/lib/admin-auth";
import { notifyOffer, type FeishuNotifyResult } from "@/lib/feishu-notify";

export const runtime = "nodejs"; // 需要 OpenAI SDK + Prisma,不能 edge
export const dynamic = "force-dynamic";
export const maxDuration = 120; // 1 个 LLM 调用, 给 2 分钟

// 简单 rate-limit (与 jd/parse 一致)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 30; // Offer 决策也是核心调用, 30/min
const buckets = new Map<string, number[]>();

function checkRate(ip: string): boolean {
  const now = Date.now();
  const arr = buckets.get(ip) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    buckets.set(ip, fresh);
    return false;
  }
  fresh.push(now);
  buckets.set(ip, fresh);
  return true;
}

function getClientIp(req: NextRequest): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip") ||
    "unknown"
  );
}

// ============== 解码 helper (SQLite String → 对象) ==============

/** 把 Prisma Candidate 记录 → AdviseOfferInput.candidate */
function candidateToAdvisor(c: any) {
  return {
    id: c.id,
    name: c.name,
    expectedSalary: c.expectedSalary,
    currentLevel: c.currentLevel,
    currentCompany: c.currentCompany,
    totalWorkYears: c.totalWorkYears,
    currentPosition: c.currentPosition,
    skills: parseStringList(c.skills),
  };
}

/** 把 Prisma Project 记录 → AdviseOfferInput.project */
function projectToAdvisor(p: any) {
  let jdParsed: any = null;
  if (p.jdParsed) {
    try {
      jdParsed = JSON.parse(p.jdParsed);
    } catch {
      jdParsed = null;
    }
  }
  return {
    id: p.id,
    title: p.title,
    budget: p.budget,
    jdParsed,
  };
}

// ============== POST handler ==============

export async function POST(req: NextRequest) {
  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁,请稍后再试" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // 1. 解析 JSON
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }

  // 2. 入参校验 (candidateId / projectId / otherOffers 格式)
  //    D1 #6 v0.8.26 修: 用 duck typing 抓 OfferAdvisorError (跨模块边界 instanceof 不稳)
  let validated;
  try {
    validated = validateInput(body);
  } catch (e: any) {
    if (e?.name === "OfferAdvisorError" && e?.code && e?.status) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    throw e;
  }

  // 2.5 鉴权 (D1 #6 v0.8.26 增量, 走 cookie session → SessionUser)
  //   - middleware 已强制未登录 401 (无 cookie 早被拦)
  //   - 这里拿真实 user, 业务层走 workspace 隔离
  //   - getSession 永远返 User (fallback u-1), 不会 throw, 但保险起见还是 try/catch
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const sessionUser: SessionUser = {
    id: session.id,
    role: session.role,
    name: session.name,
  };

  // 3. 查 DB (candidate + project)
  let candidate: any = null;
  let project: any = null;
  try {
    [candidate, project] = await Promise.all([
      prisma.candidate.findUnique({ where: { id: validated.candidateId } }),
      prisma.project.findUnique({ where: { id: validated.projectId } }),
    ]);
  } catch (e: any) {
    console.error("[offer/advisor] prisma 查询失败:", e);
    return NextResponse.json(
      { error: "db_error", message: `数据库查询失败: ${e?.message?.slice(0, 100)}` },
      { status: 500 }
    );
  }
  if (!candidate) {
    return NextResponse.json(
      { error: "candidate_not_found", message: `候选人不存在: ${validated.candidateId}` },
      { status: 404 }
    );
  }
  if (!project) {
    return NextResponse.json(
      { error: "project_not_found", message: `项目不存在: ${validated.projectId}` },
      { status: 404 }
    );
  }

  const candidateForAdvisor = candidateToAdvisor(candidate);
  const projectForAdvisor = projectToAdvisor(project);

  // 4. 调业务函数 (1 次 LLM 调用 + 后处理矩阵)
  //    D1 #6 v0.8.26 增量: 传 sessionUser 触发 workspace 隔离
  let advice;
  try {
    advice = await adviseOffer(
      {
        candidateId: validated.candidateId,
        projectId: validated.projectId,
        otherOffers: validated.otherOffers,
        clientContext: validated.clientContext,
        candidate: candidateForAdvisor,
        project: projectForAdvisor,
      },
      sessionUser
    );
  } catch (e: any) {
    console.error("[offer/advisor] 决策失败:", e);
    const msg = e?.message || "未知错误";
    // D1 #6 v0.8.26 修: 用 duck typing 抓 OfferAdvisorError (workspace_mismatch 等业务错)
    //   - 跨模块边界 instanceof 在 next.js dev mode 偶尔失败 (OfferAdvisorError class 编译过几次)
    //   - duck typing 更稳: 自定义 error 都有 .name + .code + .status
    if (e?.name === "OfferAdvisorError" && e?.code && e?.status) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    // LLM 全部 key 失败 → 503
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
        { status: 503 }
      );
    }
    // JSON 解析失败 → 502
    if (/JSON|safeJsonParse|所有 fallback/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_invalid_response", message: "AI 输出无法解析,请重试" },
        { status: 502 }
      );
    }
    return NextResponse.json(
      { error: "internal_error", message: msg },
      { status: 500 }
    );
  }

  // 5. 自动推飞书卡片 (T2.2 D1 #9 v2.0 升级) — silent, 失败不阻塞
  let notifyResult: FeishuNotifyResult | null = null;
  try {
    // candidate 已在第 3 步查过, 但这里没保留 owner, 重新查
    const ownerRow = await prisma.candidate.findUnique({
      where: { id: validated.candidateId },
      include: { owner: { select: { feishuUserId: true, name: true } } },
    });
    const advisorFeishuId = ownerRow?.owner?.feishuUserId || undefined;
    notifyResult = await notifyOffer({
      candidateName: advice.candidateName || candidate.name || "未知候选人",
      projectTitle: advice.projectTitle || project.title,
      clientBudget: Number(advice.clientBudget || 0),
      candidateExpectation: Number(advice.candidateExpectation || 0),
      gap: Number(advice.gap || 0),
      recommendedOffer: Number(advice.recommendedOffer || 0),
      ceiling: Number(advice.ceiling || 0),
      floor: Number(advice.floor || 0),
      joinProbability: Number(advice.joinProbability || 0),
      riskFlags: advice.riskFlags || [],
      strategy: advice.strategy || "",
      tradeoffs: advice.tradeoffs || [],
      advisorFeishuId,
    });
    if (!notifyResult.ok) {
      console.warn(`[offer/advisor] 飞书推送失败: ${notifyResult.error}`);
    } else {
      console.log(`[offer/advisor] 飞书卡片已发, messageId=${notifyResult.messageId}, 接收人=${advisorFeishuId || "默认"}`);
    }
  } catch (e: any) {
    console.warn(`[offer/advisor] 飞书推送异常 (不阻塞): ${e?.message?.slice(0, 200)}`);
    notifyResult = { ok: false, error: e?.message?.slice(0, 200) || "exception" };
  }

  return NextResponse.json({
    ok: true,
    advice,
    _usage: getUsageSnapshot(),
    _notify: notifyResult,
  });
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "offer-advisor",
    version: "1.0.0",
    spec: "7-ai-tools-spec/v1.0-spec.md §工具 #6",
    inputs: {
      candidateId: "string (required, Candidate.id, 用于取 expectedSalary)",
      projectId: "string (required, Project.id, 用于取 budget + jdParsed)",
      otherOffers: [
        "Array (optional) - 候选人其他在手 offer,影响 joinProbability",
        "字段: { company, position, baseSalary(元/月), totalComp(元/年,可选), equity(可选), startDate(ISO,可选), status(negotiating|verbal|signed) }",
      ],
      clientContext: "string (optional, ≤ 500 字) - 客户特殊考虑,如 '急需 4 月到岗'",
    },
    outputs: {
      "advice.gap": "number (万) - 候选人期望 - 客户预算",
      "advice.recommendedOffer": "number (万) - LLM 推荐 offer",
      "advice.ceiling / floor": "number (万) - 议价空间最高/最低",
      "advice.joinProbability": "number (0-1) - 入职概率",
      "advice.riskFlags / strategy / tradeoffs": "string[] / string / string[]",
      "advice.matrix": "5 个 offer 锚点 (floor/budget/recommended/expected/ceiling) 各算 joinProb + clientBudgetGap + recommended 标记",
      "advice.candidateName / projectTitle / clientBudget / candidateExpectation": "元数据",
      "advice.model / promptTokens / completionTokens": "LLM 元数据",
    },
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
