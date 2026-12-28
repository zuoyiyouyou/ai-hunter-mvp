// AI Hunter · CalDAV 测试连接 + 手动同步 API (v0.8.42 新增, D2.2)
//
// POST /api/settings/caldav/test
//   body: { config?: { username, password, serverUrl, defaultCalendarId? } }
//   returns: { ok, calendars, sample, message, error }
//
// 鉴权: admin / boss (跟 /settings/calendar 页面权限一致)
//
// 用途: /settings/calendar UI 测试连接按钮

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { testCalDavLink } from "@/lib/caldav-bidirectional-sync";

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
      { ok: false, error: "forbidden", message: "只有 admin / boss 能测试 CalDAV 凭证" },
      { status: 403 },
    );
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    // body 允许空 — 默认走 env
  }

  try {
    const result = await testCalDavLink(body.config);
    return NextResponse.json(result);
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: e?.message || "test_failed", message: `测试失败: ${e?.message || "unknown"}` },
      { status: 500 },
    );
  }
}
