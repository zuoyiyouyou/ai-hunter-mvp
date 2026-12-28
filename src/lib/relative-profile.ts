// 相对定位 · 四维画像的「同批人里强在哪」(2026-11-30)
//
// 为什么要有这一层:
//   四维绝对分是「指标设计」的产物, 不完全是「人」的产物。
//   基础条件的子指标 (从业年限均值 89、学历 75) 整体偏松, 职业特质的软技能子指标又被证据强度压得偏紧,
//   于是每个人都长成同一个形状 —— 基础条件最高、职业特质最低。
//   实测 2026-11-27 eval-batch3 的 49 份研发架构岗样本: 两两画像形状相关均值 0.607,
//   人均四维组内 sd 只有 5.77 分。意思是随便抽两个人, "强在哪弱在哪"的结构有 60% 重合
//   (重合的来源见下面的拆解: 是所有人共享同一层常量偏移, 不是个体偏差趋同)。
//   这时 HR 读绝对分, 读到的主要是「指标松紧度」, 不是「这个人」。
//
// 本模块只做一次换算: 减同批基准均值、除基准 sd, 得到「相对同批人的位置」。
// **不重算分数、不调权重、不动等级阈值与 completeness** —— 老口径必须保持原样,
// 否则已有的等级分布和回归基线 (scripts/baselines/) 会一起崩, 而这次只想多一个视角。
//
// 实测拆解 (scripts/audit-shape-diversity.mjs, 49 份):
//   原始形状 (四维 - 本人均值) 两两相关 r̄ = 0.61
//   逐维再减人口均值 (不除 sd)         r̄ = -0.02
//   再除 sd, 即本模块的 z              r̄ =  0.01
// 也就是说: 让所有人"长得一样"的, 是四维均值之间的那层常量差 (基础 +7 / 专业 0 / 特质 -4 / 成长 -3 这类),
// 不是个体偏差彼此相似 —— 常量一减, 个体偏差之间几乎不相关。
// 所以别把这个下降读成"算法改好了": 它只是换了个参照系、把常数项去掉, 绝对分/等级/排序一律没动。
// 真正有价值的是第三节的对照: 「谁最强」从 36/3/1/0 (绝对分) 变成 8/11/13/8 (相对定位),
// 相对强在哪才成为可读信息。软肋也一并交代: 基准若偏离当前批次, 共享常量会被重新稀释进来。

export type RelativeDimensionKey = "foundation" | "expertise" | "traits" | "growth";

/** 固定顺序: shape 向量的下标含义, 两人比较时两边必须同序, 所以不允许调用方自定义 */
export const RELATIVE_DIMS: readonly RelativeDimensionKey[] = ["foundation", "expertise", "traits", "growth"];

export const RELATIVE_DIM_LABELS: Record<RelativeDimensionKey, string> = {
  foundation: "基础条件",
  expertise: "专业能力",
  traits: "职业特质",
  growth: "成长潜力",
};

export interface DimensionBaseline {
  /** 同批样本该维分数的均值 */
  mean: number;
  /** 同批样本该维分数的样本标准差 (n-1) */
  sd: number;
}

export interface RelativeBaseline {
  /** 数据来源, 写清楚是哪批样本, 否则三个月后没人知道这个基准还能不能用 */
  source: string;
  sampleSize: number;
  measuredAt: string;
  /** 重算方法: 有新样本时按这个口径重算, 不要拍脑袋改数字 */
  howToRecalibrate: string;
  dims: Record<RelativeDimensionKey, DimensionBaseline>;
}

/**
 * 人口基准: 2026-11-27 eval-batch3 的 49 份研发架构岗样本 (基准时间 2026-11-30T12:00:00+08:00 固定)。
 *
 * 硬编码常量而不是每次从数据库重算, 理由:
 *   ① 它是纯函数入参, 客户端渲染时不能去查库;
 *   ② 基准一变, 所有人 z 分数一起变, 这是需要人决定的事, 不该悄悄漂移。
 * 重算: node scripts/audit-shape-diversity.mjs 会打印当前代码算出的四维均值/sd,
 * 与本常量不一致时会提示「样本已漂移, 请复核基准」。
 */
export const DEFAULT_RELATIVE_BASELINE: RelativeBaseline = {
  source: "2026-11-27 eval-batch3 · 49 份研发架构岗样本",
  sampleSize: 49,
  measuredAt: "2026-11-30T12:00:00+08:00",
  howToRecalibrate: "用同一批缓存入参重跑 node scripts/audit-shape-diversity.mjs, 取四维 mean/sd 覆盖本常量",
  dims: {
    foundation: { mean: 75.9, sd: 3.47 },
    expertise: { mean: 68.4, sd: 4.41 },
    traits: { mean: 64.9, sd: 5.28 },
    growth: { mean: 66.0, sd: 4.09 },
  },
};

export interface RelativeDimension {
  key: RelativeDimensionKey;
  label: string;
  /** 原始维度分, null = 该维无可用数据 */
  score: number | null;
  /** 基准均值 / 基准 sd, 带出来是为了让界面能自己算 "基准 75.9±3.5" 这种说明 */
  mean: number;
  sd: number;
  /** score - mean, 单位仍是「分」, 给 HR 看最直观 */
  delta: number | null;
  /** delta / sd, 保留 2 位。单位是「几个标准差」, 跨维可比 */
  z: number | null;
  /**
   * 相对强弱排序, 1 = 最强维。
   * 并列处理: 用 competition ranking —— 同 delta 并列同名次, 后面的名次按并列数跳号 (1,1,3,4)。
   * 选择跳号而不是稠密排名 (1,1,2,3), 是因为跳号能保留「有几维比我强」这个信息,
   * HR 看到的 "第 3 强" 就是字面意思: 有 2 个维度比它强。
   * 排序用未取整的 delta, 避免四舍五入把两个不同分的人判成并列。
   */
  rank: number | null;
}

