// AI Hunter · Leader 端「团队 Pipeline」
// 结构: 页头 + AI 洞察 + 指标 + 团队候选人 Pipeline + (顾问排行 / 团队健康度)
// 视觉: 设计系统 v2 (ds-* 组件) + pages/misc.css
//
// 2026-12-11 (生产不保留任何 mock/演示数据):
//   本页原先 import 的 CANDIDATES / TEAM_MEMBERS 全是假数据, 已改为直接读 prisma:
//     团队成员 → User (同 workspace, 在职)
//     候选人   → Candidate (按 ownerId 分组统计)
//     阶段/项目 → ProjectCandidate → Project → Client
//     AI 评分  → Assessment
//     业绩     → Offer / Invoice
//   没有真实数据源的指标 (人效 / 留存率 / 完成率 等) 一律显示 "—", 不编数字。

import Link from "next/link";
import { Fragment } from "react";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { isActiveUserStatus } from "@/lib/user-status";
import {
  CANDIDATE_STATUS_LABEL,
  CLIENT_TAG_LABEL,
  PROJECT_STAGE_LABEL,
  labelOf,
} from "@/lib/labels";
import {
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  PageHeader,
  StatTile,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { canReviewProject, canReviewRecommendation } from "@/lib/review";
import { ProjectReviewActions } from "@/components/ProjectReviewActions";
import { RecommendationReview } from "@/app/recommendations/RecommendationReview";

export const dynamic = "force-dynamic";

/** Pipeline 阶段 (ProjectCandidate.stage) 语义色调; 文案统一走 @/lib/labels 的 PROJECT_STAGE_LABEL */
const STAGE_TONE: Record<string, "neutral" | "accent" | "ok" | "info"> = {
  sourced: "neutral",
  screened: "info",
  interview: "info",
  interviewed: "info",
  offered: "accent",
  offer: "accent",
  hired: "ok",
  none: "neutral",
};

// PROJECT_STAGE_LABEL 口径是 interviewed/offered; 主流程/历史数据里还有 interview/offer/interviewing 别名
const STAGE_ALIAS: Record<string, string> = {
  interview: "interviewed",
  interviewing: "interviewed",
  offer: "offered",
};

/** 阶段中文名: none 显示「未入项目」, 其余查共享字典 + 别名归一, 未知值原样返回 */
function stageLabel(stage: string): string {
  if (stage === "none") return "未入项目";
  return labelOf(PROJECT_STAGE_LABEL, STAGE_ALIAS[stage] ?? stage);
}

/**
 * 「在跟」的候选人状态: 在库 / 面试中 / 已发 Offer。
 * passive(在看机会) 与 archived(已归档) 不算在跟, placed(已入职) 不再占用顾问产能。
 */
const IN_PIPELINE_STATUSES = ["active", "interviewing", "offered"];

/** Pipeline 表格一次最多渲染的候选人数 (真实总数在标题与页脚里给全量) */
const PIPELINE_LIMIT = 200;

/** 项目连续多少天无进展算「停滞」 */
const STALLED_DAYS_THRESHOLD = 7;

/** 洞察里「近 N 天新增」的时间窗口 */
const INSIGHT_WINDOW_DAYS = 7;

/** 金额(元) → ¥1,234 */
function formatMoney(amount: number): string {
  return `¥${Math.round(amount).toLocaleString("zh-CN")}`;
}

/** 日期 → YYYY-MM-DD, 没值给 "—" */
function formatDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("zh-CN");
}

// 长文本会把表格按内容撑宽、把最右列挤出首屏; 截断后靠 title 悬浮看全文 (同 offers 页做法)
function clampCell(s: string, max = 12): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

/** 进度条: 纯色, 不带渐变 */
function Progress({ value, label, tone }: { value: number; label?: string; tone?: "ok" | "warn" | "danger" }) {
  const width = Math.max(0, Math.min(100, value));
  return (
    <div className="misc-progress">
      <div className="misc-progress__track">
        <div
          className={`misc-progress__fill${tone ? ` misc-progress__fill--${tone}` : ""}`}
          style={{ width: `${width}%` }}
        />
      </div>
      <span className="misc-progress__num">{label ?? value}</span>
    </div>
  );
}

