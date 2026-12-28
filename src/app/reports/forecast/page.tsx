// AI Hunter · 业绩预测页 (2026-12-28 报表优化项 7 新增)
//
// /reports/forecast — 按已发出及之后的 Offer 做加权业绩预测, 分月 / 项目 / 顾问三个维度。
// 口径:
//   - 按 viewer.workspaceId 隔离; scope 非全量时 Offer 按 createdById 过滤 (服务端过滤, 不信任前端)
//   - 只统计 issued / accepted / invoiced 三种状态 (不含已关闭与草稿 Offer)
//   - 单笔预估金额: 优先承诺费用 fee > 0, 否则 年薪 salary × 费率 / 100 (费率依次取 Offer.feeRate / 项目 feeRate / 项目 feePercent)
//   - 已入职 = 同 projectId + candidateId 的 ProjectCandidate.stage 属 hired/onJob/placed/left
//   - 权重: 已入职 1.0 (确定) / accepted 或 invoiced 0.8 / issued 0.5
//   - 确定营收 = 已入职金额合计; 在谈营收 = 未入职预估金额合计 (不乘权重); 加权预测 = 预估金额 × 权重
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + StatTile + Card + DataTable + Tag + EmptyState

import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
  getReportScopeUserIds,
  scopeLabel,
  monthKeyOf,
  fmtMoney,
} from "@/lib/reports-scope";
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

/** 参与预测的 Offer 状态 */
const FORECAST_STATUSES = ["issued", "accepted", "invoiced"] as const;

/** 视为「已入职」的项目候选阶段 */
const HIRED_STAGES = new Set(["hired", "onJob", "placed", "left"]);

/** 未填预计入职日期的分组 key (排序放最后) */
const NO_DATE_KEY = "__undated__";

type ForecastOffer = {
  id: string;
  status: string;
  salary: number;
  fee: number | null;
  feeRate: number | null;
  startDate: Date | null;
  projectId: string;
  candidateId: string;
  createdById: string;
  project: {
    title: string;
    client: { name: string } | null;
    feeRate: number | null;
    feePercent: number | null;
  };
  candidate: { name: string };
  createdBy: { name: string };
};

/** 单笔预估金额: 承诺费用 fee 优先, 否则 年薪 × 费率 / 100 */
function estimateOf(o: ForecastOffer): number {
  if (o.fee != null && o.fee > 0) return o.fee;
  const rate = o.feeRate ?? o.project.feeRate ?? o.project.feePercent ?? 0;
  const salary = o.salary ?? 0;
  if (salary <= 0 || rate <= 0) return 0;
  return (salary * rate) / 100;
}

/** 加权预测金额: 已入职 100% / accepted·invoiced 80% / issued 50% */
function weightOf(o: ForecastOffer, hired: boolean): number {
  if (hired) return 1;
  if (o.status === "accepted" || o.status === "invoiced") return 0.8;
  return 0.5;
}

/** 聚合桶 */
type AggBucket = {
  offers: number;
  hired: number;
  confirmed: number;
  pipeline: number;
  weighted: number;
};

const emptyBucket = (): AggBucket => ({
  offers: 0,
  hired: 0,
  confirmed: 0,
  pipeline: 0,
  weighted: 0,
});

type MonthRow = AggBucket & { key: string; label: string };
type NamedRow = AggBucket & { key: string; name: string; client?: string | null };

