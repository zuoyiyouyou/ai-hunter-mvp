// AI Hunter · Admin API: 配额状态 (M2-8)
// 文件: src/app/api/admin/quota/route.ts
//
// GET /api/admin/quota
//   返所有 LLMKey 的配额状态
//
// 复用:
//   - src/lib/platform/quota-guard.ts: QuotaTracker
//   - src/lib/admin-auth.ts: requireAdmin

import { NextRequest } from "next/server";
import { quotaTracker } from "@/lib/platform/quota-guard";
import { requireAdmin, AuthError, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/quota
 * Query params:
 *   keyId (可选) - 只查某 key
 *   force (可选, "1") - 强制重新计算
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

  const url = new URL(req.url);
  const keyId = url.searchParams.get("keyId");

  try {
    if (keyId) {
      const snap = await quotaTracker.getQuotaStatus(keyId);
      if (!snap) {
        return new Response(
          JSON.stringify({ ok: false, error: "key_not_found", keyId }),
          { status: 404, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({ ok: true, snapshot: snap }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    const snapshots = await quotaTracker.getAllQuotaStatuses();
    return new Response(
      JSON.stringify({
        ok: true,
        count: snapshots.length,
        snapshots,
        meta: {
          thresholds: {
            warning: Number(process.env.LLM_ALERT_THRESHOLD_80 || 80),
            critical: Number(process.env.LLM_ALERT_THRESHOLD_95 || 95),
          },
          checkedAt: new Date().toISOString(),
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("[api/admin/quota]", e);
    return new Response(
      JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

/**
 * POST /api/admin/quota
 * Body: { action: "check" }
 *   触发 checkAndAlert 扫描, 返 { scanned, alerts, deduped }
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

  let body: { action?: string } = {};
  try {
    const text = await req.text();
    if (text) body = JSON.parse(text);
  } catch {
    body = {};
  }

  const action = body.action || "check";
  if (action !== "check") {
    return new Response(
      JSON.stringify({ ok: false, error: `unknown action: ${action}` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  try {
    const result = await quotaTracker.checkAndAlert();
    return new Response(
      JSON.stringify({ ok: true, result }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e) {
    console.error("[api/admin/quota POST]", e);
    return new Response(
      JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
