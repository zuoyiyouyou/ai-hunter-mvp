// AI Hunter · Pipeline 阶段 / 漏斗 / 分类公共口径 (2026-12-27, 品聘借鉴)
//
// 背景: 原来阶段标签/色调散落在 5+ 个文件里, 新加「谈薪」或改看板列都要挨个改。
// 这里收敛成单一真值源, 新页面 (跨项目 Pipeline / 流程看板 / 团队漏斗) 和旧看板共用。
//
// 口径:
//   - 阶段顺序: sourced → recommended → screened → interview → negotiating → offered → hired → onJob
//   - 旁路阶段: left / paused / rejected / closed (不进主流程 rank)
//   - 漏斗 10 列 (对齐品聘): 推荐 / 一面 / 二面 / 多面 / 终试 / 谈薪 / Offer / 逾期未入职 / 入职[保证期中] / 过保
//   - 个人分类 11 类 (对齐品聘): 我的未推荐 / 我的推荐客户 / 我的面试 / 我的终试 / 我的 Offer /
//     我的逾期未入职 / 我的入职 / 我的过保证期 / 我的没过保证期 / 我的淘汰 / 所有人选[进展中]

import type { TagTone } from "@/components/ds/Tag";

/** 全部合法 stage (含新增 谈薪 negotiating + 离职 left) */
export const PIPELINE_STAGE_KEYS = [
  "sourced",
  "recommended",
  "screened",
  "interview",
  "negotiating",
  "offered",
  "hired",
  "onJob",
  "left",
  "paused",
  "rejected",
  "closed",
] as const;

export const PIPELINE_STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  recommended: "已推荐",
  screened: "已沟通",
  interview: "面试中",
  negotiating: "谈薪",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  left: "离职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
};

export const PIPELINE_STAGE_TONE: Record<string, TagTone> = {
  sourced: "neutral",
  recommended: "info",
  screened: "info",
  interview: "warn",
  negotiating: "accent",
  offered: "accent",
  hired: "ok",
  onJob: "ok",
  left: "neutral",
  paused: "warn",
  rejected: "danger",
  closed: "neutral",
};

/** 看板列头分隔线用色 (只用设计系统 token) */
export const PIPELINE_STAGE_COLOR: Record<string, string> = {
  sourced: "var(--ds-text-3)",
  recommended: "var(--ds-accent-ink)",
  screened: "var(--ds-accent)",
  interview: "var(--ds-warn-ink)",
  negotiating: "var(--ds-accent)",
  offered: "var(--ds-accent)",
  hired: "var(--ds-ok-ink)",
  onJob: "var(--ds-ok-ink)",
  left: "var(--ds-text-3)",
  paused: "var(--ds-text-3)",
  rejected: "var(--ds-danger-ink)",
  closed: "var(--ds-text-3)",
};

/** 主流程 (进展中) 阶段 —— 与 pipeline-progress.FLOW_STAGE_ORDER 同口径 */
export const AGING_ACTIVE_STAGES = [
  "sourced",
  "recommended",
  "screened",
  "interview",
  "negotiating",
  "offered",
  "hired",
  "onJob",
] as const;

/** 旧数据别名 → 现行 stage */
export const PIPELINE_STAGE_ALIASES: Record<string, string> = {
  sourcing: "sourced",
  contacted: "screened",
  communicated: "screened",
  interviewed: "interview",
  interviewing: "interview",
  offer: "offered",
  placed: "hired",
};

export function normalizePipelineStage(raw: string | null | undefined): string {
  const s = String(raw || "").trim();
  if (!s) return "sourced";
  return PIPELINE_STAGE_ALIASES[s] || s;
}

export function pipelineStageLabel(stage: string | null | undefined): string {
  const s = normalizePipelineStage(stage);
  return PIPELINE_STAGE_LABEL[s] || s;
}

export function isActivePipelineStage(stage: string | null | undefined): boolean {
  return (AGING_ACTIVE_STAGES as readonly string[]).includes(normalizePipelineStage(stage));
}

// ============== 漏斗 10 列 (品聘「Pipeline 流程看板」同款) ==============

