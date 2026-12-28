// AI Hunter · P2 #7 5 列看板 stage 定义 (v0.8.43+)
// 用途: 给老板/HR 看的简化版 Kanban, 跟 10 列 Pipeline (/advisor/projects/[id]/pipeline) 并存
// 设计原则:
//   - 极简: 5 个 stage 字符串 (sourced/contacted/interviewing/offered/placed)
//   - 不影响老 11 列 stage 数据 (sourced/recommended/screened/interview/offered/hired/onJob/left/paused/rejected/closed)
//   - 老数据走"老 stage"分组(兼容性), 新数据走"新 5 stage"分组
//   - 拖拽 PATCH 只允许这 5 个新 stage 值

export const KANBAN_STAGES = [
  "sourced",
  "contacted",
  "interviewing",
  "offered",
  "placed",
] as const;

export type KanbanStage = (typeof KANBAN_STAGES)[number];

export const KANBAN_STAGE_LABEL: Record<KanbanStage, string> = {
  sourced: "已寻访",
  contacted: "已沟通",
  interviewing: "面试中",
  offered: "Offer 阶段",
  placed: "已入职",
};

// 看板阶段色: 走设计系统 token, 不写死 hex。
// 单一强调色(蓝)留给关键里程碑(Offer), 其余阶段用语义色调。
export const KANBAN_STAGE_COLOR: Record<KanbanStage, string> = {
  sourced: "var(--ds-text-3)",
  contacted: "var(--ds-info-ink)",
  interviewing: "var(--ds-warn-ink)",
  offered: "var(--ds-accent-ink)",
  placed: "var(--ds-ok-ink)",
};

// 老 11 个 stage → 5 列看板的映射 (兼容性)
// 任何老 stage 进来都映射到 5 列之一 (放第一列兜底)
export const LEGACY_STAGE_TO_KANBAN: Record<string, KanbanStage> = {
  sourced: "sourced",
  recommended: "contacted",
  screened: "contacted",
  interview: "interviewing",
  interviewed: "interviewing",
  negotiating: "offered",
  offered: "offered",
  hired: "placed",
  onJob: "placed",
  // 以下 3 个不进 5 列, 显示为"已暂停"小角标, 或归到 sourced 兜底
  left: "sourced",
  paused: "sourced",
  rejected: "sourced",
  closed: "sourced",
};

/**
 * 5 列看板 stage → 主 Pipeline (11 态) stage 的【写时】映射 (2026-11-25 修复)
 *
 * 背景: v0.8.43 的 stage-5 PATCH 端点直接 data:{stage} 把 5 态值写进
 *       ProjectCandidate.stage, 导致主流程被污染 (实测: cand-journal-test-003
 *       被写成 "contacted", 且有 hired→contacted→sourced 的倒退记录)。
 *
 * 决策: 看板拖拽只改【展示列归属】, 落库必须用主流程合法值。
 *       映射与 LEGACY_STAGE_TO_KANBAN (读时) 互为逆运算, 保证拖完能原样读回。
 *   sourced    → sourced    (已寻访)
 *   contacted  → screened   (已沟通)
 *   interviewing → interview (面试中)
 *   offered    → offered    (Offer 阶段)
 *   placed     → hired      (已入职)
 */
export const KANBAN_STAGE_TO_PIPELINE: Record<KanbanStage, string> = {
  sourced: "sourced",
  contacted: "screened",
  interviewing: "interview",
  offered: "offered",
  placed: "hired",
};

/** 把看板 5 态翻译成主 Pipeline 合法 stage (写库前必须过这一层) */
export function kanbanStageToPipelineStage(s: KanbanStage): string {
  return KANBAN_STAGE_TO_PIPELINE[s] ?? "sourced";
}

export function isKanbanStage(s: string): s is KanbanStage {
  return KANBAN_STAGES.includes(s as KanbanStage);
}

export function mapLegacyToKanban(stage: string | null | undefined): KanbanStage {
  if (!stage) return "sourced";
  if (isKanbanStage(stage)) return stage;
  return LEGACY_STAGE_TO_KANBAN[stage] || "sourced";
}
