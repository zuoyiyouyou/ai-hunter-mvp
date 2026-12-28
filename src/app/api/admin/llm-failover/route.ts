// AI Hunter · Admin Smart Failover API (M2-4 v0.8.42+)
// GET /api/admin/llm-failover
//   resp: { ok, status: SmartFailoverStatus, snapshotAt }
//   - status.totalKeys / status.keys[] / status.history[]
//   - status.strategy (retry / circuitBreaker 配)
// POST /api/admin/llm-failover
//   body: { action: "force_switch" | "reset_breaker", keyId?: string }
//   - force_switch: 强制后续选 key 走指定 keyId (写 history 标识, 不真改 fn 行为)
//   - reset_breaker: 清熔断记录, 可选 keyId 限定单个 / 不传全清
//
// 用途:
//   1. admin 监控生产端 LLM 智能 failover 状态 (健康分 / 熔断 / 历史)
//   2. 运维强制切 key (force_switch) / 清熔断 (reset_breaker)
//   3. 跟 /api/admin/llm-pool 互补:
//      - llm-pool 关注 clientPool (entry level)
//      - llm-failover 关注 SmartFailover (smart layer)
//
// 复用:
//   - src/lib/xiaoyou/smart-failover-singleton.ts: smartFailover 单例
//   - src/lib/admin-auth.ts: requireAdmin

import { NextRequest } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
// 直接 import 单例 (避免动态 import 错位)
import { smartFailover } from "@/lib/xiaoyou/smart-failover-singleton";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/llm-failover
 * 返 SmartFailover 完整状态
 */
export async function GET(req: NextRequest) {
  let admin;
  try {
    admin = requireAdmin(req);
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

  let status;
  try {
    status = await smartFailover.getStatus();
  } catch (e: any) {
    return new Response(
      JSON.stringify({
        error: "smart_failover_status_failed",
        message: e?.message || "unknown",
      }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  // 概览指标: 供 admin 一眼看出健康度
  const keysInCooldown = status.keys.filter((k) => k.inCooldown).length;
  const healthyKeys = status.keys.filter((k) => !k.inCooldown).length;
  const recentFailures = status.history.filter(
    (e) => (e.type === "switch" || e.type === "circuit_open") &&
      e.ts > Date.now() - 5 * 60 * 1000
  ).length;

  return new Response(
    JSON.stringify({
      ok: true,
      totalKeys: status.totalKeys,
      healthyKeys,
      keysInCooldown,
      recentFailures5min: recentFailures,
      // 完整状态
      status,
      meta: {
        requestedBy: admin.id,
        requestedAt: new Date().toISOString(),
        snapshotAt: new Date().toISOString(),
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

/**
 * POST /api/admin/llm-failover
 * body: { action: "force_switch" | "reset_breaker", keyId?: string }
 */
export async function POST(req: NextRequest) {
  let admin;
  try {
    admin = requireAdmin(req);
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

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    // 空 body
  }
  const action = body?.action;
  const keyId = body?.keyId;

  if (action === "force_switch") {
    if (!keyId) {
      return new Response(
        JSON.stringify({
          error: "missing_key_id",
          message: "force_switch 必须传 keyId (admin 手动指定 key)",
        }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    // 写 history "select force=true" 标识 (admin 决策记录)
    smartFailover.forceSelectKey(keyId, body?.keyName);
    return new Response(
      JSON.stringify({
        ok: true,
        action,
        keyId,
        message: "已记录 force_switch, 实际生效需要让下一次 LLM 调用走该 key (下次 selectKey 仍按健康分选, 若要硬切, 配合 reset_breaker 把其它 key 熔断)",
        meta: {
          forcedBy: admin.id,
          forcedAt: new Date().toISOString(),
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  if (action === "reset_breaker") {
    const r = smartFailover.resetBreaker(keyId);
    return new Response(
      JSON.stringify({
        ok: true,
        action,
        resetCount: r.resetCount,
        keys: r.keys,
        meta: {
          resetBy: admin.id,
          resetAt: new Date().toISOString(),
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }

  return new Response(
    JSON.stringify({
      error: "invalid_action",
      message: `未知 action: ${action}. 可选: force_switch | reset_breaker`,
    }),
    { status: 400, headers: { "Content-Type": "application/json" } }
  );
}
