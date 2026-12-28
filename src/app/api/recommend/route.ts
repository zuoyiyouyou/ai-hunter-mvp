// AI Hunter · 工具 #4 API
// POST /api/recommend
// Body: { candidateId, projectId, dimensions, tone?, language? }
// Response: { ok: true, candidate, project, recommendations, summary, suggestedFollowup } | { error, message }
//
// T2.2 飞书做深 (D1 #9 v2.0 升级): 推荐生成后自动推飞书卡片给候选人 owner
//   - 接收人: candidate.owner.feishuUserId (兜底 FEISHU_AI_HUNTER_USER_OPEN_ID)
//   - 飞书失败: silent, 不阻塞主 HTTP 200 (推失败也返 ok, 但附 notifyResult 字段)

import { NextRequest, NextResponse } from "next/server";
import {
  generateRecommendations,
  RecommendError,
  validateInput,
  type SessionUser,
} from "@/lib/recommend";
import { getUsageSnapshot } from "@/lib/llm";
import { prisma } from "@/lib/prisma";
import { notifyRecommend, type FeishuNotifyResult } from "@/lib/feishu-notify";
import { getSession } from "@/lib/admin-auth";

export const runtime = "nodejs"; // 需要 OpenAI SDK, 不能 edge
export const dynamic = "force-dynamic";
export const maxDuration = 60; // 单次 LLM 调用, 给足时间

// 简单 rate-limit (项目级, 与 jd/parse 一致)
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

  // 2. 入参校验 (抛 RecommendError 走 catch 统一处理)
  let validated;
  try {
    validated = validateInput(body);
  } catch (e) {
    if (e instanceof RecommendError) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    throw e;
  }

  // 2.5 鉴权 (D1 #4 v0.8.23 增量, 走 cookie session → SessionUser)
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

  // 3. 调业务函数 (传 sessionUser 触发 workspace 隔离)
  let result;
  try {
    result = await generateRecommendations(validated, sessionUser);
  } catch (e: any) {
    console.error("[recommend] error:", e);
    const msg = e?.message || "未知错误";
    if (e instanceof RecommendError) {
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
    if (e instanceof SyntaxError || /JSON/.test(msg) || /safeJsonParse/.test(msg)) {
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

  // 4. 自动推飞书卡片 (T2.2 D1 #9 v2.0 升级) — silent, 失败不阻塞主流程
  //    接收人: candidate.owner.feishuUserId → 兜底 FEISHU_AI_HUNTER_USER_OPEN_ID
  let notifyResult: FeishuNotifyResult | null = null;
  try {
    const candidateRow = await prisma.candidate.findUnique({
      where: { id: validated.candidateId },
      include: { owner: { select: { feishuUserId: true, name: true } } },
    });
    const advisorFeishuId = candidateRow?.owner?.feishuUserId || undefined;
    notifyResult = await notifyRecommend({
      candidateName: result.candidate.name,
      candidateTitle: result.candidate.currentTitle,
      candidateCompany: result.candidate.currentCompany,
      projectTitle: result.project.title,
      projectClient: result.project.client,
      recommendations: result.recommendations.map((r) => ({
        dimension: r.dimension,
        reason: r.reason,
        confidence: r.confidence,
        riskFlag: r.riskFlag || null,
      })),
      summary: result.summary,
      suggestedFollowup: result.suggestedFollowup,
      advisorFeishuId,
    });
    if (!notifyResult.ok) {
      console.warn(`[recommend] 飞书推送失败: ${notifyResult.error}`);
    } else {
      console.log(`[recommend] 飞书卡片已发, messageId=${notifyResult.messageId}, 接收人=${advisorFeishuId || "默认"}`);
    }
  } catch (e: any) {
    console.warn(`[recommend] 飞书推送异常 (不阻塞): ${e?.message?.slice(0, 200)}`);
    notifyResult = { ok: false, error: e?.message?.slice(0, 200) || "exception" };
  }

  return NextResponse.json({
    ok: true,
    ...result,
    _usage: getUsageSnapshot(),
    _notify: notifyResult, // 飞书推送结果 (供前端展示 / 测试断言)
  });
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "recommend",
    version: "1.0.0",
    spec: "7-ai-tools-spec/v1.0-spec.md §工具 #4",
    inputs: {
      candidateId: "string (required, Candidate.id)",
      projectId: "string (required, Project.id)",
      dimensions: "string[] (required, 1-10 个, 如 ['创业经历', '技术深度', '管理规模'])",
      tone: "formal | casual (optional, 默认 formal)",
      language: "zh | en (optional, 默认 zh)",
    },
    outputs: [
      "candidate (name/currentTitle/currentCompany/totalYears)",
      "project (title/client/urgency)",
      "recommendations (按 dimension 顺序, 每条含 reason+evidence+confidence+riskFlag?)",
      "summary (一句话总结)",
      "suggestedFollowup (后续建议数组)",
    ],
    keyDesign: {
      "dimension-driven": "按客户指定的维度输出,不是 LLM 自由发挥",
      "evidence-required": "每个推荐必须有 evidence 原文引用 (让顾问验证)",
      "confidence-warning": "confidence < 0.7 时前端自动标 ⚠️ 需顾问审核",
    },
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
