// AI Hunter · 工具 #9 API
// GET    /api/calendar/event/[id]  查单个事件
// PATCH  /api/calendar/event/[id]  更新事件
// DELETE /api/calendar/event/[id]  删除事件
// 权限: admin only
//
// Response (成功): { ok: true, event }
// Response (缺 scope): 503 { ok: false, error: "calendar_scope_missing", requiredScopes, actionUrl, steps }
// Response (参数错): 400 { ok: false, error: "validation_error", message }

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import {
  getCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
} from "@/lib/feishu-calendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

function badRequest(message: string) {
  return NextResponse.json(
    { ok: false, error: "validation_error", message },
    { status: 400 }
  );
}

function scopeMissingResponse(r: {
  error: string;
  requiredScopes: readonly string[];
  message: string;
  actionUrl: string;
  steps: string[];
}) {
  return NextResponse.json(
    {
      ok: false,
      error: r.error,
      requiredScopes: r.requiredScopes,
      message: r.message,
      actionUrl: r.actionUrl,
      steps: r.steps,
    },
    { status: 503 }
  );
}

// ============== GET ==============
export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const eventId = String(params.id || "").trim();
  if (!eventId) return badRequest("eventId 必填 (URL path param)");

  const url = new URL(req.url);
  const calendarId = url.searchParams.get("calendarId") || undefined;

  const result = await getCalendarEvent(eventId, { calendarId });
  if (!result.ok) return scopeMissingResponse(result);

  return NextResponse.json({
    ok: true,
    event: result.data,
  });
}

// ============== PATCH ==============
export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const eventId = String(params.id || "").trim();
  if (!eventId) return badRequest("eventId 必填 (URL path param)");

  let body: any;
  try {
    body = await req.json();
  } catch {
    return badRequest("请求体格式错误 (需要 application/json)");
  }
  if (!body || typeof body !== "object") return badRequest("请求体必须为 JSON 对象");

  // 校验时间字段(若有)
  if (body.startTime !== undefined && body.startTime !== null && body.startTime !== "" && Number.isNaN(Date.parse(body.startTime))) {
    return badRequest("startTime 无法解析 (ISO 8601)");
  }
  if (body.endTime !== undefined && body.endTime !== null && body.endTime !== "" && Number.isNaN(Date.parse(body.endTime))) {
    return badRequest("endTime 无法解析 (ISO 8601)");
  }

  const result = await updateCalendarEvent(eventId, {
    summary: body.summary ? String(body.summary) : undefined,
    description: body.description ? String(body.description) : undefined,
    startTime: body.startTime ? String(body.startTime) : undefined,
    endTime: body.endTime ? String(body.endTime) : undefined,
    location: body.location ? String(body.location) : undefined,
    attendees: Array.isArray(body.attendees)
      ? body.attendees.filter((s: any) => typeof s === "string")
      : undefined,
    calendarId: body.calendarId ? String(body.calendarId) : undefined,
  });
  if (!result.ok) return scopeMissingResponse(result);

  return NextResponse.json({
    ok: true,
    eventId: result.data.eventId,
  });
}

// ============== DELETE ==============
export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const eventId = String(params.id || "").trim();
  if (!eventId) return badRequest("eventId 必填 (URL path param)");

  const url = new URL(req.url);
  const calendarId = url.searchParams.get("calendarId") || undefined;
  const needNotificationRaw = url.searchParams.get("needNotification");
  const needNotification =
    needNotificationRaw === undefined ? undefined : needNotificationRaw === "true";

  const result = await deleteCalendarEvent(eventId, {
    calendarId,
    needNotification,
  });
  if (!result.ok) return scopeMissingResponse(result);

  return NextResponse.json({
    ok: true,
    eventId: result.data.eventId,
    deleted: result.data.deleted,
  });
}
