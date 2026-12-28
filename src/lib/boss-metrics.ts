// AI Hunter · 老板端经营指标聚合 (2026-12-11)
//
// 为什么有它: 老板端原来是**写死的演示数字** —— 营收 ¥4.82M / 活跃客户 128 /
//   回款率 96% / 关键项目 4 条全是假的, 而库里真实的 Client / Project / Invoice
//   可能一行都没有 (维护者 12-11: "生产系统, 需要清理所有测试数据")。
//   ⇒ 现在这些数字一律从**真实数据**算; 没有数据就显示"暂无数据", 不再编。
//
// 数据源 (prisma):
//   Client   → 活跃客户数 / 客户结构 (按 tag) / 拖款客户
//   Invoice  → 营收 (已开票金额) / 回款率 (paid 占 issued+paid)
//   Project  → 关键项目 (预计收入 = budget × feePercent)
//   User     → 顾问数 / 本月新增 / 本月离职 / 平均工龄
//
// ⚠️ 只在服务端用 (import prisma), 页面必须能 await。

import { prisma } from "./prisma";

export interface ClientMixItem {
  tag: string;
  count: number;
  pct: number;
  tone: string;
}

export interface KeyProjectItem {
  id: string;
  name: string;
  sub: string;
  tag: string;
  tagTone: string;
  amount: string;
  progress: number;
  tone: "ok" | "warn" | "danger";
  danger: boolean;
}

export interface BossMetrics {
  /** 是否存在任何可分析的业务数据 (决定整页是"空态"还是"有数据") */
  hasData: boolean;
  /** 本月已开票金额 (issued + paid) */
  revenueThisMonth: number | null;
  /** 回款率 (paid / (issued + paid)), 0-100; 没有发票则 null */
  collectedRate: number | null;
  /** 拖款客户数 (已开票未回款) */
  overdueClients: number;
  activeClients: number;
  totalClients: number;
  clientMix: ClientMixItem[];
  /** 近 9 个月营收 (万元), 不足补 null */
  monthly: { m: string; v: number }[];
  keyProjects: KeyProjectItem[];
  advisorCount: number;
  newThisMonth: number;
  leavedThisMonth: number;
  avgTenureYears: number | null;
  /** 真实数据的风险提示 (替代原来写死的"字节跳动/小红书") */
  insights: string[];
}

