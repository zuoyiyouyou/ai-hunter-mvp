import { requireUser, authErrorResponse } from "@/lib/admin-auth";
// AI Hunter · 工具 #7 API
// POST /api/interview/notify
// Body: { interviewId, type: "24h_reminder"|"2h_reminder" }
// Response: { ok: true, advisorSent, projectOwnerSent, persistedAt } | { error, message }
//
// 设计 (维护者敲定 2026-07-14):
//   - 飞书通知接收人: **只推顾问(候选人 owner) + 项目负责人(project owner) 2 方**
//   - **不推候选人 + 面试官** (由顾问手动通知, 体现服务感 + 候选人可能不在飞书)
//   - 飞书通知时机: 提前 24h + 2h 各一次
//   - 写 Notification 表日志
//
// 手动触发端点: 顾问在面试详情页可"立即推一次"或"重发"

import { NextRequest, NextResponse } from "next/server";
import {
  sendInterviewReminder,
  InterviewSchedulerError,
} from "@/lib/interview-scheduler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // 2 个飞书 OpenAPI 调用 + 2 个 DB 写入

// 简单 rate-limit (notify 频次更低, 10/min)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 10;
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

const VALID_TYPES = new Set(["24h_reminder", "2h_reminder"]);

export async function POST(req: NextRequest) {
  // 2026-12-04 安全收口: 原实现无任何身份校验。
  //   src/middleware.ts:88-96 在生产只检查 ai-hunter-session cookie 是否存在、不验签,
  //   ⇒ 任意伪造 cookie 即可调用本端点。补路由级守卫 (requireUser)。
  //   GET 仍公开: 返回的是纯静态工具元数据, 无 DB 访问、无数据。
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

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
  const interviewId = String(body?.interviewId || "").trim();
  if (!interviewId) {
    return NextResponse.json(
      { error: "missing_interview_id", message: "interviewId 必填" },
      { status: 400 }
    );
  }
  const type = String(body?.type || "").trim();
  if (!VALID_TYPES.has(type)) {
    return NextResponse.json(
      { error: "invalid_type", message: `type 必须是 24h_reminder|2h_reminder, 实际 "${type}"` },
      { status: 400 }
    );
  }
  const remindType = type as "24h_reminder" | "2h_reminder";

  // 3. 调业务函数
  try {
    const result = await sendInterviewReminder(interviewId, remindType);
    if (!result) {
      return NextResponse.json(
        { error: "interview_not_found", message: `面试不存在: ${interviewId}` },
        { status: 404 }
      );
    }
    return NextResponse.json({
      ok: true,
      interviewId: result.interviewId,
      type: result.remindType,
      advisorSent: result.advisorSent,
      projectOwnerSent: result.projectOwnerSent,
      persistedAt: result.persistedAt,
    });
  } catch (e: any) {
    console.error("[interview/notify] 通知失败:", e);
    // D1 #7 v0.8.27 修: 用 duck typing 抓 InterviewSchedulerError (跨模块边界 instanceof 不稳)
    if (e?.name === "InterviewSchedulerError" && e?.code && e?.status) {
      return NextResponse.json(
        { error: e.code, message: e.message },
        { status: e.status }
      );
    }
    return NextResponse.json(
      { error: "internal_error", message: e?.message || "未知错误" },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "interview-notify",
    version: "1.0.0",
    spec: "7-ai-tools-spec/7-interview-scheduler.md §工具 #7 (P1)",
    inputs: {
      interviewId: "string (required) - Communication.id (type='interview')",
      type: '"24h_reminder" | "2h_reminder"',
    },
    outputs: {
      "advisorSent.ok / .messageId / .error": "顾问侧 (候选人 owner) 飞书推送结果",
      "projectOwnerSent.ok / .messageId / .error": "项目负责人侧飞书推送结果",
      "persistedAt": "ISO - 写 Notification 表的时间",
    },
    notifyTargets: {
      advisor: "候选人 owner (User.feishuUserId)",
      project_owner: "Project.owner (User.feishuUserId)",
      "**NOT**": ["候选人 (由顾问手动通知)", "面试官 (由顾问手动通知)"],
    },
    notes: [
      "卡片内容含候选人/项目/时间/会议链接/面试官",
      "Notification 表日志已写入 (type='interview_<remindType>')",
      "transcript.feishuReminders.history 标记已发状态 (防 cron 重复推送)",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
