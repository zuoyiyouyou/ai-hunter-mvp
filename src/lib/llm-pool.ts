/**
 * AI Hunter · LLM Client Pool (v0.8.19 M1.3 重构)
 * 文档: https://api.minimax.chat/v1
 *
 * 共享 client 池 (v0.8.15 起: DB LLMKey 优先 + .env fallback)
 *   - v0.8.19 M1.3: 从 llm.ts 抽出来共享给 stream-fn.ts (M1.2 pi-agent-core wrapper)
 *   - admin 改 key 后调 refreshLLMClients() 手动刷新
 *   - 单一 clientPool 源, llmChat / llmStream / llmAgentStream 三个调用方共享
 *
 * 关键铁律:
 *   - PoolEntry 暴露 client (OpenAI) 字段, 供调用方直接发请求
 *   - recordUsageDb + markKeyDead 永远 fire-and-forget, 不阻塞主流程
 *   - isFailoverError 401/403/429 + quota/balance 类字眼 = 硬错误
 *   - 月度配额告警走 llm-key-manager.trackUsage (80%/95% 推飞书)
 */

import { MINIMAX_MODEL } from "@/lib/llm-model";
import OpenAI from "openai";
import { getActiveLLMKeysByName, getAllLLMKeysAcrossModels,
  getAllActiveLLMKeysAcrossModels, trackUsage as dbTrackUsage } from "@/lib/llm-key-manager";

// ============== 配置 ==============
export const BASE_URL = process.env.MINIMAX_BASE_URL || "https://api.minimax.chat/v1";
export const MODEL = MINIMAX_MODEL;

// 2 key failover (DB 0 key 时 fallback)
const KEY_PRIMARY = process.env.MINIMAX_API_KEY_PRIMARY || "";
const KEY_SECONDARY = process.env.MINIMAX_API_KEY_SECONDARY || "";

// ============== 客户端池 (DB 优先 + .env fallback) ==============
export interface PoolEntry {
  name: string;          // "db:sk-cp-...iiJA" 或 "env:primary"
  key: string;           // 实际 API key
  keyHint?: string;      // DB key 的 hint (e.g. "sk-cp-...iiJA")
  keyId?: string;        // DB key 的 id (用于 trackUsage 写 LLMUsage 表)
  modelName?: string;    // 实际 model name (DB 查出来的)
  providerName?: string; // 实际 provider name
  baseURL: string;       // 实际 baseURL (DB 优先, fallback .env)
  client: OpenAI;
  alive: boolean;
  /**
   * 被标 dead 的时刻 (2026-11-26 新增)。
   * 用途: 冷却期满后自动复活 —— 见 reviveExpiredKeys()。
   */
  deadAt?: number;
  /**
   * 被标 dead 的原因 (2026-12-08 新增)。
   * 用途: 区分「限流窗口型」与「额度耗尽型」—— 后者冷却后不会自己恢复, 不该自动复活。
   */
  deadReason?: string;
  source: "db" | "env";  // 来源标识
  /**
   * 2026-12-10 新增: 供给源分层 (0=主力, 1=灾备)。
   * 由 provider 派生 (src/lib/llm-tier.ts) —— 未登记的 provider 默认灾备。
   */
  tier?: number;
}

/**
 * 共享 client pool. 直接 export 数组, 让 stream-fn.ts / llm.ts 都能遍历.
 * 注意: 不要在外面 push/splice, 用 refreshLLMClients() 改
 */
export const clientPool: PoolEntry[] = [];
let initTried = false;
let initSource: "db" | "env" | "empty" = "empty";

/**
 * 构建 client 池条目 (DB 优先 + .env fallback) —— **不直接改 clientPool**。
 *
 * 2026-12-10 (灾备加固): 原来这里直接往 clientPool 里 push, 而 refreshLLMClients()
 *   是「先 length=0 清空 → await 重建 → push」—— 中间那个 await 窗口里, 外部
 *   (llm.ts 的 clientPool.find / stream-fn 的 clientPool.filter) 会看到**空池**,
 *   恰好在刷新瞬间到达的请求会 pickKey 返 null 直接失败。
 *   改成: 构建到局部数组 → **同步原子替换** (length=0 与 push 之间没有 await,
 *   JS 单线程下别的任务看不到中间态) ⇒ 刷新期间老池照常可用。
 */
