// AI Hunter · 供给池选型规则 (2026-12-10)
//
// ============== 起因: 一次真实的生产故障 ==============
//
// 接 magpie 灾备时, 取池口径从「只取 MODEL 这一个模型」改成「跨模型取全池」
// (否则第二个供给源进不了池)。结果生产 DB 里 minimax provider 挂着**两个**
// active 模型行:
//
//   MiniMax-M3          (isDefault=false)  ← 切 M3.1-Flash 之前的遗留行
//   MiniMax-M3.1-Flash  (isDefault=true)
//
// 两行下面挂的 key 其实是**同一把 key 的重复登记** (keyCipher 字节完全相同,
// 实测指纹 f9361de2 / c6ae0656 各出现两次)。
//
// 旧代码只取 MODEL 那一个模型 ⇒ 遗留行永远不进池, 一切正常。
// 改成跨模型取全池后, 遗留行进了池; 而 model 取的是 entry.modelName
// ⇒ 主力层开始用 **MiniMax-M3** 发请求。
//
// M3 在 response_format=json_object 下会把 <think> 混进 content
// (M3.1-Flash 不会, 它把推理放独立的 reasoning_content 字段),
// 加上 /api/candidates/search 只给 800 max_tokens ⇒ think 吃光预算,
// 正文 JSON 被截断在 ~42 字符 ⇒ 502 llm_parse_failed
// (Unterminated string in JSON at position 42)。
//
// 实测证据 (生产 LLMUsage 表, 2026-12-10):
//   key=cmwx5k model=MiniMax-M3 status=ok lat=7682ms  ← 就是这行
//   (MiniMax-M3 在此之前**从未**被调用过; 历史 53 条 ok 全是 M3.1-Flash)
//
// ============== 本文件的定位 ==============
//
// **取池口径的唯一权威实现** (纯函数, 无 IO ⇒ 可被性质测试直接覆盖):
//
//   1. 每个 provider 只取它的**默认模型** (LLMModel.isDefault 的语义就是
//      「该 provider 内的默认」, 见 llm-key-manager.createLLMModel:
//      "1 个 provider 内只能 1 个 default — 先 clear 其他的")。
//      某个 provider 若一个 isDefault 都没有 ⇒ 退化取它全部 active 模型 + 告警,
//      避免配置不全时整个供给源掉线。
//
//   2. 同一个 provider 内 keyCipher 完全相同的记录只留一条。
//      重复登记 ⇒ failover 会把同一把 key 当成两把切, 白白耗掉重试次数,
//      还会让健康分被重复计数。
//
// 这两条把「magpie 接入」之前的取池口径**原样恢复**, 同时保留灾备能力。

/** 取池时关注的模型字段 */
export interface PoolModelRow {
  id: string;
  providerId: string;
  name: string;
  /** 该 provider 内的默认模型 */
  isDefault: boolean;
}

/** 取池时关注的 key 字段 */
export interface PoolKeyRow {
  id: string;
  providerId: string;
  modelId: string;
  /** 加密后的 key (同 provider 内字节相同 ⇒ 同一把 key 的重复登记) */
  keyCipher: string;
  priority: number;
}

export interface PoolSelection {
  /** 应当进入供给池的 model id */
  modelIds: Set<string>;
  /** 需要打日志的告警 (配置不完整等) */
  warnings: string[];
}

/**
 * 每个 provider 只取它的默认模型; 没有默认模型的 provider 退化取全部 active 模型。
 */
export function selectPoolModelIds(models: PoolModelRow[]): PoolSelection {
  const modelIds = new Set<string>();
  const warnings: string[] = [];
  const byProvider = new Map<string, PoolModelRow[]>();

  for (const m of models) {
    const arr = byProvider.get(m.providerId);
    if (arr) arr.push(m);
    else byProvider.set(m.providerId, [m]);
  }

  for (const [providerId, rows] of byProvider) {
    const defaults = rows.filter((r) => r.isDefault);
    if (defaults.length === 0) {
      warnings.push(
        `provider ${providerId} 没有任何 isDefault 模型, 退化使用该 provider 的全部 active 模型 ` +
          `(${rows.map((r) => r.name).join(", ")}) —— 请在管理端把主模型设为默认`,
      );
      for (const r of rows) modelIds.add(r.id);
      continue;
    }
    // 一个 provider 内理论上只有 1 个 isDefault; 万一有多个, 全部收 (不猜哪个对)
    for (const r of defaults) modelIds.add(r.id);
  }

  return { modelIds, warnings };
}

/**
 * 同一个 provider 内 keyCipher 相同 ⇒ 同一把 key 的重复登记 ⇒ 只留一条。
 *
 * 保留顺序 = 入参顺序 (调用方已按 priority 升序排好), 先到先留。
 */
export function dedupeKeysByCipher(keys: PoolKeyRow[]): {
  kept: PoolKeyRow[];
  dropped: PoolKeyRow[];
} {
  const seen = new Set<string>();
  const kept: PoolKeyRow[] = [];
  const dropped: PoolKeyRow[] = [];
  for (const k of keys) {
    const sig = `${k.providerId}::${k.keyCipher}`;
    if (seen.has(sig)) {
      dropped.push(k);
      continue;
    }
    seen.add(sig);
    kept.push(k);
  }
  return { kept, dropped };
}
