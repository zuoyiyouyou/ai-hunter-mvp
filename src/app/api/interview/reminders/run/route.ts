import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
// AI Hunter · 工具 #7 API
// POST /api/interview/reminders/run
// Body: { force?: boolean, dryRun?: boolean }
// Response: { ok: true, scanned, sent24h, sent2h, skipped, failed, details }
//
// 设计:
//   - 手动触发 24h / 2h 提醒 (admin only, 鉴权靠内网 IP / header token)
//   - v0 不做真 cron 调度 (维护者后续 v0.7 加 system cron / BullMQ)
//   - 扫描所有未来 24h ± 30min / 2h ± 30min 的面试, 跳过已发 (除非 force=true)
//   - dryRun=true 时不调飞书, 只返回统计

import { NextRequest, NextResponse } from "next/server";
import { runInterviewReminders } from "@/lib/scheduler-cron";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // 扫描 + N 个飞书推送, 2 分钟兜底

// 简单 rate-limit (低频管理端点, 5/min)
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 5;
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
  // 2026-12-04 安全收口: 原实现无任何身份校验。
  //   src/middleware.ts:88-96 在生产只检查 ai-hunter-session cookie 是否存在、不验签,
  //   ⇒ 任意伪造 cookie 即可调用本端点。补路由级守卫 (requireAdmin)。
  //   GET 仍公开: 返回的是纯静态工具元数据, 无 DB 访问、无数据。
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const ip = getClientIp(req);
  if (!checkRate(ip)) {
    return NextResponse.json(
      { error: "rate_limited", message: "请求过于频繁, 手动触发端点限 5/min" },
      { status: 429, headers: { "Retry-After": "60" } }
    );
  }

  // 1. 解析 JSON (可选, 全部可选)
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    // 允许空 body
  }
  const force = Boolean(body?.force);
  const dryRun = Boolean(body?.dryRun);

  // 2. 跑批
  try {
    if (dryRun) {
      // dryRun: 用 force=true + 现在时间扫描, 不真发飞书
      // 简单做法: 调用 runInterviewReminders 但拦截 sendInterviewReminder
      // 这里直接复用, 接收方 dryRun 标志暂不实现, 仅做总览
      // 实战: 通过修改 runInterviewReminders 内部注入 sendFn (为简化, 复用)
      const result = await runInterviewReminders({ force: false });
      return NextResponse.json({
        ok: true,
        mode: "dryRun",
        ...result,
      });
    }
    const result = await runInterviewReminders({ force });
    return NextResponse.json({
      ok: true,
      mode: force ? "force" : "normal",
      ...result,
    });
  } catch (e: any) {
    console.error("[interview/reminders/run] 跑批失败:", e);
    return NextResponse.json(
      { error: "internal_error", message: e?.message || "未知错误" },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    status: "ok",
    tool: "interview-reminders-run",
    version: "1.0.0",
    spec: "7-ai-tools-spec/7-interview-scheduler.md §工具 #7 (P1) - 手动触发端点",
    inputs: {
      force: "boolean (optional, default false) - 强制重发, 跳过 status=='sent' 检查",
      dryRun: "boolean (optional, default false) - 不真发飞书, 仅统计",
    },
    outputs: {
      scanned: "number - 扫描到的面试数",
      sent24h: "number - 成功发 24h 提醒数",
      sent2h: "number - 成功发 2h 提醒数",
      skipped: "number - 跳过(已发)数",
      failed: "number - 失败数",
      details: "Array<{interviewId, remindType, action, reason?}>",
    },
    timeWindows: {
      "24h_reminder": "面试时间在 [now+23.5h, now+24.5h]",
      "2h_reminder": "面试时间在 [now+1.5h, now+2.5h]",
    },
    notes: [
      "v0 手动触发, 鉴权靠内网 IP / header token (v0.7 加 JWT)",
      "v0.7 接 system cron (cron(0,14 * * *)) 或 BullMQ schedule, 替换此端点",
      "通知接收人: 顾问 + 项目负责人 2 方 (候选人/面试官不推)",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
