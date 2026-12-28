// AI Hunter · 首页经营指标条 / 阶段快捷入口 / 顾问排行榜 数据层 (2026-12-28 品聘借鉴第 4 项)
//
// 口径说明 (全部对齐 /reports 与 /reports/finance 现有定义, 不另发明):
//   - 已到款: Invoice.status === "paid", 按 paidAt 落月, 金额取 paidAmount ?? amount (同 /reports/finance「已到款」/ /reports/team「回款额」)
//   - 未到款: Invoice.status === "issued" (已开票未收款), 按 issuedAt ?? financeApprovedAt ?? requestedAt ?? createdAt 落月, 金额取 amount
//   - 入职人数: ProjectCandidate.onboardDate 落月 (同 /reports 近 6 个月趋势「入职」)
//   - Offer 人数: Offer.createdAt 落月 (同 /reports 近 6 个月趋势「Offer」)
//   - 客户面试数: Interview.scheduledAt 落月, 排除 status === "cancelled" (同 /reports 近 6 个月趋势「面试」)
//   - 推荐客户数: Recommendation.sentAt 落月 (同 /reports 近 6 个月趋势「推荐」)
//   - 新增项目数 / 新增客户数 / 新增人才数: Project / Client / Candidate 的 createdAt 落月
//   - 项目人选数: ProjectCandidate.createdAt 落月 (加入项目的人选记录数)
//   - 范围 (与 @/lib/reports-scope 一致): admin/boss/finance = all (全量); leader = team (自己+下级);
//     advisor 等其余角色 = mine (仅自己)。各表归属人字段同 /reports 总览:
//     Invoice.requestedById / Offer.createdById / Recommendation.sentById /
//     Interview.kpiUserId (空回退项目 owner/mainConsultant) /
//     ProjectCandidate -> Project.ownerId|mainConsultantId / Project ownerId|mainConsultantId /
//     Client.maintainerId 或有项目命中 / Candidate.ownerId。
//   - 顾问排行榜: 按已到款金额, 归属同 /reports/team「回款额」—— Invoice.status === "paid" 且 paidAt 在窗口内,
//     优先按 allocations 分配 (amount 优先, 否则 percent 折算), 无带 userId 的分配则整笔归 requestedById;
//     OKR 完成率取 Okr.progress (0-1) 折算百分比, 排除 archived, 同 /reports/team「目标完成率」。
//
// 本文件顶部不静态 import 服务端模块 (prisma / reports-scope), 纯函数可被 node:test 直接加载;
// server 查询函数内部再动态 import, 只在服务端调用。

export type KpiUnit = "money" | "count";

export interface TimeWindow {
  start: Date;
  end: Date;
  label?: string;
}

export interface HomeKpiDatedRow {
  at: Date | string | null | undefined;
}

