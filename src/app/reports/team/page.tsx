// AI Hunter · 员工业务统计页 (2026-12-28 报表优化项 2 新增)
//
// /reports/team — 按顾问 x 月/季统计: 推荐数 / 面试场次 / Offer / 入职 / 通过保证期 / 回款额
//   + 月度 KPI 趋势 (近 6 个月, 可切换顾问)
//   + 目标完成率 (接 OKR 模块)
//
// 口径:
//   - 工作区按 viewer.workspaceId 隔离; scope 决定人员范围 (mine/team/all), 由 reports-scope 统一解析
//   - 推荐 = Recommendation.sentAt 在窗口内, 按 sentById 归属
//   - 面试场次 = Interview.scheduledAt 在窗口内且未取消, 归属 kpiUserId -> project.mainConsultantId -> project.ownerId
//   - Offer = Offer.createdAt 在窗口内, 按 createdById 归属
//   - 入职 = ProjectCandidate.onboardDate 在窗口内, 归属最新 Offer.createdById -> project.mainConsultantId -> project.ownerId
//   - 通过保证期 = outcome === passed_probation, 时间取 outcomeAt -> probationEndDate -> updatedAt, 归属同入职
//   - 回款额 = Invoice.status === paid 且 paidAt 在窗口内: 优先按 allocations 分配, 无带 userId 的分配则整笔归 requestedById
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + StatTile + Card + DataTable + EmptyState

export const dynamic = "force-dynamic";

import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
  getReportScopeUserIds,
  scopeLabel,
  lastNMonths,
  fmtMoney,
  fmtDate,
  type ReportScope,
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

/** 单个顾问在某个时间窗口内的业务统计 */
type PersonStats = {
  rec: number;
  interview: number;
  offer: number;
  onboard: number;
  passed: number;
  paid: number;
};

/** 带时间点的事件 (按人归桶) */
type DatedEvent = { userId: string; at: Date };

/** 带金额的回款事件 */
type PaidEvent = { userId: string; at: Date; amount: number };

const emptyStats = (): PersonStats => ({
  rec: 0,
  interview: 0,
  offer: 0,
  onboard: 0,
  passed: 0,
  paid: 0,
});

const ROLE_LABEL: Record<string, string> = {
  advisor: "顾问",
  leader: "Leader",
  boss: "老板",
  admin: "管理员",
  finance: "财务",
};

const OKR_PERIOD_LABEL: Record<string, string> = {
  weekly: "周",
  monthly: "月",
  quarterly: "季",
};

const OKR_HEALTH_META: Record<string, { label: string; tone: "ok" | "warn" | "danger" | "neutral" }> = {
  on_track: { label: "正常", tone: "ok" },
  at_risk: { label: "有风险", tone: "warn" },
  behind: { label: "落后", tone: "danger" },
  done: { label: "完成", tone: "ok" },
};

