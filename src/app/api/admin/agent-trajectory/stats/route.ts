// AI Hunter · M5 P2: Agent Trajectory 统计 API (2026-08-31)
//
// GET /api/admin/agent-trajectory/stats
//   query: sinceHours? (默认 24, 上限 168 = 7 天), agentName? (过滤)
//   返: 总数 / 失败率 / 平均 durationMs / 最常见 error
//   鉴权: 同列表端点 (admin cookie + X-Cron-Secret)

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

export async function GET(req: NextRequest) {
  if (!authOk(req)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized", message: "需要 admin cookie 或 X-Cron-Secret" },
      { status: 401 }
    );
  }

  const traceId = getOrGenTraceId(req);
  const t0 = Date.now();

  const sinceHours = Math.min(parseInt(req.nextUrl.searchParams.get("sinceHours") || "24", 10) || 24, 168);
  const agentName = req.nextUrl.searchParams.get("agentName") || undefined;
  const since = new Date(Date.now() - sinceHours * 3600 * 1000);

  try {
    // 1. 总事件数
    const total = await prisma.sessionEvent.count({
      where: {
        createdAt: { gte: since },
        ...(agentName ? { agentName } : {}),
      },
    });

    // 2. 失败数 (status in [error, timeout] OR errorMsg 不空)
    const failures = await prisma.sessionEvent.count({
      where: {
        createdAt: { gte: since },
        ...(agentName ? { agentName } : {}),
        OR: [
          { status: "error" },
          { status: "timeout" },
          { errorMsg: { not: null } },
        ],
      },
    });

    // 3. trace 数 (DISTINCT traceId)
    const distinct = await prisma.sessionEvent.findMany({
      where: {
        createdAt: { gte: since },
        ...(agentName ? { agentName } : {}),
      },
      select: { traceId: true },
      distinct: ["traceId"],
    });
    const traceCount = distinct.length;

    // 4. 平均 agent_completed durationMs
    const durations = await prisma.sessionEvent.aggregate({
      where: {
        type: "agent_completed",
        createdAt: { gte: since },
        durationMs: { not: null },
        ...(agentName ? { agentName } : {}),
      },
      _avg: { durationMs: true },
      _count: { _all: true },
    });

    // 5. agent 分布 (top 10)
    const byAgent = await prisma.sessionEvent.groupBy({
      by: ["agentName"],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
      orderBy: { _count: { agentName: "desc" } },
      take: 10,
    });

    // 6. event type 分布
    const byType = await prisma.sessionEvent.groupBy({
      by: ["type"],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
    });

    return NextResponse.json({
      ok: true,
      window: { sinceHours, since: since.toISOString(), agentName: agentName || null },
      totals: {
        events: total,
        failures,
        failureRate: total > 0 ? Number((failures / total).toFixed(4)) : 0,
        traces: traceCount,
      },
      durations: {
        sampleSize: durations._count._all,
        avgMs: durations._avg.durationMs ? Math.round(durations._avg.durationMs) : null,
      },
      byAgent: byAgent.map((a) => ({ agentName: a.agentName, count: a._count._all })),
      byType: byType.map((t) => ({ type: t.type, count: t._count._all })),
      _meta: { totalDurationMs: Date.now() - t0, traceId },
    });
  } catch (e: any) {
    console.error("[admin/agent-trajectory/stats GET] error:", e);
    return apiError("internal_error", "trajectory_stats_failed", e?.message || "统计查询失败", 500, { totalDurationMs: Date.now() - t0 }, traceId);
  }
}
