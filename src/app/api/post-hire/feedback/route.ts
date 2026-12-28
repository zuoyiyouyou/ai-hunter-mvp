// AI Hunter · 工具 #8 API
// POST /api/post-hire/feedback
// Body: { candidateId, feedback, feedbackSource?, projectId?, workspaceId? }
// Response: { ok: true, riskLevel, reasoning, recommendedActions, notifications, persisted } | { error, message }
//
// 流程:
//   1) 鉴权 (D1 #8 v0.8.28 增量, 跟 D1 #4/#5/#6/#7 同款 - getSession + checkWorkspaceForCaller)
//   2) 入参校验
//   3) 调 detectRiskAndEscalate (LLM 判定 riskLevel + 自动飞书通知)
//   4) 返回 JSON (含每端推送结果)
//
// 设计:
//   - high + critical → 推顾问 + 项目负责人
//   - critical → 还要推 HRBP / 部门负责人 (维护者本人兜底)
//
// D-9 duck typing catch: 业务错误类跨模块边界 catch 块用 e.name === 'X' && e.code && e.status 模式
//   - 不用 instanceof (next.js dev mode 跨模块边界偶发 false, D1 #4/#5/#6/#7 实战 5 次确认)

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin-auth";
import {
  detectRiskAndEscalate,
  validateDetectRiskInput,
  PostHireError,
  getLlmUsageSnapshot,
  type SessionUser,
  type DetectRiskInput,
} from "@/lib/post-hire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // 1 个 LLM 调用 + 最多 3 个飞书推送, 1 分钟兜底

const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 20; // feedback 是核心入口, 限 20/min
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

  // 2. 入参校验
  let validated: ReturnType<typeof validateDetectRiskInput>;
  try {
    validated = validateDetectRiskInput(body);
  } catch (e: any) {
    // D-9 duck typing: 业务错误类跨模块边界 catch 块
    if (e?.name === "PostHireError" && e?.code && typeof e?.status === "number") {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    throw e;
  }

  // 2.5 鉴权 (D1 #8 v0.8.28 增量, 跟 D1 #4 recommend.ts 同款)
  const session = getSession(req);
  if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const sessionUser: SessionUser = {
    id: session.id,
    role: session.role,
    name: session.name,
  };

  const input: DetectRiskInput = {
    candidateId: validated.candidateId,
    feedback: validated.feedback,
    feedbackSource: validated.feedbackSource,
    projectId: validated.projectId || undefined,
    workspaceId: validated.workspaceId,
  };

  // 3. LLM 风险判定 + 飞书升级
  try {
    const result = await detectRiskAndEscalate(input, sessionUser);
    return NextResponse.json({
      ok: true,
      feedbackId: result.feedbackId,
      candidateId: result.candidateId,
      riskLevel: result.riskLevel,
      reasoning: result.reasoning,
      recommendedActions: result.recommendedActions,
      detectedIssues: result.detectedIssues,
      shouldEscalateToOwner: result.shouldEscalateToOwner,
      shouldEscalateToHrbp: result.shouldEscalateToHrbp,
      confidence: result.confidence,
      notifications: {
        advisor: result.notifications.advisor,
        projectOwner: result.notifications.projectOwner,
        hrbp: result.notifications.hrbp,
      },
      _usage: getLlmUsageSnapshot(),
    });
  } catch (e: any) {
    console.error("[post-hire/feedback] 检测失败:", e);
    const msg = e?.message || "未知错误";
    // D-9 duck typing: 业务错误类跨模块边界 catch 块
    if (e?.name === "PostHireError" && e?.code && typeof e?.status === "number") {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    if (/所有 key 都失败|insufficient|quota|exceeded/i.test(msg)) {
      return NextResponse.json(
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试" },
        { status: 503 }
      );
    }
    if (e instanceof SyntaxError || /JSON|safeJsonParse|所有 fallback/i.test(msg)) {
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
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "post-hire-feedback",
    version: "1.0.0",
    spec: "7-ai-tools-spec/8-post-hire-followup.md §工具 #8 (P1) - 风险检测",
    inputs: {
      candidateId: "string (required) - 候选人 ID",
      feedback: "string (required, ≤ 4000 字) - 顾问/客户/候选人反馈",
      feedbackSource: '"advisor" | "client" | "candidate" (optional, default "advisor")',
      projectId: "string (optional) - 关联项目 (用于查项目负责人通知)",
      workspaceId: "string (optional, default 'ws-default-001')",
    },
    outputs: {
      feedbackId: "string - Communication.id (type='post_hire_feedback')",
      riskLevel: '"low" | "medium" | "high" | "critical"',
      reasoning: "string - LLM 解释",
      recommendedActions: "string[] - 建议动作",
      detectedIssues: "string[] - 识别到的风险点",
      shouldEscalateToOwner: "boolean - 是否通知项目负责人",
      shouldEscalateToHrbp: "boolean - 是否通知 HRBP / 部门负责人",
      notifications: {
        advisor: "顾问 (候选人 owner) 推送结果",
        projectOwner: "项目负责人推送结果 (仅 high+critical)",
        hrbp: "HRBP 推送结果 (仅 critical)",
      },
    },
    riskEscalationRules: {
      "low / medium": "只推顾问",
      "high": "推顾问 + 项目负责人",
      "critical": "推顾问 + 项目负责人 + HRBP (维护者本人兜底)",
    },
    notes: [
      "数据存储复用 Communication 表 (type='post_hire_feedback')",
      "不依赖 calendar scope (不上日历, 只发飞书卡片)",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
