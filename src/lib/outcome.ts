// AI Hunter · 候选人流程结局 (outcome) 口径 (2026-12-22, 品聘借鉴)
//
// 品聘用「推荐给客户 客户淘汰」「候选人拒绝」这种拼接文本表达结局；这里拆成
// 结构化两层：stage = 流程进度，outcome = 这条流程上的业务结局（null = 进行中无结局）。
// 取值落 ProjectCandidate.outcome (String?), 原因落 outcomeReason (自由文本), 时间落 outcomeAt。
//
// 新增/改名只改这一份，API 校验、UI 标签、统计都从这里取。

import type { TagTone } from "@/components/ds/Tag";

export const OUTCOME_LABELS: Record<string, string> = {
  client_rejected: "客户淘汰",
  candidate_declined: "候选人拒绝",
  passed_waiting_interview: "通过等待面试",
  passed_probation: "通过保证期",
  failed_probation: "未通过保证期",
  other: "其他",
};

export const OUTCOME_KEYS = Object.keys(OUTCOME_LABELS);

export const OUTCOME_TONES: Record<string, TagTone> = {
  client_rejected: "danger",
  candidate_declined: "warn",
  passed_waiting_interview: "ok",
  passed_probation: "ok",
  failed_probation: "danger",
  other: "neutral",
};

export function isValidOutcome(v: unknown): v is string {
  return typeof v === "string" && Object.prototype.hasOwnProperty.call(OUTCOME_LABELS, v);
}

/** 列表/统计展示用：未命中给原值；空串给 "—" */
export function outcomeLabel(v: string | null | undefined): string {
  if (!v) return "—";
  return OUTCOME_LABELS[v] ?? v;
}
