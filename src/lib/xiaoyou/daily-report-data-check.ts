// 日报「有没有数据」的唯一判定口径 (2026-11-29)
//
// 背景 (交接说明 §11 P0-1): 这个判定原来写在两个地方, 而且**不一致**——
//   - daily-report-core.ts 的 noData: 6 项业务指标 + 团队总览 (teamOverview.members.length)
//   - api/cron/xiaoyou-daily-report/route.ts 的 hasData: 只算了前 6 项, **漏了团队总览**
//
// 后果: boss / admin 的数据主要来自团队维度。团队明明有人有项目, core 会正常生成报告
// (甚至调 LLM 写建议), route 却记 hasData=false ⇒ 汇总口径 summary.withData 少报,
// 对外公布的"今天有几份日报有数据"偏低。
//
// 修法不是把 route 那段复制齐, 而是**抽成唯一函数**: 两边都调它, 以后再加维度只改一处。
// 判据保持与 core 原实现逐条一致 (改动口径会让历史对比失真)。

import type { DailyReport } from "./daily-report-types";

/** 报告里参与"有没有数据"判定的四个区块 (DailyReport 的子集, 便于测试时构造最小对象) */
export interface ReportDataShape {
  myProjects?: { totalProjects?: number | null } | null;
  candidateDynamics?: {
    added?: number | null;
    updated?: number | null;
    communicated?: number | null;
  } | null;
  todos?: { stalledFollowups?: number | null; pendingReplies?: number | null } | null;
  teamOverview?: { members?: unknown[] | null } | null;
}

/** 数字兜底: null/undefined/NaN 一律当 0 */
const n = (v: unknown): number => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};

/**
 * 报告是否有任何实质数据。
 *
 * 注意 teamOverview 这一项: 它是 boss/admin 角色的主要数据来源, 漏掉它会让团队有数据的
 * 日子被记成"无数据"。这正是 P0-1 的根因, 单测里专门钉了一条。
 */
export function reportHasData(r: ReportDataShape | null | undefined): boolean {
  if (!r) return false;
  const cd = r.candidateDynamics;
  const td = r.todos;
  return (
    n(r.myProjects?.totalProjects) > 0 ||
    n(cd?.added) > 0 ||
    n(cd?.updated) > 0 ||
    n(cd?.communicated) > 0 ||
    n(td?.stalledFollowups) > 0 ||
    n(td?.pendingReplies) > 0 ||
    n(r.teamOverview?.members?.length) > 0
  );
}

/** 便捷封装: 直接吃 DailyReport */
export function dailyReportHasData(report: DailyReport | null | undefined): boolean {
  return reportHasData(report as ReportDataShape | null | undefined);
}
