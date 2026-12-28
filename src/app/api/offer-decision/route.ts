// AI Hunter · 工具 #6 v2 升级 API
// POST /api/offer-decision
// Body: { candidateId, projectId, proposedSalary, ...可选 }
// Response: { ok: true, advice: {...决策评估包} } | { error, message }
//
// 流程 (跟 /api/offer/advisor 一致):
//   1) 入参校验 (validateInput, 必填 proposedSalary)
//   2) prisma 查 candidate (期望) + project (预算) → 兜底到 input
//   3) 调 decideOffer 业务函数 (1 次 LLM 调用)
//   4) 返回 { ok: true, advice }

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
// skills 列历史上有 JSON 串/逗号串/斜杠串多种写法, 统一走 parseStringList
import { parseStringList } from "@/lib/ingest-fields";
import {
  decideOffer,
  validateInput,
  OfferDecisionError,
  type SessionUser,
  type DecideOfferInput,
} from "@/lib/offer-decision";
import { getUsageSnapshot } from "@/lib/llm";
import { getSession } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // 1 个 LLM 调用, 给 2 分钟

// 简单 rate-limit (与 offer/advisor 一致)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 30;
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

/** 把 Prisma Candidate 记录 → DecideOfferInput.candidate */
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

/** 把 Prisma Project 记录 → DecideOfferInput.project */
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

  // 2. 入参校验 (candidateId / projectId / proposedSalary 必填)
  //    D1 #6 v0.8.26 修: 用 duck typing 抓 OfferDecisionError (跨模块边界 instanceof 不稳)
  let validated;
  try {
    validated = validateInput(body);
  } catch (e: any) {
    if (e?.name === "OfferDecisionError" && e?.code && e?.status) {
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

  // 3. 查 DB (candidate + project) — 用于兜底 candidateExpectation / clientBudget / 简历上下文
  let candidate: any = null;
  let project: any = null;
  try {
    [candidate, project] = await Promise.all([
      prisma.candidate.findUnique({ where: { id: validated.candidateId } }),
      prisma.project.findUnique({ where: { id: validated.projectId } }),
    ]);
  } catch (e: any) {
    console.error("[offer-decision] prisma 查询失败:", e);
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

  // 4. 调业务函数 (1 次 LLM 调用)
  //    D1 #6 v0.8.26 增量: 传 sessionUser 触发 workspace 隔离
  let advice;
  try {
    const input: DecideOfferInput = {
      candidateId: validated.candidateId,
      projectId: validated.projectId,
      proposedSalary: validated.proposedSalary,
      candidateExpectation: validated.candidateExpectation,
      clientBudget: validated.clientBudget,
      otherOffers: validated.otherOffers,
      candidateStance: validated.candidateStance,
      clientFlexibility: validated.clientFlexibility,
      clientContext: validated.clientContext,
      candidate: candidateForAdvisor,
      project: projectForAdvisor,
    };
    advice = await decideOffer(input, sessionUser);
  } catch (e: any) {
    console.error("[offer-decision] 决策失败:", e);
    const msg = e?.message || "未知错误";
    // D1 #6 v0.8.26 修: 用 duck typing 抓 OfferDecisionError (workspace_mismatch 等业务错)
    //   - 跨模块边界 instanceof 在 next.js dev mode 偶尔失败 (OfferDecisionError class 编译过几次)
    //   - duck typing 更稳: 自定义 error 都有 .name + .code + .status
    if (e?.name === "OfferDecisionError" && e?.code && e?.status) {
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

  return NextResponse.json({
    ok: true,
    advice,
    _usage: getUsageSnapshot(),
  });
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "offer-decision",
    version: "1.0.0",
    spec: "7-ai-tools-spec/v1.0-spec.md §工具 #6 v2 升级 (基于已收到 offer 评估)",
    inputs: {
      candidateId: "string (required, Candidate.id, 用于取 expectedSalary + 简历上下文)",
      projectId: "string (required, Project.id, 用于取 budget + jdParsed)",
      proposedSalary: "number (required, 万元/年, 客户/候选人拿到的 offer 数字,本工具核心输入)",
      candidateExpectation: "number (optional, 万元/年, 候选人期望,缺省从 DB 取)",
      clientBudget: "number (optional, 万元/年, 客户预算,缺省从 DB 取)",
      otherOffers: [
        "Array (optional) - 候选人其他在手 offer,影响风险/谈判策略",
        "字段: { company, position, baseSalary(元/月), totalComp(元/年,可选), equity(可选), startDate(ISO,可选), status(negotiating|verbal|signed) }",
      ],
      candidateStance: "eager|neutral|shopping (optional, default neutral) - 候选人态度",
      clientFlexibility: "rigid|flexible (optional, default flexible) - 客户预算弹性",
      clientContext: "string (optional, ≤ 500 字) - 客户特殊考虑",
    },
    outputs: {
      "advice.evaluation": "{ verdict(5档), salaryGap(万), budgetGap(万), summary }",
      "advice.salaryAdvice": "{ counterOffer(万), range:{min,max}(万), reasoning }",
      "advice.marketInsight": "{ category, marketMedian(万), marketRange:[low,high](万), marketPosition(4档), comparison }",
      "advice.risks": "Array<{ type(7种), severity(low/medium/high), description, mitigation }>",
      "advice.negotiationStrategy": "{ openingLine, keyPoints[], concessions[], redLines[], timeline }",
      "advice.candidateName / projectTitle / proposedSalary / candidateExpectation / clientBudget": "元数据",
      "advice.model / promptTokens / completionTokens": "LLM 元数据",
    },
    differences: {
      "vs offer-advisor": [
        "offer-advisor: 从期望/预算 推 offer 数字 (前向)",
        "offer-decision: 评估已收到的 offer 数字 + 反报价 + 谈判策略 (反向, v2 升级)",
        "offer-advisor 入参 otherOffers 必填? 不, 可选",
        "offer-decision 入参 proposedSalary 必填, 其他可选",
      ],
    },
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
