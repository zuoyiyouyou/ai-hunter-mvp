// AI Hunter · 小有周报类型定义 (M2 周任务 #4, v0.8.50+)
// D-12 阶段 3 续: weekly-report.ts 681 行 拆 3 文件 - 1/3 (类型层)
//
// 职责: 11 个 interface + 1 个常量, 0 业务逻辑
//   - 6 维业务总览数据结构 (项目/候选人/沟通/OKR/团队/下周建议)
//   - 周报容器 (WeeklyReport) + 推送结果 (WeeklyPushResult)
//   - 推送目标配置 (WeeklyReportTarget + DEFAULT_WEEKLY_TARGET)
//   - 主入口输入输出 (GenerateWeeklyInput + GenerateWeeklyResult)
//
// 跟 M2-#1 daily-report.ts 类型层区别:
//   M2-#1: 5 维 (项目/候选人/沟通/OKR/团队) + 推送目标 (按角色)
//   M2-#4: 6 维 (加"下周建议") + 推送目标 (只 boss/admin) + 主入口 Input/Result
//
// 复用 (不修改):
//   - ../feishu-notify: FeishuNotifyResult (WeeklyPushResult 继承)

import type { FeishuNotifyResult } from "../feishu-notify";

// ============== 6 维业务总览数据结构 ==============

/** 周报日期范围 (YYYY-MM-DD 字符串) */
export interface WeekRange {
  start: string;  // 周一
  end: string;    // 周日
}

/** 1 维: 项目周报 */
export interface ProjectWeekSection {
  total: number;
  newCount: number;       // 7 天新增
  stageChanged: number;   // 7 天阶段变化
  closed: number;         // 7 天关闭
  stalled: number;        // stalledDays > 7
  topItems: { projectId: string; title: string; clientName: string | null; progress: string }[];
}

/** 2 维: 候选人周报 */
export interface CandidateWeekSection {
  total: number;
  newCount: number;
  stageChanged: number;
  interviewed: number;
  offered: number;
  placed: number;       // 入职
  topItems: { candidateId: string; name: string; company: string | null; progress: string }[];
}

/** 3 维: 沟通周报 (4 渠道) */
export interface CommWeekSection {
  total: number;
  byChannel: Record<string, number>;  // { call: 12, wechat: 8, email: 5, interview: 3 }
  byDirection: { inbound: number; outbound: number };
  avgPerDay: number;
}

/** 4 维: OKR 周报 */
export interface OkrWeekSection {
  total: number;
  activeCount: number;     // 进行中
  completedCount: number;  // 已完成
  avgProgress: number;     // 0-1
  topItems: { okrId: string; title: string; progress: number }[];
}

/** 5 维: 团队周报 (boss/admin) */
export interface TeamWeekSection {
  members: number;
  activeProjects: number;
  newCandidates: number;
  placements: number;
  topPerformers: { userId: string; name: string; kpi: string }[];
}

/** 6 维: 下周建议 (LLM) */
export interface WeekSuggestionSection {
  text: string;
  source: "llm" | "fallback";
  model: string | null;
  error?: string;
}

// ============== 周报容器 + 推送结果 ==============

/** 完整周报 */
export interface WeeklyReport {
  weekRange: WeekRange;
  userId: string;
  role: "boss" | "admin";
  roleLabel: string;
  projects: ProjectWeekSection;
  candidates: CandidateWeekSection;
  comms: CommWeekSection;
  okrs: OkrWeekSection;
  team: TeamWeekSection | null;
  suggestions: WeekSuggestionSection;
  generatedAt: string;
  durationMs: number;
  warnings: string[];
}

/** 卡片推送结果 */
export interface WeeklyPushResult extends FeishuNotifyResult {
  report?: WeeklyReport;
  receiveId?: string;
  retried: number;
  errorKind?: "db_error" | "llm_unavailable" | "no_data" | "unknown" | "feishu_notify_failed";
}

// ============== 推送目标配置 ==============

/** 周报推送目标: 默认 u-9 维护者 (boss/admin 视角) */
export interface WeeklyReportTarget {
  userId: string;
  role: "boss" | "admin";
  label: string;
}

export const DEFAULT_WEEKLY_TARGET: WeeklyReportTarget = {
  userId: "u-9",
  role: "boss",
  label: "老板",
};

// ============== 主入口输入输出 ==============

/** generateWeeklyReport 输入 */
export interface GenerateWeeklyInput {
  userId: string;
  role: "boss" | "admin";
  skipPush?: boolean;
  retryOnFailure?: boolean;
  weekRange?: WeekRange;
}

/** generateWeeklyReport 输出 */
export interface GenerateWeeklyResult {
  ok: boolean;
  report?: WeeklyReport;
  pushResult?: WeeklyPushResult;
  errorKind?: "db_error" | "llm_unavailable" | "no_data" | "unknown";
  error?: string;
}
