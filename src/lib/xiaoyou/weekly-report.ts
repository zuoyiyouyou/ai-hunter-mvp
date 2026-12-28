// AI Hunter · 小有周报 (M2 周任务 #4, v0.8.50+)
// D-12 阶段 3 续: weekly-report.ts 681 行 拆 3 文件 - 3/3 (主入口, re-export 全部)
//
// 职责: 6 维业务总览 (7 天窗口, 每周五 17:00 推), 复用 daily-report 90% 逻辑
// 跟 M2-#1 daily-report 区别:
//   M2-#1: 5 维 24h × 5 角色, 早 8 点推
//   M2-#4: 6 维 7d × 1 角色 (boss/admin), 周五 17 点推
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - weekly-report.ts (本文件, ~90 行): re-export 全部
//   - weekly-report-types.ts (~200 行): 11 类型 + DEFAULT_WEEKLY_TARGET
//   - weekly-report-core.ts (~530 行): 业务实现 + 6 维总览 + LLM 总结 + 飞书推送
//
// 1 个外部 import 路径不变:
//   - src/app/api/cron/xiaoyou-weekly-report/route.ts: import { ... } from "./weekly-report"

// ============== 导入 ==============

import {
  type WeekRange,
  type ProjectWeekSection,
  type CandidateWeekSection,
  type CommWeekSection,
  type OkrWeekSection,
  type TeamWeekSection,
  type WeekSuggestionSection,
  type WeeklyReport,
  type WeeklyPushResult,
  type WeeklyReportTarget,
  type GenerateWeeklyInput,
  type GenerateWeeklyResult,
  DEFAULT_WEEKLY_TARGET,
} from "./weekly-report-types";

import {
  getCurrentWeekRange,
  generateWeeklyReport,
  generateAndPushWeeklyReport,
} from "./weekly-report-core";

// ============== Re-export 1: 类型层 (11 类型 + 1 常量) ==============

export {
  type WeekRange,
  type ProjectWeekSection,
  type CandidateWeekSection,
  type CommWeekSection,
  type OkrWeekSection,
  type TeamWeekSection,
  type WeekSuggestionSection,
  type WeeklyReport,
  type WeeklyPushResult,
  type WeeklyReportTarget,
  type GenerateWeeklyInput,
  type GenerateWeeklyResult,
  DEFAULT_WEEKLY_TARGET,
};

// ============== Re-export 2: 业务层 (3 函数) ==============

export {
  getCurrentWeekRange,
  generateWeeklyReport,
  generateAndPushWeeklyReport,
};
