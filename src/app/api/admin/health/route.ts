// AI Hunter · Admin API: 系统健康 (M2-8)
// 文件: src/app/api/admin/health/route.ts
//
// GET /api/admin/health
//   返 5 组件健康状态 + overall
//   - 任何组件 fail → HTTP 503
//   - 全部 ok → HTTP 200
//
// POST /api/admin/health
//   body: { action: "check" }
//   触发实时检查 + 告警推送 (跟定时器跑的一样, 但手动触发)

import { NextRequest } from "next/server";
import { systemHealth } from "@/lib/platform/monitor";
import { requireAdmin, AuthError, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/health
 */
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

  try {
    const report = await systemHealth.getHealthReport();
    const status = report.overall === "ok" ? 200 : 503;
    return new Response(JSON.stringify({ ok: report.overall === "ok", report }), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("[api/admin/health]", e);
    return new Response(
      JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

/**
 * POST /api/admin/health
 * body: { action: "check" | "start" | "stop", intervalMs?: number }
 */
export async function POST(req: NextRequest) {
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

  let body: { action?: string; intervalMs?: number } = {};
  try {
    const text = await req.text();
    if (text) body = JSON.parse(text);
  } catch {
    body = {};
  }

  const action = body.action || "check";

  try {
    if (action === "check") {
      const report = await systemHealth.checkHealth();
      return new Response(
        JSON.stringify({ ok: report.overall === "ok", report }),
        {
          status: report.overall === "ok" ? 200 : 503,
          headers: { "Content-Type": "application/json" },
        }
      );
    }
    if (action === "start") {
      const intervalMs = Number(body.intervalMs || process.env.PLATFORM_MONITOR_INTERVAL_MS || 5 * 60 * 1000);
      const handle = systemHealth.startMonitoring(intervalMs);
      return new Response(
        JSON.stringify({ ok: true, message: `monitoring started, interval=${intervalMs}ms` }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (action === "stop") {
      systemHealth.stopMonitoring();
      return new Response(
        JSON.stringify({ ok: true, message: "monitoring stopped" }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ ok: false, error: `unknown action: ${action}` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("[api/admin/health POST]", e);
    return new Response(
      JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
