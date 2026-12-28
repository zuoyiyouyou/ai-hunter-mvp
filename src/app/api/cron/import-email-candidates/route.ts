// AI Hunter · 简历邮箱 IMAP 导入 cron API (v0.8.42 / M3 阶段一 / P1-6)
//
// POST /api/cron/import-email-candidates
//   触发 IMAP 简历邮箱扫描 + 解析 + 入库
//
// 鉴权:
//   - Header X-Cron-Secret 必须 = env CRON_SECRET (跟 CalDAV cron 统一)
//   - 不对普通用户开放
//
// 调度:
//   - lh 端 systemd timer / launchd plist 每 5min 调一次
//   - 已装: /etc/systemd/system/ai-hunter-email-importer.timer
//
// 响应:
//   { ok, config, fetched, imported: [], failed: [], skipped: [], durationMs }

import { NextRequest, NextResponse } from "next/server";
import { runEmailImporter } from "@/lib/email-importer";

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
      triggeredAt: new Date().toISOString(),
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "import_crashed", message: e?.message || "unknown" },
      { status: 500 },
    );
  }
}

export async function GET(req: NextRequest) {
  return POST(req);
}
