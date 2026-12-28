// AI Hunter · CalDAV 手动同步 API (v0.8.42 新增, D2.2)
//
// POST /api/settings/caldav/sync
//   手动触发双向同步 (不走 cron)
//
// 鉴权: admin / boss

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { runCalDavBidirectionalSync } from "@/lib/caldav-bidirectional-sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  if (user.role !== "admin" && user.role !== "boss") {
    return NextResponse.json(
      { ok: false, error: "forbidden", message: "只有 admin / boss 能手动触发 CalDAV 同步" },
      { status: 403 },
    );
  }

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
      triggeredBy: user.id,
      triggeredAt: new Date().toISOString(),
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "sync_crashed", message: e?.message || "unknown" },
      { status: 500 },
    );
  }
}
