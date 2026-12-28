// AI Hunter · 顾问效率 & 客户效率分析页 (2026-12-28 品聘借鉴 第 5 项)
//
// /reports/efficiency — 按顾问 / 按客户拆解招聘漏斗与回款效率。
// 口径:
//   - 工作区按 viewer.workspaceId 隔离; scope 决定人员范围 (mine/team/all), 由 reports-scope 统一解析
//   - 顾问效率 (全时段, 按归属人):
//       推荐 = Recommendation 按 sentById 归属
//       面试 = Interview 未取消场次, 归属 kpiUserId → project.mainConsultantId → project.ownerId
//       Offer = Offer 按 createdById 归属
//       入职 = ProjectCandidate.stage ∈ hired/onJob/placed/left 或有 onboardDate;
//              归属最新 Offer.createdById → project.mainConsultantId → project.ownerId
//       已回款 = Invoice.status = paid (金额取 paidAmount ?? amount);
//                有带 userId 的 allocation 时按分配额 (amount 或 percent 折算) 归属, 否则整笔归 requestedById
//       转化率: 推荐→面试 = 面试 / 推荐; 面试→Offer = Offer / 面试; Offer→入职 = 入职 / Offer; 分母为 0 显示 —
//   - 客户效率 (全时段):
//       客户范围同客户业绩页 (全量 = 全部客户; 非全量 = 维护人命中, 或有项目负责人 / 主顾问命中)
//       项目数 = 客户下属项目总数; 推荐 = 项目下 Recommendation 数; 面试 = 项目下未取消 Interview 场次;
//       Offer = 客户下 Offer 数 (clientId 为空不计); 入职 = 项目下已入职项目候选人数 (同客户业绩页口径)
//   - 两张表各最多展示 200 行
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + StatTile + Card + DataTable + Tag + EmptyState

import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
  getReportScopeUserIds,
  scopeLabel,
  fmtMoney,
  fmtPct,
} from "@/lib/reports-scope";
import { labelOf } from "@/lib/labels";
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

/** 表格最多展示的行数 */
const TABLE_TAKE = 200;

/** 视为「已入职」的项目候选阶段 */
const HIRED_STAGE_LIST = ["hired", "onJob", "placed", "left"];
const HIRED_STAGES = new Set(HIRED_STAGE_LIST);

const ROLE_LABEL: Record<string, string> = {
  advisor: "顾问",
  leader: "Leader",
  boss: "老板",
  admin: "管理员",
  finance: "财务",
};

/** 单个顾问的效率统计 */
type EffStats = {
  rec: number;
  interview: number;
  offer: number;
  hired: number;
  paid: number;
};

const emptyEff = (): EffStats => ({ rec: 0, interview: 0, offer: 0, hired: 0, paid: 0 });

/** 单个客户的效率统计 */
type ClientEff = {
  projects: number;
  rec: number;
  interview: number;
  offer: number;
  hired: number;
};

