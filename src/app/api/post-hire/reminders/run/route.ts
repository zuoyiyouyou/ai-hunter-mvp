import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
// AI Hunter · 工具 #8 API
// POST /api/post-hire/reminders/run
// Body: { force?: boolean, dryRun?: boolean }
// Response: { ok: true, mode, scanned, sent, skipped, failed, details } | { error, message }
//
// 设计:
//   - 手动触发月度回访提醒 (admin only, 鉴权靠内网 IP / header token)
//   - v0 不做真 cron 调度 (维护者后续 v0.7 加 system cron / BullMQ)
//   - 扫描所有 type="followup" 的 Communication, 找今天该推哪个月
//   - 跳过已推 (除非 force=true)
//   - dryRun=true 时不调飞书, 只返回统计 (用 force=false 跑一遍, 不真发)

import { NextRequest, NextResponse } from "next/server";
import { runPostHireReminders } from "@/lib/post-hire";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120; // 扫描 + N 个飞书推送, 2 分钟兜底

const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 5; // 手动触发, 5/min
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
      // dryRun: 用 force=false + 当前时间, 不会真发飞书 (pushedMonths 已发的会 skipped)
      const result = await runPostHireReminders({ force: false });
      return NextResponse.json({
        ok: true,
        mode: "dryRun",
        ...result,
      });
    }
    const result = await runPostHireReminders({ force });
    return NextResponse.json({
      ok: true,
      mode: force ? "force" : "normal",
      ...result,
    });
  } catch (e: any) {
    console.error("[post-hire/reminders/run] 跑批失败:", e);
    // D-9 duck typing: 业务错误类跨模块边界 catch 块
    if (e?.name === "PostHireError" && e?.code && typeof e?.status === "number") {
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
    tool: "post-hire-reminders-run",
    version: "1.0.0",
    spec: "7-ai-tools-spec/8-post-hire-followup.md §工具 #8 (P1) - 月度回访手动跑批",
    inputs: {
      force: "boolean (optional, default false) - 强制重发, 跳过 pushedMonths 检查",
      dryRun: "boolean (optional, default false) - 不真发飞书, 仅统计",
    },
    outputs: {
      scanned: "number - 扫描到的 followup 计划数",
      sent: "number - 成功发送数",
      skipped: "number - 跳过(已发)数",
      failed: "number - 失败数",
      details: "Array<{followupPlanId, month, candidateId, action, reason?}>",
    },
    schedulingLogic: {
      month_calc: "monthsElapsed = floor((now - hireDate) / 30 days) + 1",
      "1m+ reminder": "顾问 + 项目负责人 2 接收人",
      dedupe: "pushedMonths 数组记录已发月份, 默认不重发",
      ttl: "超出 contractMonths + 1 月 不再触发",
    },
    notes: [
      "v0 手动触发, 鉴权靠内网 IP / header token (v0.7 加 JWT)",
      "v0.7 接 system cron (cron(0 9 * * *)) 或 BullMQ schedule, 替换此端点",
      "通知接收人: 顾问 + 项目负责人 2 方 (候选人不上日历, 不上日历, 不依赖 calendar scope)",
    ],
    rateLimit: `${RATE_LIMIT_MAX} req / ${RATE_LIMIT_WINDOW / 1000}s per IP`,
  });
}
