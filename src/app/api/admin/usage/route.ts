// AI Hunter · Admin API: 用量报告 (M2-8)
// 文件: src/app/api/admin/usage/route.ts
//
// GET /api/admin/usage
//   返 LLMUsageLog 聚合报告
//   Query params:
//     keyId: 按 key 过滤
//     model: 按 model 过滤
//     days: 最近 N 天 (默认 7)
//     format: "summary" (默认) / "raw" (最近 100 条)

import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin, AuthError, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) {
      return new Response(JSON.stringify(r.body), {
        status: r.status,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw e;
  }

  const url = new URL(req.url);
  const keyId = url.searchParams.get("keyId") || undefined;
  const model = url.searchParams.get("model") || undefined;
  const days = Math.max(1, Math.min(90, Number(url.searchParams.get("days") || 7)));
  const format = url.searchParams.get("format") || "summary";

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

  try {
    if (format === "raw") {
      const logs = await prisma.lLMUsageLog.findMany({
        where: {
          ...(keyId ? { keyId } : {}),
          ...(model ? { model } : {}),
          createdAt: { gte: since },
        },
        orderBy: { createdAt: "desc" },
        take: 100,
        select: {
          id: true,
          keyId: true,
          model: true,
          promptTokens: true,
          completionTokens: true,
          totalTokens: true,
          success: true,
          errorCode: true,
          latencyMs: true,
          createdAt: true,
        },
      });
      return new Response(
        JSON.stringify({ ok: true, format: "raw", count: logs.length, logs }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }

    // summary 模式: 按 model 聚合
    const grouped = await prisma.lLMUsageLog.groupBy({
      by: ["model", "success"],
      where: {
        ...(keyId ? { keyId } : {}),
        ...(model ? { model } : {}),
        createdAt: { gte: since },
      },
      _sum: {
        promptTokens: true,
        completionTokens: true,
        totalTokens: true,
        latencyMs: true,
      },
      _count: { _all: true },
      _avg: { latencyMs: true },
    });

    // 按 model 二次聚合 (success / fail 合并)
    const byModel: Record<string, {
      model: string;
      totalCalls: number;
      successCalls: number;
      failCalls: number;
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      avgLatencyMs: number | null;
      errorRate: number;
    }> = {};
    for (const g of grouped) {
      if (!byModel[g.model]) {
        byModel[g.model] = {
          model: g.model,
          totalCalls: 0,
          successCalls: 0,
          failCalls: 0,
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          avgLatencyMs: null,
          errorRate: 0,
        };
      }
      const m = byModel[g.model];
      m.totalCalls += g._count._all;
      if (g.success) m.successCalls += g._count._all;
      else m.failCalls += g._count._all;
      m.promptTokens += g._sum.promptTokens || 0;
      m.completionTokens += g._sum.completionTokens || 0;
      m.totalTokens += g._sum.totalTokens || 0;
      m.avgLatencyMs = g._avg.latencyMs ? Math.round(g._avg.latencyMs) : null;
    }
    for (const m of Object.values(byModel)) {
      m.errorRate = m.totalCalls > 0 ? m.failCalls / m.totalCalls : 0;
    }

    const summary = Object.values(byModel).sort((a, b) => b.totalTokens - a.totalTokens);

    return new Response(
      JSON.stringify({
        ok: true,
        format: "summary",
        days,
        since: since.toISOString(),
        models: summary,
        meta: {
          totalCalls: summary.reduce((s, m) => s + m.totalCalls, 0),
          totalTokens: summary.reduce((s, m) => s + m.totalTokens, 0),
          totalErrors: summary.reduce((s, m) => s + m.failCalls, 0),
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("[api/admin/usage]", e);
    return new Response(
      JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
