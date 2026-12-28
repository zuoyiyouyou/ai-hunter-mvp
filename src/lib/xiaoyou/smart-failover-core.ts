// AI Hunter · M2-4 Smart Failover 核心 - 业务层 (v0.8.42+)
// D-12 阶段 3 续: smart-failover.ts 842 行 拆 3 文件 - 2/3 (core)
//
// 职责: 错误分类 + 健康分 + 默认策略 + SmartFailover class (21 方法)
// 数据流: clientPool/keyProvider → SmartFailover.executeWithFailover(fn) → ActiveKey 调用 + retry/switch/circuit
//
// 跟 smart-failover-types.ts 配合, 主入口 smart-failover.ts re-export 全部
// 跟 quota-guard (M2-8) 关系: 平台化基础 + 实时选 key + 重试 + 熔断, 两者不冲突

import {
  type ActiveKey,
  type ClassifiedError,
  type FailoverEvent,
  type FailoverStrategy,
  type KeyScore,
  type KeyState,
  type KeyStatus,
  type QuotaProvider,
  type SmartFailoverOptions,
  type SmartFailoverStatus,
  type ExecuteOptions,
  type UsageStats,
  SmartFailoverError,
} from "./smart-failover-types";

// ============== 默认 classifier ==============

/**
 * 默认错误分类
 *
 * 规则 (M2-4 拍板, 2026-08-01 维护者):
 *   - 401/403: switchKey=true, retryable=false (鉴权失败 = 永久, 切下一个)
 *   - 429:     switchKey=false, retryable=true (限流 = 退避重试同 key)
 *   - 5xx:     switchKey=true, retryable=true (服务端异常 = 切 + 重试, 跨 key)
 *   - ECONN/timeout: switchKey=true, retryable=true (网络抖 = 切 + 重试)
 *   - 其它:    switchKey=false, retryable=false (直接抛, 不浪费 retry 预算)
 */
export function defaultClassifyError(err: Error | string | unknown): ClassifiedError {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const e = err as any;
  const status = (typeof e?.status === "number" ? e.status : undefined) ??
                 (typeof e?.response?.status === "number" ? e.response.status : undefined) ??
                 0;
  const code = e?.code ? String(e.code) : "";
  const msg = String(e?.message ?? e ?? "");

  // 2026-12-10 (灾备演练实测发现, P0): openai-node 的连接错误**没有 code 字段**,
  //   底层错误 (ECONNREFUSED 等) 藏在 `cause` 里, 消息固定是 "Connection error."。
  //   (openai-node 6.x: class APIConnectionError extends APIError {
  //      super(undefined, undefined, message || 'Connection error.', undefined);
  //      if (cause) this.cause = cause; })
  //   ⇒ 老逻辑: code 为空、消息也不含 "ECONN"/"timeout" ⇒ 落到 non_retryable
  //   ⇒ **既不重试也不切 key** ⇒ 主力层网关一挂, 请求直接失败, 灾备层永远等不到。
  //   实测: 2026-12-10 演练把 minimax provider 的 baseURL 指向不可达地址后,
  //   /api/candidates/search 直接 502, 全程只试了 1 把 key, 没切到灾备。
  const cause = e?.cause;
  const causeCode = cause?.code ? String(cause.code) : "";
  const causeMsg = String(cause?.message ?? "");
  const netCode = code || causeCode;

  // 鉴权失败 = 切, 不重试
  if (status === 401 || status === 403) {
    return { retryable: false, switchKey: true, reason: `auth_${status}` };
  }
  // 限流 = 重试同 key 退避, 不切
  if (status === 429) {
    return { retryable: true, switchKey: false, reason: "rate_limit_429" };
  }
  // 5xx = 切 + 重试 (跨 key 链路)
  if (status >= 500 && status < 600) {
    return { retryable: true, switchKey: true, reason: `server_${status}` };
  }
  // 网络层错 (Node.js error.code + 关键字)
  if (
    netCode === "ECONNREFUSED" ||
    netCode === "ETIMEDOUT" ||
    netCode === "ENOTFOUND" ||
    netCode === "ECONNRESET" ||
    netCode === "EAI_AGAIN" ||
    netCode === "EPIPE" ||
    netCode === "EHOSTUNREACH" ||
    netCode === "ENETUNREACH" ||
    netCode === "UND_ERR_CONNECT_TIMEOUT" ||
    netCode === "UND_ERR_SOCKET" ||
    // 消息口径: 含 openai-node 的 "Connection error." / "Request timed out." / "fetch failed"
    /timeout|timed out|ECONN|fetch failed|socket hang up|connection error|network error/i.test(msg) ||
    // 以及 cause 里的原始错误消息
    /timeout|timed out|ECONN|fetch failed|socket hang up/i.test(causeMsg)
  ) {
    return { retryable: true, switchKey: true, reason: `network_${netCode || "timeout"}` };
  }
  return { retryable: false, switchKey: false, reason: "non_retryable" };
}

