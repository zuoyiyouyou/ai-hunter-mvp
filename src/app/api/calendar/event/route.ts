// AI Hunter · 工具 #9 API
// POST /api/calendar/event
// 创建飞书日历事件
// 权限: admin only
//
// Body: {
//   summary: string (必填),
//   description?: string,
//   startTime: string ISO 8601 (必填),
//   endTime: string ISO 8601 (必填),
//   attendees?: string[] (open_id),
//   location?: string,
//   calendarId?: string (默认 "primary"),
//   timezone?: string (默认 "Asia/Shanghai")
// }
//
// Response (成功): { ok: true, eventId, url }
// Response (缺 scope): 503 { ok: false, error: "calendar_scope_missing", requiredScopes, actionUrl, steps }
// Response (参数错): 400 { ok: false, error: "validation_error", message }

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { createCalendarEvent } from "@/lib/feishu-calendar";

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

  // 简单入参校验
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, error: "invalid_body", message: "请求体必须为 JSON 对象" },
      { status: 400 }
    );
  }
  const summary = String(body.summary || "").trim();
  const startTime = String(body.startTime || "").trim();
  const endTime = String(body.endTime || "").trim();
  if (!summary) {
    return NextResponse.json(
      { ok: false, error: "missing_summary", message: "summary 必填" },
      { status: 400 }
    );
  }
  if (!startTime || !endTime) {
    return NextResponse.json(
      { ok: false, error: "missing_time", message: "startTime / endTime 必填 (ISO 8601)" },
      { status: 400 }
    );
  }
  if (Number.isNaN(Date.parse(startTime)) || Number.isNaN(Date.parse(endTime))) {
    return NextResponse.json(
      { ok: false, error: "invalid_time", message: "startTime / endTime 无法解析" },
      { status: 400 }
    );
  }

  const result = await createCalendarEvent({
    summary,
    description: body.description ? String(body.description) : undefined,
    startTime,
    endTime,
    attendees: Array.isArray(body.attendees) ? body.attendees.filter((s: any) => typeof s === "string") : undefined,
    location: body.location ? String(body.location) : undefined,
    calendarId: body.calendarId ? String(body.calendarId) : undefined,
    timezone: body.timezone ? String(body.timezone) : undefined,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        requiredScopes: result.requiredScopes,
        message: result.message,
        actionUrl: result.actionUrl,
        steps: result.steps,
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    ok: true,
    eventId: result.data.eventId,
    url: result.data.url || null,
  });
}
