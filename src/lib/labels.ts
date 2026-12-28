// AI Hunter · 界面中文标签字典 (2026-12-15)
//
// 起因: 复检发现近 20 处把英文枚举直接渲染到界面上 (角色 admin/advisor、
//   客户标签 PS/KA、沟通类型 call/wechat、项目阶段 sourced、搜索结果 status/stage、
//   LLM key role primary 等)。各页面各写一份映射迟早走散, 所以统一放这里。
//
// 约定:
//   - 只收「已经有一致口径」的枚举: 取值来源写在每组注释里, 不要自己发明新枚举值。
//   - 未知值原样返回 (labelOf), 没映射的值至少不会显示成 undefined。
//   - 语义色调 (Tag tone) 不在这里维护 —— 各页面的 tone 映射保持原样。

/** 角色 (User.role / UserRole.role)。口径同 admin-auth 的 ROLE_NAME_LABEL */
export const ROLE_LABEL: Record<string, string> = {
  advisor: "顾问",
  leader: "Leader",
  boss: "老板",
  admin: "管理员",
  finance: "财务",
};

/** 客户标签 (Client.tag)。口径同 admin/clients/ClientsPanel.tsx 的 TAG_OPTIONS */
export const CLIENT_TAG_LABEL: Record<string, string> = {
  KA: "KA · 重点",
  PS: "PS · 标准",
  PRO: "PRO · 主动",
  MPC: "MPC · 自营",
};

/** 客户来源 (Client.source)。schema 默认 unknown; 其余为自由文本, 不硬编中文 */
export const CLIENT_SOURCE_LABEL: Record<string, string> = {
  unknown: "未知",
};

/** 沟通记录类型 (Communication.type, schema:786-800 注释 + greet/followup 等实际写入值) */
export const COMM_TYPE_LABEL: Record<string, string> = {
  call: "电话",
  wechat: "微信",
  email: "邮件",
  meeting: "会议",
  note: "备注",
  ai_summary: "AI 摘要",
  ai_greet: "AI 打招呼",
  ai_followup: "AI 跟进",
  ai_im_trigger: "AI 即时触发",
  ai_suggest: "AI 建议",
  interview: "面试",
  email_draft: "邮件草稿",
};

/** 项目阶段 (Project.stage / ProjectCandidate.stage)。口径同 admin/projects/[id] 的 STAGE_LABEL */
export const PROJECT_STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  sourcing: "寻访中", // 2026-12-15: 库里实际出现过 (项目列表 stage 分布有 sourcing)
  recommended: "已推荐",
  screened: "已沟通",
  interviewed: "面试中",
  interviewing: "面试中", // 2026-12-15: 主流程写入的别名
  interview: "面试中", // 2026-12-15: 项目编辑页选项用的就是 interview
  negotiating: "谈薪", // 2026-12-27: 品聘借鉴 — 面试后谈薪阶段
  offered: "Offer 阶段",
  offer: "Offer 阶段", // 2026-12-15: 主流程写入的别名
  hired: "已入职",
  onJob: "在职",
  left: "离职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
};

/** 项目状态 (Project.status)。口径同 admin 与 advisor 项目详情的 PROJECT_STATUS_LABEL */
export const PROJECT_STATUS_LABEL: Record<string, string> = {
  active: "进行中",
  paused: "暂停",
  completed: "已完成",
  closed: "已关闭",
  archived: "已归档",
};

/** 候选人状态 (Candidate.status)。口径同 advisor/candidates/CandidatesFilter 的 STATUS_LABELS */
export const CANDIDATE_STATUS_LABEL: Record<string, string> = {
  active: "在库",
  passive: "看机会",
  interviewing: "面试中",
  offered: "已 Offer",
  placed: "已入职",
  archived: "归档",
};

/** LLM Key 角色 (LLMKey.role)。口径同 admin/llm-settings/modals.tsx 的选项 */
export const LLM_KEY_ROLE_LABEL: Record<string, string> = {
  primary: "主",
  secondary: "备",
  tertiary: "兜底",
};

/** 查表, 未命中返回原值 (空值统一给 "—") */
export function labelOf(map: Record<string, string>, value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return map[value] ?? value;
}