async function buildClientsAsync(): Promise<PoolEntry[]> {
  const entries: PoolEntry[] = [];
  // 1. 先试 DB (D1 #10 LLMKey 表)
  // v0.8.22 M1.6 D-2 改: 用 getActiveLLMKeysByName 返 array, push 所有 active keys
  //   老 getActiveLLMKeyByName 只返 1 个 (priority 最小的), 实战需要 ≥2 key 才能 failover
  try {
    // 2026-12-10: 改成跨模型取全池 (原来只取 MODEL 这一个模型的 key ⇒ 接不进第二个供给源)
    const activeKeys = await getAllActiveLLMKeysAcrossModels();
    if (activeKeys.length > 0) {
      for (const activeKey of activeKeys) {
        entries.push({
          name: `db:${activeKey.keyHint || activeKey.id}`,
          key: activeKey.plaintext,
          keyHint: activeKey.keyHint,
          keyId: activeKey.id,
          modelName: activeKey.modelName,
          providerName: activeKey.providerName,
          tier: activeKey.tier,
          baseURL: activeKey.baseURL || BASE_URL,
          client: new OpenAI({
            apiKey: activeKey.plaintext,
            baseURL: activeKey.baseURL || BASE_URL,
            // 2026-11-25: SDK 层 timeout (双保险, llm.ts 另有 Promise.race 兜底)
            timeout: 90_000,
            maxRetries: 0, // 重试交给 SmartFailover 统一管, 避免两层重试叠加
          }),
          alive: true,
          source: "db",
        });
      }
      initSource = "db";
      const byProvider = new Map<string, number>();
      for (const k of activeKeys) byProvider.set(k.providerName, (byProvider.get(k.providerName) || 0) + 1);
      console.log(
        `[llm-pool] ✓ Init from DB: ${activeKeys.length} key(s) ` +
          `(${[...byProvider.entries()].map(([p, n]) => `${p}×${n}`).join(", ")}) ` +
          `tier=${activeKeys.map((k) => `${k.providerName}:${k.tier ?? 1}`).join(",")}`
      );
      return entries;
    }
    // DB 有 0 active key → 可能是「标记与真实可用性相反」(2026-12-08 事故形态)
    //   注意: 不能直接 fallback .env —— .env 里那把 key 往往正是已挂掉的那把
    //      (库里标记反转时, DB 取不到活 key, .env 兜底拿到的还是废 key)
    //      ⇒ 池非空但全是废 key ⇒ 兜底探测的「池空」条件不触发 ⇒ 静默 502。
    //   先实测被标 dead 的 key, 能用的拉回池里; 确实一个都没有才 fallback .env。
    console.warn(`[llm-pool] DB has 0 active key for ${MODEL}, 探测被标 dead 的 key (兜底恢复)`);
    const probe = await probeDeadKeysAsync(entries);
    if (probe.revived > 0) {
      initSource = "db";
      console.log(
        `[llm-pool] ✓ 兜底恢复成功: 实测 ${probe.probed} 把 dead key, 复活 ${probe.revived} 把`
      );
      return entries;
    }
    console.warn(`[llm-pool] 兜底探测未救回任何 key, fallback .env`);
  } catch (e: any) {
    console.warn(`[llm-pool] DB query failed (${e?.message?.slice(0, 100)}), fallback .env`);
  }
  // 2. Fallback .env
  if (KEY_PRIMARY) {
    entries.push({ name: "env:primary", key: KEY_PRIMARY, baseURL: BASE_URL, client: new OpenAI({ apiKey: KEY_PRIMARY, baseURL: BASE_URL, timeout: 90_000, maxRetries: 0 }), alive: true, source: "env" });
  }
  if (KEY_SECONDARY) {
    entries.push({ name: "env:secondary", key: KEY_SECONDARY, baseURL: BASE_URL, client: new OpenAI({ apiKey: KEY_SECONDARY, baseURL: BASE_URL, timeout: 90_000, maxRetries: 0 }), alive: true, source: "env" });
  }
  if (entries.length === 0) {
    entries.push({ name: "env:placeholder", key: "no-key-set", baseURL: BASE_URL, client: new OpenAI({ apiKey: "no-key-set", baseURL: BASE_URL, timeout: 90_000, maxRetries: 0 }), alive: true, source: "env" });
  }
  initSource = entries.length > 1 ? "env" : "empty";
  console.log(`[llm-pool] ✓ Init from .env: ${entries.length} key`);
  return entries;
}

