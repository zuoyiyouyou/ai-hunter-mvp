// AI Hunter · M5 P2: Agent Trajectory 列表/统计 API (2026-08-31 拍板 3 端点一次性)
//
// GET /api/admin/agent-trajectory
//   query: agentName? (过滤), limit? (默认 20, 上限 200), before? (traceId 游标分页)
//   返: trace 列表 (按 traceId 聚合, 每条 trace = traceId + agentName + eventCount + firstAt + lastAt + lastStatus)
//
// 复用: prisma + SessionEvent 表 (P1 建的独立表), requireAdmin 鉴权
// 鉴权: admin only (同 audit-logs, 普通顾问通过前端自查)

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { apiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 鉴权: X-Cron-Secret 优先短路 (ai-hunter 排错), 否则 admin cookie */
function authOk(req: NextRequest): boolean {
  // 1. X-Cron-Secret 优先 (短路, 避免 requireAdmin 异常覆盖)
  const expected = process.env.CRON_SECRET || "";
  const got = req.headers.get("x-cron-secret") || req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (got && got === expected) return true;
  // 2. admin cookie
  try {
    const u = requireAdmin(req);
    return u.role === "admin";
  } catch {
    return false;
  }
}

/** 内部 handler — admin cookie + X-Cron-Secret 都接 */
async function listTrajectories(req: NextRequest) {
  if (!authOk(req)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized", message: "需要 admin cookie 或 X-Cron-Secret" },
      { status: 401 }
    );
  }

  const traceId = getOrGenTraceId(req);
  const t0 = Date.now();

  const agentName = req.nextUrl.searchParams.get("agentName") || undefined;
  const limit = Math.min(parseInt(req.nextUrl.searchParams.get("limit") || "20", 10) || 20, 200);
  const before = req.nextUrl.searchParams.get("before") || undefined;  // traceId 游标

  try {
    // 一次查询聚合: traceId 维度, 拿 firstAt/lastAt/eventCount/lastStatus/agentName
    //   用 groupBy 不支持任意字段, 改用 groupBy 取 traceId + agentName
    //   lastStatus 取该 trace 最后一个非 null 状态, 简化取 MAX(id) 的 status (事件按 createdAt 升序时 id 也升序)
    const grouped = await prisma.sessionEvent.groupBy({
      by: ["traceId", "agentName"],
      where: {
        ...(agentName ? { agentName } : {}),
        ...(before ? { traceId: { lt: before } } : {}),
      },
      _count: { _all: true },
      _min: { createdAt: true },
      _max: { createdAt: true },
      orderBy: { traceId: "desc" },
      take: limit + 1,  // 多取 1 条判断 hasMore
    });

    const hasMore = grouped.length > limit;
    const items = (hasMore ? grouped.slice(0, limit) : grouped).map((g) => ({
      traceId: g.traceId,
      agentName: g.agentName,
      eventCount: g._count._all,
      firstAt: g._min.createdAt,
      lastAt: g._max.createdAt,
      durationMs: g._max.createdAt && g._min.createdAt
        ? new Date(g._max.createdAt).getTime() - new Date(g._min.createdAt).getTime()
        : null,
    }));

    return NextResponse.json({
      ok: true,
      total: items.length,
      hasMore,
      nextBefore: hasMore ? items[items.length - 1].traceId : null,
      items,
      _meta: { totalDurationMs: Date.now() - t0, traceId },
    });
  } catch (e: any) {
    console.error("[admin/agent-trajectory GET] error:", e);
    return apiError("internal_error", "trajectory_query_failed", e?.message || "查询失败", 500, { totalDurationMs: Date.now() - t0 }, traceId);
  }
}

export const GET = listTrajectories;
