// AI Hunter · Admin LLM 客户端池监控 (v0.8.22+ M1.6)
// GET /api/admin/llm-pool
//   resp: { ok, pool: [{name, source, alive, keyHint, modelName, providerName, keyId}], usage, source }
// 用途:
//   1. admin 监控生产端 LLM 客户端池状态 (几把 key, 哪个死了, DB 还是 .env)
//   2. v0.8.22 M1.6 D-2 决策: 取代 test-only /api/dev/failover-control, 真实 production 监控
//   3. admin 改完 DB LLMKey (加新 key / 标 dead) 后可调 POST /api/admin/llm-pool/refresh 重新加载
//
// 设计 (维护者 2026-07-31 M1.6 拍板):
//   1. admin only (requireAdmin)
//   2. GET: 只读, 返 pool 状态 + usage 快照
//   3. 不暴露 key 明文 (跟 llm-key-manager 铁律一致)
//   4. POST (refresh): 触发 refreshLLMClients(), admin 改 key 后手动刷新用
//      - 注意: 不会复活已 dead 的 DB key (标 alive=true 但 prisma.lLMKey.isDead 仍 true)
//      - 真复活需 admin 在 llm-settings 页面把 key 的 isDead 取消
//
// 复用:
//   - src/lib/llm-pool.ts: clientPool / refreshLLMClients / getUsageSnapshot
//   - src/lib/admin-auth.ts: requireAdmin / authErrorResponse

import { NextRequest } from "next/server";
import {
  clientPool,
  refreshLLMClients,
  getUsageSnapshot,
} from "@/lib/llm-pool";
import { requireAdmin, AuthError, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/llm-pool
 * 返当前 clientPool 状态 + usage 快照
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

  return new Response(
    JSON.stringify({
      ok: true,
      poolSize: clientPool.length,
      // v0.8.22 M1.6 D-2 决策点: pool 顺序 = failover 优先级
      // 第一个 alive=true 的会被 llmAgentStream 优先用, fail 后切下一个
      pool: clientPool.map((e, idx) => ({
        index: idx,
        name: e.name,
        source: e.source,
        alive: e.alive,
        keyHint: e.keyHint,
        keyId: e.keyId,
        modelName: e.modelName,
        providerName: e.providerName,
        baseURL: e.baseURL,
      })),
      // 监控: DB keys 数 + env keys 数 + 整体 init source
      stats: {
        dbKeys: clientPool.filter((e) => e.source === "db").length,
        envKeys: clientPool.filter((e) => e.source === "env").length,
        aliveKeys: clientPool.filter((e) => e.alive).length,
        deadKeys: clientPool.filter((e) => !e.alive).length,
      },
      usage: getUsageSnapshot(),
      meta: {
        requestedBy: admin.id,
        requestedAt: new Date().toISOString(),
      },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

/**
 * POST /api/admin/llm-pool
 * body: { action: "refresh" }
 * 触发 refreshLLMClients(), admin 改完 DB LLMKey 后手动刷新
 * - 不会复活 prisma.lLMKey.isDead=true 的 key (DB 记录仍是 dead)
 * - 实战用法: admin 在 llm-settings 页面把 key 复活 (isDead=false) 后, 调这个 endpoint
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
    body = await req.json().catch(() => ({}));
  } catch {
    // 空 body 也允许 (默认 action=refresh)
  }
  const action = body?.action || "refresh";

  if (action === "refresh") {
    const r = await refreshLLMClients();
    return new Response(
      JSON.stringify({
        ok: true,
        action,
        poolSize: r.count,
        source: r.source,
        keys: r.keys,
        meta: {
          refreshedBy: admin.id,
          refreshedAt: new Date().toISOString(),
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }

  return new Response(
    JSON.stringify({
      error: "invalid_action",
      message: `未知 action: ${action}. 可选: refresh`,
    }),
    { status: 400, headers: { "Content-Type": "application/json" } },
  );
}