export interface HomeKpiInvoiceRow {
  status: string;
  amount?: number | null;
  paidAmount?: number | null;
  paidAt?: Date | string | null;
  issuedAt?: Date | string | null;
  financeApprovedAt?: Date | string | null;
  requestedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

export interface HomeKpiInput {
  invoices: HomeKpiInvoiceRow[];
  offers: HomeKpiDatedRow[];
  interviews: HomeKpiDatedRow[];
  recommendations: HomeKpiDatedRow[];
  projectCandidates: HomeKpiDatedRow[];
  onboarding: HomeKpiDatedRow[];
  projects: HomeKpiDatedRow[];
  clients: HomeKpiDatedRow[];
  candidates: HomeKpiDatedRow[];
}

export interface HomeKpiMetric {
  key: string;
  label: string;
  unit: KpiUnit;
  /** 本月值 */
  month: number;
  /** 本年累计 */
  year: number;
  /** 上月值 (环比分母) */
  prevMonth: number;
  /** 今日数 */
  today: number;
  /** 环比% (本月 vs 上月); 上月为 0 时为 null (界面显示 —) */
  momPct: number | null;
}

export interface LeaderboardInvoiceRow {
  requestedById: string;
  status?: string | null;
  paidAt?: Date | string | null;
  paidAmount?: number | null;
  amount?: number | null;
  allocations?: Array<{ userId?: string | null; amount?: number | null; percent?: number | null }>;
}

export interface LeaderboardOkrRow {
  userId: string;
  period?: string | null;
  periodStart?: Date | string | null;
  progress?: number | null;
  status?: string | null;
}

export interface LeaderboardPerson {
  id: string;
  name: string;
  role?: string | null;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  role: string;
  /** 窗口内已到款金额 (元) */
  paid: number;
  /** 窗口内 OKR 平均完成率 (0-100), 无 OKR 目标为 null */
  okrPct: number | null;
}

export interface HomeKpiBoard {
  scope: "mine" | "team" | "all";
  scopeLabel: string;
  metrics: HomeKpiMetric[];
  quarter: { label: string; rows: LeaderboardRow[] };
  year: { label: string; rows: LeaderboardRow[] };
  generatedAt: Date;
}

// ============ 时间窗口 ============

function toDate(v: Date | string | null | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function inWindow(d: Date | null, w: { start: Date; end: Date }): boolean {
  if (!d) return false;
  const t = d.getTime();
  return t >= w.start.getTime() && t < w.end.getTime();
}

/** 当月窗口 [本月1日0点, 下月1日0点) */
export function currentMonthWindow(now: Date = new Date()): { start: Date; end: Date } {
  const y = now.getFullYear();
  const m = now.getMonth();
  return { start: new Date(y, m, 1), end: new Date(y, m + 1, 1) };
}

/** 上月窗口 [上月1日0点, 本月1日0点) */
export function prevMonthWindow(now: Date = new Date()): { start: Date; end: Date } {
  const y = now.getFullYear();
  const m = now.getMonth();
  return { start: new Date(y, m - 1, 1), end: new Date(y, m, 1) };
}

/** 本年窗口 [1月1日0点, 次年1月1日0点) */
export function yearWindow(now: Date = new Date()): TimeWindow {
  const y = now.getFullYear();
  return { start: new Date(y, 0, 1), end: new Date(y + 1, 0, 1), label: `${y}年` };
}

/** 本季度窗口 [季度首月1日0点, 下季度首月1日0点) */
export function quarterWindow(now: Date = new Date()): TimeWindow {
  const y = now.getFullYear();
  const q = Math.floor(now.getMonth() / 3);
  return {
    start: new Date(y, q * 3, 1),
    end: new Date(y, q * 3 + 3, 1),
    label: `${y} Q${q + 1}`,
  };
}

/** 今日窗口 [今日0点, 明日0点) */
export function dayWindow(now: Date = new Date()): { start: Date; end: Date } {
  const y = now.getFullYear();
  const m = now.getMonth();
  const d = now.getDate();
  return { start: new Date(y, m, d), end: new Date(y, m, d + 1) };
}

// ============ 环比 ============

/** 环比% = (本月 - 上月) / 上月 * 100, 四舍五入取整; 上月为 0 返回 null (显示 —) */
export function momPct(current: number, previous: number): number | null {
  const cur = Number(current) || 0;
  const prev = Number(previous) || 0;
  if (prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

// ============ 纯计算 ============

interface Events {
  at: Date;
  value: number;
}

function collectDated(rows: HomeKpiDatedRow[]): Events[] {
  const out: Events[] = [];
  for (const r of rows) {
    const at = toDate(r.at);
    if (at) out.push({ at, value: 1 });
  }
  return out;
}

function sumInWindow(events: Events[], w: { start: Date; end: Date }): number {
  let sum = 0;
  for (const ev of events) {
    if (inWindow(ev.at, w)) sum += ev.value;
  }
  return sum;
}

function buildInvoiceEvents(invoices: HomeKpiInvoiceRow[]): { paid: Events[]; unpaid: Events[] } {
  const paid: Events[] = [];
  const unpaid: Events[] = [];
  for (const inv of invoices) {
    const amount = Number(inv.amount ?? 0) || 0;
    if (inv.status === "paid") {
      const at = toDate(inv.paidAt);
      if (!at) continue;
      const value = Number(inv.paidAmount ?? inv.amount ?? 0);
      paid.push({ at, value: Number.isFinite(value) ? value : 0 });
    } else if (inv.status === "issued") {
      const at = toDate(inv.issuedAt ?? inv.financeApprovedAt ?? inv.requestedAt ?? inv.createdAt);
      if (!at) continue;
      unpaid.push({ at, value: amount });
    }
  }
  return { paid, unpaid };
}

function makeMetric(
  key: string,
  label: string,
  unit: KpiUnit,
  events: Events[],
  now: Date,
): HomeKpiMetric {
  const monthWin = currentMonthWindow(now);
  const prevWin = prevMonthWindow(now);
  const yearWin = yearWindow(now);
  const todayWin = dayWindow(now);
  const month = sumInWindow(events, monthWin);
  const prevMonth = sumInWindow(events, prevWin);
  return {
    key,
    label,
    unit,
    month,
    year: sumInWindow(events, yearWin),
    prevMonth,
    today: sumInWindow(events, todayWin),
    momPct: momPct(month, prevMonth),
  };
}

/** 经营指标纯计算: 输入范围内已按权限过滤好的原始行, 输出 10 个指标的本月 / 本年 / 上月 / 今日 / 环比 */
export function computeHomeKpiStats(input: HomeKpiInput, now: Date = new Date()): HomeKpiMetric[] {
  const { paid, unpaid } = buildInvoiceEvents(input.invoices ?? []);

  return [
    makeMetric("paid", "已到款", "money", paid, now),
    makeMetric("unpaid", "未到款", "money", unpaid, now),
    makeMetric("onboard", "入职人数", "count", collectDated(input.onboarding ?? []), now),
    makeMetric("offer", "Offer 人数", "count", collectDated(input.offers ?? []), now),
    makeMetric("interview", "客户面试数", "count", collectDated(input.interviews ?? []), now),
    makeMetric("recommend", "推荐客户数", "count", collectDated(input.recommendations ?? []), now),
    makeMetric("project", "新增项目数", "count", collectDated(input.projects ?? []), now),
    makeMetric("client", "新增客户数", "count", collectDated(input.clients ?? []), now),
    makeMetric("candidate", "新增人才数", "count", collectDated(input.candidates ?? []), now),
    makeMetric("projectCandidate", "项目人选数", "count", collectDated(input.projectCandidates ?? []), now),
  ];
}

// ============ 顾问排行榜纯计算 ============

/** 按 /reports/team「回款额」口径把窗口内已到款发票归属到顾问 */
export function attributePaidByUser(
  invoices: LeaderboardInvoiceRow[],
  window: { start: Date; end: Date },
  allowedIds: Set<string> | null = null,
): Map<string, number> {
  const out = new Map<string, number>();
  const add = (uid: string, amount: number) => {
    if (allowedIds && !allowedIds.has(uid)) return;
    out.set(uid, (out.get(uid) || 0) + amount);
  };

  for (const inv of invoices ?? []) {
    if (inv.status && inv.status !== "paid") continue;
    const at = toDate(inv.paidAt);
    if (!inWindow(at, window)) continue;
    const total = Number(inv.paidAmount ?? inv.amount ?? 0) || 0;
    const allocs = (inv.allocations ?? []).filter((a) => a && a.userId);
    if (allocs.length === 0) {
      // 没有任何带 userId 的分配: 整笔归申请人
      if (inv.requestedById) add(inv.requestedById, total);
      continue;
    }
    for (const a of allocs) {
      const uid = a.userId as string;
      const amt = a.amount ?? (a.percent != null ? (total * Number(a.percent)) / 100 : 0);
      add(uid, Number(amt) || 0);
    }
  }
  return out;
}

function okrCompletionByUser(
  okrs: LeaderboardOkrRow[],
  window: { start: Date; end: Date },
  mode: "quarter" | "year",
): Map<string, number> {
  const acc = new Map<string, { sum: number; count: number }>();
  for (const o of okrs ?? []) {
    if (!o || !o.userId) continue;
    if (o.status === "archived") continue;
    if (mode === "quarter" && o.period !== "quarterly") continue;
    const start = toDate(o.periodStart);
    if (!inWindow(start, window)) continue;
    const progress = Number(o.progress) || 0;
    const cur = acc.get(o.userId) || { sum: 0, count: 0 };
    cur.sum += progress;
    cur.count += 1;
    acc.set(o.userId, cur);
  }
  const out = new Map<string, number>();
  for (const [uid, v] of acc) {
    if (v.count > 0) out.set(uid, Math.round((v.sum / v.count) * 100));
  }
  return out;
}

/** 顾问排行榜: 本季度/本年度窗口内按已到款金额降序, 附 OKR 完成率 (无目标为 null), Top N */
export function computeAdvisorLeaderboard(
  people: LeaderboardPerson[],
  invoices: LeaderboardInvoiceRow[],
  okrs: LeaderboardOkrRow[],
  window: { start: Date; end: Date },
  mode: "quarter" | "year",
  limit = 8,
): LeaderboardRow[] {
  const allowed = new Set((people ?? []).map((p) => p.id));
  const paidByUser = attributePaidByUser(invoices, window, allowed);
  const okrByUser = okrCompletionByUser(okrs, window, mode);

  const rows = (people ?? [])
    .map((p) => ({
      userId: p.id,
      name: p.name || "—",
      role: p.role || "advisor",
      paid: paidByUser.get(p.id) || 0,
      okrPct: okrByUser.has(p.id) ? (okrByUser.get(p.id) as number) : null,
    }))
    .filter((r) => r.paid > 0)
    .sort((a, b) => b.paid - a.paid || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  return rows.slice(0, limit).map((r, i) => ({ ...r, rank: i + 1 }));
}

// ============ server 查询 ============

/**
 * 首页经营看板加载: 按当前登录人角色默认范围过滤 (admin/boss/finance=全量, leader=团队, 其余=仅自己)。
 * 未登录返回 null (首页组件此时不渲染指标区块)。
 */
export async function loadHomeKpiBoard(): Promise<HomeKpiBoard | null> {
  const [{ prisma }, scopeTools] = await Promise.all([
    import("@/lib/prisma"),
    import("@/lib/reports-scope"),
  ]);

  const viewer = await scopeTools.getReportViewer();
  if (!viewer) return null;

  const scope = scopeTools.defaultReportScope(viewer);
  const userIds = await scopeTools.getReportScopeUserIds(viewer, scope);
  const label = scopeTools.scopeLabel(scope);
  const workspaceId = viewer.workspaceId;

  const invoiceWhere = { workspaceId, ...(userIds ? { requestedById: { in: userIds } } : {}) };
  const offerWhere = { workspaceId, ...(userIds ? { createdById: { in: userIds } } : {}) };
  // Interview 无 workspaceId: 走 projectCandidate -> project; kpiUserId 为空时回退项目 owner/mainConsultant
  const interviewWhere = {
    status: { not: "cancelled" },
    projectCandidate: { project: { workspaceId } },
    ...(userIds
      ? {
          OR: [
            { kpiUserId: { in: userIds } },
            {
              kpiUserId: null,
              projectCandidate: {
                project: {
                  OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }],
                },
              },
            },
          ],
        }
      : {}),
  };
  const recWhere = { workspaceId, ...(userIds ? { sentById: { in: userIds } } : {}) };
  const pcWhere = {
    project: userIds
      ? {
          workspaceId,
          OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }],
        }
      : { workspaceId },
  };
  const projectWhere = {
    workspaceId,
    ...(userIds
      ? { OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }] }
      : {}),
  };
  // 客户范围同 /reports/clients: 维护人命中, 或有项目 owner/mainConsultant 命中
  const clientWhere = userIds
    ? {
        workspaceId,
        OR: [
          { maintainerId: { in: userIds } },
          {
            projects: {
              some: {
                OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }],
              },
            },
          },
        ],
      }
    : { workspaceId };
  const candidateWhere = { workspaceId, ...(userIds ? { ownerId: { in: userIds } } : {}) };

  const [invoices, offers, interviews, recommendations, projectCandidates, projects, clients, candidates, people] =
    await Promise.all([
      prisma.invoice.findMany({
        where: invoiceWhere,
        select: {
          status: true,
          amount: true,
          paidAmount: true,
          paidAt: true,
          issuedAt: true,
          financeApprovedAt: true,
          requestedAt: true,
          createdAt: true,
          requestedById: true,
          allocations: { select: { userId: true, amount: true, percent: true } },
        },
      }),
      prisma.offer.findMany({ where: offerWhere, select: { createdAt: true } }),
      prisma.interview.findMany({ where: interviewWhere, select: { scheduledAt: true } }),
      prisma.recommendation.findMany({ where: recWhere, select: { sentAt: true } }),
      prisma.projectCandidate.findMany({ where: pcWhere, select: { createdAt: true, onboardDate: true } }),
      prisma.project.findMany({ where: projectWhere, select: { createdAt: true } }),
      prisma.client.findMany({ where: clientWhere, select: { createdAt: true } }),
      prisma.candidate.findMany({ where: candidateWhere, select: { createdAt: true } }),
      prisma.user.findMany({
        where: { workspaceId, ...(userIds ? { id: { in: userIds } } : {}) },
        select: { id: true, name: true, role: true },
      }),
    ]);

  const peopleIds = people.map((p) => p.id);
  const okrs =
    peopleIds.length > 0
      ? await prisma.okr.findMany({
          where: { workspaceId, userId: { in: peopleIds }, status: { not: "archived" } },
          select: { userId: true, period: true, periodStart: true, progress: true, status: true },
        })
      : [];

  const now = new Date();
  const metrics = computeHomeKpiStats(
    {
      invoices,
      offers: offers.map((o) => ({ at: o.createdAt })),
      interviews: interviews.map((it) => ({ at: it.scheduledAt })),
      recommendations: recommendations.map((r) => ({ at: r.sentAt })),
      projectCandidates: projectCandidates.map((pc) => ({ at: pc.createdAt })),
      onboarding: projectCandidates.map((pc) => ({ at: pc.onboardDate })),
      projects: projects.map((p) => ({ at: p.createdAt })),
      clients: clients.map((c) => ({ at: c.createdAt })),
      candidates: candidates.map((c) => ({ at: c.createdAt })),
    },
    now,
  );

  const qWin = quarterWindow(now);
  const yWin = yearWindow(now);

  return {
    scope,
    scopeLabel: label,
    metrics,
    quarter: {
      label: qWin.label || "",
      rows: computeAdvisorLeaderboard(people, invoices, okrs, qWin, "quarter", 8),
    },
    year: {
      label: yWin.label || "",
      rows: computeAdvisorLeaderboard(people, invoices, okrs, yWin, "year", 8),
    },
    generatedAt: now,
  };
}