const emptyClientEff = (): ClientEff => ({
  projects: 0,
  rec: 0,
  interview: 0,
  offer: 0,
  hired: 0,
});

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export default async function ReportsEfficiencyPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/efficiency");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);
  const userIdSet = new Set<string>(userIds ?? []);

  // ---- 范围内顾问 ----
  const people = await prisma.user.findMany({
    where: {
      workspaceId: viewer.workspaceId,
      ...(userIds ? { id: { in: userIds } } : {}),
    },
    select: { id: true, name: true, role: true },
  });
  const peopleIdSet = new Set(people.map((p) => p.id));

  // ---- 顾问效率原始数据 ----
  const [recRows, interviewRows, offerRows, invoiceRows, hiredPcRows] = await Promise.all([
    prisma.recommendation.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        ...(userIds ? { sentById: { in: userIds } } : {}),
      },
      select: { sentById: true },
    }),
    prisma.interview.findMany({
      where: {
        status: { not: "cancelled" },
        projectCandidate: { project: { workspaceId: viewer.workspaceId } },
      },
      select: {
        kpiUserId: true,
        projectCandidate: {
          select: {
            project: { select: { ownerId: true, mainConsultantId: true } },
          },
        },
      },
    }),
    prisma.offer.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        ...(userIds ? { createdById: { in: userIds } } : {}),
      },
      select: { createdById: true, projectId: true, candidateId: true },
      orderBy: { createdAt: "desc" },
    }),
    prisma.invoice.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        status: "paid",
        ...(userIds ? { requestedById: { in: userIds } } : {}),
      },
      select: {
        requestedById: true,
        paidAmount: true,
        amount: true,
        allocations: { select: { userId: true, amount: true, percent: true } },
      },
    }),
    prisma.projectCandidate.findMany({
      where: {
        OR: [{ stage: { in: HIRED_STAGE_LIST } }, { onboardDate: { not: null } }],
        project: { workspaceId: viewer.workspaceId },
      },
      select: {
        projectId: true,
        candidateId: true,
        project: { select: { ownerId: true, mainConsultantId: true } },
      },
    }),
  ]);

  // 入职归属: 最新 Offer.createdById → project.mainConsultantId → project.ownerId
  const hiredCandidateIds = Array.from(new Set(hiredPcRows.map((pc) => pc.candidateId)));
  const latestOfferByPc = new Map<string, string>();
  if (hiredCandidateIds.length > 0) {
    const pcOffers = await prisma.offer.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        candidateId: { in: hiredCandidateIds },
      },
      select: { projectId: true, candidateId: true, createdById: true },
      orderBy: { createdAt: "desc" },
    });
    for (const o of pcOffers) {
      const key = `${o.projectId}:${o.candidateId}`;
      if (!latestOfferByPc.has(key)) latestOfferByPc.set(key, o.createdById); // 倒序首个即最新
    }
  }

  const statsByUser = new Map<string, EffStats>();
  for (const p of people) statsByUser.set(p.id, emptyEff());
  const bucketOf = (userId: string): EffStats | null => statsByUser.get(userId) ?? null;

  for (const r of recRows) {
    if (!peopleIdSet.has(r.sentById)) continue;
    const st = bucketOf(r.sentById);
    if (st) st.rec += 1;
  }

  for (const it of interviewRows) {
    const project = it.projectCandidate.project;
    const owner = it.kpiUserId || project.mainConsultantId || project.ownerId;
    if (!owner || !peopleIdSet.has(owner)) continue;
    const st = bucketOf(owner);
    if (st) st.interview += 1;
  }

  for (const o of offerRows) {
    if (!peopleIdSet.has(o.createdById)) continue;
    const st = bucketOf(o.createdById);
    if (st) st.offer += 1;
  }

  for (const pc of hiredPcRows) {
    const key = `${pc.projectId}:${pc.candidateId}`;
    const owner = latestOfferByPc.get(key) ?? pc.project.mainConsultantId ?? pc.project.ownerId;
    if (!owner || !peopleIdSet.has(owner)) continue;
    const st = bucketOf(owner);
    if (st) st.hired += 1;
  }

  // 已回款归属: 有带 userId 的 allocation 按分配额, 否则整笔归申请人
  for (const inv of invoiceRows) {
    const paidTotal = inv.paidAmount ?? inv.amount;
    const allocs = inv.allocations.filter((a) => a.userId);
    if (allocs.length === 0) {
      if (peopleIdSet.has(inv.requestedById)) {
        const st = bucketOf(inv.requestedById);
        if (st) st.paid += paidTotal;
      }
      continue;
    }
    for (const a of allocs) {
      const uid = a.userId as string;
      if (!peopleIdSet.has(uid)) continue;
      const amt = a.amount ?? (a.percent != null ? (paidTotal * a.percent) / 100 : 0);
      const st = bucketOf(uid);
      if (st) st.paid += amt;
    }
  }

  const allConsultantRows = people
    .map((p) => ({ ...p, stats: statsByUser.get(p.id) ?? emptyEff() }))
    .map((row) => ({
      ...row,
      activity: row.stats.rec + row.stats.interview + row.stats.offer + row.stats.hired,
    }))
    .sort(
      (a, b) =>
        b.activity - a.activity || compareText(a.name, b.name) || compareText(a.id, b.id),
    );
  const consultantRows = allConsultantRows.slice(0, TABLE_TAKE);

  const totals = emptyEff();
  for (const row of allConsultantRows) {
    totals.rec += row.stats.rec;
    totals.interview += row.stats.interview;
    totals.offer += row.stats.offer;
    totals.hired += row.stats.hired;
    totals.paid += row.stats.paid;
  }
  const peopleCount = allConsultantRows.length;
  const avgRec = peopleCount > 0 ? (totals.rec / peopleCount).toFixed(1) : "—";

  // ---- 客户效率 ----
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
  const aggByClient = new Map<string, ClientEff>();
  for (const c of clients) aggByClient.set(c.id, emptyClientEff());

  if (clientIds.length > 0) {
    const [projects, offers, recs, interviews, pcs] = await Promise.all([
      prisma.project.findMany({
        where: { workspaceId: viewer.workspaceId, clientId: { in: clientIds } },
        select: { id: true, clientId: true },
      }),
      prisma.offer.findMany({
        where: { workspaceId: viewer.workspaceId, clientId: { in: clientIds } },
        select: { clientId: true },
      }),
      prisma.recommendation.findMany({
        where: {
          workspaceId: viewer.workspaceId,
          project: { clientId: { in: clientIds } },
        },
        select: { projectId: true },
      }),
      prisma.interview.findMany({
        where: {
          status: { not: "cancelled" },
          projectCandidate: {
            project: { workspaceId: viewer.workspaceId, clientId: { in: clientIds } },
          },
        },
        select: { projectCandidate: { select: { projectId: true } } },
      }),
      prisma.projectCandidate.findMany({
        where: {
          project: { workspaceId: viewer.workspaceId, clientId: { in: clientIds } },
        },
        select: { projectId: true, stage: true, onboardDate: true },
      }),
    ]);

    const projectClient = new Map<string, string>();
    for (const p of projects) {
      if (!p.clientId) continue;
      projectClient.set(p.id, p.clientId);
      const agg = aggByClient.get(p.clientId);
      if (agg) agg.projects += 1;
    }

    for (const r of recs) {
      const clientId = projectClient.get(r.projectId);
      const agg = clientId ? aggByClient.get(clientId) : undefined;
      if (agg) agg.rec += 1;
    }

    for (const it of interviews) {
      const clientId = projectClient.get(it.projectCandidate.projectId);
      const agg = clientId ? aggByClient.get(clientId) : undefined;
      if (agg) agg.interview += 1;
    }

    for (const o of offers) {
      if (!o.clientId) continue;
      const agg = aggByClient.get(o.clientId);
      if (agg) agg.offer += 1;
    }

    for (const pc of pcs) {
      if (!HIRED_STAGES.has(pc.stage) && pc.onboardDate == null) continue;
      const clientId = projectClient.get(pc.projectId);
      const agg = clientId ? aggByClient.get(clientId) : undefined;
      if (agg) agg.hired += 1;
    }
  }

  const allClientRows = clients
    .map((client) => ({ client, agg: aggByClient.get(client.id) ?? emptyClientEff() }))
    .sort(
      (a, b) =>
        b.agg.rec + b.agg.interview + b.agg.offer + b.agg.hired -
          (a.agg.rec + a.agg.interview + a.agg.offer + a.agg.hired) ||
        a.client.name.localeCompare(b.client.name, "zh-CN"),
    );
  const clientRows = allClientRows.slice(0, TABLE_TAKE);

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="顾问与客户效率"
        description={`顾问招聘漏斗与回款效率 + 客户项目效率 · 当前范围：${scopeLabel(scope)}`}
        actions={<ExportCsvButton filename="效率分析" />}
      />

      <div className="ai-row pg-mb-4">
        <NavTabs items={REPORT_TABS} active="efficiency" />
        <ReportScopeSwitch
          basePath="/reports/efficiency"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="团队人均推荐"
          value={avgRec}
          tone="info"
          hint={`总推荐 ${totals.rec} · ${peopleCount} 位顾问`}
        />
        <StatTile
          label="推荐→面试转化率"
          value={fmtPct(totals.interview, totals.rec)}
          hint={`面试 ${totals.interview} / 推荐 ${totals.rec}`}
        />
        <StatTile
          label="面试→Offer 转化率"
          value={fmtPct(totals.offer, totals.interview)}
          hint={`Offer ${totals.offer} / 面试 ${totals.interview}`}
        />
        <StatTile
          label="Offer→入职转化率"
          value={fmtPct(totals.hired, totals.offer)}
          tone="ok"
          hint={`入职 ${totals.hired} / Offer ${totals.offer}`}
        />
      </div>

      <div className="ai-stack">
        <Card>
          <CardHeader
            title="顾问效率"
            description="按顾问汇总推荐、面试、Offer、入职、已回款金额与三段转化率"
            extra={
              <Tag tone="accent" size="sm">
                {allConsultantRows.length} 位顾问
              </Tag>
            }
          />
          <CardBody>
            {consultantRows.length === 0 ? (
              <EmptyState
                title="暂无顾问数据"
                description="当前查看范围内没有可统计的顾问，切换查看范围后再回来查看。"
              />
            ) : (
              <DataTable
                flush
                minWidth={1080}
                footer={`共 ${allConsultantRows.length} 位顾问${allConsultantRows.length > consultantRows.length ? `，仅显示前 ${consultantRows.length} 位` : ""} · 按推荐 + 面试 + Offer + 入职合计降序`}
                head={
                  <>
                    <th>顾问</th>
                    <th>推荐</th>
                    <th>面试</th>
                    <th>Offer</th>
                    <th>入职</th>
                    <th>已回款</th>
                    <th>推荐→面试</th>
                    <th>面试→Offer</th>
                    <th>Offer→入职</th>
                  </>
                }
              >
                {consultantRows.map((row) => (
                  <tr key={row.id}>
                    <td data-label="顾问">
                      <div className="ai-cell-title">{row.name}</div>
                      <div className="ai-cell-sub">{labelOf(ROLE_LABEL, row.role)}</div>
                    </td>
                    <td data-label="推荐">{row.stats.rec}</td>
                    <td data-label="面试">{row.stats.interview}</td>
                    <td data-label="Offer">{row.stats.offer}</td>
                    <td data-label="入职">{row.stats.hired}</td>
                    <td data-label="已回款">{fmtMoney(row.stats.paid)}</td>
                    <td data-label="推荐→面试">{fmtPct(row.stats.interview, row.stats.rec)}</td>
                    <td data-label="面试→Offer">{fmtPct(row.stats.offer, row.stats.interview)}</td>
                    <td data-label="Offer→入职">{fmtPct(row.stats.hired, row.stats.offer)}</td>
                  </tr>
                ))}
                <tr>
                  <td data-label="顾问" className="ai-cell-title">
                    合计
                  </td>
                  <td data-label="推荐" className="ai-cell-title">
                    {totals.rec}
                  </td>
                  <td data-label="面试" className="ai-cell-title">
                    {totals.interview}
                  </td>
                  <td data-label="Offer" className="ai-cell-title">
                    {totals.offer}
                  </td>
                  <td data-label="入职" className="ai-cell-title">
                    {totals.hired}
                  </td>
                  <td data-label="已回款" className="ai-cell-title">
                    {fmtMoney(totals.paid)}
                  </td>
                  <td data-label="推荐→面试" className="ai-cell-title">
                    {fmtPct(totals.interview, totals.rec)}
                  </td>
                  <td data-label="面试→Offer" className="ai-cell-title">
                    {fmtPct(totals.offer, totals.interview)}
                  </td>
                  <td data-label="Offer→入职" className="ai-cell-title">
                    {fmtPct(totals.hired, totals.offer)}
                  </td>
                </tr>
              </DataTable>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="客户效率"
            description="按客户汇总项目数、推荐、面试、Offer 与入职（客户范围同客户业绩页）"
            extra={
              <Tag tone="accent" size="sm">
                {allClientRows.length} 个客户
              </Tag>
            }
          />
          <CardBody>
            {clientRows.length === 0 ? (
              <EmptyState
                title="暂无客户数据"
                description="当前查看范围内没有可统计的客户，切换查看范围后再回来查看。"
              />
            ) : (
              <DataTable
                flush
                minWidth={860}
                footer={`共 ${allClientRows.length} 个客户${allClientRows.length > clientRows.length ? `，仅显示漏斗量靠前的 ${clientRows.length} 个` : ""} · 按推荐 + 面试 + Offer + 入职合计降序`}
                head={
                  <>
                    <th>客户</th>
                    <th>项目数</th>
                    <th>推荐</th>
                    <th>面试</th>
                    <th>Offer</th>
                    <th>入职</th>
                  </>
                }
              >
                {clientRows.map(({ client, agg }) => (
                  <tr key={client.id}>
                    <td data-label="客户" className="ai-cell-title">
                      {client.name}
                    </td>
                    <td data-label="项目数">{agg.projects}</td>
                    <td data-label="推荐">{agg.rec}</td>
                    <td data-label="面试">{agg.interview}</td>
                    <td data-label="Offer">{agg.offer}</td>
                    <td data-label="入职">{agg.hired}</td>
                  </tr>
                ))}
              </DataTable>
            )}
          </CardBody>
        </Card>

        <div className="ai-muted">
          口径：推荐按 Recommendation.sentById、面试按 kpiUserId → 项目主顾问 / 负责人、Offer 按 createdById
          归属；入职按最新 Offer 创建人 → 项目主顾问 / 负责人归属（阶段属已入职或有入职日期）；已回款取
          Offer 支付发票（paidAmount ?? amount），有带 userId 的业绩分配按分配额，否则整笔归申请人；转化率为 0
          分母时显示 —。客户效率：项目数为客户下全部项目，Offer 仅统计 clientId 归属该客户的记录，入职同客户业绩页口径。
        </div>
      </div>
    </div>
  );
}
