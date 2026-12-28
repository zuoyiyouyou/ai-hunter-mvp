// AI Hunter · 推荐报告 ↔ 推荐记录 关联规则 (2026-12-19)
//
// 背景: 推荐报告页 (/fcg-recommend) 原先只有「登记推荐」, 审核 (RecommendationReview)
// 与客户反馈 (RecommendationFeedback) 的按钮只挂在「推荐汇总」(/recommendations),
// 顾问看完报告必须切 tab 才能继续推进。现在报告列表 + 详情都直接挂上两个按钮,
// 需要把查回来的 Recommendation 归到对应报告上。
//
// 关联口径:
//   1) 精确: Recommendation.reportUrl === /fcg-recommend/<reportId> (ReportNextActions 登记时写入)
//   2) 回退: reportUrl 为 null 且同候选人 + 同项目的「进行中」记录 (sent/read)
//      —— 只有进行中才回退, 已走完 (interview/rejected) 的上一轮不能挂到新报告上

export interface LinkableRecommendation {
  id: string;
  candidateId: string;
  projectId: string;
  reportUrl: string | null;
  status: string;
  sentAt: Date | string;
}

/** 登记推荐时写进 Recommendation.reportUrl 的相对路径, 前后端共用同一口径 */
export function reportHrefPath(reportId: string): string {
  return `/fcg-recommend/${reportId}`;
}

const ACTIVE_STATUSES = ["sent", "read"];

/** 是否「进行中」(登记推荐去重 / 「已登记」按钮都只认这两个状态) */
export function isActiveRecommendationStatus(status: string | null | undefined): boolean {
  return ACTIVE_STATUSES.includes(String(status ?? ""));
}

function latestBySentAt<T extends { sentAt: Date | string }>(list: T[]): T {
  return list
    .slice()
    .sort((a, b) => new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime())[0];
}

/** 为一份推荐报告挑出对应的推荐记录 (没有则 null) */
export function pickLinkedRecommendation<T extends LinkableRecommendation>(
  report: { id: string; candidateId?: string | null; projectId?: string | null },
  recs: T[],
): T | null {
  const path = reportHrefPath(report.id);
  const exact = recs.filter((r) => r.reportUrl === path);
  if (exact.length > 0) return latestBySentAt(exact);

  if (!report.candidateId || !report.projectId) return null;
  const fallback = recs.filter(
    (r) =>
      !r.reportUrl &&
      r.candidateId === report.candidateId &&
      r.projectId === report.projectId &&
      ACTIVE_STATUSES.includes(r.status),
  );
  return fallback.length > 0 ? latestBySentAt(fallback) : null;
}
