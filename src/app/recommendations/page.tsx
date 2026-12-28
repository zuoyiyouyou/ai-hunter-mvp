// AI Hunter · R2 推荐反馈闭环 UI (2026-09-03 M5 P4 R2)
// 路径: /recommendations
// 用途: 推荐报告列表 + 漏斗 + 拒绝原因分布 + 画像反哺建议 + 反馈提交
// 鉴权: getSessionFromCookiesAsync (server component)
// 设计: 设计系统 v2 —— PageHeader + StatTile + 纯色占比条 + DataTable

import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { PageHeader, StatTile, DataTable, Tag, EmptyState, Card, CardHeader, CardBody } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { RecommendationFeedback } from "./RecommendationFeedback";
import { RecommendationReview } from "./RecommendationReview";
import { canReviewRecommendation } from "@/lib/review";
import {
  normalizeReviewStatus,
  reviewStatusLabel,
  reviewStatusTone,
} from "@/lib/review-shared";
import { NavTabs, RECOMMEND_TABS } from "@/components/NavTabs";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const STATUS_LABEL: Record<string, { label: string; tone: "info" | "warn" | "ok" | "danger" }> = {
  sent: { label: "已发送", tone: "info" },
  read: { label: "已读", tone: "warn" },
  interview: { label: "约面", tone: "ok" },
  rejected: { label: "已拒绝", tone: "danger" },
};

// 反馈结果标签: lastFb.result 是 read/interview/rejected,
// 早前误用 REJECT_REASON_LABEL 查 ⇒ 永远 undefined, 页面露出英文原值
const RESULT_LABEL: Record<string, string> = {
  read: "已读",
  interview: "约面",
  rejected: "已拒绝",
};

const REJECT_REASON_LABEL: Record<string, string> = {
  salary: "薪资不符",
  experience: "经验不足",
  stability: "稳定性差",
  culture: "文化匹配",
  other: "其他",
};

interface PageProps {
  searchParams?: Promise<{ projectId?: string }>;
}