// ============== 健康分 ==============

/**
 * 计算某 key 的健康分
 *   health = quota_remaining * 0.5 + success_rate * 0.3 + recency * 0.2
 *   - quota_remaining 0-1 (1=满, 0=用尽); 未知 = 0.5 (中性, 不偏袒)
 *   - success_rate 0-1 (1=从不失败); 无历史 = 1 (新 key 假定好)
 *   - recency 0-1 (1=很久没用了); 上限 60s 归一化 (避免新 key 永远 recency=0)
 */
export function computeKeyScore(
  key: ActiveKey,
  usage: UsageStats | undefined,
  now: number = Date.now()
): KeyScore {
  let quotaRemaining = 0.5;
  if (usage && usage.quota && usage.quota > 0) {
    quotaRemaining = Math.max(0, Math.min(1, 1 - usage.monthlyUsed / usage.quota));
  }

  let successRate = 1.0;
  if (usage) {
    const total = usage.successCount + usage.failureCount;
    if (total > 0) successRate = usage.successCount / total;
  }

  let recency = 1.0;
  if (usage && usage.lastUsedAt > 0) {
    const elapsed = now - usage.lastUsedAt;
    recency = Math.min(1, Math.max(0, elapsed / 60_000));
  }

  const score = quotaRemaining * 0.5 + successRate * 0.3 + recency * 0.2;
  return {
    keyId: key.id,
    score,
    breakdown: { quotaRemaining, successRate, recency },
  };
}

/**
 * 默认 pickKey: **先按 tier 分层, 再在层内按健康分降序**选第一名
 *   - 排除 opts.excludeIds 里的 key
 *   - 不考虑 circuit-breaker (调用方 selectKey 入口处过滤 cooldown)
 *
 * ============== 为什么要先分层 (2026-12-10) ==============
 *
 * 健康分 = quota_remaining×0.5 + success_rate×0.3 + recency×0.2
 * 一把**从没被用过**的灾备 key 会得 0.75 (quota 未知 0.5 + 从没失败 1.0 + 很久没用 1.0),
 * 而一把**刚用过**的主力 key 只有 ~0.55 (recency 趋近 0)。
 *   ⇒ 不分层的话, 灾备会**立刻抢走主流量** —— "只加灾备"会变成"只加主力"。
 *
 * 分层后: tier 0 (主力) 有可用 key 就永远只用 tier 0;
 *   tier 0 全部被排除/不可用时, 才降级到 tier 1 (灾备)。
 *   这才是"灾备"的语义。
 */
