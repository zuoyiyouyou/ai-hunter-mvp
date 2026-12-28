// AI Hunter · 手动提醒任务类别 (2026-12-28 品聘借鉴第 3 项)
//
// 对齐品聘「提醒中心 / 任务」的任务类别下拉: 21 个常见猎头动作 + 其他。
// 前后端共用: API 校验 category 合法性, 页面渲染类别 Tag 与下拉选项。
// tone 为设计系统 Tag 色调名 (不等于色值), 页面直接传给 <Tag tone={...} />。
// 本文件保持纯常量 (无 prisma / 无 React), 测试可用 jiti 直接加载。

export type ReminderTagTone = "neutral" | "accent" | "ok" | "warn" | "danger" | "info";

export type ReminderCategoryDef = {
  key: string;
  label: string;
  tone: ReminderTagTone;
};

export const DEFAULT_REMINDER_CATEGORY = "other";

export const REMINDER_CATEGORIES: ReminderCategoryDef[] = [
  { key: "candidate_call", label: "候选人电话", tone: "info" },
  { key: "next_contact", label: "下次联系提醒", tone: "info" },
  { key: "expected_opportunity", label: "预计看机会时间", tone: "neutral" },
  { key: "recommend_bd", label: "推荐给BD", tone: "neutral" },
  { key: "consultant_interview", label: "顾问面试", tone: "info" },
  { key: "client_meeting", label: "客户会议", tone: "accent" },
  { key: "client_visit", label: "客户拜访", tone: "accent" },
  { key: "client_interview", label: "客户面试", tone: "accent" },
  { key: "offer", label: "Offer", tone: "ok" },
  { key: "onboard", label: "入职", tone: "ok" },
  { key: "guarantee_follow", label: "保证期跟进", tone: "warn" },
  { key: "probation_end", label: "试用期结束", tone: "warn" },
  { key: "expected_payment", label: "预计到款", tone: "accent" },
  { key: "today_plan", label: "今日计划", tone: "info" },
  { key: "work_summary", label: "工作总结", tone: "neutral" },
  { key: "video_meeting", label: "视频会议", tone: "info" },
  { key: "interview_feedback", label: "面试反馈", tone: "info" },
  { key: "key_candidate", label: "重点人选", tone: "warn" },
  { key: "wechat_chat", label: "微信聊", tone: "neutral" },
  { key: "new_job", label: "新职位发布", tone: "neutral" },
  { key: "other", label: "其他", tone: "neutral" },
];

export const REMINDER_CATEGORY_KEYS: string[] = REMINDER_CATEGORIES.map((c) => c.key);

export const REMINDER_CATEGORY_LABEL: Record<string, string> = REMINDER_CATEGORIES.reduce(
  (acc, c) => {
    acc[c.key] = c.label;
    return acc;
  },
  {} as Record<string, string>,
);

export const REMINDER_CATEGORY_TONE: Record<string, ReminderTagTone> = REMINDER_CATEGORIES.reduce(
  (acc, c) => {
    acc[c.key] = c.tone;
    return acc;
  },
  {} as Record<string, ReminderTagTone>,
);

export function isReminderCategory(key: unknown): boolean {
  return typeof key === "string" && REMINDER_CATEGORY_KEYS.includes(key.trim());
}

/** 未知/空类别回落到「其他」 */
export function normalizeReminderCategory(key: unknown): string {
  const k = typeof key === "string" ? key.trim() : "";
  return REMINDER_CATEGORY_KEYS.includes(k) ? k : DEFAULT_REMINDER_CATEGORY;
}

export type ReminderScopeKey = "mine" | "others" | "all";

export const REMINDER_SCOPES: { key: ReminderScopeKey; label: string }[] = [
  { key: "mine", label: "我的提醒" },
  { key: "others", label: "别人的提醒" },
  { key: "all", label: "所有提醒" },
];

export function normalizeReminderScope(v: unknown): ReminderScopeKey {
  return v === "mine" || v === "others" || v === "all" ? v : "all";
}

export const REMINDER_TARGET_TYPES: { value: string; label: string }[] = [
  { value: "", label: "无对象" },
  { value: "candidate", label: "候选人" },
  { value: "client", label: "客户" },
  { value: "project", label: "项目" },
];

export const REMINDER_TARGET_TYPE_KEYS: string[] = ["candidate", "client", "project"];

export const REMINDER_TARGET_TYPE_LABEL: Record<string, string> = {
  candidate: "候选人",
  client: "客户",
  project: "项目",
};
