// AI Hunter · 小有日报 (M2 周任务 #1, v0.8.50+)
// D-12 阶段 3 续: daily-report.ts 841 行 拆 3 文件 - 3/3 (主入口, re-export 全部)
//
// 职责:
//   1) 5 维数据查询 (按角色定制): 项目进度/候选人动态/待办/团队总览/今日建议
//   2) LLM 总结 "今日建议" (走 clientPool + SmartFailover)
//   3) 飞书 P1 卡片推送 (走飞书 app im/v1/messages, markdown)
//
// 5 角色映射 (TEAM_MEMBERS / prisma user):
//   u-1 advisor  → 示例号, header 蓝 (#1e3a8a)
//   u-7 leader   → 示例号, header 橙 (#b45309)
//   u-8 boss     → 示例号, header 红 (#374151)
//   u-9 admin    → 示例号, header 绿 (#15803d)
//   u-10 finance → 示例号, header 紫 (#9333ea)
//
// 错误兜底 (跨项目铁律):
//   - DB 失败: 返 db_error
//   - LLM 失败: 返 llm_unavailable (但不影响卡片生成, 今日建议降级)
//   - 飞书推送失败: 返 feishu_notify_failed (但已生成的 report 仍返 ok + report)
//   - 无数据: 返 no_data (200 + 空卡片)
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - daily-report.ts (本文件, ~95 行): re-export 全部, 拆 2 个 export block
//   - daily-report-types.ts (~240 行): 13 interface + 1 type + 3 常量 + ROLE_TO_USER_ID + DAILY_REPORT_TARGETS
//   - daily-report-core.ts (~675 行): 3 export function + 5 维 fetch + LLM 总结 + 飞书推送
//
// 1 个外部 import 路径不变 (向后兼容):
//   - src/app/api/cron/xiaoyou-daily-report/route.ts: import { ... } from "./daily-report"

// ============== 导入 ==============

import {
  // 14 类型 (1 type union + 13 interface)
  type ReportRole,
  type ProjectProgressItem,
  type MyProjectsSection,
  type CandidateDynamicItem,
  type CandidateDynamicsSection,
  type TodoSection,
  type TeamOverviewItem,
  type TeamOverviewSection,
  type SuggestionsSection,
  type DailyReport,
  type PushResult,
  type GenerateReportInput,
  type GenerateReportResult,
  // 3 常量 (5 角色元信息)
  VALID_REPORT_ROLES,
  ROLE_HEADER_TEMPLATE,
  ROLE_LABEL,
  // 2 角色表 (cron 批跑用)
  ROLE_TO_USER_ID,
  DAILY_REPORT_TARGETS,
} from "./daily-report-types";

import {
  buildDailyReportCard,
  pushDailyReportCard,
  generateAndPushDailyReport,
} from "./daily-report-core";

// ============== Re-export 1: 类型层 (14 类型 + 3 常量 + 2 表) ==============

export {
  type ReportRole,
  type ProjectProgressItem,
  type MyProjectsSection,
  type CandidateDynamicItem,
  type CandidateDynamicsSection,
  type TodoSection,
  type TeamOverviewItem,
  type TeamOverviewSection,
  type SuggestionsSection,
  type DailyReport,
  type PushResult,
  type GenerateReportInput,
  type GenerateReportResult,
  VALID_REPORT_ROLES,
  ROLE_HEADER_TEMPLATE,
  ROLE_LABEL,
  ROLE_TO_USER_ID,
  DAILY_REPORT_TARGETS,
};

// ============== Re-export 2: 业务层 (3 函数) ==============

export {
  buildDailyReportCard,
  pushDailyReportCard,
  generateAndPushDailyReport,
};