export function pickKeyByHealth(
  keys: ActiveKey[],
  usage: Map<string, UsageStats>,
  opts?: { excludeIds?: string[] }
): ActiveKey | null {
  if (!keys || keys.length === 0) return null;
  const exclude = new Set(opts?.excludeIds || []);
  const candidates = exclude.size > 0 ? keys.filter((k) => !exclude.has(k.id)) : keys;
  if (candidates.length === 0) return null;

  // 只在**最低可用层**内比健康分 (未标 tier 的视为主力层 0)
  const minTier = Math.min(...candidates.map((k) => k.tier ?? 0));
  const tiered = candidates.filter((k) => (k.tier ?? 0) === minTier);

  const now = Date.now();
  let bestKey: ActiveKey | null = null;
  let bestScore = -Infinity;
  for (const k of tiered) {
    const s = computeKeyScore(k, usage.get(k.id), now);
    if (s.score > bestScore) {
      bestScore = s.score;
      bestKey = k;
    }
  }
  return bestKey;
}

// ============== 默认策略 ==============

export const DEFAULT_STRATEGY: FailoverStrategy = {
  retry: { maxRetries: 3, baseDelayMs: 500, maxDelayMs: 4000 },
  circuitBreaker: { errorThreshold: 3, cooldownMs: 30 * 60 * 1000 },
  pickKey: pickKeyByHealth,
  classifyError: defaultClassifyError,
};

// ============== SmartFailover 类 ==============

export class SmartFailover {
  private state = new Map<string, KeyState>();
  private history: FailoverEvent[] = [];
  private strategy: FailoverStrategy;
  private keyProvider: (() => Promise<ActiveKey[]>) | null;
  private usageProvider: ((keys: ActiveKey[]) => Promise<Map<string, UsageStats>>) | null;
  private quotaProvider: QuotaProvider | null;
  private historyCap: number;
  private nowFn: () => number;
  private randomFn: () => number;
  private lastSelectTs: number | null = null;
  private lastSuccessTs: number | null = null;
  private lastFailureTs: number | null = null;

  constructor(opts: SmartFailoverOptions = {}) {
    this.strategy = {
      retry: { ...DEFAULT_STRATEGY.retry, ...(opts.strategy?.retry || {}) },
      circuitBreaker: { ...DEFAULT_STRATEGY.circuitBreaker, ...(opts.strategy?.circuitBreaker || {}) },
      pickKey: opts.strategy?.pickKey || DEFAULT_STRATEGY.pickKey,
      classifyError: opts.strategy?.classifyError || DEFAULT_STRATEGY.classifyError,
    };
    this.keyProvider = opts.keyProvider || null;
    this.usageProvider = opts.usageProvider || null;
    this.quotaProvider = opts.quotaProvider || null;
    this.historyCap = opts.historyCap ?? 50;
    this.nowFn = opts.now || (() => Date.now());
    this.randomFn = opts.random || (() => Math.random());
  }

  // ============== 注入 ==============

  setStrategy(s: Partial<FailoverStrategy>): void {
    this.strategy = {
      retry: { ...this.strategy.retry, ...(s.retry || {}) },
      circuitBreaker: { ...this.strategy.circuitBreaker, ...(s.circuitBreaker || {}) },
      pickKey: s.pickKey || this.strategy.pickKey,
      classifyError: s.classifyError || this.strategy.classifyError,
    };
  }

  getStrategy(): FailoverStrategy {
    return this.strategy;
  }

  setKeyProvider(p: () => Promise<ActiveKey[]>): void {
    this.keyProvider = p;
  }

  setUsageProvider(p: (keys: ActiveKey[]) => Promise<Map<string, UsageStats>>): void {
    this.usageProvider = p;
  }

  setQuotaProvider(p: QuotaProvider): void {
    this.quotaProvider = p;
  }

  // ============== 选 key ==============

