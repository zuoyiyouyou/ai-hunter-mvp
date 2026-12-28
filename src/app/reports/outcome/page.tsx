// AI Hunter · 淘汰原因分析 + 拒接 Offer 汇总页 (2026-12-28 品聘借鉴 第 5 项)
//
// /reports/outcome — 淘汰分布 (结局 + 阶段 + 原因) 与 拒接 Offer / 推荐被拒 汇总 (原因 + 顾问)。
// 口径 (只用库内真实结构化字段, 不伪造):
//   - 按 viewer.workspaceId 隔离; scope 非全量时:
//       淘汰记录按项目负责人 / 主顾问命中过滤 (project.ownerId / project.mainConsultantId ∈ userIds);
//       拒接 Offer 按 Offer.createdById ∈ userIds; 推荐被拒按 Recommendation.sentById ∈ userIds
//   - 淘汰分布: ProjectCandidate.outcome ∈ client_rejected / candidate_declined / failed_probation,
//     或 stage = rejected (老数据未写 outcome, 记「未标记结局」); 原因取 outcomeReason 自由文本, 空值归「未填写」;
//     按「结局 + 阶段 + 原因」分组计数, 占比分母为该范围内淘汰/拒接记录总数
//   - 拒接 Offer 汇总: Offer.status = closed; 原因优先取同 (projectId, candidateId) 的 ProjectCandidate.outcomeReason,
//     其次 Offer.note, 都没有归「未填写」(Offer 本身没有独立结构化拒绝原因字段)
//   - 推荐被拒汇总: RecommendationFeedback.result = rejected, 原因取 rejectReason 枚举
//     (salary / experience / stability / culture / other, 口径同 recommendation-retro 的 REJECT_REASON_LABELS)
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
  fmtDate,
  fmtPct,
} from "@/lib/reports-scope";
import { OUTCOME_TONES, outcomeLabel } from "@/lib/outcome";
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

/** 表格最多展示的行数 */
const TABLE_TAKE = 200;

/** 视为「淘汰 / 拒接」的结局取值 (不赞同/其他非负面结局) */
const NEGATIVE_OUTCOMES = ["client_rejected", "candidate_declined", "failed_probation"];
const NEGATIVE_OUTCOME_SET = new Set<string>(NEGATIVE_OUTCOMES);

/** RecommendationFeedback.rejectReason 中文标签 (口径同 src/lib/recommendation-retro.ts) */
const REJECT_REASON_LABELS: Record<string, string> = {
  salary: "薪资不符",
  experience: "经验不足",
  stability: "稳定性差",
  culture: "文化匹配",
  other: "其他",
};

type OutcomeDistRow = {
  outcomeKey: string;
  outcomeLabel: string;
  stageLabel: string;
  reason: string;
  count: number;
};

type RejectRow = {
  sourceKey: string;
  sourceLabel: string;
  reason: string;
  consultant: string;
  count: number;
  latest: Date | null;
};

