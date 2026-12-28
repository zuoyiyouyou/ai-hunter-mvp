// AI Hunter · 工具 #9 API
// POST /api/calendar/freebusy
// 查用户忙闲时段
// 权限: admin only
//
// Body: {
//   userId: string open_id (必填),
//   start: string ISO 8601 (必填),
//   end: string ISO 8601 (必填)
// }
//
// Response (成功): { ok: true, userId, start, end, busySlots: [{ start, end, status, eventId }] }
// Response (缺 scope): 503 { ok: false, error: "calendar_scope_missing", requiredScopes, actionUrl, steps }

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { getUserFreeBusy } from "@/lib/feishu-calendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, error: "invalid_body", message: "请求体必须为 JSON 对象" },
      { status: 400 }
    );
  }

  const userId = String(body.userId || "").trim();
  const start = String(body.start || "").trim();
  const end = String(body.end || "").trim();
  if (!userId) {
    return NextResponse.json(
      { ok: false, error: "missing_user_id", message: "userId 必填 (open_id)" },
      { status: 400 }
    );
  }
  if (!start || !end) {
    return NextResponse.json(
      { ok: false, error: "missing_time", message: "start / end 必填 (ISO 8601)" },
      { status: 400 }
    );
  }
  if (Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end))) {
    return NextResponse.json(
      { ok: false, error: "invalid_time", message: "start / end 无法解析" },
      { status: 400 }
    );
  }

  const result = await getUserFreeBusy({ userId, start, end });
  // 2026-09-11 交接优化: 适配 getUserFreeBusy 真实返回 FreeBusyCallResult
  //   原代码读 result.requiredScopes / result.data (两个形状都不存在) — ok 分支运行时必 500
  if (!result.ok) {
    const extra = result as Record<string, any>;
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        message: result.message,
        requiredScopes: extra.requiredScopes,
        actionUrl: extra.actionUrl,
        steps: extra.steps,
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    ok: true,
    userId: result.userId,
    start: result.start,
    end: result.end,
    busySlots: result.busySlots,
  });
}
