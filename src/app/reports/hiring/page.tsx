// AI Hunter · 面试与 Offer 漏斗汇总页 (2026-12-28 报表优化项 4 新增)
//
// /reports/hiring — 面试按项目 / 按月统计初试/复试/终试场次与通过率；
// Offer 统计发出 / 接受 / 关闭原因 / 录用失败 / 预计上班 / 逾期未入职。
// 口径:
//   - 按 viewer.workspaceId 隔离; scope 非全量时:
//       Interview 按 kpiUserId 归属, 为空回退到 projectCandidate.project 的 ownerId / mainConsultantId
//       Offer 按 createdById 归属
//   - 面试场次不含 cancelled; 通过率 = 已反馈(completed) 中 recommendation 为 yes/strong-yes 的占比
//   - 逾期未入职 = Offer 已接受、预计上班日期已过且尚未入职 (与 /api/post-hire/candidates 的 upcoming 口径一致:
//       排除同一 projectId + candidateId 已处于 hired/onJob/placed 的候选人)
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
  lastNMonths,
  monthKeyOf,
  fmtMoney,
  fmtDate,
  fmtPct,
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
import type { TagTone } from "@/components/ds";

export const dynamic = "force-dynamic";

/** 通过反馈的推荐结论 */
const PASS_RECOMMENDATIONS = new Set(["yes", "strong-yes"]);

/** 视为「已入职」的项目候选阶段 (与 upcoming 口径一致) */
const HIRED_STAGES = ["hired", "onJob", "placed"];

/** Offer 状态中文 */
const OFFER_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  issued: "已发出",
  accepted: "已接受",
  invoiced: "已开票",
  closed: "已关闭",
};

/** Offer 状态标签色调 */
const OFFER_STATUS_TONE: Record<string, TagTone> = {
  draft: "neutral",
  issued: "accent",
  accepted: "ok",
  invoiced: "ok",
  closed: "danger",
};

/** 已发出的 Offer 状态 (发出后各状态) */
const ISSUED_STATUSES = new Set(["issued", "accepted", "invoiced", "closed"]);
/** 已接受的 Offer 状态 */
const ACCEPTED_STATUSES = new Set(["accepted", "invoiced"]);

/** 面试聚合桶 (按项目 / 按月共用) */
type InterviewBucket = {
  first: number;
  second: number;
  third: number;
  other: number;
  completed: number;
  passed: number;
};

const emptyBucket = (): InterviewBucket => ({
  first: 0,
  second: 0,
  third: 0,
  other: 0,
  completed: 0,
  passed: 0,
});

/** 往桶里累计一场面试 */
function addInterview(bucket: InterviewBucket, round: number, status: string, recommendation: string | null) {
  if (round === 1) bucket.first += 1;
  else if (round === 2) bucket.second += 1;
  else if (round === 3) bucket.third += 1;
  else bucket.other += 1;
  if (status === "completed") {
    bucket.completed += 1;
    if (recommendation && PASS_RECOMMENDATIONS.has(recommendation)) bucket.passed += 1;
  }
}

const bucketTotal = (b: InterviewBucket) => b.first + b.second + b.third + b.other;

/** 解析 Offer 关闭原因: 最后一条 to === "closed" 的 note, 否则回落 Offer.note, 都没有返回 — */
function resolveCloseReason(statusHistory: string | null, fallbackNote: string | null): string {
  if (statusHistory) {
    try {
      const parsed = JSON.parse(statusHistory);
      if (Array.isArray(parsed)) {
        for (let i = parsed.length - 1; i >= 0; i--) {
          const item = parsed[i];
          if (item && item.to === "closed" && typeof item.note === "string" && item.note.trim()) {
            return item.note.trim();
          }
        }
      }
    } catch {
      // 历史 JSON 损坏时忽略, 回落 Offer.note
    }
  }
  if (fallbackNote && fallbackNote.trim()) return fallbackNote.trim();
  return "—";
}