export default async function LeaderDashboard() {
  // ---------- 1. 当前身份与 workspace ----------
  const me = await getSessionFromCookiesAsync();
  if (!me) redirect("/login?from=/leader");
  // workspace 口径: 优先用登录人自己的 workspace, 拿不到再回落到库里第一个 workspace
  const dbMe = await prisma.user.findUnique({ where: { id: me.id }, select: { workspaceId: true } });
  const workspaceId = dbMe?.workspaceId ?? (await resolveDefaultWorkspaceId());

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const insightWindowStart = new Date(now.getTime() - INSIGHT_WINDOW_DAYS * 24 * 60 * 60 * 1000);

  // ---------- 2. 团队成员 (User 表) ----------
  const dbUsers = await prisma.user.findMany({
    where: { workspaceId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      title: true,
      avatar: true,
      status: true,
      createdAt: true,
    },
    orderBy: [{ role: "asc" }, { name: "asc" }],
  });
  const memberIds: string[] = dbUsers.map((u: any) => u.id);

  // ---------- 3. 其余真实数据 ----------
  // 候选人先查: 下面的评估/沟通要按 candidateId 取
  const dbCandidates = await prisma.candidate.findMany({
    where: { workspaceId },
    select: {
      id: true,
      name: true,
      currentCompany: true,
      currentPosition: true,
      currentLevel: true,
      totalWorkYears: true,
      status: true,
      ownerId: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: { updatedAt: "desc" },
    take: PIPELINE_LIMIT,
  });
  const candidateIds: string[] = dbCandidates.map((c: any) => c.id);

  const [dbUserRoles, dbProjectCandidates, dbAssessments, dbComms, dbProjects, dbOffers, dbInvoices, dbStatusGroups, dbOwnerGroups] =
    await Promise.all([
      prisma.userRole.findMany({
        where: { userId: { in: memberIds } },
        select: { userId: true, role: true },
      }),
      prisma.projectCandidate.findMany({
        where: { project: { workspaceId } },
        select: {
          candidateId: true,
          stage: true,
          updatedAt: true,
          project: { select: { id: true, title: true, client: { select: { name: true, tag: true } } } },
        },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.assessment.findMany({
        where: { candidateId: { in: candidateIds } },
        select: {
          candidateId: true,
          overallScore: true,
          weightedOverall: true,
          recommendationLevel: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
      }),
      prisma.communication.findMany({
        where: { candidateId: { in: candidateIds } },
        select: { candidateId: true, occurredAt: true },
        orderBy: { occurredAt: "desc" },
      }),
      prisma.project.findMany({
        where: { workspaceId },
        select: { id: true, title: true, status: true, stalledDays: true },
      }),
      prisma.offer.findMany({
        where: { workspaceId },
        select: { createdById: true, ownerConsultantId: true, createdAt: true },
      }),
      prisma.invoice.findMany({
        where: { workspaceId, status: "paid" },
        select: { amount: true, requestedById: true, paidAt: true },
      }),
      prisma.candidate.groupBy({
        by: ["status"],
        where: { workspaceId },
        _count: { _all: true },
      }),
      prisma.candidate.groupBy({
        by: ["ownerId"],
        where: { workspaceId, status: { in: IN_PIPELINE_STATUSES } },
        _count: { _all: true },
      }),
    ]);

  // ---------- 3b. 待审核队列 (项目职位 + 推荐报告) ----------
  // 一律分表查再 Map 拼装, 避免 Prisma 嵌套 include (生产曾因嵌套 include 崩过)
  const reviewUid = me?.id ?? "";
  const pendingProjects = await prisma.project.findMany({
    where: { workspaceId, reviewStatus: "pending" },
    orderBy: { createdAt: "desc" },
    take: 20,
    select: { id: true, title: true, ownerId: true, reviewStatus: true, reviewNote: true, createdAt: true },
  });
  const pendingRecs = await prisma.recommendation.findMany({
    where: { workspaceId, reviewStatus: "pending" },
    orderBy: { sentAt: "desc" },
    take: 20,
    select: {
      id: true,
      projectId: true,
      candidateId: true,
      sentById: true,
      reviewStatus: true,
      reviewNote: true,
      sentAt: true,
    },
  });

  const pendingReqUserIds = Array.from(
    new Set([
      ...pendingProjects.map((p: any) => p.ownerId),
      ...pendingRecs.map((r: any) => r.sentById),
    ].filter((x): x is string => typeof x === "string" && x.length > 0)),
  );
  const pendingReqProjectIds = Array.from(
    new Set(pendingRecs.map((r: any) => r.projectId).filter((x): x is string => typeof x === "string" && x.length > 0)),
  );
  const pendingReqCandidateIds = Array.from(
    new Set(pendingRecs.map((r: any) => r.candidateId).filter((x): x is string => typeof x === "string" && x.length > 0)),
  );

  const [pendingUsers, pendingRecProjects, pendingRecCandidates] = await Promise.all([
    pendingReqUserIds.length > 0
      ? prisma.user.findMany({ where: { id: { in: pendingReqUserIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    pendingReqProjectIds.length > 0
      ? prisma.project.findMany({
          where: { id: { in: pendingReqProjectIds } },
          select: { id: true, title: true, ownerId: true, mainConsultantId: true },
        })
      : Promise.resolve([]),
    pendingReqCandidateIds.length > 0
      ? prisma.candidate.findMany({
          where: { id: { in: pendingReqCandidateIds } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
  ]);
  const pendingUserName = new Map<string, string>(pendingUsers.map((u: any) => [u.id, u.name]));
  const pendingRecProjectById = new Map<string, any>(pendingRecProjects.map((p: any) => [p.id, p]));
  const pendingRecCandidateById = new Map<string, any>(pendingRecCandidates.map((c: any) => [c.id, c]));

  const pendingProjectRows = await Promise.all(
    pendingProjects.map(async (p: any) => ({
      id: p.id,
      title: p.title,
      ownerName: pendingUserName.get(p.ownerId) ?? "—",
      createdAt: p.createdAt,
      canReview: await canReviewProject(p, reviewUid),
    })),
  );
  const pendingRecRows = await Promise.all(
    pendingRecs.map(async (r: any) => {
      const recProject = pendingRecProjectById.get(r.projectId);
      const recCandidate = pendingRecCandidateById.get(r.candidateId);
      return {
        id: r.id,
        candidateName: recCandidate?.name ?? "—",
        projectTitle: recProject?.title ?? "—",
        sentByName: pendingUserName.get(r.sentById) ?? "—",
        sentAt: r.sentAt,
        canReview: await canReviewRecommendation(
          r,
          {
            id: recProject?.id,
            ownerId: recProject?.ownerId,
            mainConsultantId: recProject?.mainConsultantId,
          },
          reviewUid,
        ),
      };
    }),
  );

  // ---------- 4. 派生数据 ----------
  // 多角色 (v0.8.48): User.role 兜底 + UserRole 表
  const roleMap = new Map<string, Set<string>>();
  for (const u of dbUsers) roleMap.set(u.id, new Set<string>([u.role]));
  for (const r of dbUserRoles) roleMap.get(r.userId)?.add(r.role);

  const members = dbUsers.filter((u: any) => isActiveUserStatus(u.status));
  const memberById = new Map(members.map((u: any) => [u.id, u]));
  const advisors = members.filter((u: any) => roleMap.get(u.id)?.has("advisor"));

  // 候选人状态分布 (全量, 不受表格 take 限制)
  const statusCount = new Map<string, number>();
  for (const g of dbStatusGroups) statusCount.set(g.status, (g as any)._count._all);
  const totalCandidates = [...statusCount.values()].reduce((a, b) => a + b, 0);
  const activeCandidates = statusCount.get("active") ?? 0;
  const interviewingCandidates = statusCount.get("interviewing") ?? 0;
  const offeredCandidates = statusCount.get("offered") ?? 0;
  const placedCandidates = statusCount.get("placed") ?? 0;

  // 每位顾问的在跟候选人数 (全量 groupBy)
  const inPipelineByOwner = new Map<string, number>();
  for (const g of dbOwnerGroups) inPipelineByOwner.set((g as any).ownerId, (g as any)._count._all);
  const inPipelineTotal = [...inPipelineByOwner.values()].reduce((a, b) => a + b, 0);

  // 候选人最新项目阶段 / AI 评分 / 最近沟通 (按 createdAt desc 取第一条 = 最新)
  const stageByCandidate = new Map<string, any>();
  for (const pc of dbProjectCandidates) {
    const prev = stageByCandidate.get(pc.candidateId);
    if (!prev || new Date(pc.updatedAt).getTime() > new Date(prev.updatedAt).getTime()) {
      stageByCandidate.set(pc.candidateId, pc);
    }
  }
  const assessmentByCandidate = new Map<string, any>();
  for (const a of dbAssessments) {
    if (!assessmentByCandidate.has(a.candidateId)) assessmentByCandidate.set(a.candidateId, a);
  }
  const lastCommByCandidate = new Map<string, any>();
  for (const c of dbComms) {
    if (!lastCommByCandidate.has(c.candidateId)) lastCommByCandidate.set(c.candidateId, c);
  }

  // Pipeline 行 + 按顾问分组
  const pipelineRows = dbCandidates.map((c: any) => ({
    candidate: c,
    owner: memberById.get(c.ownerId) ?? null,
  }));
  const groupMap = new Map<string, { key: string; label: string; rows: typeof pipelineRows }>();
  for (const row of pipelineRows) {
    const key = row.owner ? row.owner.id : "__unassigned__";
    const g = groupMap.get(key) ?? {
      key,
      label: row.owner ? row.owner.name : "未归属顾问",
      rows: [],
    };
    g.rows.push(row);
    groupMap.set(key, g);
  }
  const groups = [...groupMap.values()].sort((a, b) => a.label.localeCompare(b.label, "zh-CN"));

  // 项目 / Offer / 回款
  const activeProjects = dbProjects.filter((p: any) => p.status === "active");
  const stalledProjects = activeProjects.filter((p: any) => (p.stalledDays ?? 0) >= STALLED_DAYS_THRESHOLD);

  const offersThisMonthByUser = new Map<string, number>();
  let offersThisMonth = 0;
  for (const o of dbOffers) {
    if (new Date(o.createdAt).getTime() < monthStart.getTime()) continue;
    offersThisMonth += 1;
    const ids = new Set<string>([o.createdById, o.ownerConsultantId].filter(Boolean) as string[]);
    for (const id of ids) offersThisMonthByUser.set(id, (offersThisMonthByUser.get(id) ?? 0) + 1);
  }

  const revenueByUser = new Map<string, number>();
  let revenueThisMonth = 0;
  let paidInvoiceCount = 0;
  for (const inv of dbInvoices) {
    if (!inv.paidAt || new Date(inv.paidAt).getTime() < monthStart.getTime()) continue;
    revenueThisMonth += inv.amount;
    paidInvoiceCount += 1;
    revenueByUser.set(inv.requestedById, (revenueByUser.get(inv.requestedById) ?? 0) + inv.amount);
  }

  const newCandidatesThisWeek = dbCandidates.filter(
    (c: any) => new Date(c.createdAt).getTime() >= insightWindowStart.getTime(),
  ).length;
  const candidatesWithoutProject = dbCandidates.filter(
    (c: any) => !stageByCandidate.has(c.id),
  ).length;
  const candidatesWithoutScore = dbCandidates.filter(
    (c: any) => !assessmentByCandidate.has(c.id),
  ).length;

  // ---------- 5. 页面文案里的真实数字 ----------
  const insightLines: string[] = [];
  if (inPipelineTotal > 0) {
    insightLines.push(
      `团队当前在跟候选人 ${inPipelineTotal} 位，其中面试中 ${interviewingCandidates} 位、已发 Offer ${offeredCandidates} 位。`,
    );
  }
  if (newCandidatesThisWeek > 0) {
    insightLines.push(`近 ${INSIGHT_WINDOW_DAYS} 天新增候选人 ${newCandidatesThisWeek} 位。`);
  }
  if (offersThisMonth > 0) {
    insightLines.push(`本月新增 Offer ${offersThisMonth} 个。`);
  }
  if (revenueThisMonth > 0) {
    insightLines.push(`本月已回款 ${formatMoney(revenueThisMonth)}（${paidInvoiceCount} 张发票）。`);
  }
  if (stalledProjects.length > 0) {
    insightLines.push(
      `${stalledProjects.length} 个项目已连续 ${STALLED_DAYS_THRESHOLD} 天以上无进展：${stalledProjects
        .slice(0, 3)
        .map((p: any) => p.title)
        .join("、")}${stalledProjects.length > 3 ? " 等" : ""}。`,
    );
  }

  const strengths: string[] = [];
  if (interviewingCandidates > 0) strengths.push(`面试中候选人 ${interviewingCandidates} 位`);
  if (offersThisMonth > 0) strengths.push(`本月新增 Offer ${offersThisMonth} 个`);
  if (revenueThisMonth > 0) strengths.push(`本月回款 ${formatMoney(revenueThisMonth)}`);
  if (newCandidatesThisWeek > 0) strengths.push(`近 ${INSIGHT_WINDOW_DAYS} 天新增候选人 ${newCandidatesThisWeek} 位`);

  const improvements: string[] = [];
  if (stalledProjects.length > 0) {
    improvements.push(`${stalledProjects.length} 个项目连续 ${STALLED_DAYS_THRESHOLD} 天以上无进展`);
  }
  if (candidatesWithoutProject > 0) {
    improvements.push(`${candidatesWithoutProject} 位候选人尚未进入任何项目`);
  }
  if (candidatesWithoutScore > 0) {
    improvements.push(`${candidatesWithoutScore} 位候选人缺少 AI 评分`);
  }
  const archivedCandidates = statusCount.get("archived") ?? 0;
  if (archivedCandidates > 0) improvements.push(`${archivedCandidates} 位候选人已归档`);

  // 顾问排行 (真实聚合: 在跟候选 / 本月 Offer / 本月回款)
  const ranking = advisors
    .map((a: any) => ({
      user: a,
      initials: String(a.name || "?").slice(0, 1),
      inPipeline: inPipelineByOwner.get(a.id) ?? 0,
      offers: offersThisMonthByUser.get(a.id) ?? 0,
      revenue: revenueByUser.get(a.id) ?? 0,
    }))
    .sort((x, y) => y.offers - x.offers || y.revenue - x.revenue || y.inPipeline - x.inPipeline);

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="团队 Pipeline"
        description={`${advisors.length} 位顾问 · 团队共 ${members.length} 位成员 · ${totalCandidates} 位候选人 · ${activeProjects.length} 个进行中项目`}
        actions={
          <Link href="/leader/report" className="ds-btn ds-btn--primary ds-btn--md">
            团队周报
          </Link>
        }
      />

      {/* 团队 AI 洞察 (数字全部来自当前团队数据) */}
      <div className="misc-ai">
        <div className="misc-ai__hd">
          <span className="misc-ai__label">
            <Icon name="bulb" size={16} />
            团队 AI 洞察
          </span>
          <span className="misc-ai__ts">基于当前团队数据生成</span>
        </div>
        <div className="misc-ai__body">
          {insightLines.length > 0 ? (
            <ul className="misc-ai__list">
              {insightLines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : (
            "当前工作区还没有候选人与项目记录，洞察将在有真实数据后自动生成。"
          )}
        </div>
        <div className="misc-ai__actions">
          <Link href="/leader/members" className="ds-btn ds-btn--primary ds-btn--sm">
            成员管理
          </Link>
        </div>
      </div>

      {/* 指标 */}
      <div className="misc-grid misc-grid--4">
        <Link href="/leader/report" className="misc-stat-link" aria-label="本月回款 · 查看报表">
          <StatTile
            label="本月回款"
            value={formatMoney(revenueThisMonth)}
            hint={revenueThisMonth > 0 ? `${paidInvoiceCount} 张已支付发票` : "本月无已支付发票"}
          />
        </Link>
        <Link href="/leader/members" className="misc-stat-link" aria-label="活跃候选人 · 查看成员">
          <StatTile
            label="活跃候选人"
            value={activeCandidates}
            hint={`候选人库共 ${totalCandidates} 位`}
          />
        </Link>
        <Link href="/leader/report" className="misc-stat-link" aria-label="面试中 · 查看报表">
          <StatTile
            label="面试中"
            value={interviewingCandidates}
            hint={`已入职 ${placedCandidates} 位`}
          />
        </Link>
        <Link href="/leader/report" className="misc-stat-link" aria-label="入职转化率 · 查看报表">
          <StatTile
            label="入职转化率"
            value={totalCandidates > 0 ? `${((placedCandidates / totalCandidates) * 100).toFixed(1)}%` : "—"}
            hint={totalCandidates > 0 ? `已入职 ${placedCandidates} / 候选人库 ${totalCandidates}` : "暂无数据"}
          />
        </Link>
      </div>

      {/* 待审核队列: 项目职位审核 + 推荐报告审核 */}
      <Card padded={false}>
        <CardHeader
          title="待审核"
          description={`${pendingProjectRows.length} 个项目职位 · ${pendingRecRows.length} 份推荐报告`}
        />
        <CardBody>
          <div className="ldr-review-section">
            <div className="ldr-review-title">项目职位</div>
            {pendingProjectRows.length === 0 ? (
              <div className="misc-person__meta">暂无待审核项目职位</div>
            ) : (
              <div className="ldr-review-list">
                {pendingProjectRows.map((p) => (
                  <div key={p.id} className="ldr-review-row">
                    <div>
                      <Link href={`/advisor/projects/${p.id}`} className="misc-link" title={p.title}>
                        {p.title}
                      </Link>
                      <div className="misc-person__meta">
                        {p.ownerName} · {formatDate(p.createdAt)}
                      </div>
                    </div>
                    <div className="ldr-review-actions">
                      <Tag tone="warn" size="sm">
                        待审核
                      </Tag>
                      <ProjectReviewActions
                        projectId={p.id}
                        projectTitle={p.title}
                        reviewStatus="pending"
                        canReview={p.canReview}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div>
            <div className="ldr-review-title">推荐报告</div>
            {pendingRecRows.length === 0 ? (
              <div className="misc-person__meta">暂无待审核推荐报告</div>
            ) : (
              <div className="ldr-review-list">
                {pendingRecRows.map((r) => (
                  <div key={r.id} className="ldr-review-row">
                    <div>
                      <span className="misc-person__name" title={r.candidateName}>
                        {r.candidateName}
                      </span>
                      <span className="misc-person__meta"> · {r.projectTitle}</span>
                      <div className="misc-person__meta">
                        推荐人 {r.sentByName} · {formatDate(r.sentAt)}
                      </div>
                    </div>
                    <div className="ldr-review-actions">
                      <Tag tone="warn" size="sm">
                        待审核
                      </Tag>
                      <RecommendationReview
                        recommendationId={r.id}
                        candidateName={r.candidateName}
                        projectTitle={r.projectTitle}
                        reviewStatus="pending"
                        canReview={r.canReview}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </CardBody>
      </Card>

      {/* 团队候选人 Pipeline */}
      <Card padded={false}>
        <CardHeader
          title={`团队候选人 Pipeline · ${totalCandidates} 人`}
          description={`按顾问分组统计 · ${groups.length} 位顾问有候选人`}
          extra={
            <>
              <Link href="/leader/members" className="ds-btn ds-btn--default ds-btn--sm">
                成员列表
              </Link>
              <Link href="/leader/report" className="ds-btn ds-btn--default ds-btn--sm">
                团队周报
              </Link>
            </>
          }
        />
        <CardBody>
          {pipelineRows.length === 0 ? (
            <EmptyState
              icon={<Icon name="inbox" size={24} />}
              title="暂无候选人数据"
              description="当前工作区还没有候选人记录。导入简历或认领公共人才库后，这里会自动显示团队 Pipeline。"
            />
          ) : (
            <DataTable
              flush
              minWidth={900}
              head={
                <>
                  <th>候选人</th>
                  <th>顾问</th>
                  <th>项目 / 客户</th>
                  <th>状态</th>
                  <th>AI 评分</th>
                  <th>客户反馈</th>
                  <th>下一步</th>
                </>
              }
              footer={
                totalCandidates > pipelineRows.length
                  ? `共 ${totalCandidates} 位候选人 · 显示前 ${pipelineRows.length} 条`
                  : `共 ${totalCandidates} 位候选人`
              }
            >
              {groups.map((group) => (
                <Fragment key={group.key}>
                  {/* 分组行: 真实统计每位顾问名下的候选人数 */}
                  <tr>
                    <td colSpan={7} className="misc-person__meta">
                      {group.label} · {group.rows.length} 位候选人
                    </td>
                  </tr>
                  {group.rows.map(({ candidate: c, owner }) => {
                    const pc = stageByCandidate.get(c.id);
                    const project = pc?.project;
                    const client = project?.client;
                    const stage = pc?.stage ?? "none";
                    const assessment = assessmentByCandidate.get(c.id);
                    const score = assessment?.weightedOverall ?? assessment?.overallScore ?? null;
                    const lastComm = lastCommByCandidate.get(c.id);
                    const meta = `${[c.currentPosition, c.currentCompany].filter(Boolean).join(" · ") || "—"}${
                      c.totalWorkYears != null ? ` · ${c.totalWorkYears} 年` : ""
                    }`;
                    return (
                      <tr key={c.id}>
                        <td data-label="候选人">
                          <div className="misc-person">
                            <div className="h-avatar misc-avatar--md">
                              {String(c.name || "?").slice(0, 1)}
                            </div>
                            <div>
                              <Link
                                href={`/advisor/candidates/${c.id}`}
                                className="misc-person__name"
                                title={c.name}
                              >
                                {clampCell(c.name || "—", 12)}
                              </Link>
                              <div className="misc-person__meta" title={meta}>
                                {clampCell(meta, 16)}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td data-label="顾问">
                          <div className="misc-person">
                            <div
                              className="h-avatar misc-avatar--sm"
                              style={{ background: owner?.avatar ?? undefined }}
                            >
                              {owner ? String(owner.name || "?").slice(0, 1) : "?"}
                            </div>
                            <span className="misc-person__name" title={owner?.name ?? "未归属"}>
                              {clampCell(owner?.name ?? "未归属", 12)}
                            </span>
                          </div>
                        </td>
                        <td data-label="项目 / 客户">
                          {client ? (
                            <div>
                              <span className={`misc-client-tag misc-client-tag--${String(client.tag || "pro").toLowerCase()}`}>
                                {labelOf(CLIENT_TAG_LABEL, client.tag)}
                              </span>{" "}
                              <span title={client.name}>{clampCell(client.name || "—", 12)}</span>
                            </div>
                          ) : (
                            "—"
                          )}
                          {project?.title ? (
                            <div className="misc-person__meta" title={project.title}>
                              {clampCell(project.title, 16)}
                            </div>
                          ) : null}
                        </td>
                        <td data-label="状态">
                          <Tag tone={STAGE_TONE[stage] ?? "neutral"} size="sm">
                            {stageLabel(stage)}
                          </Tag>
                          <div className="misc-person__meta">
                            {labelOf(CANDIDATE_STATUS_LABEL, c.status)}
                          </div>
                        </td>
                        <td data-label="AI 评分">
                          {score != null ? (
                            <Progress
                              value={score}
                              label={String(score)}
                              tone={score >= 75 ? "ok" : score >= 60 ? "warn" : "danger"}
                            />
                          ) : (
                            <span className="misc-person__meta">—</span>
                          )}
                        </td>
                        <td data-label="客户反馈">
                          {lastComm ? (
                            <div
                              className="misc-person__meta"
                              title={`最近沟通 ${formatDate(lastComm.occurredAt)}`}
                            >
                              <div>最近沟通</div>
                              <div>{formatDate(lastComm.occurredAt)}</div>
                            </div>
                          ) : (
                            <span className="misc-person__meta">暂无沟通记录</span>
                          )}
                        </td>
                        <td data-label="下一步">
                          <Link href={`/advisor/candidates/${c.id}`} className="misc-link">
                            推进
                            <Icon name="chevron-right" size={14} />
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
            </DataTable>
          )}
        </CardBody>
      </Card>

      <div className="misc-grid misc-grid--side">
        {/* 顾问业绩排行 (真实聚合) */}
        <Card padded={false}>
          <CardHeader title="顾问业绩排行 · 本月" description="按本月 Offer 与回款排序" />
          <CardBody>
            {ranking.length === 0 ? (
              <EmptyState
                icon={<Icon name="user" size={24} />}
                title="暂无顾问数据"
                description="当前工作区还没有在职顾问，添加成员后这里会显示排行。"
              />
            ) : (
              <DataTable
                flush
                minWidth={520}
                head={
                  <>
                    <th>名次</th>
                    <th>顾问</th>
                    <th>在跟候选</th>
                    <th>本月 Offer</th>
                    <th>本月回款</th>
                  </>
                }
                footer={`共 ${ranking.length} 位顾问`}
              >
                {ranking.map((r, i) => (
                  <tr key={r.user.id}>
                    <td data-label="名次">
                      <Tag tone={i === 0 ? "accent" : "neutral"} size="sm">
                        {i + 1}
                      </Tag>
                    </td>
                    <td data-label="顾问">
                      <div className="misc-person">
                        <div
                          className="h-avatar misc-avatar--sm"
                          style={{ background: r.user.avatar ?? undefined }}
                        >
                          {r.initials}
                        </div>
                        <span className="misc-person__name">{r.user.name}</span>
                      </div>
                    </td>
                    <td data-label="在跟候选">
                      <strong>{r.inPipeline}</strong>
                    </td>
                    <td data-label="本月 Offer">
                      <strong>{r.offers}</strong>
                    </td>
                    <td data-label="本月回款">
                      <strong>{r.revenue > 0 ? formatMoney(r.revenue) : "—"}</strong>
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
          </CardBody>
        </Card>

        {/* 团队健康度 (真实统计, 无数据源的评分一律 "—") */}
        <Card>
          <CardHeader title="团队健康度" description="基于候选人与项目真实状态" />
          <CardBody>
            <div className="misc-note misc-mb-4">
              <strong>在跟候选人 {inPipelineTotal} 位</strong> · 停滞项目 {stalledProjects.length} 个
            </div>

            <div className="misc-ai__block">
              <Icon name="check-circle" size={16} />
              优势
            </div>
            <ul className="misc-ai__list">
              {strengths.length > 0 ? (
                strengths.map((s) => <li key={s}>{s}</li>)
              ) : (
                <li>暂无亮点数据</li>
              )}
            </ul>

            <div className="misc-ai__block">
              <Icon name="alert" size={16} />
              待改进
            </div>
            <ul className="misc-ai__list">
              {improvements.length > 0 ? (
                improvements.map((s) => <li key={s}>{s}</li>)
              ) : (
                <li>暂无风险数据</li>
              )}
            </ul>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
