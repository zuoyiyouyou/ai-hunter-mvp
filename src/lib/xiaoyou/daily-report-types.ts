// AI Hunter · 小有日报 - 类型 + 常量 + 角色元信息 (M2 周任务 #1, v0.8.50+)
// D-12 阶段 3 续: daily-report.ts 841 行 拆 3 文件 - 1/3 (types 层, 0 业务逻辑)
//
// 职责: 14 类型声明 (1 type union + 13 interface) + 3 常量 (VALID_REPORT_ROLES / ROLE_HEADER_TEMPLATE / ROLE_LABEL) + 2 角色表 (ROLE_TO_USER_ID / DAILY_REPORT_TARGETS)
// 数据流: daily-report.ts 主入口 re-export 全部 → 上层 (cron route / AgentTool) import 走主入口路径
// 铁律: 0 业务逻辑, 0 函数, 0 class, 0 副作用; 仅类型 + 常量
//
// 14 类型清单 (跟原 daily-report.ts 1:1 对应):
//   1) ReportRole (type, union of 5 角色)
//   2) ProjectProgressItem (interface, 1 维项目阶段计数)
//   3) MyProjectsSection (interface, 1 维我的项目进度)
//   4) CandidateDynamicItem (interface, 2 维候选人动态条目)
//   5) CandidateDynamicsSection (interface, 2 维候选人动态汇总)
//   6) TodoSection (interface, 3 维待办)
//   7) TeamOverviewItem (interface, 4 维团队成员)
//   8) TeamOverviewSection (interface, 4 维团队总览)
//   9) SuggestionsSection (interface, 5 维今日建议)
//   10) DailyReport (interface, 完整日报)
//   11) PushResult (interface, 卡片推送结果)
//   12) GenerateReportInput (interface, 生成输入)
//   13) GenerateReportResult (interface, 生成结果)
//
// 3 常量 (5 角色元信息):
//   - VALID_REPORT_ROLES: 5 角色合法值数组
//   - ROLE_HEADER_TEMPLATE: 5 角色 → 飞书卡片 header 颜色
//   - ROLE_LABEL: 5 角色 → 中文标签
//
// 2 角色表 (cron 批跑用):
//   - ROLE_TO_USER_ID: 5 角色 → 默认 userId
//   - DAILY_REPORT_TARGETS: 5 角色完整元信息 (userId/role/phone/label)
//
// 1 个外部 import 依赖 (跟原文件一致):
//   - ../feishu-notify: PushResult 继承 FeishuNotifyResult

import type { FeishuNotifyResult } from "../feishu-notify";

// ============== 5 角色 union ==============

/** 5 角色 (跟 src/lib/data.ts TEAM_MEMBERS + prisma user.role 对齐) */
export type ReportRole = "advisor" | "leader" | "boss" | "admin" | "finance";

export const VALID_REPORT_ROLES: ReportRole[] = ["advisor", "leader", "boss", "admin", "finance"];

// ============== 5 角色元信息 (header 颜色 + 中文标签) ==============

/** 5 角色卡片 header 颜色 (CSS variable / 飞书 interactive card template) */
export const ROLE_HEADER_TEMPLATE: Record<ReportRole, "blue" | "orange" | "red" | "green" | "purple" | "grey"> = {
  advisor: "blue",    // 顾问 = 蓝 (沉稳)
  leader: "orange",   // 组长 = 橙 (行动)
  boss: "red",        // 老板 = 红 (决断)
  admin: "green",     // 管理员 = 绿 (安全)
  finance: "purple",  // 财务 = 紫 (严谨)
};

/** 5 角色中文标签 */
export const ROLE_LABEL: Record<ReportRole, string> = {
  advisor: "顾问",
  leader: "组长",
  boss: "老板",
  admin: "管理员",
  finance: "财务",
};

// ============== 1 维: 项目进度 ==============

/** 1 维: 项目阶段计数 */
export interface ProjectProgressItem {
  projectId: string;
  projectTitle: string;
  clientName: string | null;
  totalCandidates: number;
  stageCount: Record<string, number>;  // { sourced: 3, interviewing: 2, offered: 1 }
  stalled: number;                     // stalledDays > 7 的项目数
}

/** 1 维: 我的项目进度 (advisor/leader/finance 看自己的; boss/admin 看全员汇总) */
export interface MyProjectsSection {
  scope: "self" | "team";
  items: ProjectProgressItem[];
  totalsByStage: Record<string, number>;
  totalProjects: number;
  totalCandidates: number;
}

// ============== 2 维: 候选人动态 (24h) ==============

/** 1 维: 候选人动态条目 */
export interface CandidateDynamicItem {
  candidateId: string;
  candidateName: string;
  projectTitle: string | null;
  changeType: "added" | "stage_changed" | "communicated";
  detail: string;
  at: string;  // ISO
}

/** 2 维: 候选人动态汇总 */
export interface CandidateDynamicsSection {
  windowHours: number;  // 24
  added: number;        // 24h 新增
  updated: number;      // 24h stage 变
  communicated: number; // 24h 有沟通
  recent: CandidateDynamicItem[];  // 最近 5 条
}

