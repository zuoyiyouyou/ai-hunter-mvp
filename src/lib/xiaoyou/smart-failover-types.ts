// AI Hunter · M2-4 Smart Failover 核心 - 类型 (v0.8.42+)
// D-12 阶段 3 续: smart-failover.ts 842 行 拆 3 文件 - 1/3 (types)
//
// 职责: 17 个 type/interface/class 的纯类型声明 — 0 业务逻辑
// 跟 smart-failover-core.ts 配合, 主入口 smart-failover.ts re-export 全部
//
// 复用:
//   - smart-failover-core.ts: defaultClassifyError + computeKeyScore + pickKeyByHealth + DEFAULT_STRATEGY + SmartFailover class
//   - smart-failover-singleton.ts: 拿 clientPool + quotaTracker 装配
//   - quota-guard (M2-8): 平台化基础, 80%/95% 告警, 异步写 LLMUsageLog

// ============== Key 描述 ==============

/**
 * 活跃 key 描述 (从 clientPool / DB LLMKey 抽象出来, 不绑死 OpenAI client)
 * - id: 唯一 key 标识 (clientPool 用 name, DB 用 keyId)
 * - client (可选): 真实 OpenAI client, 注入后 fn 可直接 key.client.chat.completions.create
 * - 其它字段: 只读元数据, 用于日志 + 选 key + 显示
 */
export interface ActiveKey {
  id: string;
  name: string;
  keyHint?: string;
  modelName?: string;
  providerName?: string;
  baseURL: string;
  priority?: number;
  /**
   * 供给源分层 (0=主力, 1=灾备)。缺省 0。
   *
   * 2026-12-10: 接 magpie 灾备时加的。pickKeyByHealth 会**先按 tier 分层**,
   * 只在最低可用层内比健康分 —— 否则"从没失败过的灾备 key"健康分虚高
   * (0.75 vs 主力刚用过的 0.55), 会抢走主流量。详见 src/lib/llm-tier.ts。
   */
  tier?: number;
  // 注入: 单测 mock 用, 生产 clientPool 注入真实 OpenAI client
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  client?: any;
}

export interface UsageStats {
  /** 本月已用 tokens */
  monthlyUsed: number;
  /** 本月配额上限 (null = 未知) */
  quota: number | null;
  /** 错误率 0-1 (近 7 天窗口) */
  errorRate: number;
  /** 累计成功次数 */
  successCount: number;
  /** 累计失败次数 */
  failureCount: number;
  /** 上次使用 ms timestamp (0 = 从未用) */
  lastUsedAt: number;
  /** 上次失败 ms timestamp (null = 从未失败) */
  lastErrorAt: number | null;
}

export interface KeyScore {
  keyId: string;
  score: number;
  breakdown: {
    quotaRemaining: number; // 0-1
    successRate: number; // 0-1
    recency: number; // 0-1
  };
}

// ============== 错误分类 + 重试 + 熔断 ==============

export interface ClassifiedError {
  retryable: boolean;
  switchKey: boolean;
  /** 机器可读 reason, e.g. "auth_401", "rate_limit_429", "server_503", "network_ECONNREFUSED" */
  reason: string;
}

export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface CircuitBreakerPolicy {
  /** 连续失败 N 次触发熔断 */
  errorThreshold: number;
  /** 熔断冷却 ms (默认 30min) */
  cooldownMs: number;
}

export interface FailoverStrategy {
  retry: RetryPolicy;
  circuitBreaker: CircuitBreakerPolicy;
  pickKey: (keys: ActiveKey[], usage: Map<string, UsageStats>, opts?: { excludeIds?: string[] }) => ActiveKey | null;
  classifyError: (err: Error | string | unknown) => ClassifiedError;
}

// ============== 事件 + 状态 ==============

export type FailoverEventType =
  | "select"        // 选了一个 key
  | "attempt"       // 调 fn 开始
  | "success"       // fn 成功
  | "retry"         // retryable 错, 退避重试同 key
  | "switch"        // switchKey 错, 切下一个 key
  | "circuit_open"  // 熔断打开
  | "circuit_close" // 熔断关闭 (recordSuccess 触发)
  | "fail";         // 所有 key 都失败

export interface FailoverEvent {
  ts: number;
  type: FailoverEventType;
  keyId?: string;
  keyName?: string;
  attempt?: number;
  error?: string;
  latencyMs?: number;
  score?: KeyScore;
}

export interface KeyState {
  keyId: string;
  consecutiveFailures: number;
  circuitOpenedAt: number | null;
  circuitOpenCount: number;
  lastUsedAt: number;
  lastErrorAt: number | null;
  lastErrorMsg: string | null;
  successCount: number;
  failureCount: number;
  cooldownUntil: number;
}

export interface KeyStatus {
  keyId: string;
  state: KeyState;
  inCooldown: boolean;
  score?: KeyScore;
}

export interface SmartFailoverStatus {
  strategy: FailoverStrategy;
  totalKeys: number;
  keys: KeyStatus[];
  historyLength: number;
  history: FailoverEvent[];
  lastSelectTs: number | null;
  lastSuccessTs: number | null;
  lastFailureTs: number | null;
}

export class SmartFailoverError extends Error {
  attempts: number;
  keySwitches: number;
  lastErrors: Array<{ keyId: string; keyName?: string; error: string; status?: number; reason?: string }>;
  constructor(
    message: string,
    attempts: number,
    keySwitches: number,
    lastErrors: Array<{ keyId: string; keyName?: string; error: string; status?: number; reason?: string }>
  ) {
    super(message);
    this.name = "SmartFailoverError";
    this.attempts = attempts;
    this.keySwitches = keySwitches;
    this.lastErrors = lastErrors;
  }
}

// ============== Provider + Options ==============

export interface QuotaProvider {
  /** 取某 key 用量, 没记录返 null */
  getUsage(keyId: string): Promise<UsageStats | null>;
  /** 批量取 (本模块默认实现会调, 可缓存优化) */
  getAllUsage(): Promise<Map<string, UsageStats>>;
}

export interface SmartFailoverOptions {
  strategy?: Partial<FailoverStrategy>;
  /** 取活跃 key 列表 (默认 = 走 fn 注入) */
  keyProvider?: () => Promise<ActiveKey[]>;
  /** 取所有 key 用量 (默认 = 走 fn 注入) */
  usageProvider?: (keys: ActiveKey[]) => Promise<Map<string, UsageStats>>;
  /** 单次 quota provider (单 key 调用, 比 usageProvider 细) */
  quotaProvider?: QuotaProvider;
  /** 历史 buffer 上限 (默认 50) */
  historyCap?: number;
  /** 时钟注入 (测试用, 默认 Date.now) */
  now?: () => number;
  /** 随机数注入 (测试用, 默认 Math.random) */
  random?: () => number;
}

export interface ExecuteOptions {
  model?: string;
  maxRetries?: number;
  maxKeySwitches?: number;
  excludedKeyIds?: string[];
}