/**
 * 初始化 client 池 (DB 优先 + .env fallback)
 * v0.8.15 改造: 异步 (DB 查 LLMKey 需 IO)
 *  - 第一次调用 llmChat 前会调 ensureInit
 *  - admin 改 key 后可调 refreshLLMClients() 手动刷新
 */
async function initClientsAsync(): Promise<void> {
  if (clientPool.length > 0) return;
  const entries = await buildClientsAsync();
  // 同步替换 (中间没有 await ⇒ 外部看不到空池)
  clientPool.length = 0;
  clientPool.push(...entries);
}

/**
 * 2026-12-08 新增: 池里一把**可用** key 都没有时, 把 DB 里被标 dead 的 key 拉回来实测。
 *
 * 背景 (生产事故形态):
 *   LLMKey.isDead 是历史状态, 不是真实可用性。库里把可用的 key 标 dead、
 *   把已挂的 key 标 alive ⇒ getActiveLLMKeys 取到的全是废 key ⇒ 全站 502。
 *   纯靠 admin 手工改标记才能恢复 —— 静默故障, 无告警。
 *
 * 做法: 只在「池空」这个兜底路径上做 (正常路径零开销):
 *   拉全部 key (含 dead) → 逐个发一个最小请求实测 → 能用的复活 + 复位 DB 标记。
 *   实测失败的不动标记 (避免误杀)。
 *
 * 注意: 这是**恢复手段**, 不是常态路径。常态下 key 池由 llm-pool 正常维护。
 */
export async function probeDeadKeysAsync(
  target: PoolEntry[] = clientPool,
): Promise<{ probed: number; revived: number }> {
  let revived = 0;
  let probed = 0;
  try {
    const all = await getAllLLMKeysAcrossModels();
    const deadOnes = all.filter((k) => k.isDead === true);
    if (!deadOnes.length) return { probed: 0, revived: 0 };

    console.warn(
      `[llm-pool] 注意: 池内无可用 key, 开始实测 ${deadOnes.length} 把被标 dead 的 key (兜底恢复)`
    );
    for (const k of deadOnes) {
      probed++;
      try {
        const r = await fetch(`${k.baseURL || BASE_URL}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${k.plaintext}` },
          body: JSON.stringify({
            model: k.modelName || MODEL,
            messages: [{ role: "user", content: "hi" }],
            max_tokens: 5,
          }),
        });
        if (r.status !== 200) {
          console.warn(
            `[llm-pool] key ${k.keyHint} 实测仍不可用 (http=${r.status}), 保持 dead 标记`
          );
          continue;
        }
        // 实测可用 ⇒ 复活: 复位 DB 标记 + 加回池
        const { prisma } = await import("@/lib/prisma");
        await prisma.lLMKey.update({
          where: { id: k.id },
          data: { isDead: false, deadReason: null, lastErrorAt: null, lastErrorMsg: null },
        });
        target.push({
          name: `db:${k.keyHint || k.id}`,
          key: k.plaintext,
          keyHint: k.keyHint,
          keyId: k.id,
          modelName: k.modelName,
          providerName: k.providerName,
          tier: k.tier,
          baseURL: k.baseURL || BASE_URL,
          client: new OpenAI({
            apiKey: k.plaintext,
            baseURL: k.baseURL || BASE_URL,
            timeout: 90_000,
            maxRetries: 0,
          }),
          alive: true,
          source: "db",
        });
        revived++;
        console.warn(
          `[llm-pool] ✓ key ${k.keyHint} 实测可用, 已复活并复位 DB 的 isDead (兜底恢复)`
        );
      } catch (e: any) {
        console.warn(
          `[llm-pool] key ${k.keyHint} 实测异常: ${String(e?.message || e).slice(0, 100)}`
        );
      }
    }
  } catch (e: any) {
    console.warn(`[llm-pool] probeDeadKeys 失败: ${e?.message?.slice(0, 120)}`);
  }
  return { probed, revived };
}

