// AI Hunter · 工具 #8 API
// POST /api/post-hire/plan
// Body: { candidateId, projectId, hireDate?, contractMonths?, workspaceId? }
// Response: { ok: true, plan, persisted, _usage } | { error, message }
//
// 流程:
//   1) 鉴权 (D1 #8 v0.8.28 增量, 跟 D1 #4/#5/#6/#7 同款 - getSession + checkWorkspaceForCaller)
//   2) 入参校验
//   3) 调 generateFollowupPlan (LLM 分析 + 项目 + 沟通历史 → 月度回访计划)
//   4) 落库 (Communication 表 type="followup", 默认 persist=true)
//   5) 返回 JSON
//
// D-9 duck typing catch: 业务错误类跨模块边界 catch 块用 e.name === 'X' && e.code && e.status 模式
//   - 不用 instanceof (next.js dev mode 跨模块边界偶发 false, D1 #4/#5/#6/#7 实战 5 次确认)

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin-auth";
import {
  generateFollowupPlan,
  persistFollowupPlan,
  validateGenerateFollowupPlanInput,
  PostHireError,
  getLlmUsageSnapshot,
  type SessionUser,
  type GenerateFollowupPlanInput,
} from "@/lib/post-hire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90; // 1 个 LLM 调用 + DB 写入, 1.5 分钟兜底

// 简单 rate-limit (与 interview/schedule 一致)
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

  // 2. 入参校验
  let validated: ReturnType<typeof validateGenerateFollowupPlanInput>;
  try {
    validated = validateGenerateFollowupPlanInput(body);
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

  const persist = body?.persist !== false; // 默认 true
  const input: GenerateFollowupPlanInput = {
    candidateId: validated.candidateId,
    hireDate: validated.hireDate,
    projectId: validated.projectId,
    contractMonths: validated.contractMonths,
    workspaceId: validated.workspaceId,
  };

  // 3. LLM 解析 + 计划生成
  let plan;
  try {
    plan = await generateFollowupPlan(input, sessionUser);
  } catch (e: any) {
    console.error("[post-hire/plan] 生成失败:", e);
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
        { error: "llm_unavailable", message: "AI 服务暂不可用,请稍后再试或联系管理员" },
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

  // 4. 落库 (默认 true)
  let persisted: any = null;
  if (persist) {
    try {
      persisted = await persistFollowupPlan({
        candidateId: input.candidateId,
        projectId: input.projectId,
        hireDate: input.hireDate!,
        contractMonths: input.contractMonths!,
        output: plan,
        workspaceId: input.workspaceId!,
      });
    } catch (e: any) {
      console.error("[post-hire/plan] 落库失败:", e);
      return NextResponse.json(
        { error: "db_error", message: `落库失败: ${e?.message?.slice(0, 200)}` },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({
    ok: true,
    plan,
    persisted,
    _usage: getLlmUsageSnapshot(),
  });
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "post-hire-plan",
    version: "1.0.0",
    spec: "7-ai-tools-spec/8-post-hire-followup.md §工具 #8 (P1)",
    inputs: {
      candidateId: "string (required) - 候选人 ID",
      projectId: "string (required) - 关联项目 ID",
      hireDate: "string (optional, ISO 8601) - 入职日期, 默认 new Date()",
      contractMonths: "number (optional, default 3, range 1-12) - 保证期长度",
      workspaceId: "string (optional, default 'ws-default-001')",
      persist: "boolean (optional, default true) - 是否落库 (Communication 表 type='followup')",
    },
    outputs: {
      "plan.followupPlan": "Array<{month, topics, riskLevel, talkingPoints, escalationTriggers}>",
      "plan.overallAssessment": "string - LLM 整体评估",
      "plan.keyRiskSignals": "string[] - LLM 提取的关键风险信号",
      "plan.coreWatchpoints": "string[] - 贯穿保证期的关注点",
      "plan.confidence": "0-1 - LLM 置信度",
      persisted: "{id, candidateId, projectId, hireDate, contractMonths, createdAt} | null",
    },
    notes: [
      "数据存储复用 Communication 表 (type='followup'), 不增加新表",
      "月度回访由 /api/post-hire/reminders/run 触发 (v0 手动, v0.7 cron)",
      "v0 不上日历 (依赖 calendar:calendar scope), 后续 v0.7 加",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
