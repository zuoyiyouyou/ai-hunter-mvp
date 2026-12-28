// AI Hunter · 项目职位审核门禁 (2026-12-15)
//
// 项目职位未通过审核 (pending / rejected) 时, 统一拦截后续业务操作:
//   加候选人 / 生成推荐报告 / 约面试 / 登记推荐 等。
// 判定口径: 仅 approved 放行; 历史数据缺省值按 approved 处理 (normalizeReviewStatus)。

import { NextResponse } from "next/server";
import { normalizeReviewStatus } from "@/lib/review-shared";

export function isProjectReviewApproved(reviewStatus: string | null | undefined): boolean {
  return normalizeReviewStatus(reviewStatus) === "approved";
}

/** 项目职位未通过审核时的统一 409 响应 */
export function projectNotApprovedResponse(title?: string | null): NextResponse {
  const t = typeof title === "string" ? title.trim() : "";
  const message = t
    ? `项目「${t}」尚未通过审核，审核通过后才能继续操作`
    : "所属项目职位尚未通过审核，审核通过后才能继续操作";
  return NextResponse.json(
    { ok: false, error: "project_not_approved", message },
    { status: 409 }
  );
}