  /**
   * 选当前最佳 key
   *   1. 拿所有 key (keyProvider)
   *   2. 拿所有 key 的 usage (usageProvider / quotaProvider)
   *   3. 过滤: 冷却中 (熔断) 跳过 (但全部冷却时降级 → 不过滤, 避免无 key 可用)
   *   4. 过滤: opts.excludeIds 跳过
   *   5. strategy.pickKey 选最佳
   *   6. 写 history "select" 事件
   */
  async selectKey(model: string, opts?: { excludeIds?: string[] }): Promise<ActiveKey> {
    if (!this.keyProvider) {
      throw new Error(`[SmartFailover] no keyProvider configured (model=${model})`);
    }
    const allKeys = await this.keyProvider();
    if (!allKeys || allKeys.length === 0) {
      throw new Error(`[SmartFailover] no active keys available (model=${model})`);
    }
    const usage = await this.loadUsage(allKeys);

    const exclude = new Set(opts?.excludeIds || []);
    const now = this.nowFn();
    const allCooldown = allKeys.every((k) => this.isInCooldown(k.id, now));
    const candidates = allKeys.filter((k) => {
      if (exclude.has(k.id)) return false;
      if (!allCooldown && this.isInCooldown(k.id, now)) return false;
      return true;
    });

    const picked = this.strategy.pickKey(candidates, usage, { excludeIds: opts?.excludeIds });
    if (!picked) {
      throw new Error(
        `[SmartFailover] pickKey returned null (model=${model}, candidates=${candidates.length}, allKeys=${allKeys.length})`
      );
    }
    this.lastSelectTs = now;
    this.pushHistory({
      ts: now,
      type: "select",
      keyId: picked.id,
      keyName: picked.name,
      score: computeKeyScore(picked, usage.get(picked.id), now),
    });
    return picked;
  }

  // ============== executeWithFailover ==============

