// AI Hunter · 客户业绩分析页 (2026-12-28 报表优化项 8 新增)
//
// /reports/clients — 按客户汇总营收 / 回款 / 逾期 / 在招项目 / 推荐 / 面试 / Offer / 入职 / 合同到期。
// 口径:
//   - 按 viewer.workspaceId 隔离; 全量范围看全部客户; 非全量仅保留「maintainerId ∈ userIds」
//     或「有项目 ownerId / mainConsultantId ∈ userIds」的客户
//   - 在招项目 = 客户下属 status 为 active 的项目数
//   - 推荐 = 客户项目下的 Recommendation 数; 面试 = 客户项目下已安排场次 (不含 cancelled)
//   - Offer = 该客户下的 Offer 数 (clientId 为空的不计)
//   - 入职 = 客户项目下 stage 属已入职阶段或有 onboardDate 的项目候选人
//   - 已开票 = issued / paid 发票金额 (paid 取 paidAmount ?? amount)
//   - 已回款 = paid 发票金额 (paidAmount ?? amount)
//   - 逾期未回款 = issued 且 dueDate 已过且未回款的发票金额
//   - 合同到期 = signed 合同中 ≥ 今天的最小 endDate; 无未来到期时取最早已过期日期并标注已到期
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
  fmtDate,
} from "@/lib/reports-scope";
import { CLIENT_TAG_LABEL, labelOf } from "@/lib/labels";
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
import type { TagTone } from "@/components/ds";

export const dynamic = "force-dynamic";

/** 单客户聚合统计 */
type ClientAgg = {
  activeProjects: number;
  recommended: number;
  interviews: number;
  offers: number;
  hired: number;
  issued: number;
  paid: number;
  overdue: number;
  overdueCount: number;
  /** 未来最近到期日 (>= 今天) */
  nextContractEnd: Date | null;
  /** 最早已过期合同日 (< 今天) */
  earliestExpiredEnd: Date | null;
};

const emptyClientAgg = (): ClientAgg => ({
  activeProjects: 0,
  recommended: 0,
  interviews: 0,
  offers: 0,
  hired: 0,
  issued: 0,
  paid: 0,
  overdue: 0,
  overdueCount: 0,
  nextContractEnd: null,
  earliestExpiredEnd: null,
});

/** 视为「已入职」的项目候选阶段 */
const HIRED_STAGES = new Set(["hired", "onJob", "placed", "left"]);

/** 客户标签语义色 */
const CLIENT_TAG_TONE: Record<string, TagTone> = {
  KA: "accent",
  PRO: "info",
  MPC: "ok",
  PS: "neutral",
};

/** 主表最多展示的客户数 */
const CLIENT_TAKE = 200;

