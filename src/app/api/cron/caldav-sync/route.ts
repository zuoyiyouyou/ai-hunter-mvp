// AI Hunter · CalDAV 双向同步 Cron API (v0.8.42 新增, D2.2)
//
// POST /api/cron/caldav-sync
//   触发双向同步 (推 + 拉)
//
// 鉴权:
//   - Header X-Cron-Secret 必须 = env CRON_SECRET (跟其他 cron 端点统一)
//   - 不对普通用户开放 (admin 也用不了, 纯 cron 入口)
//
// 调度:
//   - lh 端 systemd timer 或 launchd plist 每 5min 调一次
//   - deploy 脚本里加 plist/timer (v0.8.43+ 跟 feishu-webhook cron 一起)
//
// 响应:
//   { ok, pushed, created, updated, deleted, durationMs, error, ... }

import { NextRequest, NextResponse } from "next/server";
import { runCalDavBidirectionalSync } from "@/lib/caldav-bidirectional-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_SECRET = process.env.CRON_SECRET || "";

export async function POST(req: NextRequest) {
  // 1) 鉴权
  const secret = req.headers.get("x-cron-secret") || req.nextUrl.searchParams.get("secret");
  if (!CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "cron_secret_not_configured", message: "CRON_SECRET env 未设置, 拒绝访问" },
      { status: 503 },
    );
  }
  if (secret !== CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "unauthorized", message: "X-Cron-Secret 不匹配" },
      { status: 401 },
    );
  }

  // 2) 跑双向同步
  try {
    const result = await runCalDavBidirectionalSync({});
    return NextResponse.json({
      ok: result.ok,
      workspaceId: result.workspaceId,
      pushed: result.pushed,
      pushSkipped: result.pushSkipped,
      created: result.created,
      updated: result.updated,
      deleted: result.deleted,
      durationMs: result.durationMs,
      steps: result.steps,
      error: result.error,
      triggeredAt: new Date().toISOString(),
    });
  } catch (e: any) {
    return NextResponse.json(
      {
        ok: false,
        error: "sync_crashed",
        message: e?.message || "unknown",
        triggeredAt: new Date().toISOString(),
      },
      { status: 500 },
    );
  }
}

// GET 也允许 — 方便 curl 验证 cron 链路
export async function GET(req: NextRequest) {
  return POST(req);
}