/**
 * 手动刷新 client 池 (admin 改 key 后调)
 * 返回: { source: "db"|"env"|"empty", count: number, keys: string[] }
 */
export async function refreshLLMClients(): Promise<{ source: string; count: number; keys: string[] }> {
  // 2026-12-10 (灾备加固): 原来是「先把 clientPool 清空 → await 重建 → push」,
  //   中间的 await 窗口里外部会看到**空池** ⇒ 刷新瞬间到达的请求会 pickKey 返 null 直接失败。
  //   现在: 先把新池构建到局部数组 (老池这期间照常可用), 再**同步原子替换**。
  const next = await buildClientsAsync();
  // ↓ 这两行之间没有 await ⇒ JS 单线程下别的任务看不到中间的空池状态
  //    (initSource 已由 buildClientsAsync 正确设置, initTried 保持 true:
  //     池已是新的, ensureInit 不需要再 init 一次)
  clientPool.length = 0;
  clientPool.push(...next);
  return {
    source: initSource,
    count: clientPool.length,
    keys: clientPool.map((e) => `${e.source}:${e.name}`),
  };
}

/**
 * 异步 lazy init 包装 - 第一次 llmChat / llmStream / llmAgentStream 调用时确保 clientPool 已加载
 *
 * 2026-11-26: 每次调用都顺带做一次 dead key 复活检查 (纯内存, O(pool), 无 IO)。
 *   起因: 硬错误 (401/403/429) 会把 entry 标 alive=false, 而 initClientsAsync() 因
 *   `clientPool.length > 0` 早退 ⇒ dead key 永不复活 ⇒ 一次限流就把整池打死,
 *   该进程内后续所有 LLM 调用都落到 "All LLM keys failed" 分支。
 *   MiniMax Token Plan 的 429 在生产是高频事件, 这条链路必须能自愈。
 */
export async function ensureInit(): Promise<void> {
  // 复活检查放在最前 —— 无论是否首次初始化都要做。
  // (首次调用路径若只走 initClientsAsync(), 会被它的 `clientPool.length > 0` 早退跳过复活)
  reviveExpiredKeys();
  if (initTried) return;
  initTried = true;
  await initClientsAsync();
}

/**
 * dead key 冷却时长 (ms)。到期自动复活重试。
 * 可用环境变量 LLM_DEAD_COOLDOWN_MS 覆盖 (测试用 0 = 立即复活)。
 */
export const DEAD_COOLDOWN_MS = Number(process.env.LLM_DEAD_COOLDOWN_MS || 60_000);

/**
 * Token Plan 额度窗口型 429 的冷却时长 (ms)。
 *
 * 2026-12-08 生产事故复盘 (关键修正):
 *   官方口径: Token Plan / M Plan 有 **5 小时滚动窗口 + 每周窗口**。
 *   错误码 2056「已达到 Token Plan 用量上限」= **窗口额度用尽**, 不是账户余额耗尽 ——
 *   窗口到期会自行恢复, 官方明确说 "Code 2056 is a longer quota-window error
 *   and should not be retried every few seconds"。
 *
 *   原来的 bug: 把「用量上限」判成永久耗尽型 ⇒ key 一旦被标 dead 就永不复活。
 *   而 DB 的 isDead 只在复活时才复位 ⇒ 这把 key 被永久排除在池外。
 *   叠加另一个 bug (库里 isDead 标记与真实可用性相反) ⇒ 生产 LLM 全面瘫痪:
 *   候选搜索 502 "no active keys", 且没有任何告警。
 *
 *   生产实测证据 (LLMUsage 时间线): 03:31:23 三连 429 → 03:31:28 就 ok;
 *   03:39:47 三连 429 → 03:39:52 就 ok; 10:06:21 三连 429 → 10:07:48 就 ok。
 *   ⇒ 窗口型 429 短则几十秒就恢复, 长则 5 小时, 不是永久。
 *
 *   现在的处理:
 *     - 「余额不足 / insufficient balance」仍按永久耗尽处理 (要人工充值, 冷却无意义)
 *     - 「用量上限 / 额度窗口」按**长冷却** (默认 4.5 小时, 略短于 5 小时窗口) 处理
 *       ⇒ 到期自动复活重试, 不必人工干预; 又不会像 60s 那样每分钟撞一次墙。
 *   环境变量 LLM_QUOTA_WINDOW_COOLDOWN_MS 可覆盖。
 */
