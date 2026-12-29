// AI Hunter · P1-2 AI 推荐报告 列表页
//
// 路径: /fcg-recommend
// 角色: advisor+ (推荐报告是顾问高频操作)
// 设计: 设计系统 v2 —— PageHeader + StatTile 指标 + DataTable 明细 + Tag 状态

import Link from "next/link";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { redirect } from "next/navigation";
import { RECOMMENDATION_LABELS, type FcgRecommendation } from "@/lib/fcg-recommend";
import { PROJECT_STAGE_LABEL, labelOf } from "@/lib/labels";
import { PageHeader, StatTile, DataTable, Tag, EmptyState, Card, CardBody } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { normalizeReviewStatus, reviewStatusLabel, reviewStatusTone } from "@/lib/review-shared";
import { canReviewRecommendation } from "@/lib/review";
import { RecommendationReview } from "@/app/recommendations/RecommendationReview";
import { RecommendationFeedback } from "@/app/recommendations/RecommendationFeedback";
import { pickLinkedRecommendation, reportHrefPath } from "@/lib/report-recommendation-link";
import { NavTabs, RECOMMEND_TABS } from "@/components/NavTabs";

export const dynamic = "force-dynamic";

// 长文本会把表格按内容撑宽, 把最右列挤出首屏; 截断 + title 悬浮看全文 (同 offers 页做法)
function clampCell(s: string, max = 12): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

// PROJECT_STAGE_LABEL 口径是 interviewed/offered; 主流程/历史数据里还有 interview/offer/interviewing 别名
const STAGE_ALIAS: Record<string, string> = {
  interview: "interviewed",
  interviewing: "interviewed",
  offer: "offered",
};

/** 面试阶段中文名, 未知值原样返回 */
function stageLabel(stage: string): string {
  return labelOf(PROJECT_STAGE_LABEL, STAGE_ALIAS[stage] ?? stage);
}

// 推荐结论 → 设计系统语义色 (浅底 + 深字)
const REC_TAG_TONE: Record<FcgRecommendation, "ok" | "info" | "warn" | "danger"> = {
  strong_recommend: "ok",
  recommend: "info",
  cautious: "warn",
  not_recommend: "danger",
};

function scoreTone(n: number): "ok" | "warn" | "danger" {
  return n >= 70 ? "ok" : n >= 50 ? "warn" : "danger";
}

function probTone(p: number): "ok" | "info" | "warn" | "danger" {
  return p >= 0.7 ? "ok" : p >= 0.4 ? "info" : p >= 0.2 ? "warn" : "danger";
}

