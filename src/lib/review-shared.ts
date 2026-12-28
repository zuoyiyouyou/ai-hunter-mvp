// AI Hunter · 审核状态常量 (客户端/服务端通用, 不依赖 prisma)
// 2026-12-15: 项目职位审核 + 推荐报告审核

export type ReviewStatus = "pending" | "approved" | "rejected";

export const REVIEW_STATUS_LABEL: Record<ReviewStatus, string> = {
  pending: "待审核",
  approved: "已通过",
  rejected: "已驳回",
};

/** 设计系统 Tag tone 口径 (浅底深字) */
export const REVIEW_STATUS_TONE: Record<ReviewStatus, "warn" | "ok" | "danger"> = {
  pending: "warn",
  approved: "ok",
  rejected: "danger",
};

/** 历史数据 / 缺省值一律按 approved 处理 (不倒查历史) */
export function normalizeReviewStatus(value: string | null | undefined): ReviewStatus {
  if (value === "pending" || value === "rejected" || value === "approved") return value;
  return "approved";
}

export function reviewStatusLabel(value: string | null | undefined): string {
  return REVIEW_STATUS_LABEL[normalizeReviewStatus(value)];
}

export function reviewStatusTone(value: string | null | undefined): "warn" | "ok" | "danger" {
  return REVIEW_STATUS_TONE[normalizeReviewStatus(value)];
}

/** 项目职位未通过审核时统一给前端展示的原因 */
export const PROJECT_NOT_APPROVED_MESSAGE =
  "所属项目职位尚未通过审核，审核通过后才能继续操作";