export const QUOTA_WINDOW_COOLDOWN_MS = Number(
  process.env.LLM_QUOTA_WINDOW_COOLDOWN_MS || 4.5 * 60 * 60 * 1000
);

/**
 * 永久额度耗尽型错误 —— 冷却后不会自己恢复, 不该自动复活重试。
 *
 * 只保留「账户余额真的没了」这一类:
 *   - 余额不足 / insufficient balance  (pay-as-you-go 账户余额耗尽, 只能充值)
 *   - 额度不足 / insufficient quota   (同上)
 *
 * 注意: 不要再把「用量上限」放进来 —— Token Plan 的 2056 是 5 小时滚动窗口, 会自愈,
 *    判成永久会导致 key 被永久踢出池, 引发 "no active keys" 全面瘫痪 (2026-12-08 事故)。
 */
const PERMANENT_QUOTA_PATTERNS =
  /余额不足|余额已用尽|insufficient balance|insufficient quota|quota exceeded/i;

/**
 * 窗口型额度错误 —— 窗口到期会自愈, 用长冷却而不是永久踢出。
 */
const WINDOW_QUOTA_PATTERNS = /用量上限|额度耗尽|2056/i;

/** 是否为「额度永久耗尽型」错误 (需人工充值, 冷却无意义) */
export function isPermanentQuotaError(e: any): boolean {
  const msg = String(e?.message || e?.lastErrorMsg || e?.deadReason || "");
  return PERMANENT_QUOTA_PATTERNS.test(msg);
}

/** 是否为「窗口型额度错误」 (5 小时窗口到期会自愈, 走长冷却) */
export function isWindowQuotaError(e: any): boolean {
  const msg = String(e?.message || e?.lastErrorMsg || e?.deadReason || "");
  return WINDOW_QUOTA_PATTERNS.test(msg);
}

/** 该 entry 应使用的冷却时长 (按错误类型区分) */
export function cooldownFor(entry: PoolEntry): number {
  if (isWindowQuotaError({ deadReason: entry.deadReason })) return QUOTA_WINDOW_COOLDOWN_MS;
  return DEAD_COOLDOWN_MS;
}

/**
 * 统一标记 key dead —— 记 deadAt, 以便冷却期满后自动复活。
 * 2026-11-26: 替代原先各调用点直接写 `entry.alive = false` 的做法。
 */
export function markEntryDead(entry: PoolEntry, e?: any): void {
  entry.alive = false;
  entry.deadAt = Date.now();
  entry.deadReason = e?.message ? String(e.message).slice(0, 200) : undefined;
  markKeyDeadAsync(entry, e);
}

/**
 * 冷却期满的 dead key 自动复活。返回复活数量。
 * 语义: 硬错误只是"此刻这个 key 不可用" (限流/额度窗口/余额恢复), 不是"永久吊销"。
 *   永久吊销的 key 由 admin 在 LLMKey 表里改状态, 不走这条路。
 */