  /**
   * 用最佳 key 调 fn, 失败按 classifier 决定 retry / switch
   *
   * 流程:
   *   1. selectKey() 选最佳
   *   2. fn(key) 执行
   *      - 成功: recordSuccess + 返 result
   *      - 失败: classifyError
   *        - retryable=true & switchKey=false: 退避重试同 key (直到 retriesOnKey >= maxRetries)
   *        - retryable=true & switchKey=true: 切下一个 key + 退避 (直到 keySwitches >= maxKeySwitches)
   *        - retryable=false & switchKey=true: 直接切下一个 key (不重试)
   *        - 都 false: 直接抛原 e
   *   3. 全失败: 抛 SmartFailoverError
   */
  async executeWithFailover<T>(
    fn: (key: ActiveKey) => Promise<T>,
    opts: ExecuteOptions = {}
  ): Promise<T> {
    const model = opts.model || "default";
    const maxRetries = opts.maxRetries ?? this.strategy.retry.maxRetries;
    const maxKeySwitches = opts.maxKeySwitches ?? 5;
    const excluded = new Set<string>(opts.excludedKeyIds || []);

    let attempt = 0;
    let keySwitches = 0;
    let lastError: Error | null = null;
    const lastErrors: Array<{ keyId: string; keyName?: string; error: string; status?: number; reason?: string }> = [];
    let currentKey: ActiveKey;
    try {
      currentKey = await this.selectKey(model, { excludeIds: [...excluded] });
    } catch (e: any) {
      // 初始选 key 都失败 (没 key / pickKey 返 null)
      throw new SmartFailoverError(
        `[SmartFailover] no usable key: ${e?.message || e}`,
        0,
        0,
        [{ keyId: "(none)", error: e?.message || String(e) }]
      );
    }

    let retriesOnKey = 0;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const startTime = this.nowFn();
      this.pushHistory({
        ts: startTime,
        type: "attempt",
        keyId: currentKey.id,
        keyName: currentKey.name,
        attempt: attempt + 1,
      });
      let result: T;
      try {
        result = await fn(currentKey);
      } catch (e: any) {
        const classified = this.strategy.classifyError(e);
        const errMsg = String(e?.message ?? e ?? "unknown");
        const status =
          (typeof e?.status === "number" ? e.status : undefined) ??
          (typeof e?.response?.status === "number" ? e.response.status : undefined);
        lastError = e instanceof Error ? e : new Error(errMsg);
        lastErrors.push({
          keyId: currentKey.id,
          keyName: currentKey.name,
          error: errMsg.slice(0, 200),
          status,
          reason: classified.reason,
        });
        this.recordFailure(currentKey.id, errMsg);
        this.lastFailureTs = this.nowFn();
        this.pushHistory({
          ts: this.nowFn(),
          type: classified.switchKey ? "switch" : "retry",
          keyId: currentKey.id,
          keyName: currentKey.name,
          attempt: attempt + 1,
          error: errMsg.slice(0, 200),
        });
        attempt++;

        // 1) 都不行: 直接抛原 e (让上层 catch)
        if (!classified.retryable && !classified.switchKey) {
          throw e;
        }

        // 2) switchKey: 切下一个 key
        if (classified.switchKey) {
          keySwitches++;
          if (keySwitches >= maxKeySwitches) {
            break;
          }
          // 2026-12-10 (P0, 灾备演练实测发现): 必须把失败的 key **加进排除集合**。
          //   原来只把 currentKey.id 拼进 selectKey 的参数里, excluded 集合本身从没变过
          //   ⇒ 每次切换只排除「刚失败的那一把」⇒ 选出来的还是同一批 key
          //   ⇒ 实测两把 minimax key 交替打了 5 次, tier 1 的 magpie **一次都没被试到**
          //   ⇒ 主力层断供时整条灾备链路等于不存在 (请求直接 502)。
          //   加进集合后: 主力层被逐把排除完 ⇒ pickKeyByHealth 的 minTier 升到灾备层
          //   ⇒ 降级才真正发生。
          excluded.add(currentKey.id);
          try {
            currentKey = await this.selectKey(model, { excludeIds: [...excluded] });
            retriesOnKey = 0;
          } catch (selectErr: any) {
            lastError = selectErr instanceof Error ? selectErr : new Error(String(selectErr));
            lastErrors.push({ keyId: "(select)", error: String(selectErr?.message ?? selectErr) });
            break;
          }
          await this.delay(this.computeBackoff(keySwitches));
          continue;
        }

        // 3) 仅 retryable (不切): 退避重试同 key
        retriesOnKey++;
        if (retriesOnKey >= maxRetries) {
          // 同 key 重试用完, 切下一个
          keySwitches++;
          if (keySwitches >= maxKeySwitches) {
            break;
          }
          // 同上: 切走之前先把这把 key 记进排除集合 (否则主力层永远轮换不完, 灾备层轮不到)
          excluded.add(currentKey.id);
          try {
            currentKey = await this.selectKey(model, { excludeIds: [...excluded] });
            retriesOnKey = 0;
          } catch (selectErr: any) {
            lastError = selectErr instanceof Error ? selectErr : new Error(String(selectErr));
            lastErrors.push({ keyId: "(select)", error: String(selectErr?.message ?? selectErr) });
            break;
          }
        }
        await this.delay(this.computeBackoff(attempt));
        continue;
      }

      // 成功
      this.recordSuccess(currentKey.id, this.nowFn() - startTime);
      this.lastSuccessTs = this.nowFn();
      this.pushHistory({
        ts: this.nowFn(),
        type: "success",
        keyId: currentKey.id,
        keyName: currentKey.name,
        latencyMs: this.nowFn() - startTime,
      });
      return result;
    }

