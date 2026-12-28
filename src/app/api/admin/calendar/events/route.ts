// AI Hunter · admin/calendar 事件 list API
// GET /api/admin/calendar/events?start=ISO&end=ISO&query=xxx
// 权限: admin only
//
// 功能: 时间窗查事件 (调 lark-cli calendar +search-event)
//   - 入参: start / end (ISO 8601, 必填), query (可选), pageSize (默认 50)
//   - 出参: { ok, events: [{ eventId, summary, start, end, ... }], total, _scopeStatus }
//   - 缺 scope: 返 ScopeMissingResult (前端展示操作指引)
//
// v0.8.17 新增 (修复 TODO: src/app/admin/calendar/page.tsx:157 stub)
//   之前前端 GET /api/calendar/event (POST 端点) 拿 405, 降级展示空列表
//   新端点专做 list, 支持 query 过滤 + 分页
//
// 关联:
//   - 复用 feishu-calendar.ts listCalendarEvents (含 scope 门禁 + 错误降级)
//   - 前端 admin/calendar/page.tsx L155 loadEvents 改调此端点

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { listCalendarEvents } from "@/lib/feishu-calendar";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const MAX_DATE_RANGE_DAYS = 90; // 飞书日历 API 单次查最多 90 天

export async function GET(req: NextRequest) {
  // 1) 鉴权
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2) 解析 query params
  const { searchParams } = new URL(req.url);
  const start = searchParams.get("start");
  const end = searchParams.get("end");
  const query = searchParams.get("query") || undefined;
  const pageSizeRaw = searchParams.get("pageSize");
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Number(pageSizeRaw) || DEFAULT_PAGE_SIZE)
  );

  if (!start || !end) {
    return NextResponse.json(
      {
        ok: false,
        error: "missing_params",
        message: "start / end 必填 (ISO 8601, 例 ?start=2026-07-29T00:00:00+08:00&end=2026-08-15T00:00:00+08:00)",
      },
      { status: 400 }
    );
  }

  // 3) 校验日期范围
  const startDate = new Date(start);
  const endDate = new Date(end);
  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime())) {
    return NextResponse.json(
      { ok: false, error: "invalid_date", message: "start / end 必须是合法 ISO 8601 日期" },
      { status: 400 }
    );
  }
  if (startDate >= endDate) {
    return NextResponse.json(
      { ok: false, error: "invalid_range", message: "start 必须早于 end" },
      { status: 400 }
    );
  }
  const rangeDays = (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24);
  if (rangeDays > MAX_DATE_RANGE_DAYS) {
    return NextResponse.json(
      {
        ok: false,
        error: "range_too_large",
        message: `时间窗最多 ${MAX_DATE_RANGE_DAYS} 天, 当前 ${Math.round(rangeDays)} 天, 请分段查`,
      },
      { status: 400 }
    );
  }

  // 4) 调 listCalendarEvents
  try {
    const result = await listCalendarEvents({
      start: startDate.toISOString(),
      end: endDate.toISOString(),
      query,
      pageSize,
    });

    if (!result.ok) {
      // 缺 scope / 失败, 返 503 + 操作指引
      return NextResponse.json(
        {
          ok: false,
          error: result.error,
          message: result.message,
          requiredScopes: result.requiredScopes,
          actionUrl: result.actionUrl,
          steps: result.steps,
        },
        { status: 503 }
      );
    }

    return NextResponse.json({
      ok: true,
      events: result.data.events,
      total: result.data.total,
      range: { start: startDate.toISOString(), end: endDate.toISOString(), days: Math.round(rangeDays) },
    });
  } catch (e: any) {
    console.error("[admin/calendar/events] 查询失败:", e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message || "查询失败" },
      { status: 500 }
    );
  }
}