export function reviveExpiredKeys(now: number = Date.now()): number {
  let revived = 0;
  for (const e of clientPool) {
    if (e.alive) continue;
    if (typeof e.deadAt !== "number") continue; // 非硬错误标记 (如手动 refresh) 不自动复活

    // 2026-12-08 修正: 额度永久耗尽型 (账户余额真的没了) 才不自动复活
    //   "余额不足 / insufficient balance" 需要人工充值, 冷却无意义。
    //   注意: 「用量上限」(Token Plan 2056) 不属于这一类 —— 那是 5 小时滚动窗口,
    //   窗口到期会自愈, 走下面的长冷却自动复活 (见 isWindowQuotaError / cooldownFor)。
    if (isPermanentQuotaError({ deadReason: e.deadReason })) {
      e.deadAt = undefined; // 不再重复尝试, 也不复位 DB 的 isDead
      console.warn(
        `[llm-pool] key ${e.name} 因余额耗尽不再自动复活 (需人工充值或换 key): ${String(e.deadReason || "").slice(0, 80)}`,
      );
      continue;
    }

    // 冷却时长按错误类型区分: 窗口型用长冷却 (4.5h), 普通限流用 60s
    const cd = cooldownFor(e);
    if (now - e.deadAt < cd) continue;

    e.alive = true;
    e.deadAt = undefined;
    e.deadReason = undefined;
    revived++;
    console.warn(
      `[llm-pool] key ${e.name} 冷却期满 (${cd}ms${cd === QUOTA_WINDOW_COOLDOWN_MS ? ", 额度窗口型" : ""}), 自动复活重试`,
    );
    // DB key 还要把表里的 isDead 复位 —— 否则下次 refreshLLMClients() 重建池时
    // getActiveLLMKeysByName 拿不到它, 进程内复活就白复了。
    if (e.source === "db" && e.keyId) {
      reviveDbKeyAsync(e.keyId);
    }
  }
  return revived;
}

/**
 * DB key 的 isDead 复位 (fire-and-forget, 不阻塞主流程)
 */
function reviveDbKeyAsync(keyId: string): void {
  (async () => {
    try {
      const { prisma } = await import("@/lib/prisma");
      await prisma.lLMKey.update({
        where: { id: keyId },
        data: { isDead: false, deadReason: null, lastErrorAt: null },
      });
      console.log(`[llm-pool] DB key ${keyId} isDead reset (cooldown expired)`);
    } catch (dbErr: any) {
      console.warn(`[llm-pool] DB key revive failed: ${dbErr?.message?.slice(0, 100)}`);
    }
  })();
}

/**
 * 判断是否需要 failover (硬错误: 401/403/429 + quota/balance)
 */
export function isFailoverError(e: any): boolean {
  const status = e?.status ?? e?.response?.status ?? 0;
  // 401 (未授权) / 403 (禁止 - 通常是配额/权限) / 429 (限流) → failover
  if (status === 401 || status === 403 || status === 429) return true;
  const msg = String(e?.message || "");
  if (/insufficient|quota|exceeded|rate.?limit|token.?plan|balance/i.test(msg)) return true;
  return false;
}

// ============== 用量统计 (DB 走 LLMUsage 表, 进程内降级) ==============
let usageThisMonth = {
  primary: { calls: 0, promptTokens: 0, completionTokens: 0, errors: 0 },
  secondary: { calls: 0, promptTokens: 0, completionTokens: 0, errors: 0 },
  lastResetMonth: new Date().getMonth(),
};

/**
 * 记录用量 + 配额预警 (v0.8.15: 兼容 DB key 名字 e.g. "db:sk-cp-...iiJA")
 * 共享给 llmChat / llmStream / llmAgentStream 三个调用方
 */
export function recordUsageMonth(keyName: string, usage: any, error: boolean = false) {
  // 月度重置
  const curMonth = new Date().getMonth();
  if (curMonth !== usageThisMonth.lastResetMonth) {
    usageThisMonth = {
      primary: { calls: 0, promptTokens: 0, completionTokens: 0, errors: 0 },
      secondary: { calls: 0, promptTokens: 0, completionTokens: 0, errors: 0 },
      lastResetMonth: curMonth,
    };
  }

  // 把 "db:sk-cp-...iiJA" 映射到 primary/secondary
  let slotKey: "primary" | "secondary" | null = null;
  if (keyName.includes("primary") || keyName.includes("env:primary")) slotKey = "primary";
  else if (keyName.includes("secondary") || keyName.includes("env:secondary")) slotKey = "secondary";
  // DB key 不带 primary/secondary 关键字的, 默认归到 primary slot
  if (!slotKey && keyName.startsWith("db:")) slotKey = "primary";

  const slot = slotKey ? usageThisMonth[slotKey] : null;
  if (!slot) return;
  if (error) {
    slot.errors++;
  } else {
    slot.calls++;
    slot.promptTokens += usage?.prompt_tokens ?? 0;
    slot.completionTokens += usage?.completion_tokens ?? 0;
  }
}

