// AI Hunter · 评分阈值配置 (D1 工具 #5 画像匹配 5 维评分)
// 文档: 7-ai-tools-spec/v1.0-spec.md §工具 #5 (S/A/B/C 阈值)
// 用途: 集中管理 S/A/B/C 边界 + 硬性维度通过判定阈值
//       后续 admin LLM 设置面板可从 DB 读 → merge 到此 (TODO: v0.7 接入 admin settings)
//
// 设计:
//   - 默认阈值写死, 当前端用 process.env.SCORE_THRESHOLDS_JSON 可临时 override
//   - 后续接入 admin LLM settings 表后, getScoreThresholds() 会先查 DB 再 fallback env
//   - 5 维评分各自的权重来自请求体 dimensions 数组 (项目级), 不在全局配置里
//   - recommendationLevel 阈值 + 硬性不通过降级逻辑在 profile-scorer.ts 中调用

// ============== 类型定义 ==============

export type RecommendationLevel = "S" | "A" | "B" | "C";

export interface ScoreThresholds {
  /** S 级阈值 (含): weightedOverall >= sLevel → S */
  sLevel: number;
  /** A 级阈值 (含): aLevel <= weightedOverall < sLevel → A */
  aLevel: number;
  /** B 级阈值 (含): bLevel <= weightedOverall < aLevel → B */
  bLevel: number;
  /** required 维度通过的最低分 (>= 算通过); 低于此分该维度算 hard fail */
  hardFailPassThreshold: number;
  /** 硬性维度不通过时, recommendationLevel 直接降到的级别 */
  hardFailAutoLevel: RecommendationLevel;
}

// ============== 默认值 ==============

export const DEFAULT_SCORE_THRESHOLDS: ScoreThresholds = {
  sLevel: 85,        // S: >= 85
  aLevel: 70,        // A: 70-84
  bLevel: 55,        // B: 55-69
  hardFailPassThreshold: 60,  // required 维度 score >= 60 算通过
  hardFailAutoLevel: "C",     // 任一 required 不通过 → 直接 C
};

// ============== 当前实现的 getScoreThresholds ==============
// TODO (v0.7 接入 admin LLM settings):
//   1. 创建 LlmSettings 表 (workspaceId, key, value JSON)
//   2. score_thresholds 走 DB (key = 'score_thresholds')
//   3. getScoreThresholds(workspaceId?) -> 先查 DB → 再 env override → 再 default
// 当前实现: env override > default
//
// 阈值以 0-100 整数存储, 校验时强制 range 0-100

/**
 * 获取当前生效的评分阈值
 * 优先级: process.env.SCORE_THRESHOLDS_JSON > DEFAULT_SCORE_THRESHOLDS
 * @returns 完整的 ScoreThresholds
 */
export function getScoreThresholds(): ScoreThresholds {
  const override = process.env.SCORE_THRESHOLDS_JSON;
  if (override) {
    try {
      const parsed = JSON.parse(override);
      const merged = { ...DEFAULT_SCORE_THRESHOLDS, ...parsed };
      return validateThresholds(merged);
    } catch (e: any) {
      console.warn(
        `[score-config] SCORE_THRESHOLDS_JSON 解析失败, 使用默认值: ${e?.message?.slice(0, 100)}`
      );
    }
  }
  return DEFAULT_SCORE_THRESHOLDS;
}

/**
 * 校验并规范化阈值 (防御性)
 * - 所有数值字段 clamp 到 [0, 100]
 * - sLevel > aLevel > bLevel (按大小排, 错位则保持默认值)
 * - hardFailAutoLevel 必须是 S/A/B/C 之一
 */
export function validateThresholds(t: Partial<ScoreThresholds>): ScoreThresholds {
  const clamp = (n: any, min: number, max: number, fallback: number) => {
    const v = Number(n);
    if (!Number.isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, Math.round(v)));
  };
  const validLevels: RecommendationLevel[] = ["S", "A", "B", "C"];
  const level = validLevels.includes(t.hardFailAutoLevel as any)
    ? (t.hardFailAutoLevel as RecommendationLevel)
    : DEFAULT_SCORE_THRESHOLDS.hardFailAutoLevel;

  const s = clamp(t.sLevel, 0, 100, DEFAULT_SCORE_THRESHOLDS.sLevel);
  const a = clamp(t.aLevel, 0, 100, DEFAULT_SCORE_THRESHOLDS.aLevel);
  const b = clamp(t.bLevel, 0, 100, DEFAULT_SCORE_THRESHOLDS.bLevel);

  // 强制 s > a > b (错位则按 default 顺序排)
  if (!(s > a && a > b)) {
    console.warn(
      `[score-config] 阈值顺序错位 (s=${s}, a=${a}, b=${b}), 使用默认顺序`
    );
    return { ...DEFAULT_SCORE_THRESHOLDS, hardFailAutoLevel: level };
  }
  return {
    sLevel: s,
    aLevel: a,
    bLevel: b,
    hardFailPassThreshold: clamp(
      t.hardFailPassThreshold,
      0,
      100,
      DEFAULT_SCORE_THRESHOLDS.hardFailPassThreshold
    ),
    hardFailAutoLevel: level,
  };
}

// ============== 工具函数: weightedOverall → recommendationLevel ==============

/**
 * 把加权总分映射到 S/A/B/C 等级
 * 硬性维度降级由 profile-scorer.ts 在调用前处理, 这里只看分数
 *
 * @param weightedOverall 0-100 加权总分
 * @param thresholds (可选) 自定义阈值, 默认 getScoreThresholds()
 * @returns S | A | B | C
 */
export function scoreToLevel(
  weightedOverall: number,
  thresholds: ScoreThresholds = getScoreThresholds()
): RecommendationLevel {
  const score = Math.max(0, Math.min(100, Math.round(weightedOverall)));
  if (score >= thresholds.sLevel) return "S";
  if (score >= thresholds.aLevel) return "A";
  if (score >= thresholds.bLevel) return "B";
  return "C";
}

/**
 * 把 hard fail 信息合并到初步等级
 * 用法:
 *   const baseLevel = scoreToLevel(weighted);
 *   const finalLevel = applyHardFail(baseLevel, hardFailTriggered, thresholds);
 */
export function applyHardFail(
  baseLevel: RecommendationLevel,
  hardFailTriggered: boolean,
  thresholds: ScoreThresholds = getScoreThresholds()
): RecommendationLevel {
  if (!hardFailTriggered) return baseLevel;
  // 硬性不通过: 强制降到 hardFailAutoLevel (默认 C)
  // 等级排序: S > A > B > C, 如果 baseLevel 已经低于 hardFailAutoLevel 则保持
  const rank: Record<RecommendationLevel, number> = { S: 4, A: 3, B: 2, C: 1 };
  const baseRank = rank[baseLevel];
  const autoRank = rank[thresholds.hardFailAutoLevel];
  // 取较小者 (auto level 强制为下限)
  const finalRank = Math.min(baseRank, autoRank);
  return (
    Object.keys(rank).find((k) => rank[k as RecommendationLevel] === finalRank) as RecommendationLevel
  );
}
