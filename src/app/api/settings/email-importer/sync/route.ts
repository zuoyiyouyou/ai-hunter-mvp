// AI Hunter · IMAP 简历邮箱手动同步 API (v0.8.42 / M3 阶段一 / P1-6)
//
// POST /api/settings/email-importer/sync
//   手动触发 IMAP 扫描 (不走 cron)
//
// 鉴权: admin / boss

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { runEmailImporter } from "@/lib/email-importer";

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
      { ok: false, error: "forbidden", message: "只有 admin / boss 能手动触发 IMAP 导入" },
      { status: 403 },
    );
  }

  try {
    const result = await runEmailImporter();
    return NextResponse.json({
      ok: result.ok,
      config: result.config,
      fetched: result.fetched,
      imported: result.imported,
      failed: result.failed,
      skipped: result.skipped,
      durationMs: result.durationMs,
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