/** 月份 key (YYYY-MM) 前后移动 delta 个月 */
function shiftMonthKey(key: string, delta: number): string {
  const parts = key.split("-").map((x) => Number(x));
  const d = new Date(parts[0], parts[1] - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** 本页链接: 固定带 scope / period / month, 可选 user */
function reportsHref(p: {
  scope: ReportScope;
  period: "month" | "quarter";
  month: string;
  user?: string;
}): string {
  const params = new URLSearchParams();
  params.set("scope", p.scope);
  params.set("period", p.period);
  params.set("month", p.month);
  if (p.user) params.set("user", p.user);
  return `/reports/team?${params.toString()}`;
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export default async function ReportsTeamPage(props: {
  searchParams: Promise<{ scope?: string; period?: string; month?: string; user?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/team");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope); // null = 全量不过滤

  // ---- 时间窗口 ----
  const now = new Date();
  const period: "month" | "quarter" = sp.period === "quarter" ? "quarter" : "month";
  const monthRaw = typeof sp.month === "string" ? sp.month : "";
  const monthParsed = /^\d{4}-\d{2}$/.test(monthRaw)
    ? { y: Number(monthRaw.slice(0, 4)), m: Number(monthRaw.slice(5, 7)) }
    : null;
  const monthValid = monthParsed !== null && monthParsed.m >= 1 && monthParsed.m <= 12;
  const y = monthValid ? monthParsed!.y : now.getFullYear();
  const m = monthValid ? monthParsed!.m : now.getMonth() + 1;
  const monthKey = `${y}-${String(m).padStart(2, "0")}`;

  let start: Date;
  let end: Date;
  let windowLabel: string;
  if (period === "quarter") {
    const q = Math.floor((m - 1) / 3); // 0..3
    const qStartMonth = q * 3; // 0 / 3 / 6 / 9
    start = new Date(y, qStartMonth, 1);
    end = new Date(y, qStartMonth + 3, 1);
    windowLabel = `${y} Q${q + 1}`;
  } else {
    start = new Date(y, m - 1, 1);
    end = new Date(y, m, 1);
    windowLabel = monthKey;
  }
  // 区间末日 (含尾, 仅用于展示)
  const rangeLastDay = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1);

  // 月/季切换与前后移动 (季度模式按季度前后移 3 个月)
  const stepMonths = period === "quarter" ? 3 : 1;
  const prevMonthKey = shiftMonthKey(monthKey, -stepMonths);
  const nextMonthKey = shiftMonthKey(monthKey, stepMonths);

  // ---- 范围内人员 ----
  const people = await prisma.user.findMany({
    where: {
      workspaceId: viewer.workspaceId,
      ...(userIds ? { id: { in: userIds } } : {}),
    },
    select: { id: true, name: true, role: true },
  });
  const peopleIds = people.map((p) => p.id);
  const peopleIdSet = new Set<string>(peopleIds);
  const peopleNameById = new Map<string, string>(people.map((p) => [p.id, p.name]));

  // ---- 聚合范围: 主窗口 + 近 6 个月趋势窗口的并集 ----
  const trendMonths = lastNMonths(6);
  const firstTrendStart = trendMonths.length > 0 ? trendMonths[0].start : start;
  const lastTrendEnd = trendMonths.length > 0 ? trendMonths[trendMonths.length - 1].end : end;
  const overallStart = new Date(Math.min(start.getTime(), firstTrendStart.getTime()));
  const overallEnd = new Date(Math.max(end.getTime(), lastTrendEnd.getTime()));
  const overallStartMs = overallStart.getTime();
  const overallEndMs = overallEnd.getTime();
  const inOverallSpan = (d: Date) => {
    const t = d.getTime();
    return t >= overallStartMs && t < overallEndMs;
  };

  // ---- 一次拉齐并集窗口内的原始事件 ----
  const [recRows, interviewRows, offerRows, pcRows, invoiceRows] = await Promise.all([
    prisma.recommendation.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        sentAt: { gte: overallStart, lt: overallEnd },
      },
      select: { sentAt: true, sentById: true },
    }),
    prisma.interview.findMany({
      where: {
        scheduledAt: { gte: overallStart, lt: overallEnd },
        status: { not: "cancelled" },
      },
      select: {
        scheduledAt: true,
        status: true,
        kpiUserId: true,
        projectCandidate: {
          select: {
            project: { select: { workspaceId: true, ownerId: true, mainConsultantId: true } },
          },
        },
      },
    }),
    prisma.offer.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        createdAt: { gte: overallStart, lt: overallEnd },
      },
      select: { createdAt: true, createdById: true },
    }),
    prisma.projectCandidate.findMany({
      where: {
        OR: [
          { onboardDate: { gte: overallStart, lt: overallEnd } },
          { outcome: "passed_probation" },
        ],
      },
      select: {
        projectId: true,
        candidateId: true,
        onboardDate: true,
        outcome: true,
        outcomeAt: true,
        probationEndDate: true,
        updatedAt: true,
        project: { select: { workspaceId: true, ownerId: true, mainConsultantId: true } },
      },
    }),
    prisma.invoice.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        status: "paid",
        paidAt: { gte: overallStart, lt: overallEnd },
      },
      select: {
        requestedById: true,
        paidAt: true,
        paidAmount: true,
        amount: true,
        allocations: { select: { userId: true, amount: true, percent: true } },
      },
    }),
  ]);

  // ---- 事件归桶 (按归属人) ----
  const recEvents: DatedEvent[] = [];
  for (const r of recRows) {
    if (!peopleIdSet.has(r.sentById)) continue;
    recEvents.push({ userId: r.sentById, at: r.sentAt });
  }

  const interviewEvents: DatedEvent[] = [];
  for (const it of interviewRows) {
    if (it.status === "cancelled") continue;
    const project = it.projectCandidate?.project;
    if (!project || project.workspaceId !== viewer.workspaceId) continue;
    const owner = it.kpiUserId || project.mainConsultantId || project.ownerId;
    if (!owner || !peopleIdSet.has(owner)) continue;
    interviewEvents.push({ userId: owner, at: it.scheduledAt });
  }

  const offerEvents: DatedEvent[] = [];
  for (const o of offerRows) {
    if (!peopleIdSet.has(o.createdById)) continue;
    offerEvents.push({ userId: o.createdById, at: o.createdAt });
  }

  // 入职 / 通过保证期: 先筛出窗口内命中的人选记录, 再查最新 Offer 建归属映射
  type RelevantPc = {
    projectId: string;
    candidateId: string;
    ownerId: string;
    mainConsultantId: string | null;
    onboardAt: Date | null;
    passedAt: Date | null;
  };
  const relevantPcs: RelevantPc[] = [];
  for (const pc of pcRows) {
    if (pc.project.workspaceId !== viewer.workspaceId) continue;
    const onboardAt = pc.onboardDate && inOverallSpan(pc.onboardDate) ? pc.onboardDate : null;
    let passedAt: Date | null = null;
    if (pc.outcome === "passed_probation") {
      const at = pc.outcomeAt ?? pc.probationEndDate ?? pc.updatedAt;
      if (at && inOverallSpan(at)) passedAt = at;
    }
    if (!onboardAt && !passedAt) continue;
    relevantPcs.push({
      projectId: pc.projectId,
      candidateId: pc.candidateId,
      ownerId: pc.project.ownerId,
      mainConsultantId: pc.project.mainConsultantId,
      onboardAt,
      passedAt,
    });
  }

  const latestOfferByPc = new Map<string, string>();
  const relevantCandidateIds = Array.from(new Set(relevantPcs.map((pc) => pc.candidateId)));
  if (relevantCandidateIds.length > 0) {
    const pcOffers = await prisma.offer.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        candidateId: { in: relevantCandidateIds },
      },
      select: { projectId: true, candidateId: true, createdById: true, createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    for (const o of pcOffers) {
      const key = `${o.projectId}:${o.candidateId}`;
      if (!latestOfferByPc.has(key)) latestOfferByPc.set(key, o.createdById); // 倒序首个即最新
    }
  }

  const onboardEvents: DatedEvent[] = [];
  const passedEvents: DatedEvent[] = [];
  for (const pc of relevantPcs) {
    const key = `${pc.projectId}:${pc.candidateId}`;
    const owner = latestOfferByPc.get(key) ?? pc.mainConsultantId ?? pc.ownerId;
    if (!owner || !peopleIdSet.has(owner)) continue;
    if (pc.onboardAt) onboardEvents.push({ userId: owner, at: pc.onboardAt });
    if (pc.passedAt) passedEvents.push({ userId: owner, at: pc.passedAt });
  }

  const paidEvents: PaidEvent[] = [];
  for (const inv of invoiceRows) {
    if (!inv.paidAt) continue;
    const paidTotal = inv.paidAmount ?? inv.amount;
    const allocs = inv.allocations.filter((a) => a.userId);
    if (allocs.length === 0) {
      // 没有任何带 userId 的分配: 整笔归申请人
      if (peopleIdSet.has(inv.requestedById)) {
        paidEvents.push({ userId: inv.requestedById, at: inv.paidAt, amount: paidTotal });
      }
      continue;
    }
    for (const a of allocs) {
      const uid = a.userId as string;
      if (!peopleIdSet.has(uid)) continue;
      const amt = a.amount ?? (a.percent != null ? (paidTotal * a.percent) / 100 : 0);
      paidEvents.push({ userId: uid, at: inv.paidAt, amount: amt });
    }
  }

  /** 把事件按窗口 [s, e) 聚合到 userId -> 统计 */
  const aggregateWindow = (s: Date, e: Date): Map<string, PersonStats> => {
    const map = new Map<string, PersonStats>();
    const bucket = (userId: string): PersonStats => {
      let st = map.get(userId);
      if (!st) {
        st = emptyStats();
        map.set(userId, st);
      }
      return st;
    };
    const sMs = s.getTime();
    const eMs = e.getTime();
    const hit = (d: Date) => {
      const t = d.getTime();
      return t >= sMs && t < eMs;
    };
    for (const ev of recEvents) if (hit(ev.at)) bucket(ev.userId).rec += 1;
    for (const ev of interviewEvents) if (hit(ev.at)) bucket(ev.userId).interview += 1;
    for (const ev of offerEvents) if (hit(ev.at)) bucket(ev.userId).offer += 1;
    for (const ev of onboardEvents) if (hit(ev.at)) bucket(ev.userId).onboard += 1;
    for (const ev of passedEvents) if (hit(ev.at)) bucket(ev.userId).passed += 1;
    for (const ev of paidEvents) if (hit(ev.at)) bucket(ev.userId).paid += ev.amount;
    return map;
  };

  // ---- 主窗口: 顾问业务统计表 ----
  const windowAgg = aggregateWindow(start, end);
  type TeamRow = {
    id: string;
    name: string;
    role: string;
    stats: PersonStats;
    activity: number;
  };
  const teamRows: TeamRow[] = people
    .map((p) => {
      const stats = windowAgg.get(p.id) ?? emptyStats();
      const activity = stats.rec + stats.interview + stats.offer + stats.onboard;
      return { id: p.id, name: p.name, role: p.role, stats, activity };
    })
    .sort(
      (a, b) =>
        b.activity - a.activity || compareText(a.name, b.name) || compareText(a.id, b.id),
    );

  const totals = emptyStats();
  for (const row of teamRows) {
    totals.rec += row.stats.rec;
    totals.interview += row.stats.interview;
    totals.offer += row.stats.offer;
    totals.onboard += row.stats.onboard;
    totals.passed += row.stats.passed;
    totals.paid += row.stats.paid;
  }

  // ---- 月度 KPI 趋势: 选中顾问 ----
  const rawUser = typeof sp.user === "string" ? sp.user : "";
  const selectedId = rawUser && peopleIdSet.has(rawUser) ? rawUser : viewer.id;
  const selectedName =
    peopleNameById.get(selectedId) ?? (selectedId === viewer.id ? viewer.name : "—");

  // 顾问切换列表: 超过 12 人只列前 12 人 + 选中人
  let switcherList = teamRows;
  if (teamRows.length > 12) {
    switcherList = teamRows.slice(0, 12);
    if (!switcherList.some((p) => p.id === selectedId)) {
      const sel = teamRows.find((p) => p.id === selectedId);
      if (sel) switcherList = [...switcherList, sel];
    }
  }

  const trendRows = trendMonths.map((mo) => {
    const stats = aggregateWindow(mo.start, mo.end).get(selectedId) ?? emptyStats();
    return { key: mo.key, label: mo.label, stats };
  });
  const trendTotals = emptyStats();
  for (const row of trendRows) {
    trendTotals.rec += row.stats.rec;
    trendTotals.interview += row.stats.interview;
    trendTotals.offer += row.stats.offer;
    trendTotals.onboard += row.stats.onboard;
    trendTotals.passed += row.stats.passed;
    trendTotals.paid += row.stats.paid;
  }

  // ---- 目标完成率 (接 OKR 模块) ----
  const okrRows =
    peopleIds.length > 0
      ? await prisma.okr.findMany({
          where: {
            workspaceId: viewer.workspaceId,
            userId: { in: peopleIds },
            status: { not: "archived" },
          },
          orderBy: { periodStart: "desc" },
          take: 30,
        })
      : [];

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="员工业务统计"
        description={`当前范围：${scopeLabel(scope)} · 时间窗口：${windowLabel} · 按顾问统计推荐、面试、Offer、入职、保证期与回款`}
        actions={<ExportCsvButton filename="员工业务统计" />}
      />

      <div className="ai-row pg-mb-4">
        <NavTabs items={REPORT_TABS} active="team" />
        <ReportScopeSwitch
          basePath="/reports/team"
          options={availableReportScopes(viewer)}
          current={scope}
          query={`period=${period}&month=${monthKey}`}
        />
      </div>

      <div className="ai-row pg-mb-4">
        <Link
          href={reportsHref({ scope, period: "month", month: monthKey })}
          className={
            period === "month"
              ? "ds-btn ds-btn--primary ds-btn--sm"
              : "ds-btn ds-btn--default ds-btn--sm"
          }
          aria-current={period === "month" ? "page" : undefined}
        >
          按月
        </Link>
        <Link
          href={reportsHref({ scope, period: "quarter", month: monthKey })}
          className={
            period === "quarter"
              ? "ds-btn ds-btn--primary ds-btn--sm"
              : "ds-btn ds-btn--default ds-btn--sm"
          }
          aria-current={period === "quarter" ? "page" : undefined}
        >
          按季
        </Link>
        <Link
          href={reportsHref({ scope, period, month: prevMonthKey })}
          className="ds-btn ds-btn--default ds-btn--sm"
        >
          {period === "quarter" ? "‹ 上季" : "‹ 上月"}
        </Link>
        <Tag tone="accent" size="sm">
          {windowLabel}
        </Tag>
        <Link
          href={reportsHref({ scope, period, month: nextMonthKey })}
          className="ds-btn ds-btn--default ds-btn--sm"
        >
          {period === "quarter" ? "下季 ›" : "下月 ›"}
        </Link>
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile label="范围内顾问数" value={people.length} hint={`查看范围：${scopeLabel(scope)}`} />
        <StatTile label="窗口内推荐合计" value={totals.rec} tone="info" />
        <StatTile label="窗口内入职合计" value={totals.onboard} tone="ok" />
        <StatTile label="窗口内回款合计" value={fmtMoney(totals.paid)} tone="ok" />
      </div>

      <div className="ai-stack">
        <Card>
          <CardHeader
            title={`顾问业务统计 · ${windowLabel}`}
            description={`统计区间 ${fmtDate(start)} ~ ${fmtDate(rangeLastDay)}（含首尾，按业务发生时间归属）`}
            extra={
              <Tag tone="accent" size="sm">
                {teamRows.length} 位顾问
              </Tag>
            }
          />
          <CardBody>
            {teamRows.length === 0 ? (
              <EmptyState
                title="暂无顾问数据"
                description="当前查看范围内没有可统计的顾问，切换查看范围后再回来查看。"
              />
            ) : (
              <DataTable
                flush
                minWidth={900}
                footer={`共 ${teamRows.length} 位顾问 · 按推荐 + 面试 + Offer + 入职合计降序`}
                head={
                  <>
                    <th>顾问</th>
                    <th>推荐</th>
                    <th>面试场次</th>
                    <th>Offer</th>
                    <th>入职</th>
                    <th>通过保证期</th>
                    <th>回款额</th>
                  </>
                }
              >
                {teamRows.map((row) => (
                  <tr key={row.id}>
                    <td data-label="顾问">
                      <div className="ai-cell-title">{row.name}</div>
                      <div className="ai-cell-sub">{ROLE_LABEL[row.role] ?? row.role}</div>
                    </td>
                    <td data-label="推荐">{row.stats.rec}</td>
                    <td data-label="面试场次">{row.stats.interview}</td>
                    <td data-label="Offer">{row.stats.offer}</td>
                    <td data-label="入职">{row.stats.onboard}</td>
                    <td data-label="通过保证期">{row.stats.passed}</td>
                    <td data-label="回款额">{fmtMoney(row.stats.paid)}</td>
                  </tr>
                ))}
                <tr>
                  <td data-label="顾问" className="ai-cell-title">
                    合计
                  </td>
                  <td data-label="推荐" className="ai-cell-title">
                    {totals.rec}
                  </td>
                  <td data-label="面试场次" className="ai-cell-title">
                    {totals.interview}
                  </td>
                  <td data-label="Offer" className="ai-cell-title">
                    {totals.offer}
                  </td>
                  <td data-label="入职" className="ai-cell-title">
                    {totals.onboard}
                  </td>
                  <td data-label="通过保证期" className="ai-cell-title">
                    {totals.passed}
                  </td>
                  <td data-label="回款额" className="ai-cell-title">
                    {fmtMoney(totals.paid)}
                  </td>
                </tr>
              </DataTable>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title={`月度 KPI 趋势 · 近 6 个月（顾问：${selectedName}）`}
            description="切换顾问查看其近 6 个月的推荐、面试、Offer、入职与回款"
          />
          <CardBody>
            {switcherList.length > 0 ? (
              <div className="ai-row pg-mb-4">
                {switcherList.map((p) => (
                  <Link
                    key={p.id}
                    href={reportsHref({ scope, period, month: monthKey, user: p.id })}
                    className={
                      p.id === selectedId
                        ? "ds-btn ds-btn--primary ds-btn--sm"
                        : "ds-btn ds-btn--default ds-btn--sm"
                    }
                    aria-current={p.id === selectedId ? "page" : undefined}
                  >
                    {p.name}
                  </Link>
                ))}
              </div>
            ) : null}
            <DataTable
              flush
              minWidth={680}
              footer={`近 6 个月合计：推荐 ${trendTotals.rec} · 面试 ${trendTotals.interview} · Offer ${trendTotals.offer} · 入职 ${trendTotals.onboard} · 回款 ${fmtMoney(trendTotals.paid)}`}
              head={
                <>
                  <th>月份</th>
                  <th>推荐</th>
                  <th>面试</th>
                  <th>Offer</th>
                  <th>入职</th>
                  <th>回款额</th>
                </>
              }
            >
              {trendRows.map((row) => (
                <tr key={row.key}>
                  <td data-label="月份" className="ai-cell-title">
                    {row.key}
                  </td>
                  <td data-label="推荐">{row.stats.rec}</td>
                  <td data-label="面试">{row.stats.interview}</td>
                  <td data-label="Offer">{row.stats.offer}</td>
                  <td data-label="入职">{row.stats.onboard}</td>
                  <td data-label="回款额">{fmtMoney(row.stats.paid)}</td>
                </tr>
              ))}
            </DataTable>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="目标完成率（接 OKR 模块）"
            description="当前范围内成员未归档的 OKR，按周期起始时间倒序最多显示 30 条"
            extra={
              <Tag tone="accent" size="sm">
                {okrRows.length} 条
              </Tag>
            }
          />
          <CardBody>
            {okrRows.length === 0 ? (
              <EmptyState
                title="暂无 OKR"
                description="在 OKR 模块录入目标后，这里会显示目标完成率"
              />
            ) : (
              <DataTable
                flush
                minWidth={900}
                footer={`共 ${okrRows.length} 个 OKR`}
                head={
                  <>
                    <th>顾问</th>
                    <th>目标</th>
                    <th>周期</th>
                    <th>周期起止</th>
                    <th>完成率</th>
                    <th>健康度</th>
                  </>
                }
              >
                {okrRows.map((o) => {
                  const meta = OKR_HEALTH_META[o.health] ?? {
                    label: o.health || "—",
                    tone: "neutral" as const,
                  };
                  return (
                    <tr key={o.id}>
                      <td data-label="顾问" className="ai-cell-title">
                        {peopleNameById.get(o.userId) ?? "—"}
                      </td>
                      <td data-label="目标">{o.objective}</td>
                      <td data-label="周期">{OKR_PERIOD_LABEL[o.period] ?? o.period}</td>
                      <td data-label="周期起止" className="ai-cell-sub">
                        {`${fmtDate(o.periodStart)} ~ ${fmtDate(o.periodEnd)}`}
                      </td>
                      <td data-label="完成率">{`${Math.round((o.progress || 0) * 100)}%`}</td>
                      <td data-label="健康度">
                        <Tag tone={meta.tone} size="sm">
                          {meta.label}
                        </Tag>
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
            <div className="ai-muted">
              口径：完成率取自 OKR 模块 progress（0-1 折算百分比）；健康度：正常 / 有风险 / 落后 / 完成；已归档 OKR 不参与统计。
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
