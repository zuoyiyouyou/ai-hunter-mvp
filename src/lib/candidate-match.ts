// AI Hunter · 候选人画像匹配 (兼容层)
//
// ⚠️ 2026-11-27 重写: 本文件原先是 **纯 mock** — 用候选人 id 做哈希
//    (seedFromId / seededOffset) 生成 5 维分数与命中项, 与真实简历毫无关系。
//    页面曾直接展示这些伪分数, 属于对外可见的数据失真。
//
// 现在: 唯一的真实实现是 src/lib/talent-profile.ts 的四维画像引擎。
//    本文件仅保留旧的 MatchResult 形状, 供历史调用方做兼容映射;
//    所有分数都来自 TalentProfile, 无数据时返回 "数据不足", **不再生成任何假分数**。
//
// 新代码请直接用:
//   import { buildTalentProfile } from "@/lib/talent-profile";
//   import TalentProfileCard from "@/app/advisor/candidates/[id]/TalentProfileCard";
//
// 关联: src/lib/talent-profile.ts (真实现) / src/app/advisor/candidates/[id]/page.tsx

import type { TalentProfile } from "./talent-profile";

export interface MatchDimension {
  key: string;
  label: string;
  /** 权重 0-1 */
  weight: number;
  /** 0-100, null = 无数据 */
  score: number | null;
  reason: string;
}

export interface MatchHit {
  type: "hit" | "miss" | "redflag";
  text: string;
}

export interface MatchResult {
  /** 0-100, null = 数据不足 */
  total: number | null;
  level: "S" | "A" | "B" | "C" | "D" | "NA";
  levelColor: string;
  dimensions: MatchDimension[];
  hits: MatchHit[];
  misses: MatchHit[];
  redFlags: MatchHit[];
  summary: string;
  nextActions: string[];
}

const LEVEL_COLOR: Record<MatchResult["level"], string> = {
  S: "var(--success)",
  A: "var(--ds-accent)",
  B: "var(--warning)",
  C: "var(--warning)",
  D: "var(--danger)",
  NA: "var(--text-3)",
};

/**
 * 四维画像 → 旧 MatchResult 形状的兼容映射。
 *
 * @param profile buildTalentProfile 的输出
 * @returns 与旧接口同形状的结果, 分数全部来自 profile
 */
export function matchFromTalentProfile(profile: TalentProfile): MatchResult {
  const dimensions: MatchDimension[] = profile.dimensions.map((d) => ({
    key: d.key,
    label: d.label,
    weight: d.weight,
    score: d.score,
    reason: d.note || d.tags.join(" / ") || d.label,
  }));

  const hits: MatchHit[] = profile.strengths.map((s) => ({ type: "hit" as const, text: s }));
  const misses: MatchHit[] = profile.risks.map((s) => ({ type: "miss" as const, text: s }));
  const redFlags: MatchHit[] =
    profile.risks.length > 0
      ? profile.risks.map((s) => ({ type: "redflag" as const, text: s }))
      : [{ type: "redflag" as const, text: "暂未发现硬性红线" }];

  return {
    total: profile.overall,
    level: profile.level,
    levelColor: LEVEL_COLOR[profile.level],
    dimensions,
    hits,
    misses,
    redFlags,
    summary: profile.summary,
    nextActions: profile.nextActions,
  };
}

/**
 * @deprecated 2026-11-27 — 无真实画像数据时不再编造分数。
 * 请改用 buildTalentProfile + TalentProfileCard; 本函数只为尚未迁移的调用方兜底,
 * 未传 profile 时一律返回 "数据不足" (total = null), 不会生成任何假数据。
 */
export function computeMatch(_candidate?: unknown, profile?: TalentProfile): MatchResult {
  if (profile) return matchFromTalentProfile(profile);
  return {
    total: null,
    level: "NA",
    levelColor: LEVEL_COLOR.NA,
    dimensions: [],
    hits: [],
    misses: [],
    redFlags: [],
    summary:
      "未提供四维画像数据, 无法出具匹配结论。请改用 buildTalentProfile 生成画像后再渲染 (原 mock 打分逻辑已于 2026-11-27 移除)。",
    nextActions: ["先完成简历解析与工作经历录入, 再生成画像"],
  };
}