/** 面试汇总行 (按项目 / 按月共用渲染) */
function bucketCells(bucket: InterviewBucket) {
  return (
    <>
      <td data-label="初试">{bucket.first}</td>
      <td data-label="复试">{bucket.second}</td>
      <td data-label="终试">{bucket.third}</td>
      <td data-label="其他">{bucket.other}</td>
      <td data-label="已反馈">{bucket.completed}</td>
      <td data-label="通过">{bucket.passed}</td>
      <td data-label="通过率">{fmtPct(bucket.passed, bucket.completed)}</td>
    </>
  );
}

export default async function ReportsHiringPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/hiring");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);

  // 面试范围过滤: kpiUserId 命中, 或 kpiUserId 为空时回退到项目 owner / 主顾问命中
  const projectScopeOr =
    userIds !== null
      ? { OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }] }
      : {};
  const interviewScopeOr =
    userIds !== null
      ? {
          OR: [
            { kpiUserId: { in: userIds } },
            {
              kpiUserId: null,
              projectCandidate: { project: { OR: [{ ownerId: { in: userIds } }, { mainConsultantId: { in: userIds } }] } },
            },
          ],
        }
      : {};

  const interviewWhere = {
    status: { not: "cancelled" },
    projectCandidate: {
      project: { workspaceId: viewer.workspaceId, ...projectScopeOr },
    },
    ...interviewScopeOr,
  };

  const offerWhere = {
    workspaceId: viewer.workspaceId,
    ...(userIds !== null ? { createdById: { in: userIds } } : {}),
  };

  const [interviews, offers] = await Promise.all([
    prisma.interview.findMany({
      where: interviewWhere,
      select: {
        round: true,
        status: true,
        recommendation: true,
        scheduledAt: true,
        projectCandidate: {
          select: {
            projectId: true,
            project: {
              select: {
                title: true,
                workspaceId: true,
                client: { select: { name: true } },
              },
            },
          },
        },
      },
    }),
    prisma.offer.findMany({
      where: offerWhere,
      select: {
        id: true,
        status: true,
        position: true,
        salary: true,
        startDate: true,
        note: true,
        statusHistory: true,
        createdAt: true,
        updatedAt: true,
        candidateId: true,
        projectId: true,
        candidate: { select: { name: true } },
        project: { select: { title: true, client: { select: { name: true } } } },
        createdBy: { select: { name: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
    }),
  ]);

  // ---------- 面试: 按项目聚合 ----------
  const byProject = new Map<string, { title: string; clientName: string; bucket: InterviewBucket }>();
  // ---------- 面试: 近 6 个月聚合 ----------
  const months = lastNMonths(6);
  const byMonth = new Map<string, InterviewBucket>();
  for (const m of months) byMonth.set(m.key, emptyBucket());

  let totalInterviews = 0;
  let totalCompleted = 0;
  let totalPassed = 0;

  for (const it of interviews) {
    const round = it.round ?? 1;
    totalInterviews += 1;
    if (it.status === "completed") {
      totalCompleted += 1;
      if (it.recommendation && PASS_RECOMMENDATIONS.has(it.recommendation)) totalPassed += 1;
    }

    const proj = it.projectCandidate?.project;
    const pid = it.projectCandidate?.projectId ?? "unknown";
    let entry = byProject.get(pid);
    if (!entry) {
      entry = { title: proj?.title ?? "(未知项目)", clientName: proj?.client?.name ?? "—", bucket: emptyBucket() };
      byProject.set(pid, entry);
    }
    addInterview(entry.bucket, round, it.status, it.recommendation);

    const mKey = monthKeyOf(new Date(it.scheduledAt));
    const mBucket = byMonth.get(mKey);
    if (mBucket) addInterview(mBucket, round, it.status, it.recommendation);
  }

  const projectRows = Array.from(byProject.entries())
    .map(([projectId, entry]) => ({ projectId, ...entry }))
    .sort((a, b) => bucketTotal(b.bucket) - bucketTotal(a.bucket))
    .slice(0, 100);

  const monthTotal = emptyBucket();
  for (const b of byMonth.values()) {
    monthTotal.first += b.first;
    monthTotal.second += b.second;
    monthTotal.third += b.third;
    monthTotal.other += b.other;
    monthTotal.completed += b.completed;
    monthTotal.passed += b.passed;
  }

  // ---------- Offer 统计与逾期判定 ----------
  const acceptedOffers = offers.filter((o) => o.status === "accepted");
  const hiredSet = new Set<string>();
  if (acceptedOffers.length > 0) {
    const acceptedCandidateIds = Array.from(new Set(acceptedOffers.map((o) => o.candidateId)));
    const hiredPairs = await prisma.projectCandidate.findMany({
      where: {
        candidateId: { in: acceptedCandidateIds },
        stage: { in: HIRED_STAGES },
      },
      select: { projectId: true, candidateId: true },
    });
    for (const p of hiredPairs) hiredSet.add(`${p.projectId}:${p.candidateId}`);
  }

  const nowMs = Date.now();
  const offerRows = offers.map((o) => {
    const startMs = o.startDate ? new Date(o.startDate).getTime() : null;
    const overdue =
      o.status === "accepted" &&
      startMs !== null &&
      startMs < nowMs &&
      !hiredSet.has(`${o.projectId}:${o.candidateId}`);
    return {
      id: o.id,
      candidateName: o.candidate?.name ?? "—",
      projectTitle: o.project?.title ?? "—",
      clientName: o.project?.client?.name ?? "—",
      position: o.position,
      salary: o.salary,
      status: o.status,
      startDate: o.startDate,
      overdue,
      closeReason: resolveCloseReason(o.statusHistory, o.note),
      creatorName: o.createdBy?.name ?? "—",
    };
  });

  const issuedCount = offers.filter((o) => ISSUED_STATUSES.has(o.status)).length;
  const acceptedCount = offers.filter((o) => ACCEPTED_STATUSES.has(o.status)).length;
  const closedCount = offers.filter((o) => o.status === "closed").length;
  const overdueCount = offerRows.filter((o) => o.overdue).length;
  const passRateText = fmtPct(totalPassed, totalCompleted);

  const offerTruncated = offers.length >= 200;

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="面试与 Offer"
        description="面试各轮次场次与通过率 · Offer 发出/接受/关闭/逾期情况"
        actions={<ExportCsvButton filename="面试与Offer" />}
      />

      <div className="ai-row">
        <NavTabs items={REPORT_TABS} active="hiring" />
        <ReportScopeSwitch
          basePath="/reports/hiring"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="面试场次"
          value={totalInterviews}
          tone="info"
          hint={`当前范围：${scopeLabel(scope)}（不含取消）`}
        />
        <StatTile
          label="面试通过率"
          value={passRateText}
          tone="ok"
          hint={`通过 ${totalPassed} / 已反馈 ${totalCompleted}`}
        />
        <StatTile label="Offer 已发出" value={issuedCount} tone="info" />
        <StatTile label="Offer 已接受" value={acceptedCount} tone="ok" />
        <StatTile label="录用失败" value={closedCount} tone="danger" hint="已关闭的 Offer" />
        <StatTile label="逾期未入职" value={overdueCount} tone="warn" hint="已接受但已过预计上班日" />
      </div>

      <div className="ai-stack">
        <Card>
          <CardHeader
            title="面试汇总 · 按项目"
            description="各项目初试 / 复试 / 终试场次与反馈通过率（不含取消场次）"
            extra={
              <Tag tone="accent" size="sm">
                {projectRows.length} 个项目
              </Tag>
            }
          />
          <CardBody>
            {projectRows.length === 0 ? (
              <EmptyState
                title="暂无面试数据"
                description="当前查看范围内还没有已安排的面试，切换查看范围后再回来查看。"
              />
            ) : (
              <DataTable
                flush
                minWidth={900}
                footer={`共 ${byProject.size} 个项目，按面试场次降序${byProject.size > projectRows.length ? `，仅显示前 ${projectRows.length} 个` : ""}`}
                head={
                  <>
                    <th>项目</th>
                    <th>客户</th>
                    <th>初试</th>
                    <th>复试</th>
                    <th>终试</th>
                    <th>其他</th>
                    <th>已反馈</th>
                    <th>通过</th>
                    <th>通过率</th>
                  </>
                }
              >
                {projectRows.map((row) => (
                  <tr key={row.projectId}>
                    <td data-label="项目">
                      <span className="ai-cell-title">{row.title}</span>
                    </td>
                    <td data-label="客户" className="ai-cell-sub">
                      {row.clientName}
                    </td>
                    {bucketCells(row.bucket)}
                  </tr>
                ))}
              </DataTable>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="面试汇总 · 近 6 个月"
            description="按面试时间落月统计各轮次场次与通过率"
          />
          <CardBody>
            <DataTable
              flush
              minWidth={760}
              footer="近 6 个月合计与逐月明细（按面试时间归属月份）"
              head={
                <>
                  <th>月份</th>
                  <th>初试</th>
                  <th>复试</th>
                  <th>终试</th>
                  <th>其他</th>
                  <th>已反馈</th>
                  <th>通过</th>
                  <th>通过率</th>
                </>
              }
            >
              {months.map((m) => {
                const bucket = byMonth.get(m.key) ?? emptyBucket();
                return (
                  <tr key={m.key}>
                    <td data-label="月份">{m.label}</td>
                    {bucketCells(bucket)}
                  </tr>
                );
              })}
              <tr>
                <td data-label="月份">
                  <span className="ai-cell-title">合计</span>
                </td>
                {bucketCells(monthTotal)}
              </tr>
            </DataTable>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Offer 汇总与明细"
            description="Offer 发出 / 接受 / 关闭原因 / 预计上班与逾期未入职"
            extra={
              <Tag tone="neutral" size="sm">
                {offers.length} 条 Offer
              </Tag>
            }
          />
          <CardBody>
            <div className="ai-muted">
              口径：逾期未入职 = Offer 已接受、预计上班日期已过且尚未入职（同一项目候选人已进入已入职阶段的不计为逾期）。关闭原因取状态历史中最后一次关闭备注，没有则取 Offer 备注。
            </div>

            {offerRows.length === 0 ? (
              <EmptyState
                title="暂无 Offer"
                description="当前查看范围内还没有 Offer 记录，切换查看范围后再回来查看。"
              />
            ) : (
              <DataTable
                flush
                minWidth={1200}
                footer={
                  offerTruncated
                    ? `按更新时间倒序，仅显示最近 ${offers.length} 条 Offer`
                    : `共 ${offers.length} 条 Offer，按更新时间倒序`
                }
                head={
                  <>
                    <th>候选人</th>
                    <th>项目</th>
                    <th>客户</th>
                    <th>职位</th>
                    <th>年薪</th>
                    <th>状态</th>
                    <th>预计上班</th>
                    <th>是否逾期</th>
                    <th>关闭原因</th>
                    <th>顾问</th>
                  </>
                }
              >
                {offerRows.map((o) => (
                  <tr key={o.id}>
                    <td data-label="候选人">
                      <span className="ai-cell-title">{o.candidateName}</span>
                    </td>
                    <td data-label="项目">{o.projectTitle}</td>
                    <td data-label="客户" className="ai-cell-sub">
                      {o.clientName}
                    </td>
                    <td data-label="职位">{o.position}</td>
                    <td data-label="年薪">{fmtMoney(o.salary)}</td>
                    <td data-label="状态">
                      <Tag tone={OFFER_STATUS_TONE[o.status] ?? "neutral"} size="sm">
                        {OFFER_STATUS_LABEL[o.status] ?? o.status}
                      </Tag>
                    </td>
                    <td data-label="预计上班">{fmtDate(o.startDate)}</td>
                    <td data-label="是否逾期">
                      {o.overdue ? (
                        <Tag tone="danger" size="sm">
                          逾期未入职
                        </Tag>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-label="关闭原因" className="ai-cell-sub">
                      {o.closeReason}
                    </td>
                    <td data-label="顾问" className="ai-cell-sub">
                      {o.creatorName}
                    </td>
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