export default async function RecommendationsPage(props: PageProps) {
  const searchParams = await props.searchParams;
  let session;
  try { session = await getSessionFromCookiesAsync(); } catch { redirect("/login"); }
  void session;

  const projectId = searchParams?.projectId;

  // 1) 列表
  const where: any = {};
  if (projectId) where.projectId = projectId;
  const recs = await prisma.recommendation.findMany({
    where,
    orderBy: { sentAt: "desc" },
    take: 50,
    include: {
      candidate: { select: { id: true, name: true, currentCompany: true } },
      project: { select: { id: true, title: true, ownerId: true, mainConsultantId: true } },
      feedbacks: { orderBy: { createdAt: "desc" }, take: 1 },
    },
  });

  // 2) 漏斗 + 拒绝原因 + 建议 (server 端聚合)
  const allWhere: any = {};
  if (projectId) allWhere.projectId = projectId;
  const funnel = { sent: 0, read: 0, interview: 0, rejected: 0 };
  const grouped = await prisma.recommendation.groupBy({
    by: ["status"],
    where: allWhere,
    _count: { _all: true },
  });
  for (const g of grouped) {
    if (g.status in funnel) (funnel as any)[g.status] = g._count._all;
  }

  // 审核状态分布 (待审核 / 已通过 / 已驳回; 审核通过才计入推荐报告绩效)
  const reviewGrouped = await prisma.recommendation.groupBy({
    by: ["reviewStatus"],
    where: allWhere,
    _count: { _all: true },
  });
  const reviewCounts: Record<"pending" | "approved" | "rejected", number> = {
    pending: 0,
    approved: 0,
    rejected: 0,
  };
  for (const g of reviewGrouped) {
    reviewCounts[normalizeReviewStatus(g.reviewStatus)] += g._count._all;
  }

  // 当前用户对每条推荐的审核权限 (审核人 = 主顾问 + 创建者 + 项目成员, leader/admin/boss 兜底; 详见 lib/review)
  const sessionId = session?.id ?? "";
  const recsWithReview = await Promise.all(
    recs.map(async (r) => ({
      ...r,
      canReview: await canReviewRecommendation(r, r.project, sessionId),
    })),
  );

  const fbWhere: any = { result: "rejected" };
  if (projectId) fbWhere.recommendation = { projectId };
  const reasonGrouped = await prisma.recommendationFeedback.groupBy({
    by: ["rejectReason"],
    where: { ...fbWhere, rejectReason: { not: null } },
    _count: { _all: true },
  });
  const totalRejects = reasonGrouped.reduce((a, g) => a + g._count._all, 0);
  const rejectReasons = reasonGrouped
    .map((g) => ({
      reason: g.rejectReason!,
      count: g._count._all,
      percent: totalRejects > 0 ? Math.round((g._count._all / totalRejects) * 100) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  // 画像反哺建议: Top1 占比 ≥ 50% + 样本 ≥ 3
  const top = rejectReasons[0];
  const showSuggestion = top && top.percent >= 50 && top.count >= 3;

  return (
    <div className="ai-page ai-page--wide">
      <PageHeader
        title={
          <span className="recsum-title">
            <Icon name="chart" size={20} />
            推荐汇总
          </span>
        }
        description={`推荐闭环 · ${projectId ? "项目过滤" : "全部项目"} · ${recs.length} 条 · 指标按当前状态统计`}
        actions={
          <Link href="/recommendations/retro" className="ds-btn ds-btn--default ds-btn--sm">
            推荐质量复盘
          </Link>
        }
      />

      {/* 2026-12-19: 推荐报告 + 推荐汇总 合并为一个「推荐」入口, 页内 tab 互切 */}
      <div className="recsum-tabs">
        <NavTabs items={RECOMMEND_TABS} active="summary" />
      </div>

      <div className="ai-stack">
        {/* 漏斗 (顶部指标) */}
        <div className="ai-stat-row">
          <StatTile label="已发送" value={funnel.sent} />
          <StatTile label="已读" value={funnel.read} tone="warn" />
          <StatTile label="约面" value={funnel.interview} tone="ok" />
          <StatTile label="已拒绝" value={funnel.rejected} tone="danger" />
          <StatTile label="待审核" value={reviewCounts.pending} tone="warn" />
          <StatTile
            label="已通过"
            value={reviewCounts.approved}
            tone="ok"
            hint="审核通过才计入推荐报告绩效"
          />
        </div>

        {/* 拒绝原因分布 + 画像反哺建议 */}
        {rejectReasons.length > 0 && (
          <Card>
            <CardHeader title="拒绝原因分布 (Top 5)" description={`共 ${totalRejects} 条拒绝反馈`} />
            <CardBody>
              <div className="ai-stack ai-stack--tight">
                {rejectReasons.slice(0, 5).map((r) => (
                  <div key={r.reason} className="recsum-reason-row">
                    <div className="recsum-reason-label">{REJECT_REASON_LABEL[r.reason] ?? r.reason}</div>
                    <div className="ai-bar recsum-bar" >
                      <div className="ai-bar__fill ai-bar__fill--danger" style={{ width: `${r.percent}%` }} />
                    </div>
                    <div className="recsum-reason-val">
                      {r.count} ({r.percent}%)
                    </div>
                  </div>
                ))}
              </div>
              {showSuggestion && (
                <div className="ai-note ai-note--warn recsum-note" >
                  <Icon name="bulb" size={16} className="ai-note__icon" />
                  <div>
                    <b>画像反哺建议</b> · 同一项目 <b>{REJECT_REASON_LABEL[top.reason]}</b> 占 {top.percent}% (
                    {top.count}/{totalRejects}) →{" "}
                    {top.reason === "salary" && "建议把薪资带宽上限下调, 或改挖低一档职级"}
                    {top.reason === "experience" && "建议放宽经验年限要求"}
                    {top.reason === "stability" && "建议提高「现任职满 3 年」权重"}
                    {top.reason === "culture" && "建议软素质权重下调, 硬技能权重上调"}
                    {top.reason === "other" && "建议人工 review 拒绝原因, 挖掘共性"}
                  </div>
                </div>
              )}
            </CardBody>
          </Card>
        )}

        {/* 推荐列表 */}
        <Card>
          <CardHeader title="推荐报告列表 (最近 50)" />
          <CardBody>
            {recs.length === 0 ? (
              <EmptyState
                icon={<Icon name="inbox" size={24} />}
                title="暂无推荐记录"
                description="推荐报告发送后会出现在这里, 并同步统计客户反馈。"
              />
            ) : (
              <DataTable
                flush
                minWidth={1020}
                head={
                  <>
                    <th>状态</th>
                    <th>审核</th>
                    <th>候选人</th>
                    <th>项目</th>
                    <th>发送时间</th>
                    <th>最新反馈</th>
                    <th>报告</th>
                    <th>操作</th>
                  </>
                }
                footer={`共 ${recs.length} 条`}
              >
                {recsWithReview.map((r) => {
                  const statusInfo = STATUS_LABEL[r.status] ?? { label: r.status, tone: "neutral" as const };
                  const lastFb = r.feedbacks[0];
                  const reviewStatus = normalizeReviewStatus(r.reviewStatus);
                  // 2026-12-25 终态 (约面/已拒绝) 流程已结束, 不再渲染「安排面试」
                  const isTerminal = r.status === "interview" || r.status === "rejected";
                  return (
                    <tr key={r.id}>
                      <td data-label="状态">
                        <Tag tone={statusInfo.tone}>{statusInfo.label}</Tag>
                      </td>
                      <td data-label="审核">
                        <Tag tone={reviewStatusTone(r.reviewStatus)}>
                          {reviewStatusLabel(normalizeReviewStatus(r.reviewStatus))}
                        </Tag>
                        {r.reviewNote && (
                          <div className="ai-cell-sub" title={r.reviewNote}>
                            {r.reviewNote}
                          </div>
                        )}
                      </td>
                      <td data-label="候选人">
                        <div className="ai-cell-title">{r.candidate.name}</div>
                        <div className="ai-cell-sub">{r.candidate.currentCompany ?? "—"}</div>
                      </td>
                      <td data-label="项目">{r.project.title}</td>
                      <td data-label="发送时间" className="ai-cell-sub">
                        {new Date(r.sentAt).toLocaleString("zh-CN")}
                      </td>
                      <td data-label="最新反馈" className="ai-cell-sub">
                        {lastFb ? (
                          <>
                            {RESULT_LABEL[lastFb.result] ?? lastFb.result}
                            {lastFb.rejectReason && ` (${REJECT_REASON_LABEL[lastFb.rejectReason] ?? lastFb.rejectReason})`}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td data-label="报告">
                        {r.reportUrl ? (
                          <a
                            href={r.reportUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="ai-link recsum-report-link"
                            
                          >
                            <Icon name="external" size={14} />
                            报告
                          </a>
                        ) : (
                          <span className="ai-cell-muted">—</span>
                        )}
                      </td>
                      <td data-label="操作">
                        <div className="recsum-actions">
                          <RecommendationFeedback
                            recommendationId={r.id}
                            candidateName={r.candidate.name}
                            projectTitle={r.project.title}
                            status={r.status}
                          />
                          <RecommendationReview
                            recommendationId={r.id}
                            candidateName={r.candidate.name}
                            projectTitle={r.project.title}
                            reviewStatus={normalizeReviewStatus(r.reviewStatus)}
                            canReview={r.canReview}
                            canResubmit={
                              normalizeReviewStatus(r.reviewStatus) === "rejected" &&
                              session?.id === r.sentById
                            }
                            reviewNote={r.reviewNote ?? null}
                          />
                          {!isTerminal && (
                            <Link
                              href={`/interview/new?candidateId=${encodeURIComponent(r.candidate.id)}&projectId=${encodeURIComponent(r.project.id)}`}
                              className="ds-btn ds-btn--default ds-btn--sm"
                              title={`为「${r.candidate.name}」安排面试`}
                            >
                              安排面试
                            </Link>
                          )}
                        </div>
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