/**
 * 异步写 DB LLMUsage 表 (v0.8.15 改造)
 *  - keyId 是 DB LLMKey.id 时写 DB
 *  - 来源 .env 时跳过 (没 keyId)
 *  - 失败不抛 (fire-and-forget, 不影响主流程)
 *  - caller 标识区分调用方 (llmChat / llmStream / llmAgentStream)
 */
export function recordUsageDb(
  entry: PoolEntry,
  usage: any,
  status: "ok" | "error",
  errorMsg?: string,
  startTime?: number,
  caller: string = "llmChat"
) {
  if (entry.source !== "db" || !entry.keyId) return;
  const totalTokens = usage?.total_tokens || 0;
  const latencyMs = startTime ? Date.now() - startTime : undefined;
  dbTrackUsage({
    keyId: entry.keyId,
    promptTokens: usage?.prompt_tokens,
    completionTokens: usage?.completion_tokens,
    totalTokens,
    latencyMs,
    status,
    errorMsg,
    modelName: entry.modelName,
    providerName: entry.providerName,
    caller,
  }).catch((e) => {
    console.warn(`[llm-pool] trackUsage DB write failed: ${e?.message?.slice(0, 100)}`);
  });
}

/**
 * 标记 DB key 为 dead (failover 时, fire-and-forget)
 *  - 不阻塞主流程
 *  - 月度重置时复活 (下个月 1 号可以重试)
 *  - 这里不主动复活, 等下次 refreshLLMClients() 触发
 */
export function markKeyDeadAsync(entry: PoolEntry, e: any): void {
  if (entry.source !== "db" || !entry.keyId) return;
  (async () => {
    try {
      const { prisma } = await import("@/lib/prisma");
      await prisma.lLMKey.update({
        where: { id: entry.keyId },
        data: {
          isDead: true,
          deadReason: `failover: ${e?.message?.slice(0, 100)}`,
          lastErrorAt: new Date(),
          lastErrorMsg: e?.message?.slice(0, 200),
        },
      });
      console.log(`[llm-pool] DB key ${entry.keyId} marked dead (failover)`);
    } catch (dbErr: any) {
      console.warn(`[llm-pool] DB mark dead failed: ${dbErr?.message?.slice(0, 100)}`);
    }
  })();
}

/**
 * 获取用量快照 (供飞书卡片展示)
 */
export function getUsageSnapshot() {
  return {
    ...usageThisMonth,
    source: initSource,
    poolCount: clientPool.length,
    dbKeys: clientPool.filter((e) => e.source === "db").length,
    envKeys: clientPool.filter((e) => e.source === "env").length,
  };
}

// ============== Smart Failover 集成 (M2-4 v0.8.42+) ==============
//
// 把 SmartFailover 的 history / status 通过懒加载暴露出去, 避免循环 import
//   (smart-failover-singleton.ts 依赖 clientPool / MODEL, 不能反向依赖)
// 用法:
//   - /api/admin/llm-failover (GET) -> getFailoverHistory()
//   - agent-tools xiaoyou_llm_status tool -> getFailoverHistory()
//   - admin 调试时 console 打印

import type { FailoverEvent } from "@/lib/xiaoyou/smart-failover";

/** 返最近 N 条 SmartFailover history (默认全返, 上限 50) */
export async function getFailoverHistory(limit?: number): Promise<FailoverEvent[]> {
  try {
    const mod = await import("@/lib/xiaoyou/smart-failover-singleton");
    return mod.smartFailover.getHistory(limit);
  } catch (e: any) {
    console.warn(`[llm-pool] getFailoverHistory failed: ${e?.message?.slice(0, 100)}`);
    return [];
  }
}

/** 返 SmartFailover 完整状态 (admin/debug) */
export async function getFailoverStatus() {
  try {
    const mod = await import("@/lib/xiaoyou/smart-failover-singleton");
    return await mod.smartFailover.getStatus();
  } catch (e: any) {
    console.warn(`[llm-pool] getFailoverStatus failed: ${e?.message?.slice(0, 100)}`);
    return null;
  }
}
