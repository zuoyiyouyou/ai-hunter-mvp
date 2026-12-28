// AI Hunter · 工具 #9 API
// GET /api/calendar/check
// 调 checkCalendarScopes() 检查飞书 App 是否已加 4 个 calendar scope
// 权限: admin only
//
// Response (有 scope):  { ok: true, hasAllScopes: true, scopes: [...], missing: [], raw: ... }
// Response (缺 scope): { ok: true, hasAllScopes: false, scopes: [...], missing: [...], raw: { code, msg } }
// Response (lark-cli 不可用): { ok: false, error: "calendar_scope_missing", requiredScopes: [...], actionUrl, steps }

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import {
  checkCalendarScopes,
  REQUIRED_CALENDAR_SCOPES,
  FEISHU_OPEN_PLATFORM_APP_URL,
} from "@/lib/feishu-calendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30; // lark-cli 单次调用 30s 足够

export async function GET(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const result = await checkCalendarScopes();

  if (!result.ok) {
    // lark-cli 不可用 或 工具自身失败 — 返 503
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        requiredScopes: result.requiredScopes,
        message: result.message,
        actionUrl: result.actionUrl,
        steps: result.steps,
        actionUrlHint: FEISHU_OPEN_PLATFORM_APP_URL,
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    ok: true,
    hasAllScopes: result.hasAllScopes,
    scopes: REQUIRED_CALENDAR_SCOPES,
    missing: result.missingScopes,
    raw: result.raw || null,
    actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
  });
}