    // 跳出 while = 全失败
    throw new SmartFailoverError(
      `[SmartFailover] all keys failed (attempts=${attempt}, keySwitches=${keySwitches}, lastError=${lastError?.message?.slice(0, 200) || "unknown"})`,
      attempt,
      keySwitches,
      lastErrors
    );
  }

  // ============== 状态记录 ==============

  /**
   * 记录一次失败
   * - 累加 failureCount, consecutiveFailures
   * - 连续失败 >= threshold → 熔断 (circuitOpenedAt + cooldownUntil)
   * - 已在冷却 → 延长冷却
   */
  recordFailure(keyId: string, error: Error | string | unknown): void {
    const now = this.nowFn();
    let s = this.state.get(keyId);
    if (!s) {
      s = this.makeKeyState(keyId);
      this.state.set(keyId, s);
    }
    s.failureCount++;
    s.consecutiveFailures++;
    s.lastErrorAt = now;
    s.lastErrorMsg = String(typeof error === "string" ? error : (error as any)?.message ?? error ?? "unknown").slice(0, 200);

    if (s.consecutiveFailures >= this.strategy.circuitBreaker.errorThreshold) {
      const wasOpen = s.circuitOpenedAt !== null;
      s.circuitOpenedAt = now;
      s.cooldownUntil = now + this.strategy.circuitBreaker.cooldownMs;
      if (!wasOpen) {
        s.circuitOpenCount++;
        this.pushHistory({
          ts: now,
          type: "circuit_open",
          keyId,
          error: `consecutiveFailures=${s.consecutiveFailures}, cooldownMs=${this.strategy.circuitBreaker.cooldownMs}`,
        });
      }
    }
  }

  /**
   * 记录一次成功
   * - consecutiveFailures 清零
   * - successCount++, lastUsedAt = now
   * - 熔断中 → 关闭熔断 (cooldownUntil=0, circuitOpenedAt=null)
   */
  recordSuccess(keyId: string, latencyMs: number = 0): void {
    const now = this.nowFn();
    let s = this.state.get(keyId);
    if (!s) {
      s = this.makeKeyState(keyId);
      this.state.set(keyId, s);
    }
    s.successCount++;
    s.consecutiveFailures = 0;
    s.lastUsedAt = now;
    if (s.circuitOpenedAt !== null) {
      s.circuitOpenedAt = null;
      s.cooldownUntil = 0;
      this.pushHistory({
        ts: now,
        type: "circuit_close",
        keyId,
        latencyMs,
      });
    }
  }

  /**
   * 重置熔断器
   * @param keyId 不传 = 重置所有
   */
  resetBreaker(keyId?: string): { resetCount: number; keys: string[] } {
    const keys: string[] = [];
    if (keyId) {
      const s = this.state.get(keyId);
      if (s) {
        s.consecutiveFailures = 0;
        s.circuitOpenedAt = null;
        s.cooldownUntil = 0;
        keys.push(keyId);
      }
    } else {
      for (const [k, s] of this.state.entries()) {
        s.consecutiveFailures = 0;
        s.circuitOpenedAt = null;
        s.cooldownUntil = 0;
        keys.push(k);
      }
    }
    return { resetCount: keys.length, keys };
  }

  /**
   * 强制选某 key (admin 用) — 不实际用, 只写一条 history
   * 真正"强制"是上层在 fn 外面用
   */
  forceSelectKey(keyId: string, keyName?: string): void {
    this.pushHistory({
      ts: this.nowFn(),
      type: "select",
      keyId,
      keyName,
      error: "force",
    });
  }

  // ============== 状态查询 ==============

  /** key 是否在冷却 (熔断) */
  isInCooldown(keyId: string, now: number = this.nowFn()): boolean {
    const s = this.state.get(keyId);
    if (!s || s.circuitOpenedAt === null) return false;
    return now < s.cooldownUntil;
  }

  /** 取某 key 状态 (无记录返 null) */
  getKeyState(keyId: string): KeyState | null {
    const s = this.state.get(keyId);
    if (!s) return null;
    return { ...s };
  }

  /** 完整状态 (供 admin API / debug) */
  async getStatus(): Promise<SmartFailoverStatus> {
    let keys: KeyStatus[] = [];
    if (this.keyProvider) {
      const allKeys = await this.keyProvider().catch(() => [] as ActiveKey[]);
      const usage = await this.loadUsage(allKeys).catch(() => new Map<string, UsageStats>());
      const now = this.nowFn();
      for (const k of allKeys) {
        const s = this.state.get(k.id);
        keys.push({
          keyId: k.id,
          state: s ? { ...s } : this.makeKeyState(k.id),
          inCooldown: this.isInCooldown(k.id, now),
          score: computeKeyScore(k, usage.get(k.id), now),
        });
      }
    } else {
      // 没 keyProvider → 拿 state 里所有 key
      keys = Array.from(this.state.entries()).map(([keyId, s]) => ({
        keyId,
        state: { ...s },
        inCooldown: this.isInCooldown(keyId),
      }));
    }
    return {
      strategy: { ...this.strategy, retry: { ...this.strategy.retry }, circuitBreaker: { ...this.strategy.circuitBreaker } },
      totalKeys: keys.length,
      keys,
      historyLength: this.history.length,
      history: [...this.history],
      lastSelectTs: this.lastSelectTs,
      lastSuccessTs: this.lastSuccessTs,
      lastFailureTs: this.lastFailureTs,
    };
  }

  /** 取最近 N 条 history (默认全部) */
  getHistory(limit?: number): FailoverEvent[] {
    if (limit === undefined) return [...this.history];
    if (limit <= 0) return [];
    return this.history.slice(-limit);
  }

  /** 清空 history (测试用) */
  clearHistory(): void {
    this.history = [];
    this.lastSelectTs = null;
    this.lastSuccessTs = null;
    this.lastFailureTs = null;
  }

  /** 清空所有 state (admin reset 全部) */
  clearState(): void {
    this.state.clear();
  }

  // ============== 私有 ==============

  private makeKeyState(keyId: string): KeyState {
    return {
      keyId,
      consecutiveFailures: 0,
      circuitOpenedAt: null,
      circuitOpenCount: 0,
      lastUsedAt: 0,
      lastErrorAt: null,
      lastErrorMsg: null,
      successCount: 0,
      failureCount: 0,
      cooldownUntil: 0,
    };
  }

  private async loadUsage(keys: ActiveKey[]): Promise<Map<string, UsageStats>> {
    if (this.usageProvider) {
      return await this.usageProvider(keys);
    }
    if (this.quotaProvider) {
      const all = await this.quotaProvider.getAllUsage();
      // 缺记录的 key 给默认 (新 key 假定好)
      const m = new Map<string, UsageStats>();
      for (const k of keys) {
        const u = all.get(k.id);
        m.set(k.id, u || this.defaultUsage());
      }
      return m;
    }
    // 全 fallback: 走 state 推
    return this.buildUsageFromState(keys);
  }

  private defaultUsage(): UsageStats {
    return {
      monthlyUsed: 0,
      quota: null,
      errorRate: 0,
      successCount: 0,
      failureCount: 0,
      lastUsedAt: 0,
      lastErrorAt: null,
    };
  }

  private buildUsageFromState(keys: ActiveKey[]): Map<string, UsageStats> {
    const m = new Map<string, UsageStats>();
    for (const k of keys) {
      const s = this.state.get(k.id);
      if (s) {
        const total = s.successCount + s.failureCount;
        m.set(k.id, {
          monthlyUsed: 0,
          quota: null,
          errorRate: total > 0 ? s.failureCount / total : 0,
          successCount: s.successCount,
          failureCount: s.failureCount,
          lastUsedAt: s.lastUsedAt,
          lastErrorAt: s.lastErrorAt,
        });
      } else {
        m.set(k.id, this.defaultUsage());
      }
    }
    return m;
  }

  private pushHistory(evt: FailoverEvent): void {
    this.history.push(evt);
    if (this.history.length > this.historyCap) {
      // 保留尾部 historyCap 条
      this.history = this.history.slice(-this.historyCap);
    }
  }

  private async delay(ms: number): Promise<void> {
    if (ms <= 0) return;
    await new Promise((r) => setTimeout(r, ms));
  }

  /**
   * 指数退避 + 30% jitter
   *   backoff(n) = min(maxDelay, baseDelay * 2^(n-1)) + jitter
   */
  computeBackoff(attempt: number): number {
    const base = Math.max(0, this.strategy.retry.baseDelayMs);
    const max = Math.max(base, this.strategy.retry.maxDelayMs);
    const exp = Math.min(max, base * Math.pow(2, Math.max(0, attempt - 1)));
    const jitter = this.randomFn() * 0.3 * exp;
    return Math.max(0, Math.floor(exp + jitter));
  }
}
