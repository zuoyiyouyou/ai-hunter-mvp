// AI Hunter · 报表中心总览页 (/reports)
//
// 2026-12-28 报表优化项 1: 新建报表中心总览
//   顶部: 页头 + 汇报 tabs + 范围切换 (自己 / 团队 / 全量)
//   核心 KPI (本月): 推荐 / 面试 / Offer / 入职 / 回款
//   主流程漏斗 (全部时间): 推荐 -> 面试 -> Offer -> 入职 -> 通过保证期
//   近 6 个月趋势: 按各环节时间字段落月, 末行合计
//   子报表入口: 12 个子报表页跳转 (含业绩预测 / 客户业绩 / 目标完成 / 人才分布 / 效率分析 / 淘汰与拒接 / 备注统计)
//
// 数据口径: 范围过滤统一走 @/lib/reports-scope (userIds 为 null = 全量不过滤);
//   各表归属人字段不同: Recommendation.sentById / Interview.kpiUserId (空回退项目 owner/mainConsultant)
//   / Offer.createdById / ProjectCandidate -> Project.ownerId|mainConsultantId / Invoice.requestedById。
// 设计: 设计系统 v2 + 全局 class; 不写内联 style, 不画图 (漏斗/趋势全部 DataTable + 数字 + Tag)。

import Link from "next/link";
import { redirect } from "next/navigation";
import {
  Card,
  CardBody,
  CardHeader,
  DataTable,
  PageHeader,
  StatTile,
  Tag,
} from "@/components/ds";
import { NavTabs, REPORT_TABS } from "@/components/NavTabs";
import { ReportScopeSwitch } from "@/components/ReportScopeSwitch";
import { ExportCsvButton } from "@/components/ExportCsvButton";
import { prisma } from "@/lib/prisma";
import {
  availableReportScopes,
  fmtDate,
  fmtMoney,
  fmtPct,
  getReportScopeUserIds,
  getReportViewer,
  lastNMonths,
  monthKeyOf,
  parseReportScope,
  scopeLabel,
} from "@/lib/reports-scope";

export const dynamic = "force-dynamic";

/** 主流程漏斗阶段 (顺序固定: 推荐 -> 面试 -> Offer -> 入职 -> 通过保证期) */
const FUNNEL_STEPS = [
  { key: "recommend", label: "推荐", desc: "范围内发送的推荐记录" },
  { key: "interview", label: "面试", desc: "至少有一条面试记录的候选人" },
  { key: "offer", label: "Offer", desc: "已发出及以上 (排除草稿)" },
  { key: "onboard", label: "入职", desc: "已入职 / 已到岗 / 已过保 / 已离职 或填了入职日期" },
  { key: "passed", label: "通过保证期", desc: "结局为通过保证期" },
] as const;

/** 漏斗 Offer 口径: 已发出及以上, 排除 draft */
const OFFER_FUNNEL_STATUSES = ["issued", "accepted", "invoiced", "closed"];
/** 漏斗入职口径: 阶段已入职或已填入职日期 */
const ONBOARD_STAGES = ["hired", "onJob", "placed", "left"];

/** 子报表入口 */
const SUB_REPORTS = [
  {
    href: "/reports/team",
    title: "员工业务统计",
    desc: "按顾问查看推荐、面试、Offer 与入职产出",
    cta: "查看员工业务统计",
  },
  {
    href: "/reports/projects",
    title: "项目统计",
    desc: "按项目查看推进节奏与阶段分布",
    cta: "查看项目统计",
  },
  {
    href: "/reports/hiring",
    title: "面试与 Offer",
    desc: "面试场次、通过情况与 Offer 转化明细",
    cta: "查看面试与 Offer",
  },
  {
    href: "/reports/finance",
    title: "财务汇总",
    desc: "开票、回款与应收情况汇总",
    cta: "查看财务汇总",
  },
  {
    href: "/reports/recommend",
    title: "推荐统计",
    desc: "推荐数量、客户反馈与转化效果",
    cta: "查看推荐统计",
  },
  {
    href: "/reports/forecast",
    title: "业绩预测",
    desc: "按 Offer 加权预测近期营收",
    cta: "查看业绩预测",
  },
  {
    href: "/reports/clients",
    title: "客户业绩",
    desc: "按客户汇总营收、回款与逾期",
    cta: "查看客户业绩",
  },
  {
    href: "/reports/targets",
    title: "目标完成",
    desc: "OKR 目标完成率与关键结果达成",
    cta: "查看目标完成",
  },
  {
    href: "/reports/talent",
    title: "人才分布",
    desc: "城市 / 学历 / 行业 / 职能分布与简历来源统计",
    cta: "查看人才分布",
  },
  {
    href: "/reports/efficiency",
    title: "效率分析",
    desc: "顾问与客户的推荐→面试→Offer→入职转化效率",
    cta: "查看效率分析",
  },
  {
    href: "/reports/outcome",
    title: "淘汰与拒接",
    desc: "淘汰原因分布与拒接 Offer 汇总",
    cta: "查看淘汰与拒接",
  },
  {
    href: "/reports/notes",
    title: "备注统计",
    desc: "候选人沟通、客户联系与备注数量统计",
    cta: "查看备注统计",
  },
];