export default async function ReportsOutcomePage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/outcome");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);
  const userIdSet = new Set<string>(userIds ?? []);

  const [users, allPcs, closedOffers, rejectedFeedbacks] = await Promise.all([
    prisma.user.findMany({
      where: { workspaceId: viewer.workspaceId },
      select: { id: true, name: true },
    }),
    prisma.projectCandidate.findMany({
      where: { project: { workspaceId: viewer.workspaceId } },
      select: {
        projectId: true,
        candidateId: true,
        stage: true,
        outcome: true,
        outcomeReason: true,
        project: { select: { ownerId: true, mainConsultantId: true } },
      },
    }),
    prisma.offer.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        status: "closed",
        ...(userIds ? { createdById: { in: userIds } } : {}),
      },
      select: {
        id: true,
        projectId: true,
        candidateId: true,
        createdById: true,
        note: true,
        updatedAt: true,
      },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.recommendationFeedback.findMany({
      where: {
        result: "rejected",
        recommendation: {
          workspaceId: viewer.workspaceId,
          ...(userIds ? { sentById: { in: userIds } } : {}),
        },
      },
      select: {
        rejectReason: true,
        createdAt: true,
        recommendation: { select: { sentById: true } },
      },
    }),
  ]);

  const userNameById = new Map<string, string>(users.map((u) => [u.id, u.name] as [string, string]));

  // 全部项目候选人的结局原因索引 (用于拒接 Offer 回填原因)
  const pcReasonByKey = new Map<string, string>();
  for (const pc of allPcs) {
    const key = `${pc.projectId}:${pc.candidateId}`;
    const reason = (pc.outcomeReason ?? "").trim();
    if (reason && !pcReasonByKey.has(key)) pcReasonByKey.set(key, reason);
  }

  // ---- 淘汰分布 (按结局 + 阶段 + 原因) ----
  const outcomeAgg = new Map<string, OutcomeDistRow>();
  let negativeTotal = 0;
  let clientRejected = 0;
  let candidateDeclined = 0;
  let failedProbation = 0;

  for (const pc of allPcs) {
    // 范围过滤: 全量 或 项目负责人/主顾问命中
    if (userIds !== null) {
      const ownerHit = userIdSet.has(pc.project.ownerId);
      const consultantHit =
        pc.project.mainConsultantId != null && userIdSet.has(pc.project.mainConsultantId);
      if (!ownerHit && !consultantHit) continue;
    }

    const o = pc.outcome ?? "";
    if (o === "client_rejected") clientRejected += 1;
    if (o === "candidate_declined") candidateDeclined += 1;
    if (o === "failed_probation") failedProbation += 1;

    const isNegative = NEGATIVE_OUTCOME_SET.has(o) || pc.stage === "rejected";
    if (!isNegative) continue;

    negativeTotal += 1;
    const outcomeKey = o || "unmarked";
    const oLabel = o ? outcomeLabel(o) : "未标记结局";
    const stageLabel = labelOf(PROJECT_STAGE_LABEL, pc.stage);
    const reason = (pc.outcomeReason ?? "").trim() || "未填写";
    const key = `${outcomeKey}|${stageLabel}|${reason}`;
    let row = outcomeAgg.get(key);
    if (!row) {
      row = { outcomeKey, outcomeLabel: oLabel, stageLabel, reason, count: 0 };
      outcomeAgg.set(key, row);
    }
    row.count += 1;
  }

  const allOutcomeRows = Array.from(outcomeAgg.values()).sort(
    (a, b) =>
      b.count - a.count ||
      a.outcomeLabel.localeCompare(b.outcomeLabel, "zh-CN") ||
      a.stageLabel.localeCompare(b.stageLabel, "zh-CN") ||
      a.reason.localeCompare(b.reason, "zh-CN"),
  );
  const outcomeRows = allOutcomeRows.slice(0, TABLE_TAKE);

  // ---- 拒接 Offer / 推荐被拒 汇总 (按原因 + 顾问) ----
  const rejectAgg = new Map<string, RejectRow>();
  const bumpReject = (
    sourceKey: string,
    sourceLabel: string,
    reason: string,
    consultantId: string,
    at: Date | null,
  ) => {
    const consultant: string = userNameById.get(consultantId) ?? "未知顾问";
    const key: string = `${sourceKey}|${reason}|${consultantId}`;
    const existing: RejectRow | undefined = rejectAgg.get(key);
    if (existing) {
      existing.count += 1;
      if (at && (!existing.latest || at.getTime() > existing.latest.getTime())) existing.latest = at;
      return;
    }
    const next: RejectRow = {
      sourceKey,
      sourceLabel,
      reason,
      consultant,
      count: 1,
      latest: at ?? null,
    };
    rejectAgg.set(key, next);
  };

  for (const o of closedOffers) {
    const pcReason = pcReasonByKey.get(`${o.projectId}:${o.candidateId}`) ?? "";
    const reason = pcReason || (o.note ?? "").trim() || "未填写";
    bumpReject("offer", "拒接 Offer", reason, o.createdById, o.updatedAt);
  }

  for (const fb of rejectedFeedbacks) {
    const reason = fb.rejectReason
      ? (REJECT_REASON_LABELS[fb.rejectReason] ?? fb.rejectReason)
      : "未填写";
    bumpReject("feedback", "推荐被拒", reason, fb.recommendation.sentById, fb.createdAt);
  }

  const allRejectRows = Array.from(rejectAgg.values()).sort(
    (a, b) =>
      b.count - a.count ||
      a.sourceLabel.localeCompare(b.sourceLabel, "zh-CN") ||
      a.consultant.localeCompare(b.consultant, "zh-CN") ||
      a.reason.localeCompare(b.reason, "zh-CN"),
  );
  const rejectRows = allRejectRows.slice(0, TABLE_TAKE);

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="淘汰原因与拒接 Offer"
        description={`淘汰分布、拒接 Offer 与推荐被拒原因汇总 · 当前范围：${scopeLabel(scope)}`}
        actions={<ExportCsvButton filename="淘汰与拒接" />}
      />

      <div className="ai-row pg-mb-4">
        <NavTabs items={REPORT_TABS} active="outcome" />
        <ReportScopeSwitch
          basePath="/reports/outcome"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="淘汰 / 拒接记录"
          value={negativeTotal}
          tone="warn"
          hint={`客户淘汰 ${clientRejected} · 候选人拒接 ${candidateDeclined} · 未过保证期 ${failedProbation}`}
        />
        <StatTile
          label="客户淘汰"
          value={clientRejected}
          tone="warn"
          hint="结局 = 客户淘汰"
        />
        <StatTile
          label="候选人拒接"
          value={candidateDeclined}
          tone="warn"
          hint="结局 = 候选人拒绝"
        />
        <StatTile
          label="拒接 Offer"
          value={closedOffers.length}
          tone="danger"
          hint="Offer 状态为已关闭"
        />
        <StatTile
          label="推荐被拒"
          value={rejectedFeedbacks.length}
          tone="danger"
          hint="推荐反馈结果为已拒绝"
        />
      </div>

      <div className="ai-stack">
        <Card>
          <CardHeader
            title="淘汰分布（结局 · 阶段 · 原因）"
            description="按 ProjectCandidate.outcome + stage + outcomeReason 分组，原因空值归「未填写」"
            extra={
              <Tag tone="accent" size="sm">
                {negativeTotal} 条记录
              </Tag>
            }
          />
          <CardBody>
            {outcomeRows.length === 0 ? (
              <EmptyState
                title="暂无淘汰数据"
                description="当前查看范围内还没有客户淘汰、候选人拒绝或未过保证期的记录。"
              />
            ) : (
              <DataTable
                flush
                minWidth={860}
                footer={`共 ${allOutcomeRows.length} 组分布${allOutcomeRows.length > outcomeRows.length ? `，仅显示前 ${outcomeRows.length} 组` : ""} · 合计 ${negativeTotal} 条淘汰 / 拒接记录`}
                head={
                  <>
                    <th>结局</th>
                    <th>阶段</th>
                    <th>原因</th>
                    <th>人数</th>
                    <th>占比</th>
                  </>
                }
              >
                {outcomeRows.map((row) => (
                  <tr key={`${row.outcomeKey}|${row.stageLabel}|${row.reason}`}>
                    <td data-label="结局">
                      <Tag tone={OUTCOME_TONES[row.outcomeKey] ?? "neutral"} size="sm">
                        {row.outcomeLabel}
                      </Tag>
                    </td>
                    <td data-label="阶段">{row.stageLabel}</td>
                    <td data-label="原因" className="ai-cell-title">
                      {row.reason}
                    </td>
                    <td data-label="人数">{row.count}</td>
                    <td data-label="占比">{fmtPct(row.count, negativeTotal)}</td>
                  </tr>
                ))}
              </DataTable>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="拒接 Offer / 推荐被拒 汇总（按原因 · 顾问）"
            description="拒接 Offer = Offer 状态 closed（原因优先取对应候选人 outcomeReason，其次 Offer.note）；推荐被拒 = RecommendationFeedback.result = rejected"
            extra={
              <Tag tone="accent" size="sm">
                {closedOffers.length + rejectedFeedbacks.length} 条
              </Tag>
            }
          />
          <CardBody>
            {rejectRows.length === 0 ? (
              <EmptyState
                title="暂无拒接记录"
                description="当前查看范围内还没有已关闭的 Offer 或被客户拒绝的推荐反馈。"
              />
            ) : (
              <DataTable
                flush
                minWidth={820}
                footer={`共 ${allRejectRows.length} 组汇总${allRejectRows.length > rejectRows.length ? `，仅显示前 ${rejectRows.length} 组` : ""} · 拒接 Offer ${closedOffers.length} 条 · 推荐被拒 ${rejectedFeedbacks.length} 条`}
                head={
                  <>
                    <th>来源</th>
                    <th>原因</th>
                    <th>顾问</th>
                    <th>数量</th>
                    <th>最近时间</th>
                  </>
                }
              >
                {rejectRows.map((row) => (
                  <tr key={`${row.sourceKey}|${row.reason}|${row.consultant}`}>
                    <td data-label="来源">
                      <Tag tone={row.sourceKey === "offer" ? "danger" : "warn"} size="sm">
                        {row.sourceLabel}
                      </Tag>
                    </td>
                    <td data-label="原因" className="ai-cell-title">
                      {row.reason}
                    </td>
                    <td data-label="顾问">{row.consultant}</td>
                    <td data-label="数量">{row.count}</td>
                    <td data-label="最近时间" className="ai-cell-sub">
                      {fmtDate(row.latest)}
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
          </CardBody>
        </Card>

        <div className="ai-muted">
          口径：淘汰记录取 ProjectCandidate.outcome ∈ 客户淘汰 / 候选人拒绝 / 未通过保证期，或阶段为已淘汰（老数据未写
          outcome 记「未标记结局」）；原因取 outcomeReason 自由文本，空值记「未填写」。拒接 Offer 取
          Offer.status = closed，原因优先取同项目同候选人的 outcomeReason，其次 Offer.note（Offer 无独立结构化拒绝原因字段）；推荐被拒取
          RecommendationFeedback.result = rejected 的 rejectReason（薪资不符 / 经验不足 / 稳定性差 / 文化匹配 /
          其他）。范围：淘汰按项目负责人 / 主顾问过滤，拒接 Offer 按 Offer 创建人过滤，推荐被拒按推荐人过滤。
        </div>
      </div>
    </div>
  );
}
