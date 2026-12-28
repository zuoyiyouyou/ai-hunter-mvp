// AI Hunter · 项目统计汇总页 (2026-12-28 报表优化项 3 新增)
//
// /reports/projects — 按项目查看各阶段人数矩阵 + 推荐/面试轮次/Offer/入职/保证期/回款。
// 口径:
//   - 按 viewer.workspaceId 隔离; scope 非全量时项目按 ownerId / mainConsultantId 过滤
//   - 推荐 = Recommendation 记录数; 面试 = 已安排场次 (不含 cancelled), 按 round 分初试/复试/终试/其他
//   - Offer = Offer 记录数 (全部状态); 入职 = stage 属已入职阶段或有 onboardDate
//   - 过保 / 未过保 = ProjectCandidate.outcome (passed_probation / failed_probation)
//   - 回款 = 已到款发票金额 (paidAmount ?? amount), 按关联 Offer 所属项目归集, 一票多项目只计首个
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + StatTile + Card + DataTable + EmptyState

import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
  getReportScopeUserIds,
  scopeLabel,
  fmtMoney,
} from "@/lib/reports-scope";
import { PROJECT_STAGE_LABEL, labelOf } from "@/lib/labels";
import { NavTabs, REPORT_TABS } from "@/components/NavTabs";
import { ReportScopeSwitch } from "@/components/ReportScopeSwitch";
import { ExportCsvButton } from "@/components/ExportCsvButton";
import {
  PageHeader,
  Card,
  CardHeader,
  CardBody,
  DataTable,
  StatTile,
  Tag,
  EmptyState,
} from "@/components/ds";

export const dynamic = "force-dynamic";

/** 单项目聚合统计 */
type ProjectAgg = {
  candidates: number;
  recommended: number;
  first: number;
  second: number;
  third: number;
  other: number;
  offers: number;
  hired: number;
  passed: number;
  failed: number;
  paid: number;
};

const emptyAgg = (): ProjectAgg => ({
  candidates: 0,
  recommended: 0,
  first: 0,
  second: 0,
  third: 0,
  other: 0,
  offers: 0,
  hired: 0,
  passed: 0,
  failed: 0,
  paid: 0,
});

/** 视为「已入职」的项目候选阶段 */
const HIRED_STAGES = new Set(["hired", "onJob", "placed", "left"]);

/** 列表最多展示的项目数 */
const PROJECT_TAKE = 200;