/** 金额格式化: 680000 → ¥680K ; 4820000 → ¥4.82M */
export function fmtMoney(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `¥${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `¥${Math.round(n / 1_000)}K`;
  return `¥${Math.round(n)}`;
}

const TAG_TONE: Record<string, string> = {
  KA: "ka",
  PS: "ps",
  PRO: "pro",
  MPC: "mpc",
};

export async function loadBossMetrics(): Promise<BossMetrics> {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  const [clients, invoices, projects, users] = await Promise.all([
    prisma.client.findMany({
      select: { id: true, name: true, tag: true, health: true },
    }),
    prisma.invoice.findMany({
      select: { id: true, amount: true, status: true, requestedAt: true, financeApprovedAt: true },
    }),
    prisma.project.findMany({
      where: { status: "active" },
      select: {
        id: true,
        title: true,
        stage: true,
        budget: true,
        feePercent: true,
        client: { select: { name: true, tag: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 10,
    }),
    prisma.user.findMany({
      // ⚠️ User 表**没有 offboardedAt 字段** (只有 status) —— 离职时间无来源
      select: { id: true, createdAt: true, status: true },
    }),
  ]);

  // ---- 营收 / 回款 ----
  const issued = invoices.filter((i) => i.status === "issued" || i.status === "paid");
  const paid = invoices.filter((i) => i.status === "paid");
  const revenueThisMonth = issued.length
    ? issued
        .filter((i) => (i.financeApprovedAt ?? i.requestedAt) >= monthStart)
        .reduce((s, i) => s + (i.amount || 0), 0)
    : null;
  const collectedRate = issued.length
    ? Math.round((paid.reduce((s, i) => s + (i.amount || 0), 0) / issued.reduce((s, i) => s + (i.amount || 0), 0)) * 100)
    : null;
  const overdueClients = issued.filter((i) => i.status === "issued").length;

  // ---- 近 9 个月营收 (万元) ----
  const monthly: { m: string; v: number }[] = [];
  for (let k = 8; k >= 0; k--) {
    const d = new Date(now.getFullYear(), now.getMonth() - k, 1);
    const next = new Date(now.getFullYear(), now.getMonth() - k + 1, 1);
    const sum = issued
      .filter((i) => {
        const t = i.financeApprovedAt ?? i.requestedAt;
        return t >= d && t < next;
      })
      .reduce((s, i) => s + (i.amount || 0), 0);
    monthly.push({ m: `${d.getMonth() + 1}月`, v: sum / 10000 });
  }

  // ---- 客户 ----
  const activeClients = clients.filter((c) => (c.health || "").toUpperCase() !== "POOR").length;
  const mixMap = new Map<string, number>();
  for (const c of clients) {
    const t = (c.tag || "PS").toUpperCase();
    mixMap.set(t, (mixMap.get(t) || 0) + 1);
  }
  const totalClients = clients.length;
  const clientMix: ClientMixItem[] = [...mixMap.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([tag, count]) => ({
      tag,
      count,
      pct: totalClients ? Math.round((count / totalClients) * 100) : 0,
      tone: TAG_TONE[tag] || "ps",
    }));

  // ---- 关键项目 ----
  const keyProjects: KeyProjectItem[] = projects.map((p) => {
    const expected = p.budget != null && p.feePercent != null ? (p.budget * p.feePercent) / 100 : null;
    const clientName = p.client?.name || "未关联客户";
    const tag = (p.client?.tag || "PS").toUpperCase();
    return {
      id: p.id,
      name: `${clientName} · ${p.title}`,
      sub: `阶段 ${p.stage || "-"}`,
      tag,
      tagTone: TAG_TONE[tag] || "ps",
      amount: expected != null ? fmtMoney(expected) : "待定",
      progress: p.stage === "placed" || p.stage === "hired" ? 100 : 40,
      tone: p.stage === "placed" || p.stage === "hired" ? "ok" : "warn",
      danger: false,
    } as KeyProjectItem;
  });

  // ---- 团队 ----
  const advisorCount = users.length;
  const newThisMonth = users.filter((u) => u.createdAt >= monthStart).length;
  // User 表无 offboardedAt ⇒ 无法算"本月离职"; 退而给"已停用/离职"人数
  const leavedThisMonth = users.filter((u) => (u.status || "active") !== "active").length;
  const tenures = users.map((u) => (now.getTime() - u.createdAt.getTime()) / (365.25 * 24 * 3600 * 1000));
  const avgTenureYears = tenures.length ? Number((tenures.reduce((s, t) => s + t, 0) / tenures.length).toFixed(1)) : null;

  // ---- 真实洞察 (替代写死的假洞察) ----
  const insights: string[] = [];
  if (overdueClients > 0) insights.push(`有 ${overdueClients} 张已开票未回款, 建议跟进回款节奏`);
  if (clientMix.length && clientMix[0].pct >= 45)
    insights.push(`客户结构集中在 ${clientMix[0].tag} (${clientMix[0].pct}%), 建议拓展其他服务模式分散风险`);
  if (activeClients === 0 && totalClients > 0) insights.push("客户健康度全部为 POOR, 建议逐个复核");
  if (projects.length === 0 && clients.length > 0) insights.push("已录入客户但没有在跟项目, 建议尽快建项目");
  if (!insights.length) insights.push("当前无异常项, 可按节奏推进现有 Pipeline");

  return {
    hasData: clients.length > 0 || invoices.length > 0 || projects.length > 0,
    revenueThisMonth,
    collectedRate,
    overdueClients,
    activeClients,
    totalClients,
    clientMix,
    monthly,
    keyProjects,
    advisorCount,
    newThisMonth,
    leavedThisMonth,
    avgTenureYears,
    insights,
  };
}
