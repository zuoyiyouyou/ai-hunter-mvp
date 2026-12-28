// AI Hunter · LLM 供给源分层 (2026-12-10)
//
// ============== 为什么需要这个文件 ==============
//
// 接入第二个供给源 (magpie) 时, 发现一个会直接破坏方案 A 的隐患:
//
//   SmartFailover 的 pickKeyByHealth 是**纯按健康分**选 key 的, 没有"主力/灾备"概念。
//   健康分 = quota_remaining×0.5 + success_rate×0.3 + recency×0.2
//
//   一把**从没被用过**的灾备 key 会得:
//     quotaRemaining = 0.5 (未知, 中性)  → 0.25
//     successRate   = 1.0 (无失败记录)  → 0.30
//     recency       = 1.0 (很久没"用")   → 0.20
//     合计                              = 0.75
//   而一把**刚用过**的主力 key:
//     quotaRemaining = 0.5 → 0.25, successRate = 1.0 → 0.30, recency ≈ 0 → 0.00
//     合计                                  = 0.55
//
//   ⇒ 灾备 key 的分数**天然高于**刚用过的��力 key。
//   ⇒ 也就是说: "只加灾备"在旧逻辑下会变成"灾备立刻抢走主流量"。
//
// ============== 本文件的定位 ==============
//
// **唯一权威的供给源分层定义**: tierForProvider()
//
//   tier 0 = 主力 (默认使用)
//   tier 1 = 灾备 (只有主力层全部不可用时才启用)
//
// ============== 为什么用「显式映射 + 默认灾备」而不是改 schema ==============
//
// 1. 改 LLMKey/LLMModel 表加 tier 字段 ⇒ 要走 schema-deploy.sh 四道护栏 +
//    生产演练, 风险和耗时都大得多。而分层是**部署配置**, 不是业务数据。
// 2. **默认安全**: 没登记过的 provider 一律 tier 1 (灾备)。
//    以后再接第三个供给源时, 默认不会抢流量 —— 要当主力必须显式登记。
//    这比"默认主力"安全得多 (配置漏了的后果从"抢占主流量"变成"暂时用不到")。
//
// ============== 语义 ==============
//
// tier 是**按 provider** 定的, 不是按 key:
//   - 同一个 provider 下的多把 key 是平级 failover (primary/secondary)
//   - 不同 provider 之间才是主力 vs 灾备的关系
//   这样切模型、切 provider 时不用重新排 key 的优先级。

/**
 * provider 名 → tier。
 *
 * 约定: provider 名要和 DB 里 LLMProvider.name 一致 (小写下划线)。
 *   minimax = 主力 (直连 MiniMax, 生产唯一的主力供给)
 *   magpie  = 灾备 (2026-12-10 接入: magpie 网关, 背后是 workbuddy / trae-cn 等
 *             **与 MiniMax 完全独立的额度池** ⇒ 这才是真正的冗余)
 */
export const PROVIDER_TIER: Record<string, number> = {
  minimax: 0,
  magpie: 1,
};

/** 未登记的 provider 一律当灾备 (默认安全: 新增供给源不会意外抢主流量) */
export const DEFAULT_PROVIDER_TIER = 1;

/** 取某个 provider 的 tier */
export function tierForProvider(providerName?: string | null): number {
  if (!providerName) return DEFAULT_PROVIDER_TIER;
  const t = PROVIDER_TIER[providerName];
  return typeof t === "number" ? t : DEFAULT_PROVIDER_TIER;
}

/** 是否是主力层 */
export function isPrimaryProvider(providerName?: string | null): boolean {
  return tierForProvider(providerName) === 0;
}

/**
 * 有效模型名 (2026-12-10)
 *
 * 背景: 供给池里有多个供给源, 每个供给源能调的模型名不同:
 *   - 主力层 (tier 0) = MiniMax ⇒ 模型名以 src/lib/llm-model.ts 为**唯一来源**
 *     (这与接入 magpie 之前的行为完全一致: 那时所有请求都用全局 MODEL)。
 *   - 灾备层 (tier 1) = magpie 等 ⇒ 必须用它自己的模型名
 *     (如 workbuddy/deepseek-v4.1-flash)。拿 MiniMax 的模型名去请求 magpie ⇒ 必然失败。
 *
 * 未标 tier 的 entry 视为主力层 (向后兼容: .env 兜底 entry 没有 tier)。
 *
 * 这条规则同时兜住一个真实故障: DB 里挂着一个陈旧的模型行时,
 * 主力层不会被它拖去请求旧模型 (那会让 json_object 模式下的输出被 <think> 截断)。
 */
export function effectiveModelName(
  entry: { tier?: number; modelName?: string } | null | undefined,
  canonical: string,
): string {
  const tier = entry?.tier ?? 0;
  if (tier <= 0) return canonical; // 主力层: 用唯一来源
  return entry?.modelName || canonical; // 灾备层: 用它自己的模型名
}
