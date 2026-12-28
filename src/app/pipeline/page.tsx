// AI Hunter · Pipeline 中心 (2026-12-27, 对照品聘 Pipeline 模块)
//
// 入口 /pipeline: 三个视图以 ?view= 切换
//   - 默认 / 列表: 我的 Pipeline (11 类个人分类 + 筛选 + 行内动作 + 批量淘汰 + 导出 CSV)
//   - ?view=board: 流程看板 (按顾问/按客户, 10 列漏斗)
//   - ?view=team : 团队漏斗统计 (按顾问一行 × 阶段计数)

import { redirect } from "next/navigation";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { PageHeader } from "@/components/ds";
import { NavTabs, PIPELINE_TABS } from "@/components/NavTabs";
import { loadPipelineOverview } from "@/lib/server/pipeline-overview";
import { PipelineClient } from "./PipelineClient";

export const dynamic = "force-dynamic";

type ViewKey = "list" | "board" | "team";

export default async function PipelinePage(props: {
  searchParams?: Promise<{ view?: string }>;
}) {
  const sp = (await props.searchParams) || {};
  const view: ViewKey = sp.view === "board" ? "board" : sp.view === "team" ? "team" : "list";

  const session = await getSessionFromCookiesAsync().catch(() => null);
  if (!session) redirect("/login");

  const data = await loadPipelineOverview(session);

  return (
    <div className="adv-page">
      <PageHeader
        title="Pipeline"
        description="跨项目候选人漏斗：我的 Pipeline / 流程看板 / 团队漏斗"
      />
      <div className="adv-mb-4">
        <NavTabs items={PIPELINE_TABS} active={view} />
      </div>
      <PipelineClient data={data} view={view} />
    </div>
  );
}