export default async function ReportsForecastPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/forecast");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);

  // 1) 取当前范围内已发出及之后的 Offer
  const offers = await prisma.offer.findMany({
    where: {
      workspaceId: viewer.workspaceId,
      status: { in: [...FORECAST_STATUSES] },
      ...(userIds !== null ? { createdById: { in: userIds } } : {}),
    },
    select: {
      id: true,
      status: true,
      salary: true,
      fee: true,
      feeRate: true,
      startDate: true,
      projectId: true,
      candidateId: true,
      createdById: true,
      project: {
        select: {
          title: true,
          client: { select: { name: true } },
          feeRate: true,
          feePercent: true,
        },
      },
      candidate: { select: { name: true } },
      createdBy: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  // 2) 查这些项目+候选人对应的 ProjectCandidate 阶段, 判断是否已入职
  const projectIds = Array.from(new Set(offers.map((o) => o.projectId)));
  const candidateIds = Array.from(new Set(offers.map((o) => o.candidateId)));
  const hiredKeys = new Set<string>();
  if (projectIds.length > 0 && candidateIds.length > 0) {
    const pcs = await prisma.projectCandidate.findMany({
      where: {
        projectId: { in: projectIds },
        candidateId: { in: candidateIds },
      },
      select: { projectId: true, candidateId: true, stage: true },
    });
    for (const pc of pcs) {
      if (HIRED_STAGES.has(pc.stage)) {
        hiredKeys.add(`${pc.projectId}:${pc.candidateId}`);
      }
    }
  }

  // 3) 逐单计算预估 / 加权 / 确定 / 在谈, 并同步聚合三个维度
  let weightedTotal = 0;
  let confirmedTotal = 0;
  let pipelineTotal = 0;
  let hiredCount = 0;
  let acceptedCount = 0;
  let issuedCount = 0;

  const byMonth = new Map<string, AggBucket>();
  const byProject = new Map<string, NamedRow>();
  const byConsultant = new Map<string, NamedRow>();

  for (const o of offers) {
    const hired = hiredKeys.has(`${o.projectId}:${o.candidateId}`);
    const estimate = estimateOf(o);
    const weight = weightOf(o, hired);
    const weighted = estimate * weight;
    const confirmed = hired ? estimate : 0;
    const pipeline = hired ? 0 : estimate;

    weightedTotal += weighted;
    confirmedTotal += confirmed;
    pipelineTotal += pipeline;
    if (hired) hiredCount += 1;
    if (o.status === "accepted" || o.status === "invoiced") acceptedCount += 1;
    if (o.status === "issued") issuedCount += 1;

    const addBucket = (bucket: AggBucket) => {
      bucket.offers += 1;
      if (hired) bucket.hired += 1;
      bucket.confirmed += confirmed;
      bucket.pipeline += pipeline;
      bucket.weighted += weighted;
    };

    // 按预计入职月份
    const mKey = o.startDate ? monthKeyOf(o.startDate) : NO_DATE_KEY;
    let mBucket = byMonth.get(mKey);
    if (!mBucket) {
      mBucket = emptyBucket();
      byMonth.set(mKey, mBucket);
    }
    addBucket(mBucket);

    // 按项目
    let pBucket = byProject.get(o.projectId);
    if (!pBucket) {
      pBucket = {
        key: o.projectId,
        name: o.project.title,
        client: o.project.client?.name ?? null,
        ...emptyBucket(),
      };
      byProject.set(o.projectId, pBucket);
    }
    addBucket(pBucket);

    // 按顾问 (Offer 创建人)
    let cBucket = byConsultant.get(o.createdById);
    if (!cBucket) {
      cBucket = {
        key: o.createdById,
        name: o.createdBy.name || "未命名顾问",
        ...emptyBucket(),
      };
      byConsultant.set(o.createdById, cBucket);
    }
    addBucket(cBucket);
  }

  const totalOffers = offers.length;

  // 月份行: YYYY-MM 从早到晚, 未定日期放最后
  const monthRows: MonthRow[] = Array.from(byMonth.entries())
    .map(([key, b]) => ({
      key,
      label: key === NO_DATE_KEY ? "未定日期" : key,
      ...b,
    }))
    .sort((a, b) => {
      if (a.key === NO_DATE_KEY) return 1;
      if (b.key === NO_DATE_KEY) return -1;
      return a.key.localeCompare(b.key);
    });

  // 项目行: 按加权预测降序, 限 100 行
  const projectAll = Array.from(byProject.values()).sort((a, b) => b.weighted - a.weighted);
  const projectRows = projectAll.slice(0, 100);

  // 顾问行: 按加权预测降序
  const consultantRows = Array.from(byConsultant.values()).sort(
    (a, b) => b.weighted - a.weighted,
  );

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="业绩预测"
        description={`按已发出及之后的 Offer 加权预测业绩 · 当前范围：${scopeLabel(scope)}`}
        actions={<ExportCsvButton filename="业绩预测" />}
      />

      <div className="ai-row">
        <NavTabs items={REPORT_TABS} active="forecast" />
        <ReportScopeSwitch
          basePath="/reports/forecast"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="加权预测营收"
          value={fmtMoney(weightedTotal)}
          tone="info"
          accent
          hint={`预测单量 ${totalOffers} 单`}
        />
        <StatTile
          label="确定营收"
          value={fmtMoney(confirmedTotal)}
          tone="ok"
          hint={`已入职 ${hiredCount} 单 · 按 100% 计`}
        />
        <StatTile
          label="在谈营收"
          value={fmtMoney(pipelineTotal)}
          tone="neutral"
          hint="未入职 Offer 预估金额合计（不乘权重）"
        />
        <StatTile
          label="已接受 Offer"
          value={acceptedCount}
          hint={`已发出 ${issuedCount} 单 · 已接受/已开票共 ${acceptedCount} 单`}
        />
        <StatTile label="预测单量" value={totalOffers} hint="已发出及之后的 Offer 总数" />
      </div>

      <div className="ai-stack">
        {totalOffers === 0 ? (
          <Card>
            <CardBody>
              <EmptyState
                title="暂无预测数据"
                description="当前查看范围内还没有已发出的 Offer，切换查看范围或发出 Offer 后再回来查看。"
              />
            </CardBody>
          </Card>
        ) : (
          <>
            <Card>
              <CardHeader
                title="按预计入职月份"
                description="按 Offer 的预计入职日期归月（未填日期归「未定日期」，排最后）"
                extra={
                  <Tag tone="accent" size="sm">
                    {monthRows.length} 个月份
                  </Tag>
                }
              />
              <CardBody>
                <DataTable
                  flush
                  minWidth={640}
                  head={
                    <>
                      <th>月份</th>
                      <th>Offer 数</th>
                      <th>确定金额</th>
                      <th>在谈金额</th>
                      <th>加权预测</th>
                    </>
                  }
                >
                  {monthRows.map((row) => (
                    <tr key={row.key}>
                      <td data-label="月份" className="ai-cell-title">
                        {row.label}
                      </td>
                      <td data-label="Offer 数">{row.offers}</td>
                      <td data-label="确定金额">{fmtMoney(row.confirmed)}</td>
                      <td data-label="在谈金额">{fmtMoney(row.pipeline)}</td>
                      <td data-label="加权预测">{fmtMoney(row.weighted)}</td>
                    </tr>
                  ))}
                  <tr>
                    <td data-label="月份" className="ai-cell-title">
                      合计
                    </td>
                    <td data-label="Offer 数">{totalOffers}</td>
                    <td data-label="确定金额">{fmtMoney(confirmedTotal)}</td>
                    <td data-label="在谈金额">{fmtMoney(pipelineTotal)}</td>
                    <td data-label="加权预测">{fmtMoney(weightedTotal)}</td>
                  </tr>
                </DataTable>
              </CardBody>
            </Card>

            <Card>
              <CardHeader
                title="按项目"
                description="按项目汇总 Offer 数、已入职与确定 / 在谈 / 加权预测金额（按加权预测降序）"
                extra={
                  <Tag tone="info" size="sm">
                    {projectRows.length} 个项目
                  </Tag>
                }
              />
              <CardBody>
                <DataTable
                  flush
                  minWidth={860}
                  footer={`共 ${projectAll.length} 个项目${projectAll.length > projectRows.length ? `，仅显示加权预测前 ${projectRows.length} 个` : ""}`}
                  head={
                    <>
                      <th>项目</th>
                      <th>客户</th>
                      <th>Offer 数</th>
                      <th>已入职</th>
                      <th>确定金额</th>
                      <th>在谈金额</th>
                      <th>加权预测</th>
                    </>
                  }
                >
                  {projectRows.map((row) => (
                    <tr key={row.key}>
                      <td data-label="项目">
                        <Link href={`/advisor/projects/${row.key}`} className="ai-cell-title">
                          {row.name}
                        </Link>
                      </td>
                      <td data-label="客户" className="ai-cell-sub">
                        {row.client ?? "—"}
                      </td>
                      <td data-label="Offer 数">{row.offers}</td>
                      <td data-label="已入职">{row.hired}</td>
                      <td data-label="确定金额">{fmtMoney(row.confirmed)}</td>
                      <td data-label="在谈金额">{fmtMoney(row.pipeline)}</td>
                      <td data-label="加权预测">{fmtMoney(row.weighted)}</td>
                    </tr>
                  ))}
                </DataTable>
              </CardBody>
            </Card>

            <Card>
              <CardHeader
                title="按顾问"
                description="按 Offer 创建人汇总 Offer 数、已入职与确定 / 在谈 / 加权预测金额（按加权预测降序）"
                extra={
                  <Tag tone="neutral" size="sm">
                    {consultantRows.length} 位顾问
                  </Tag>
                }
              />
              <CardBody>
                <DataTable
                  flush
                  minWidth={760}
                  head={
                    <>
                      <th>顾问</th>
                      <th>Offer 数</th>
                      <th>已入职</th>
                      <th>确定金额</th>
                      <th>在谈金额</th>
                      <th>加权预测</th>
                    </>
                  }
                >
                  {consultantRows.map((row) => (
                    <tr key={row.key}>
                      <td data-label="顾问" className="ai-cell-title">
                        {row.name}
                      </td>
                      <td data-label="Offer 数">{row.offers}</td>
                      <td data-label="已入职">{row.hired}</td>
                      <td data-label="确定金额">{fmtMoney(row.confirmed)}</td>
                      <td data-label="在谈金额">{fmtMoney(row.pipeline)}</td>
                      <td data-label="加权预测">{fmtMoney(row.weighted)}</td>
                    </tr>
                  ))}
                </DataTable>
              </CardBody>
            </Card>

            <div className="ai-muted">
              预测按已发出及之后的 Offer 计算（不含纯面试阶段）：承诺费用 fee 优先，否则 年薪×费率；已入职按 100%、已接受/已开票按 80%、已发出按 50% 加权；不含已关闭与草稿 Offer。
            </div>
          </>
        )}
      </div>
    </div>
  );
}