export default async function FcgRecommendListPage() {
  let me;
  try {
    me = await getSessionFromCookiesAsync();
  } catch {
    redirect("/login");
  }
  if (!me) redirect("/login");

  // 拿 50 条最近报告
  const reports = await (prisma as any).fcgRecommendReport.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      candidate: { select: { id: true, name: true, currentCompany: true, currentPosition: true } },
      project: { select: { id: true, title: true, reviewStatus: true, ownerId: true, mainConsultantId: true } },
    },
  });

  // 2026-12-19 (维护者): 「推荐报告的审核, 以及反馈环节还是要加上按钮的」。
  // 一次查回与这批报告相关的推荐记录, 按 reportUrl (或同候选+同项目进行中记录) 归到报告上,
  // 列表行直接挂 RecommendationReview / RecommendationFeedback, 不用切到「推荐汇总」tab。
  const reportPaths = reports.map((r: any) => reportHrefPath(r.id));
  const reportCandidateIds = Array.from(new Set(reports.map((r: any) => r.candidateId).filter(Boolean)));
  let linkedRecs: any[] = [];
  if (reportPaths.length > 0) {
    try {
      linkedRecs = await prisma.recommendation.findMany({
        where: {
          OR: [
            { reportUrl: { in: reportPaths } },
            { candidateId: { in: reportCandidateIds }, reportUrl: null, status: { in: ["sent", "read"] } },
          ],
        },
        orderBy: { sentAt: "desc" },
      });
    } catch {
      linkedRecs = [];
    }
  }
  const linkedByReport: Array<any | null> = await Promise.all(
    reports.map(async (r: any) => {
      const rec: any = pickLinkedRecommendation(
        { id: r.id, candidateId: r.candidateId ?? null, projectId: r.projectId ?? null },
        linkedRecs,
      );
      if (!rec) return null;
      const recReviewStatus = normalizeReviewStatus(rec.reviewStatus);
      const canReview =
        recReviewStatus === "pending"
          ? await canReviewRecommendation(rec, r.project ?? { id: r.projectId ?? null }, me.id)
          : false;
      return {
        ...rec,
        normalizedReviewStatus: recReviewStatus,
        canReview,
        canResubmit: recReviewStatus === "rejected" && rec.sentById === me.id,
      };
    }),
  );

  const total = reports.length;
  // 2026-12-29: 手动上传的推荐报告 (source="manual") 没有 AI 评分/结论, 不参与平均分与强烈推荐占比
  const aiReports = reports.filter((r: any) => r.source !== "manual");
  const strongCount = aiReports.filter((r: any) => r.recommendation === "strong_recommend").length;
  const avgScore = aiReports.length > 0
    ? Math.round(aiReports.reduce((s: number, r: any) => s + (r.overallScore || 0), 0) / aiReports.length)
    : 0;

  return (
    <div className="ai-page ai-page--wide">
      <PageHeader
        title="推荐报告"
        description="按 ATS 标准 7 段结构生成 · 含 AI 综合评分 + 匹配度 + 推荐结论"
        actions={
          <>
            <Link href="/settings/report-templates" className="ds-btn ds-btn--default ds-btn--sm">
              报告模板
            </Link>
            <Link href="/fcg-recommend/new" className="ds-btn ds-btn--primary ds-btn--md">
              <Icon name="plus" size={16} />
              新建推荐报告
            </Link>
          </>
        }
      />

      {/* 2026-12-19: 推荐报告 + 推荐汇总 合并为一个「推荐」入口, 页内 tab 互切 */}
      <div className="fcgl-tabs">
        <NavTabs items={RECOMMEND_TABS} active="report" />
      </div>

      {/* 指标 */}
      <div className="ai-stat-row fcgl-stats" >
        <StatTile label="总报告数" value={total} />
        <StatTile
          label="强烈推荐占比"
          value={aiReports.length > 0 ? `${Math.round((strongCount / aiReports.length) * 100)}%` : "0%"}
          hint={`${strongCount}/${aiReports.length}`}
          tone="ok"
        />
        <StatTile label="平均综合评分" value={avgScore} hint="满分 100" accent />
      </div>

      {/* 报告列表 */}
      {reports.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              icon={<Icon name="robot" size={24} />}
              title="暂无推荐报告"
              description="点右上「新建推荐报告」生成 AI 评估报告，或直接上传做好的推荐报告。"
            />
          </CardBody>
        </Card>
      ) : (
        <DataTable
          minWidth={900}
          head={
            <>
              <th>报告标题</th>
              <th>候选人</th>
              <th>客户 · 岗位</th>
              <th>项目</th>
              <th>评分 / 匹配</th>
              <th className="ai-cell-soft">画像·面试·Offer</th>
              <th>推荐结论</th>
              <th>生成时间</th>
              <th>审核 · 反馈</th>
            </>
          }
          footer={`共 ${total} 条`}
        >
          {reports.map((r: any, idx: number) => {
            const recKey = r.recommendation as FcgRecommendation;
            const linkedRec = linkedByReport[idx] ?? null;
            const projectReviewStatus = normalizeReviewStatus(r.project?.reviewStatus);
            const candidateSub = r.candidate
              ? `${r.candidate.currentCompany || ""} · ${r.candidate.currentPosition || ""}`
              : "";
            return (
              <tr key={r.id}>
                <td data-label="报告标题">
                  <Link href={`/fcg-recommend/${r.id}`} className="ai-link" title={r.title || ""}>
                    <span className="ai-cell-title">{clampCell(r.title || "—", 16)}</span>
                  </Link>
                </td>
                <td data-label="候选人">
                  {r.candidate ? (
                    <Link href={`/advisor/candidates/${r.candidate.id}`} className="ai-link">
                      <span title={r.candidate.name || ""}>{clampCell(r.candidate.name || "—", 12)}</span>
                      {r.candidate.currentCompany && (
                        <div className="ai-cell-sub" title={candidateSub}>
                          {clampCell(candidateSub, 16)}
                        </div>
                      )}
                    </Link>
                  ) : (
                    <span className="ai-cell-muted">—</span>
                  )}
                </td>
                <td data-label="客户 · 岗位">
                  <div className="ai-cell-title" title={r.clientName || ""}>
                    {clampCell(r.clientName || "—", 12)}
                  </div>
                  <div className="ai-cell-sub" title={r.jobTitle || ""}>
                    {clampCell(r.jobTitle || "—", 12)}
                  </div>
                </td>
                <td data-label="项目">
                  {r.project ? (
                    <>
                      <span title={r.project.title || ""}>{clampCell(r.project.title || "—", 12)}</span>
                      {projectReviewStatus !== "approved" && (
                        <div className="fcgl-reject-tag">
                          <Tag tone={projectReviewStatus === "pending" ? "warn" : "danger"} size="sm">
                            {projectReviewStatus === "pending" ? "项目待审核" : "项目已驳回"}
                          </Tag>
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="ai-cell-muted">—</span>
                  )}
                </td>
                <td data-label="评分 / 匹配">
                  <div>
                    <span className="ai-cell-sub">评分 </span>
                    <span className="ai-cell-title">{r.overallScore ?? "—"}</span>
                  </div>
                  <div>
                    <span className="ai-cell-sub">匹配 </span>
                    {r.matchScore !== null && r.matchScore !== undefined ? (
                      <span className={`ai-score ai-score--${scoreTone(r.matchScore)}`}>{r.matchScore}</span>
                    ) : (
                      <span className="ai-cell-muted">—</span>
                    )}
                  </div>
                </td>
                <td data-label="画像·面试·Offer" className="ai-cell-soft">
                  <div>
                    <span className="ai-cell-sub">画像 </span>
                    {r.profileMatch !== null && r.profileMatch !== undefined ? (
                      <span className={`ai-score ai-score--${scoreTone(r.profileMatch)}`}>{r.profileMatch}</span>
                    ) : (
                      <span className="ai-cell-sub">—</span>
                    )}
                  </div>
                  <div className="ai-cell-sub" title={r.interviewStage ? stageLabel(r.interviewStage) : ""}>
                    {r.interviewStage ? clampCell(stageLabel(r.interviewStage), 10) : "—"}
                  </div>
                  <div>
                    {typeof r.offerProbability === "number" ? (
                      <>
                        <span className="ai-cell-sub">Offer </span>
                        <span className={`ai-score ai-score--${probTone(r.offerProbability)}`}>
                          {Math.round(r.offerProbability * 100)}%
                        </span>
                      </>
                    ) : (
                      <span className="ai-cell-sub">Offer —</span>
                    )}
                  </div>
                </td>
                <td data-label="推荐结论">
                  {r.source === "manual" ? (
                    <Tag tone="neutral">手动上传</Tag>
                  ) : (
                    <Tag tone={REC_TAG_TONE[recKey] || "neutral"}>
                      {RECOMMENDATION_LABELS[recKey] || r.recommendation}
                    </Tag>
                  )}
                </td>
                <td data-label="生成时间" className="ai-cell-sub">
                  {new Date(r.createdAt).toLocaleString("zh-CN", { hour12: false })}
                </td>
                <td data-label="审核 · 反馈">
                  {linkedRec ? (
                    <div className="fcgl-actions">
                      <Tag tone={reviewStatusTone(linkedRec.normalizedReviewStatus)} size="sm">
                        {reviewStatusLabel(linkedRec.normalizedReviewStatus)}
                      </Tag>
                      <RecommendationReview
                        recommendationId={linkedRec.id}
                        candidateName={r.candidate?.name ?? "候选人"}
                        projectTitle={r.project?.title ?? ""}
                        reviewStatus={linkedRec.normalizedReviewStatus}
                        canReview={linkedRec.canReview}
                        canResubmit={linkedRec.canResubmit}
                        reviewNote={linkedRec.reviewNote ?? null}
                      />
                      <RecommendationFeedback
                        recommendationId={linkedRec.id}
                        candidateName={r.candidate?.name ?? "候选人"}
                        projectTitle={r.project?.title ?? ""}
                        status={linkedRec.status}
                      />
                    </div>
                  ) : (
                    <Link href={`/fcg-recommend/${r.id}`} className="ai-cell-muted" title="去报告详情登记推荐">
                      未登记
                    </Link>
                  )}
                </td>
              </tr>
            );
          })}
        </DataTable>
      )}
    </div>
  );
}
