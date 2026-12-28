// AI Hunter · M5 P2: Agent Trajectory 单链查询 (2026-08-31)
//
// GET /api/admin/agent-trajectory/[traceId]
//   返: 该 traceId 的全事件时间升序 + 解析后的 payload
//   鉴权: admin cookie OR X-Cron-Secret (同列表端点)
//
// 复用: prisma + SessionEvent 表, authOk 内联 (列表端点同款)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { apiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import { requireAdmin } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function authOk(req: NextRequest): boolean {
  const expected = process.env.CRON_SECRET || "";
  const got = req.headers.get("x-cron-secret") || req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (got && got === expected) return true;
  try { const u = requireAdmin(req); return u.role === "admin"; } catch { return false; }
}

export async function GET(req: NextRequest, props: { params: Promise<{ traceId: string }> }) {
  const params = await props.params;
  if (!authOk(req)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized", message: "需要 admin cookie 或 X-Cron-Secret" },
      { status: 401 }
    );
  }

  const traceId = getOrGenTraceId(req);
  const t0 = Date.now();
  const tid = params.traceId;

  // 入参校验: 1-128 字符, 防止空/超长
  if (!tid || tid.length < 1 || tid.length > 128) {
    return apiError("validation_error", "invalid_traceId", "traceId 必填, 长度 1-128", 400, { totalDurationMs: Date.now() - t0 }, traceId);
  }

  try {
    const rows = await prisma.sessionEvent.findMany({
      where: { traceId: tid },
      orderBy: { createdAt: "asc" },
    });

    if (rows.length === 0) {
      return apiError("not_found_error", "trace_not_found", `traceId ${tid} 无任何事件记录`, 404, { totalDurationMs: Date.now() - t0 }, traceId);
    }

    // 解析 payload 字符串 → 对象 (truncated 标记保留)
    const events = rows.map((r) => {
      let parsed: any;
      try { parsed = JSON.parse(r.payload); } catch { parsed = { raw: r.payload }; }
      return {
        id: r.id,
        type: r.type,
        agentName: r.agentName,
        jobId: r.jobId,
        payload: parsed,
        payloadTruncated: r.payloadTruncated,
        durationMs: r.durationMs,
        status: r.status,
        errorMsg: r.errorMsg,
        createdAt: r.createdAt,
        ts: r.createdAt.getTime(),
      };
    });

    // 概览: 首末时间 + 总耗时 + event 统计
    const first = events[0];
    const last = events[events.length - 1];
    const totalDurationMs = last.ts - first.ts;
    const statusCounts: Record<string, number> = {};
    for (const e of events) {
      const k = e.status || "n/a";
      statusCounts[k] = (statusCounts[k] || 0) + 1;
    }

    return NextResponse.json({
      ok: true,
      traceId: tid,
      summary: {
        agentName: first.agentName,
        eventCount: events.length,
        firstAt: first.createdAt,
        lastAt: last.createdAt,
        totalDurationMs,
        statusCounts,
        hasError: events.some((e) => e.status === "error" || e.status === "timeout" || e.errorMsg),
        truncated: events.some((e) => e.payloadTruncated),
      },
      events,
      _meta: { totalDurationMs: Date.now() - t0, traceId },
    });
  } catch (e: any) {
    console.error(`[admin/agent-trajectory/${tid} GET] error:`, e);
    return apiError("internal_error", "trajectory_query_failed", e?.message || "查询失败", 500, { totalDurationMs: Date.now() - t0 }, traceId);
  }
}