export default async function ReportsProjectsPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/projects");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);

  // 项目范围过滤: 非全量时按 ownerId / mainConsultantId 命中当前范围用户
  const scopeWhere =
    userIds !== null
      ? { OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }] }
      : {};
  const projectWhere = { workspaceId: viewer.workspaceId, ...scopeWhere };

  const [projects, totalProjects] = await Promise.all([
    prisma.project.findMany({
      where: projectWhere,
      select: {
        id: true,
        title: true,
        ownerId: true,
        mainConsultantId: true,
        owner: { select: { name: true } },
        mainConsultant: { select: { name: true } },
        client: { select: { name: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: PROJECT_TAKE,
    }),
    prisma.project.count({ where: projectWhere }),
  ]);

  const projectIds = projects.map((p) => p.id);
  const aggByProject = new Map<string, ProjectAgg>();
  for (const p of projects) aggByProject.set(p.id, emptyAgg());

  // 全范围各阶段候选人数 (按中文阶段名合并别名)
  const stageCounts = new Map<string, number>();
  let totalCandidates = 0;
  let totalHired = 0;
  let totalPaid = 0;

  if (projectIds.length > 0) {
    const [pcs, recs, interviews, offers, invoices] = await Promise.all([
      prisma.projectCandidate.findMany({
        where: { projectId: { in: projectIds } },
        select: { projectId: true, stage: true, outcome: true, onboardDate: true },
      }),
      prisma.recommendation.findMany({
        where: { workspaceId: viewer.workspaceId, projectId: { in: projectIds } },
        select: { projectId: true },
      }),
      prisma.interview.findMany({
        where: {
          projectCandidate: { projectId: { in: projectIds } },
          status: { not: "cancelled" },
        },
        select: {
          round: true,
          status: true,
          recommendation: true,
          projectCandidate: { select: { projectId: true } },
        },
      }),
      prisma.offer.findMany({
        where: { workspaceId: viewer.workspaceId, projectId: { in: projectIds } },
        select: { projectId: true },
      }),
      prisma.invoice.findMany({
        where: { workspaceId: viewer.workspaceId, status: "paid" },
        select: {
          paidAmount: true,
          amount: true,
          offers: { select: { projectId: true } },
          offerLinks: { select: { offer: { select: { projectId: true } } } },
        },
      }),
    ]);

    // 候选人数 / 入职 / 保证期结果 / 阶段矩阵
    for (const pc of pcs) {
      const agg = aggByProject.get(pc.projectId);
      if (!agg) continue;
      agg.candidates += 1;
      totalCandidates += 1;
      const stageLabel = labelOf(PROJECT_STAGE_LABEL, pc.stage || null);
      stageCounts.set(stageLabel, (stageCounts.get(stageLabel) ?? 0) + 1);
      if (HIRED_STAGES.has(pc.stage) || pc.onboardDate != null) {
        agg.hired += 1;
        totalHired += 1;
      }
      if (pc.outcome === "passed_probation") agg.passed += 1;
      if (pc.outcome === "failed_probation") agg.failed += 1;
    }

    // 推荐数
    for (const r of recs) {
      const agg = aggByProject.get(r.projectId);
      if (agg) agg.recommended += 1;
    }

    // 面试轮次 (已排除取消场次): 1 初试 / 2 复试 / 3 终试 / 其余归其他
    for (const it of interviews) {
      const agg = aggByProject.get(it.projectCandidate.projectId);
      if (!agg) continue;
      if (it.round === 1) agg.first += 1;
      else if (it.round === 2) agg.second += 1;
      else if (it.round === 3) agg.third += 1;
      else agg.other += 1;
    }

    // Offer 数 (全部状态)
    for (const o of offers) {
      const agg = aggByProject.get(o.projectId);
      if (agg) agg.offers += 1;
    }

    // 回款: 合并 offers 与 offerLinks.offer 的 projectId 去重, 只计首个命中项目避免一票多项目重复计数
    for (const inv of invoices) {
      const rawProjectIds: string[] = [];
      for (const o of inv.offers) rawProjectIds.push(o.projectId);
      for (const link of inv.offerLinks) rawProjectIds.push(link.offer.projectId);
      const hits = Array.from(new Set(rawProjectIds))
        .filter((id) => aggByProject.has(id))
        .sort();
      if (hits.length === 0) continue;
      const target = aggByProject.get(hits[0]);
      if (!target) continue;
      const amount = inv.paidAmount ?? inv.amount;
      target.paid += amount;
      totalPaid += amount;
    }
  }

  // 阶段矩阵行: 按 label 字典顺序优先, 未知阶段追加在后, 只展示有人数的阶段
  const stageOrder: string[] = [];
  for (const label of Object.values(PROJECT_STAGE_LABEL)) {
    if (!stageOrder.includes(label)) stageOrder.push(label);
  }
  for (const label of stageCounts.keys()) {
    if (!stageOrder.includes(label)) stageOrder.push(label);
  }
  const stageRows = stageOrder
    .map((label) => ({ label, count: stageCounts.get(label) ?? 0 }))
    .filter((r) => r.count > 0);

  const truncated = totalProjects > projects.length;
  const tableFooter = truncated
    ? `共 ${totalProjects} 个项目，仅显示最近 ${projects.length} 个（按更新时间倒序）`
    : `共 ${projects.length} 个项目`;

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="项目统计"
        description={`按项目汇总候选、推荐、面试轮次、Offer、入职、保证期与回款 · 当前范围：${scopeLabel(scope)}`}
        actions={<ExportCsvButton filename="项目统计" />}
      />

      <div className="ai-row">
        <NavTabs items={REPORT_TABS} active="projects" />
        <ReportScopeSwitch
          basePath="/reports/projects"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile label="项目数" value={totalProjects} tone="info" hint={`当前范围：${scopeLabel(scope)}`} />
        <StatTile label="候选人数合计" value={totalCandidates} />
        <StatTile label="已入职合计" value={totalHired} tone="ok" />
        <StatTile label="回款合计" value={fmtMoney(totalPaid)} tone="ok" />
      </div>

      <div className="ai-stack">
        <Card>
          <CardHeader
            title="项目统计汇总"
            extra={
              <Tag tone="accent" size="sm">
                {projects.length} 个项目
              </Tag>
            }
          />
          <CardBody>
            <div className="ai-muted">
              口径：推荐数 = 推荐记录数；面试按轮次统计已安排场次（不含取消）；入职 = 已入职阶段或有入职日期；过保 / 未过保 = 候选人项目结局（通过 / 未通过保证期）；回款 = 已到款发票金额（按关联 Offer 所属项目归集，一票多项目只计首个）。
            </div>

            {projects.length === 0 ? (
              <EmptyState
                title="暂无项目"
                description="当前查看范围内还没有项目，切换查看范围或新建项目后再回来查看。"
              />
            ) : (
              <DataTable
                flush
                minWidth={1180}
                footer={tableFooter}
                head={
                  <>
                    <th>项目</th>
                    <th>客户</th>
                    <th>负责人</th>
                    <th>候选</th>
                    <th>推荐</th>
                    <th>初试</th>
                    <th>复试</th>
                    <th>终试</th>
                    <th>其他</th>
                    <th>Offer</th>
                    <th>入职</th>
                    <th>过保</th>
                    <th>未过保</th>
                    <th>回款</th>
                  </>
                }
              >
                {projects.map((p) => {
                  const agg = aggByProject.get(p.id) ?? emptyAgg();
                  return (
                    <tr key={p.id}>
                      <td data-label="项目">
                        <Link href={`/advisor/projects/${p.id}`} className="ai-cell-title">
                          {p.title}
                        </Link>
                      </td>
                      <td data-label="客户" className="ai-cell-sub">
                        {p.client?.name ?? "—"}
                      </td>
                      <td data-label="负责人" className="ai-cell-sub">
                        {p.mainConsultant?.name ?? p.owner?.name ?? "—"}
                      </td>
                      <td data-label="候选">{agg.candidates}</td>
                      <td data-label="推荐">{agg.recommended}</td>
                      <td data-label="初试">{agg.first}</td>
                      <td data-label="复试">{agg.second}</td>
                      <td data-label="终试">{agg.third}</td>
                      <td data-label="其他">{agg.other}</td>
                      <td data-label="Offer">{agg.offers}</td>
                      <td data-label="入职">{agg.hired}</td>
                      <td data-label="过保">{agg.passed}</td>
                      <td data-label="未过保">{agg.failed}</td>
                      <td data-label="回款">{fmtMoney(agg.paid)}</td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="按阶段人数矩阵"
            description="当前范围内各项目候选人的阶段分布（阶段别名已合并，如面试中 / Offer 阶段）"
            extra={
              <Tag tone="neutral" size="sm">
                {totalCandidates} 人次
              </Tag>
            }
          />
          <CardBody>
            {stageRows.length === 0 ? (
              <EmptyState title="暂无候选人阶段数据" description="当前范围内的项目下还没有候选人记录。" />
            ) : (
              <DataTable
                flush
                minWidth={480}
                head={
                  <>
                    <th>阶段</th>
                    <th>候选人数</th>
                  </>
                }
              >
                {stageRows.map((row) => (
                  <tr key={row.label}>
                    <td data-label="阶段">{row.label}</td>
                    <td data-label="候选人数">{row.count}</td>
                  </tr>
                ))}
              </DataTable>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
