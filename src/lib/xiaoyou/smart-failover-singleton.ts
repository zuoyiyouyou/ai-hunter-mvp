// AI Hunter · M2-4 Smart Failover 单例装配
// 把 SmartFailover 接到 llm-pool.clientPool + platform/quota-guard.quotaTracker
//
// 关键:
//   - liveKeyProvider 返 clientPool 的 alive entries (含 .client OpenAI 实例, 供 fn 调)
//   - liveUsageProvider 走 quotaTracker.getQuotaStatus 拿月度用量 + 错误率
//   - 单例导出 smartFailover, llm.ts / agent-tools / admin route 共享
//   - refreshLLMClients 后 provider 自动用新 pool (动态, 不缓存 keys)

import { clientPool, ensureInit, MODEL, probeDeadKeysAsync } from "@/lib/llm-pool";
import { quotaTracker } from "@/lib/platform/quota-guard";
import {
  SmartFailover,
  type ActiveKey,
  type UsageStats,
} from "./smart-failover";

// ============== live providers ==============

/**
 * 返 clientPool 里所有 alive=true 的 entry, 转成 ActiveKey
 * - id: 优先用 entry.keyId (DB key), 兜底 entry.name (.env placeholder)
 * - client: 直接挂 OpenAI client, fn 内 key.client.chat.completions.create
 *
 * 2026-12-08 兜底恢复 (生产事故形态):
 *   池里一把 alive 的 key 都没有时, 会直接抛 "no active keys available" ⇒ 全站 LLM 502,
 *   且**没有任何告警** —— 根因通常是 DB 的 isDead 标记与真实可用性相反
 *   (库里把可用的标 dead、把已挂的标 alive), 而池只读 isDead=false。
 *   这里在"池空"这一个兜底路径上触发实测: 把被标 dead 的 key 拉回来逐个试,
 *   能用的复活并复位 DB 标记。正常路径零开销 (只在池空时才走)。
 */
async function liveKeyProvider(): Promise<ActiveKey[]> {
  await ensureInit();

  let alive = clientPool.filter((e) => e.alive);
  if (alive.length === 0) {
    const r = await probeDeadKeysAsync();
    if (r.revived > 0) {
      alive = clientPool.filter((e) => e.alive);
    }
  }

  return alive.map((e) => ({
    id: e.keyId || e.name,
    name: e.name,
    keyHint: e.keyHint,
    modelName: e.modelName,
    providerName: e.providerName,
    baseURL: e.baseURL,
    priority: 0,
    // 2026-12-10: 传 tier, 让 pickKeyByHealth 能分层 (主力优先, 灾备兜底)
    tier: e.tier,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    client: e.client as any,
  }));
}

/**
 * 走 quotaTracker 拿每个 key 的实时用量
 * - 没记录返 defaultUsage (新 key 假定好, score=1.0)
 * - quota=unknown 时, computeKeyScore 给 quotaRemaining=0.5 (中性)
 */
async function liveUsageProvider(keys: ActiveKey[]): Promise<Map<string, UsageStats>> {
  const m = new Map<string, UsageStats>();
  await Promise.all(
    keys.map(async (k) => {
      try {
        const snap = await quotaTracker.getQuotaStatus(k.id);
        m.set(k.id, {
          monthlyUsed: snap?.monthlyUsedTokens || 0,
          quota: snap?.quotaMonthlyTokens || null,
          errorRate: snap?.errorRate || 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: snap?.lastUsedAt ? new Date(snap.lastUsedAt).getTime() : 0,
          lastErrorAt: snap?.lastErrorAt ? new Date(snap.lastErrorAt).getTime() : null,
        });
      } catch {
        // quota 查失败 → 给默认 (不阻塞 selectKey)
        m.set(k.id, {
          monthlyUsed: 0,
          quota: null,
          errorRate: 0,
          successCount: 0,
          failureCount: 0,
          lastUsedAt: 0,
          lastErrorAt: null,
        });
      }
    })
  );
  return m;
}

// ============== 单例 ==============

/**
 * 进程级 SmartFailover 单例
 *   - llm.ts: smartFailover.executeWithFailover(fn)
 *   - xiaoyou_llm_status tool: smartFailover.getStatus()
 *   - xiaoyou_llm_test tool: smartFailover.executeWithFailover(fn) 主动测
 *   - /api/admin/llm-failover: GET/POST 同上
 *
 * 设计:
 *   - 跟 clientPool 共用, refreshLLMClients 后下次 selectKey 自动用新 keys
 *   - historyCap=50 (跟 AGENTS.md 提到的 "failoverHistory 内存 buffer" 一致)
 *   - maxKeySwitches=5 (跨 key 上限, 跟策略对齐)
 *   - maxRetries=3 (单 key 重试上限, 跟策略对齐)
 *   - circuitBreaker.errorThreshold=3, cooldownMs=30min (跟 M2-4 拍板对齐)
 */
export const smartFailover = new SmartFailover({
  keyProvider: liveKeyProvider,
  usageProvider: liveUsageProvider,
  historyCap: 50,
});

// 默认 model 标识 (M2-4 用 MODEL 常量, 跟 llm-pool 同步)
export const DEFAULT_FAILOVER_MODEL = MODEL;