interface MonthBucket {
  recommend: number;
  interview: number;
  offer: number;
  onboard: number;
  paid: number;
}

function emptyBucket(): MonthBucket {
  return { recommend: 0, interview: 0, offer: 0, onboard: 0, paid: 0 };
}

export default async function ReportsOverviewPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports");
  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp?.scope);
  // userIds 为 null = 全量 (不拼人条件)
  const userIds = await getReportScopeUserIds(viewer, scope);
  const workspaceId = viewer.workspaceId;

  // 各表范围过滤条件 (归属人字段不同)
  const recWhere: Record<string, unknown> = { workspaceId };
  if (userIds) recWhere.sentById = { in: userIds };

  // Interview 无 workspaceId: 走 projectCandidate -> project; kpiUserId 为空时回退项目 owner/mainConsultant
  const interviewWhere: Record<string, unknown> = {
    projectCandidate: { project: { workspaceId } },
  };
  if (userIds) {
    interviewWhere.OR = [
      { kpiUserId: { in: userIds } },
      {
        kpiUserId: null,
        projectCandidate: {
          project: {
            OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }],
          },
        },
      },
    ];
  }

  const offerWhere: Record<string, unknown> = { workspaceId };
  if (userIds) offerWhere.createdById = { in: userIds };

  // ProjectCandidate: 通过 project 归属 (owner / mainConsultant)
  const pcWhere: Record<string, unknown> = { project: { workspaceId } };
  if (userIds) {
    pcWhere.project = {
      workspaceId,
      OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }],
    };
  }

  const invoiceWhere: Record<string, unknown> = { workspaceId };
  if (userIds) invoiceWhere.requestedById = { in: userIds };

  const now = new Date();
  const months = lastNMonths(6, now);
  const monthKeys = months.map((m) => m.key);
  const monthKeySet = new Set(monthKeys);

  // 一次并发查各表 (数据量小, 内存聚合; 漏斗用全部时间, KPI/趋势按月落)
  const [recRows, interviewRows, offerRows, pcRows, invoiceRows] = await Promise.all([
    prisma.recommendation.findMany({
      where: recWhere,
      select: { id: true, sentAt: true },
    }),
    prisma.interview.findMany({
      where: interviewWhere,
      select: { id: true, scheduledAt: true, status: true },
    }),
    prisma.offer.findMany({
      where: offerWhere,
      select: { id: true, createdAt: true, status: true },
    }),
    prisma.projectCandidate.findMany({
      where: pcWhere,
      select: {
        id: true,
        stage: true,
        outcome: true,
        onboardDate: true,
        _count: { select: { interviews: true } },
      },
    }),
    prisma.invoice.findMany({
      where: invoiceWhere,
      select: { id: true, status: true, paidAt: true, paidAmount: true, amount: true },
    }),
  ]);

  // ===== 近 6 个月分桶 (KPI 的本月 = 最后一个月) =====
  const buckets = new Map<string, MonthBucket>();
  for (const k of monthKeys) buckets.set(k, emptyBucket());

  for (const r of recRows as Array<{ sentAt: Date | null }>) {
    if (!r.sentAt) continue;
    const key = monthKeyOf(new Date(r.sentAt));
    if (!monthKeySet.has(key)) continue;
    buckets.get(key)!.recommend += 1;
  }
  for (const it of interviewRows as Array<{ scheduledAt: Date | null; status: string }>) {
    if (it.status === "cancelled") continue;
    if (!it.scheduledAt) continue;
    const key = monthKeyOf(new Date(it.scheduledAt));
    if (!monthKeySet.has(key)) continue;
    buckets.get(key)!.interview += 1;
  }
  for (const o of offerRows as Array<{ createdAt: Date | null }>) {
    if (!o.createdAt) continue;
    const key = monthKeyOf(new Date(o.createdAt));
    if (!monthKeySet.has(key)) continue;
    buckets.get(key)!.offer += 1;
  }
  for (const pc of pcRows as Array<{ onboardDate: Date | null }>) {
    if (!pc.onboardDate) continue;
    const key = monthKeyOf(new Date(pc.onboardDate));
    if (!monthKeySet.has(key)) continue;
    buckets.get(key)!.onboard += 1;
  }
  for (const inv of invoiceRows as Array<{
    status: string;
    paidAt: Date | null;
    paidAmount: number | null;
    amount: number | null;
  }>) {
    if (inv.status !== "paid") continue;
    if (!inv.paidAt) continue;
    const key = monthKeyOf(new Date(inv.paidAt));
    if (!monthKeySet.has(key)) continue;
    const paid = Number(inv.paidAmount ?? inv.amount ?? 0);
    buckets.get(key)!.paid += Number.isFinite(paid) ? paid : 0;
  }

  const currentMonth = months[months.length - 1];
  const curBucket = buckets.get(currentMonth.key) ?? emptyBucket();

  const trendRows = months.map((m) => {
    const b = buckets.get(m.key) ?? emptyBucket();
    return { key: m.key, label: m.label, ...b };
  });
  const trendTotal = trendRows.reduce(
    (acc, row) => ({
      recommend: acc.recommend + row.recommend,
      interview: acc.interview + row.interview,
      offer: acc.offer + row.offer,
      onboard: acc.onboard + row.onboard,
      paid: acc.paid + row.paid,
    }),
    emptyBucket(),
  );

  // ===== 主流程漏斗 (全部时间, 当前范围) =====
  const funnelCounts: Record<string, number> = {
    recommend: recRows.length,
    interview: (pcRows as Array<{ _count?: { interviews?: number } }>).filter(
      (pc) => (pc._count?.interviews ?? 0) > 0,
    ).length,
    offer: (offerRows as Array<{ status: string }>).filter((o) =>
      OFFER_FUNNEL_STATUSES.includes(o.status),
    ).length,
    onboard: (pcRows as Array<{ stage: string; onboardDate: Date | null }>).filter(
      (pc) => ONBOARD_STAGES.includes(pc.stage) || !!pc.onboardDate,
    ).length,
    passed: (pcRows as Array<{ outcome: string | null }>).filter(
      (pc) => pc.outcome === "passed_probation",
    ).length,
  };

  const funnelRows = FUNNEL_STEPS.map((step, i) => {
    const count = funnelCounts[step.key] ?? 0;
    const prev = i === 0 ? null : funnelCounts[FUNNEL_STEPS[i - 1].key] ?? 0;
    return {
      key: step.key,
      label: step.label,
      desc: step.desc,
      count,
      rate: prev == null ? "—" : fmtPct(count, prev),
    };
  });

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="报表中心"
        description="按角色查看自己 / 团队 / 全量的核心指标、主流程漏斗与月度趋势"
        actions={<ExportCsvButton filename="报表总览" />}
      />

      <NavTabs items={REPORT_TABS} active="overview" />

      <div className="ai-row">
        <ReportScopeSwitch
          basePath="/reports"
          options={availableReportScopes(viewer)}
          current={scope}
        />
        <Tag tone="accent" size="sm">
          当前范围：{scopeLabel(scope)}
        </Tag>
      </div>

      {/* 核心 KPI (本月) */}
      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="本月推荐数"
          value={curBucket.recommend}
          hint={currentMonth.label + " 发出的推荐"}
          accent
        />
        <StatTile
          label="本月面试场次"
          value={curBucket.interview}
          hint="不含已取消的面试"
          tone="info"
        />
        <StatTile
          label="本月 Offer"
          value={curBucket.offer}
          hint="按 Offer 创建时间落月"
        />
        <StatTile
          label="本月入职"
          value={curBucket.onboard}
          hint="按入职日期落月"
          tone="ok"
        />
        <StatTile
          label="本月回款"
          value={fmtMoney(curBucket.paid)}
          hint="已收款发票实收金额"
          tone="ok"
        />
      </div>

      <div className="ai-stack">
        {/* 主流程漏斗 */}
        <Card>
          <CardHeader
            title="主流程漏斗 · 当前范围（全部时间）"
            description="从推荐到通过保证期各环节的数量与相邻环节转化率"
            extra={
              <Tag tone="accent" size="sm">
                {scopeLabel(scope)}
              </Tag>
            }
          />
          <CardBody>
            <div className="ai-stack">
              <DataTable
                flush
                minWidth={520}
                head={
                  <>
                    <th>阶段</th>
                    <th>数量</th>
                    <th>较上一阶段转化</th>
                  </>
                }
              >
                {funnelRows.map((row) => (
                  <tr key={row.key}>
                    <td data-label="阶段">
                      <div className="ai-cell-title">{row.label}</div>
                      <div className="ai-cell-sub">{row.desc}</div>
                    </td>
                    <td data-label="数量">{row.count}</td>
                    <td data-label="较上一阶段转化" className="ai-cell-sub">
                      {row.rate}
                    </td>
                  </tr>
                ))}
              </DataTable>
              <div className="ai-muted">
                口径：推荐 = 范围内全部推荐记录；面试 = 至少有一条面试记录的候选人；Offer =
                已发出及以上（排除草稿）；入职 = 阶段进入 hired / onJob / placed / left
                或已填入职日期；通过保证期 = 结局为 passed_probation。转化率 = 当前阶段 ÷
                上一阶段，上一阶段为 0 时显示 —。
              </div>
            </div>
          </CardBody>
        </Card>

        {/* 近 6 个月趋势 */}
        <Card>
          <CardHeader
            title="近 6 个月趋势"
            description={
              "统计区间 " +
              fmtDate(months[0].start) +
              " 至 " +
              fmtDate(currentMonth.end) +
              "，按各环节时间字段落月"
            }
          />
          <CardBody>
            <div className="ai-stack">
              <DataTable
                flush
                minWidth={640}
                head={
                  <>
                    <th>月份</th>
                    <th>推荐</th>
                    <th>面试</th>
                    <th>Offer</th>
                    <th>入职</th>
                    <th>回款</th>
                  </>
                }
                footer={
                  "合计：推荐 " +
                  trendTotal.recommend +
                  " · 面试 " +
                  trendTotal.interview +
                  " · Offer " +
                  trendTotal.offer +
                  " · 入职 " +
                  trendTotal.onboard +
                  " · 回款 " +
                  fmtMoney(trendTotal.paid)
                }
              >
                {trendRows.map((row) => (
                  <tr key={row.key}>
                    <td data-label="月份">{row.label}</td>
                    <td data-label="推荐">{row.recommend}</td>
                    <td data-label="面试">{row.interview}</td>
                    <td data-label="Offer">{row.offer}</td>
                    <td data-label="入职">{row.onboard}</td>
                    <td data-label="回款" className="ai-cell-sub">
                      {fmtMoney(row.paid)}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td data-label="月份">
                    <span className="ai-cell-title">合计</span>
                  </td>
                  <td data-label="推荐">
                    <span className="ai-cell-title">{trendTotal.recommend}</span>
                  </td>
                  <td data-label="面试">
                    <span className="ai-cell-title">{trendTotal.interview}</span>
                  </td>
                  <td data-label="Offer">
                    <span className="ai-cell-title">{trendTotal.offer}</span>
                  </td>
                  <td data-label="入职">
                    <span className="ai-cell-title">{trendTotal.onboard}</span>
                  </td>
                  <td data-label="回款">
                    <span className="ai-cell-title">{fmtMoney(trendTotal.paid)}</span>
                  </td>
                </tr>
              </DataTable>
              <div className="ai-muted">
                口径：推荐按 sentAt 落月；面试按 scheduledAt 落月（不含已取消）；Offer 按 createdAt
                落月；入职按 onboardDate 落月；回款按 paidAt 落月（只算 status 为 paid
                的发票，金额取实收金额，空则取发票金额）。本月为 {currentMonth.label}（
                {fmtDate(currentMonth.start)} 至 {fmtDate(currentMonth.end)}）。
              </div>
            </div>
          </CardBody>
        </Card>

        {/* 子报表入口 */}
        <Card>
          <CardHeader title="子报表入口" description="按主题深入查看明细统计" />
          <CardBody>
            <div className="misc-grid misc-grid--3">
              {SUB_REPORTS.map((item) => (
                <div key={item.href} className="ai-stack ai-stack--tight">
                  <div className="ai-cell-title">{item.title}</div>
                  <div className="ai-cell-sub">{item.desc}</div>
                  <div>
                    <Link className="ds-btn ds-btn--default ds-btn--sm" href={item.href}>
                      {item.cta}
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