export default async function ReportsClientsPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/clients");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);

  // 客户范围: 全量 → 本工作区全部客户; 非全量 → 维护人命中, 或有项目负责人 / 主顾问命中
  const clientWhere =
    userIds !== null
      ? {
          workspaceId: viewer.workspaceId,
          OR: [
            { maintainerId: { in: userIds } },
            {
              projects: {
                some: {
                  OR: [
                    { ownerId: { in: userIds } },
                    { mainConsultantId: { in: userIds } },
                  ],
                },
              },
            },
          ],
        }
      : { workspaceId: viewer.workspaceId };

  const clients = await prisma.client.findMany({
    where: clientWhere,
    select: { id: true, name: true, tag: true },
    orderBy: { name: "asc" },
  });

  const clientIds = clients.map((c) => c.id);
  const aggByClient = new Map<string, ClientAgg>();
  for (const c of clients) aggByClient.set(c.id, emptyClientAgg());

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  if (clientIds.length > 0) {
    const [projects, offers, invoices, contracts] = await Promise.all([
      prisma.project.findMany({
        where: { workspaceId: viewer.workspaceId, clientId: { in: clientIds } },
        select: { id: true, clientId: true, status: true },
      }),
      prisma.offer.findMany({
        where: { workspaceId: viewer.workspaceId, clientId: { in: clientIds } },
        select: { clientId: true },
      }),
      prisma.invoice.findMany({
        where: { workspaceId: viewer.workspaceId, clientId: { in: clientIds } },
        select: {
          clientId: true,
          status: true,
          amount: true,
          paidAmount: true,
          dueDate: true,
        },
      }),
      prisma.contract.findMany({
        where: {
          workspaceId: viewer.workspaceId,
          clientId: { in: clientIds },
          status: "signed",
        },
        select: { clientId: true, endDate: true },
      }),
    ]);

    // 项目 → 客户映射 + 在招项目数
    const projectClient = new Map<string, string>();
    for (const p of projects) {
      if (!p.clientId) continue;
      projectClient.set(p.id, p.clientId);
      const agg = aggByClient.get(p.clientId);
      if (agg && p.status === "active") agg.activeProjects += 1;
    }

    // 推荐 / 面试 / 入职: 按客户下属项目聚合
    const projectIds = projects.map((p) => p.id);
    if (projectIds.length > 0) {
      const [recs, interviews, pcs] = await Promise.all([
        prisma.recommendation.findMany({
          where: { workspaceId: viewer.workspaceId, projectId: { in: projectIds } },
          select: { projectId: true },
        }),
        prisma.interview.findMany({
          where: {
            projectCandidate: { projectId: { in: projectIds } },
            status: { not: "cancelled" },
          },
          select: { projectCandidate: { select: { projectId: true } } },
        }),
        prisma.projectCandidate.findMany({
          where: { projectId: { in: projectIds } },
          select: { projectId: true, stage: true, onboardDate: true },
        }),
      ]);

      for (const r of recs) {
        const clientId = projectClient.get(r.projectId);
        const agg = clientId ? aggByClient.get(clientId) : undefined;
        if (agg) agg.recommended += 1;
      }

      for (const it of interviews) {
        const clientId = projectClient.get(it.projectCandidate.projectId);
        const agg = clientId ? aggByClient.get(clientId) : undefined;
        if (agg) agg.interviews += 1;
      }

      for (const pc of pcs) {
        if (!HIRED_STAGES.has(pc.stage) && pc.onboardDate == null) continue;
        const clientId = projectClient.get(pc.projectId);
        const agg = clientId ? aggByClient.get(clientId) : undefined;
        if (agg) agg.hired += 1;
      }
    }

    // Offer 数 (按 clientId 归集)
    for (const o of offers) {
      if (!o.clientId) continue;
      const agg = aggByClient.get(o.clientId);
      if (agg) agg.offers += 1;
    }

    // 发票: 已开票 / 已回款 / 逾期未回款
    for (const inv of invoices) {
      const agg = aggByClient.get(inv.clientId);
      if (!agg) continue;
      if (inv.status === "issued") {
        agg.issued += inv.amount;
        if (inv.dueDate && inv.dueDate < now) {
          agg.overdue += inv.amount;
          agg.overdueCount += 1;
        }
      } else if (inv.status === "paid") {
        const paidVal = inv.paidAmount ?? inv.amount;
        agg.issued += paidVal;
        agg.paid += paidVal;
      }
    }

    // 合同到期: 已签合同 endDate 非空, 分未来最近 / 最早已过期
    for (const ct of contracts) {
      if (!ct.clientId || !ct.endDate) continue;
      const agg = aggByClient.get(ct.clientId);
      if (!agg) continue;
      if (ct.endDate >= todayStart) {
        if (!agg.nextContractEnd || ct.endDate < agg.nextContractEnd) {
          agg.nextContractEnd = ct.endDate;
        }
      } else if (
        !agg.earliestExpiredEnd ||
        ct.endDate < agg.earliestExpiredEnd
      ) {
        agg.earliestExpiredEnd = ct.endDate;
      }
    }
  }

  // 主表排序: 已回款 desc → 已开票 desc → 客户名
  const rows = clients
    .map((client) => ({
      client,
      agg: aggByClient.get(client.id) ?? emptyClientAgg(),
    }))
    .sort(
      (a, b) =>
        b.agg.paid - a.agg.paid ||
        b.agg.issued - a.agg.issued ||
        a.client.name.localeCompare(b.client.name, "zh-CN"),
    );
  const visibleRows = rows.slice(0, CLIENT_TAKE);

  // 顶部 KPI 合计
  let totalActiveProjects = 0;
  let totalIssued = 0;
  let totalPaid = 0;
  let totalOverdue = 0;
  let totalOverdueCount = 0;
  for (const { agg } of rows) {
    totalActiveProjects += agg.activeProjects;
    totalIssued += agg.issued;
    totalPaid += agg.paid;
    totalOverdue += agg.overdue;
    totalOverdueCount += agg.overdueCount;
  }

  const truncated = rows.length > visibleRows.length;
  const tableFooter = truncated
    ? `共 ${rows.length} 个客户，仅显示已回款 / 已开票靠前的 ${visibleRows.length} 个`
    : `共 ${rows.length} 个客户`;

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="客户业绩"
        description={`按客户汇总营收、回款、逾期、在招项目与招聘漏斗（推荐 / 面试 / Offer / 入职）、合同到期 · 当前范围：${scopeLabel(scope)}`}
        actions={<ExportCsvButton filename="客户业绩" />}
      />

      <div className="ai-row">
        <NavTabs items={REPORT_TABS} active="clients" />
        <ReportScopeSwitch
          basePath="/reports/clients"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="客户数"
          value={rows.length}
          tone="info"
          hint={`当前范围：${scopeLabel(scope)}`}
        />
        <StatTile label="在招项目合计" value={totalActiveProjects} />
        <StatTile label="已开票合计" value={fmtMoney(totalIssued)} />
        <StatTile label="已回款合计" value={fmtMoney(totalPaid)} tone="ok" />
        <StatTile
          label="逾期未回款合计"
          value={fmtMoney(totalOverdue)}
          tone="danger"
          hint={`${totalOverdueCount} 笔逾期发票`}
        />
      </div>

      <div className="ai-stack">
        <Card>
          <CardHeader
            title="客户业绩汇总"
            extra={
              <Tag tone="accent" size="sm">
                {rows.length} 个客户
              </Tag>
            }
          />
          <CardBody>
            <div className="ai-muted">
              口径：客户范围 = 当前查看范围（全量看全部客户；团队 / 我的仅保留维护人属于范围内成员、或范围内成员担任项目负责人 / 主顾问的客户）。在招项目 = 该客户下属进行中项目数；推荐 = 客户项目下的推荐记录数；面试 = 客户项目下已安排场次（不含取消）；Offer = 该客户下的 Offer 数；入职 = 客户项目下候选人处于已入职阶段或有入职日期。已开票 = 已开票与已回款发票金额（已回款取实收金额）；已回款 = 已回款发票实收金额；逾期未回款 = 已开票且已过预计收款日仍未回款的发票金额。合同到期 = 已签署合同中不早于今天的最早到期日；无未来到期合同时展示最早已过期日期并标注已到期。
            </div>

            {visibleRows.length === 0 ? (
              <EmptyState
                title="暂无客户数据"
                description="当前查看范围内还没有客户，切换查看范围或新建客户后再回来查看。"
              />
            ) : (
              <DataTable
                flush
                minWidth={1200}
                footer={tableFooter}
                head={
                  <>
                    <th>客户</th>
                    <th>标签</th>
                    <th>在招项目</th>
                    <th>推荐</th>
                    <th>面试</th>
                    <th>Offer</th>
                    <th>入职</th>
                    <th>已开票</th>
                    <th>已回款</th>
                    <th>逾期未回款</th>
                    <th>合同到期</th>
                  </>
                }
              >
                {visibleRows.map(({ client, agg }) => {
                  const contractEnd = agg.nextContractEnd ?? agg.earliestExpiredEnd;
                  const contractExpired =
                    !agg.nextContractEnd && agg.earliestExpiredEnd != null;
                  return (
                    <tr key={client.id}>
                      <td data-label="客户">
                        <Link
                          href={`/advisor/clients/${client.id}`}
                          className="ai-cell-title"
                        >
                          {client.name}
                        </Link>
                      </td>
                      <td data-label="标签">
                        <Tag tone={CLIENT_TAG_TONE[client.tag] ?? "neutral"} size="sm">
                          {labelOf(CLIENT_TAG_LABEL, client.tag)}
                        </Tag>
                      </td>
                      <td data-label="在招项目">{agg.activeProjects}</td>
                      <td data-label="推荐">{agg.recommended}</td>
                      <td data-label="面试">{agg.interviews}</td>
                      <td data-label="Offer">{agg.offers}</td>
                      <td data-label="入职">{agg.hired}</td>
                      <td data-label="已开票">{fmtMoney(agg.issued)}</td>
                      <td data-label="已回款">{fmtMoney(agg.paid)}</td>
                      <td data-label="逾期未回款">
                        {agg.overdue > 0 ? (
                          <Tag
                            tone="danger"
                            size="sm"
                            title={`${agg.overdueCount} 笔逾期未回款`}
                          >
                            {fmtMoney(agg.overdue)}
                          </Tag>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td data-label="合同到期">
                        {contractEnd ? (
                          <>
                            {fmtDate(contractEnd)}
                            {contractExpired ? (
                              <>
                                {" "}
                                <Tag tone="warn" size="sm">
                                  已到期
                                </Tag>
                              </>
                            ) : null}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
