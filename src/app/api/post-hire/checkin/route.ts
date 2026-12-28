// AI Hunter · 工具 #8 API
// POST /api/post-hire/checkin
// Body: { candidateId, dayMilestone: 30|60|90|180, projectId?, workspaceId? }
// Response: { ok: true, checkinId, dayMilestone, riskLevel, stageSummary, notifications } | { error, message }
//
// 流程:
//   1) 鉴权 (D1 #8 v0.8.28 增量, 跟 D1 #4/#5/#6/#7 同款 - getSession + checkWorkspaceForCaller)
//   2) 入参校验
//   3) 调 markOnboardingComplete (LLM 生成对应阶段建议 + 推飞书)
//   4) 返回 JSON
//
// 设计:
//   - 30/60/90/180 天检查节点
//   - 每次触发 → 飞书推顾问 + 项目负责人
//   - 推完标到 followup plan 的 pushedMonths 里 (防重发)
//
// D-9 duck typing catch: 业务错误类跨模块边界 catch 块用 e.name === 'X' && e.code && e.status 模式
//   - 不用 instanceof (next.js dev mode 跨模块边界偶发 false, D1 #4/#5/#6/#7 实战 5 次确认)

import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin-auth";
import {
  markOnboardingComplete,
  validateOnboardingCheckinInput,
  PostHireError,
  getLlmUsageSnapshot,
  VALID_DAY_MILESTONES,
  type SessionUser,
  type MarkOnboardingCheckinInput,
} from "@/lib/post-hire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // 1 个 LLM 调用 + 2 个飞书推送, 1 分钟兜底

const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 20; // checkin 是低频, 但每次都跑 LLM, 限 20/min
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
  let validated: ReturnType<typeof validateOnboardingCheckinInput>;
  try {
    validated = validateOnboardingCheckinInput(body);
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

  const input: MarkOnboardingCheckinInput = {
    candidateId: validated.candidateId,
    dayMilestone: validated.dayMilestone,
    projectId: validated.projectId || undefined,
    workspaceId: validated.workspaceId,
  };

  // 3. LLM 生成阶段建议 + 飞书推送
  try {
    const result = await markOnboardingComplete(input, sessionUser);
    return NextResponse.json({
      ok: true,
      checkinId: result.checkinId,
      candidateId: result.candidateId,
      dayMilestone: result.dayMilestone,
      riskLevel: result.riskLevel,
      stageSummary: result.stageSummary,
      notifications: result.notifications,
      _usage: getLlmUsageSnapshot(),
    });
  } catch (e: any) {
    console.error("[post-hire/checkin] 失败:", e);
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
    tool: "post-hire-checkin",
    version: "1.0.0",
    spec: "7-ai-tools-spec/8-post-hire-followup.md §工具 #8 (P1) - 30/60/90/180 天检查节点",
    inputs: {
      candidateId: "string (required) - 候选人 ID",
      dayMilestone: `number (required) - ${VALID_DAY_MILESTONES.join("/")} 天检查节点`,
      projectId: "string (optional) - 关联项目 (默认从 ProjectCandidate 找最近项目)",
      workspaceId: "string (optional, default 'ws-default-001')",
    },
    outputs: {
      checkinId: "string - Communication.id (type='onboarding_checkin')",
      dayMilestone: "30 | 60 | 90 | 180",
      riskLevel: '"low" | "medium" | "high" | "critical"',
      stageSummary: "string - LLM 给该阶段的总结",
      notifications: {
        advisor: "顾问推送结果",
        projectOwner: "项目负责人推送结果",
      },
    },
    stageFocus: {
      30: "适应期 (团队融入, 试用期目标)",
      60: "稳定期 (上手程度, 客户评价)",
      90: "试用期结束 (转正, 价值贡献, 客户满意度)",
      180: "保证期结束 (深度融入, 长期稳定性)",
    },
    notes: [
      "数据存储复用 Communication 表 (type='onboarding_checkin')",
      "飞书通知接收人: 顾问 + 项目负责人 (2 方, 跟 #7 一致)",
      "手动触发, 也可由 cron 调 (v0.7 加)",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