export interface RelativeProfile {
  /** 按 RELATIVE_DIMS 顺序, 四维齐全 (无数据的维 score/delta/z/rank 均为 null) */
  dimensions: RelativeDimension[];
  /** 参与计算的有效维度数 */
  validDims: number;
  /** 该候选人四维 z 的组内样本标准差 (n-1), 越大说明这个人越"偏科" */
  spread: number;
  /** 四维 z 组成的形状向量 (按 RELATIVE_DIMS 顺序), null 表示该维无数据; 可直接算两人相关 */
  shape: (number | null)[];
  /** 最强 / 最弱维 (按 delta, 仅在有数据的维里选), 无数据时为 null */
  strongest: RelativeDimensionKey | null;
  weakest: RelativeDimensionKey | null;
  /** 基准来源快照, 存下来是为了「这个 z 是对着谁算的」可追溯 */
  baseline: { source: string; sampleSize: number };
}

/** 维度输入: 只要 key + score, 故意不依赖 TalentDimension 全字段, 避免与 talent-profile 循环 import */
export interface RelativeDimensionInput {
  key: string;
  score?: number | null;
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

function sampleSd(xs: number[]): number | null {
  if (xs.length < 2) return null;
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
}

/**
 * 把四维绝对分换算成相对定位。
 *
 * 边界原则与画像引擎一致: 缺数据就是缺, 不编造 ——
 *   ① 某维 score 为 null/非有限数 → 该维 delta/z/rank 为 null, 且不参与 rank 计算;
 *   ② 有效维度 < 2 → 整体返回 null (一维的"形状"没有意义, 单维 z 也做不了跨维比较);
 *   ③ 基准 sd ≤ 0 或非法 → 该维 z 置 null (除以 0 会得到 Infinity, 不能让它流到界面)。
 */
export function buildRelativeProfile(
  dimensions: readonly RelativeDimensionInput[] | null | undefined,
  baseline: RelativeBaseline = DEFAULT_RELATIVE_BASELINE
): RelativeProfile | null {
  const byKey = new Map<string, number | null>();
  for (const d of dimensions || []) {
    if (!d || typeof d.key !== "string") continue;
    const s = d.score;
    byKey.set(d.key, typeof s === "number" && Number.isFinite(s) ? s : null);
  }

  const dims: RelativeDimension[] = RELATIVE_DIMS.map((key) => {
    const b = baseline.dims[key] || { mean: 0, sd: 0 };
    const score = byKey.has(key) ? byKey.get(key)! : null;
    const usable = score !== null && Number.isFinite(b.mean) && Number.isFinite(b.sd) && b.sd > 0;
    const delta = usable ? score! - b.mean : null;
    return {
      key,
      label: RELATIVE_DIM_LABELS[key],
      score,
      mean: b.mean,
      sd: b.sd,
      delta: delta === null ? null : round2(delta),
      z: delta === null ? null : round2(delta / b.sd),
      rank: null,
    };
  });

  const valid = dims.filter((d) => d.delta !== null);
  if (valid.length < 2) return null;

  // 排序用未取整的 delta (score - mean), 而不是展示用的 delta, 避免取整制造伪并列
  const rawDeltas = valid.map((d) => ({ key: d.key, raw: d.score! - d.mean }));
  for (const d of valid) {
    const self = rawDeltas.find((r) => r.key === d.key)!;
    d.rank = 1 + rawDeltas.filter((r) => r.raw > self.raw).length;
  }

  const zs = valid.map((d) => d.z!);
  const sorted = [...valid].sort((a, b) => b.delta! - a.delta!);

  return {
    dimensions: dims,
    validDims: valid.length,
    spread: round2(sampleSd(zs) ?? 0),
    shape: dims.map((d) => d.z),
    strongest: sorted[0]?.key ?? null,
    weakest: sorted[sorted.length - 1]?.key ?? null,
    baseline: { source: baseline.source, sampleSize: baseline.sampleSize },
  };
}

/**
 * 两人相对形状的相似度 (Pearson, 只取双方都有 z 的维度, 至少 3 维才算 ——
 * 4 维里凑 2 维算相关没有意义, 任取两维都能凑出 ±1)。
 * 返回 null 表示样本不够, 不返回 0 冒充"不相似"。
 */
export function shapeSimilarity(a: RelativeProfile | null | undefined, b: RelativeProfile | null | undefined): number | null {
  if (!a || !b) return null;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < RELATIVE_DIMS.length; i++) {
    const x = a.shape[i];
    const y = b.shape[i];
    if (typeof x === "number" && typeof y === "number") {
      xs.push(x);
      ys.push(y);
    }
  }
  if (xs.length < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
  const my = ys.reduce((s, v) => s + v, 0) / ys.length;
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < xs.length; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  return dx && dy ? round2(num / Math.sqrt(dx * dy)) : null;
}