export const FUNNEL_COLUMNS = [
  { key: "recommended", label: "推荐" },
  { key: "interview_1", label: "一面" },
  { key: "interview_2", label: "二面" },
  { key: "interview_multi", label: "多面" },
  { key: "interview_final", label: "终试" },
  { key: "negotiating", label: "谈薪" },
  { key: "offered", label: "Offer" },
  { key: "overdue_onboard", label: "逾期未入职" },
  { key: "hired", label: "入职[保证期中]" },
  { key: "onJob", label: "过保" },
] as const;

export type FunnelColumnKey = (typeof FUNNEL_COLUMNS)[number]["key"];

export interface FunnelInput {
  stage: string | null | undefined;
  /** 最新一轮面试的轮次 (1=初试 2=复试 3=终试 4=HR面 5=其他); 没有面试记录传 null */
  latestRound?: number | null;
  /** Offer 已接受且预计入职日已过、但还没入职 */
  overdueOnboard?: boolean;
}

/** 把一条 ProjectCandidate 归到漏斗的哪一列 (不在漏斗里返 null) */
export function funnelColumnOf(input: FunnelInput): FunnelColumnKey | null {
  const stage = normalizePipelineStage(input.stage);
  if (stage === "recommended" || stage === "screened") return "recommended";
  if (stage === "interview") {
    const r = Number(input.latestRound);
    if (r === 2) return "interview_2";
    if (r === 3) return "interview_final";
    if (Number.isFinite(r) && r >= 4) return "interview_multi";
    return "interview_1";
  }
  if (stage === "negotiating") return "negotiating";
  if (stage === "offered") return input.overdueOnboard ? "overdue_onboard" : "offered";
  if (stage === "hired") return "hired";
  if (stage === "onJob") return "onJob";
  return null;
}

// ============== 个人分类 11 类 (品聘「Pipeline」左侧分类同款) ==============

export const PIPELINE_CATEGORY_KEYS = [
  "unrecommended",
  "recommended",
  "interview",
  "final_interview",
  "offer",
  "overdue_onboard",
  "hired",
  "passed_probation",
  "failed_probation",
  "rejected",
  "all_active",
] as const;

export type PipelineCategoryKey = (typeof PIPELINE_CATEGORY_KEYS)[number];

export const PIPELINE_CATEGORY_LABEL: Record<PipelineCategoryKey, string> = {
  unrecommended: "我的未推荐",
  recommended: "我的推荐客户",
  interview: "我的面试",
  final_interview: "我的终试",
  offer: "我的 Offer",
  overdue_onboard: "我的逾期未入职",
  hired: "我的入职",
  passed_probation: "我的过保证期",
  failed_probation: "我的没过保证期",
  rejected: "我的淘汰",
  all_active: "所有人选[进展中]",
};

export interface CategoryInput extends FunnelInput {
  outcome?: string | null;
}

/**
 * 一条 ProjectCandidate 属于哪一个个人分类 (互斥; 不在任何分类返 null)。
 * all_active 不是互斥分类 —— 由 isActivePipelineStage() 单独统计。
 */
export function pipelineCategoryOf(input: CategoryInput): Exclude<PipelineCategoryKey, "all_active"> | null {
  const stage = normalizePipelineStage(input.stage);
  if (stage === "rejected") return "rejected";
  if (stage === "left" && input.outcome === "failed_probation") return "failed_probation";
  if (input.overdueOnboard) return "overdue_onboard";
  if (stage === "sourced") return "unrecommended";
  if (stage === "recommended" || stage === "screened") return "recommended";
  if (stage === "interview") {
    const r = Number(input.latestRound);
    return Number.isFinite(r) && r >= 3 ? "final_interview" : "interview";
  }
  if (stage === "negotiating" || stage === "offered") return "offer";
  if (stage === "hired") return "hired";
  if (stage === "onJob") return "passed_probation";
  return null;
}

// ============== 逾期未入职判定 (与 /post-hire 同口径) ==============

export interface OfferLite {
  status?: string | null;
  startDate?: Date | string | null;
}

/** Offer 已接受 + 有预计入职日期且已过 + 尚未入职 (hired/onJob) */
export function isOfferOverdueOnboard(
  stage: string | null | undefined,
  offer: OfferLite | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!offer) return false;
  if (String(offer.status || "") !== "accepted") return false;
  if (!offer.startDate) return false;
  const startMs = new Date(offer.startDate).getTime();
  if (!Number.isFinite(startMs) || startMs >= now.getTime()) return false;
  const s = normalizePipelineStage(stage);
  if (s === "hired" || s === "onJob") return false;
  return true;
}
