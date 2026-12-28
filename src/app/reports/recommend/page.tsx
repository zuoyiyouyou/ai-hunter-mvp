// AI Hunter · 推荐统计页 (2026-12-28 报表优化项 6 新增)
//
// /reports/recommend — 推荐漏斗 / 客户拒绝原因分布 / 画像反哺建议。
// 范围: ?scope=all|team|mine (非全量时按推荐人 sentById 过滤), 数据由 /api/recommendations/stats 提供。
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + RecommendStatsClient

import { redirect } from "next/navigation";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
} from "@/lib/reports-scope";
import { NavTabs, REPORT_TABS } from "@/components/NavTabs";
import { ReportScopeSwitch } from "@/components/ReportScopeSwitch";
import { ExportCsvButton } from "@/components/ExportCsvButton";
import { PageHeader } from "@/components/ds";
import RecommendStatsClient from "./RecommendStatsClient";

export const dynamic = "force-dynamic";

export default async function Page(props: { searchParams: Promise<{ scope?: string }> }) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/recommend");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="推荐统计"
        description="推荐漏斗、客户拒绝原因分布与画像反哺建议"
        actions={<ExportCsvButton filename="推荐统计" />}
      />
      <NavTabs items={REPORT_TABS} active="recommend" />
      <ReportScopeSwitch
        basePath="/reports/recommend"
        options={availableReportScopes(viewer)}
        current={scope}
      />
      <RecommendStatsClient scope={scope} />
    </div>
  );
}