// ============== 3 维: 待办 ==============

/** 3 维: 待办 */
export interface TodoSection {
  stalledFollowups: number;        // stalledDays > 7 的 ProjectCandidate 数
  pendingReplies: number;          // 24h 沟通后没回复的 (简化口径: last comm.direction=outbound + 没 inbound)
  overdueItems: { candidateId: string; candidateName: string; reason: string }[];
}

// ============== 4 维: 团队总览 (boss/admin) ==============

/** 4 维: 团队成员单条 */
export interface TeamOverviewItem {
  userId: string;
  name: string;
  role: string;
  activeProjects: number;
  candidates: number;
  interviewing: number;
  offered: number;
  stalled: number;
}

/** 4 维: 团队总览汇总 */
export interface TeamOverviewSection {
  scope: "team";
  members: TeamOverviewItem[];
  totals: {
    activeProjects: number;
    candidates: number;
    interviewing: number;
    offered: number;
    stalled: number;
  };
}

// ============== 5 维: 今日建议 (LLM 1-2 句) ==============

/** 5 维: 今日建议 (LLM 生成, 失败降级) */
export interface SuggestionsSection {
  text: string;
  source: "llm" | "fallback";
  confidence: number | null;
  model: string | null;
  promptTokens?: number;
  completionTokens?: number;
  error?: string;
}

// ============== 完整日报 ==============

/** 完整日报 */
export interface DailyReport {
  /** 报告日期 (YYYY-MM-DD Asia/Shanghai) */
  date: string;
  /** 接收人 userId (TEAM_MEMBERS id, u-1/u-7/u-8/u-9/u-10) */
  userId: string;
  /** 角色 */
  role: ReportRole;
  /** 角色中文标签 */
  roleLabel: string;
  /** 1 维: 我的项目进度 */
  myProjects: MyProjectsSection;
  /** 2 维: 候选人动态 */
  candidateDynamics: CandidateDynamicsSection;
  /** 3 维: 待办 */
  todos: TodoSection;
  /** 4 维: 团队总览 (boss/admin 才有, 其他 null) */
  teamOverview: TeamOverviewSection | null;
  /** 5 维: 今日建议 */
  suggestions: SuggestionsSection;
  /** 元数据 */
  generatedAt: string;
  durationMs: number;
  warnings: string[];
}

// ============== 卡片推送结果 + 生成输入/输出 ==============

/** 卡片推送结果 (继承 FeishuNotifyResult) */
export interface PushResult extends FeishuNotifyResult {
  /** 报告 JSON (推送时已生成, 即便推送失败也返) */
  report?: DailyReport;
  /** 接收人 openId */
  receiveId?: string;
  /** 重试次数 (0/1) */
  retried: number;
  /** 错误归类 */
  errorKind?: "db_error" | "llm_unavailable" | "feishu_notify_failed" | "no_data" | "unknown";
}

/** 生成日报输入 */
export interface GenerateReportInput {
  userId: string;     // u-1 / u-7 / u-8 / u-9 / u-10
  role: ReportRole;
  /** 是否跳过飞书推送 (默认 false, 即生成 + 推送) */
  skipPush?: boolean;
  /** 推送时是否重试 1 次 (默认 true) */
  retryOnFailure?: boolean;
}

/** 生成日报结果 */
export interface GenerateReportResult {
  ok: boolean;
  report?: DailyReport;
  pushResult?: PushResult;
  errorKind?: "db_error" | "llm_unavailable" | "no_data" | "unknown";
  error?: string;
}

// ============== 角色 → 飞书 open_id 映射 (Mulan 视角) ==============
//
// 维护者 (开发/部署账号) 在 5 角色视角下都是同一个人, 但为了兼容 v0.8.50.3 的
// FEISHU_AI_HUNTER_USER_OPEN_ID 默认值, 默认走由环境变量给出的接收人 open_id。
// 如果 db 里 user.feishuUserId (v0.7.57 反向通道) 存在, 优先用, 让飞书
// 消息能正确路由到该 user 的客户端.

/** 5 角色默认 userId 映射 (cron 端默认跑这 5 个) */
export const ROLE_TO_USER_ID: Record<ReportRole, string> = {
  advisor: "u-1",
  leader: "u-7",
  boss: "u-8",
  admin: "u-9",
  finance: "u-10",
};

/** 5 角色完整元信息 (cron 批跑用) */
export const DAILY_REPORT_TARGETS: { userId: string; role: ReportRole; phone: string; label: string }[] = [
  { userId: "u-1",  role: "advisor", phone: "", label: "示例用户 advisor" },
  { userId: "u-7",  role: "leader",  phone: "", label: "示例用户 leader" },
  { userId: "u-8",  role: "boss",    phone: "", label: "示例用户 boss" },
  { userId: "u-9",  role: "admin",   phone: "", label: "示例用户 admin" },
  { userId: "u-10", role: "finance", phone: "", label: "示例用户 finance" },
];
