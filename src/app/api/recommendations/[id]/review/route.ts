// AI Hunter · 推荐报告审核 API (2026-12-15)
// POST /api/recommendations/[id]/review
//   body: { action: "approve" | "reject" | "resubmit", note?: string }
//   - approve/reject: 当前必须 pending, 审核人由 canReviewRecommendation 判定
//       (审核人 = 项目主顾问 + 创建者 + 项目成员; 排除推荐人本人; leader/admin/boss 兜底)
//   - resubmit: 只有推荐人 (sentById) 可重新提交, 且当前必须 rejected
//   通过才计入推荐报告绩效; 驳回后可重新提交。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { normalizeReviewStatus } from "@/lib/review-shared";
import {
  canReviewRecommendation,
  resolveRecommendationReviewers,
  notifyReviewEvent,
  appBaseUrl,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const action = body?.action;
  if (action !== "approve" && action !== "reject" && action !== "resubmit") {
    return NextResponse.json(
      { ok: false, error: "invalid_action", message: "action 必须是 approve / reject / resubmit" },
      { status: 400 }
    );
  }
  const note =
    body?.note === undefined || body?.note === null
      ? null
      : String(body.note).trim().slice(0, 500) || null;

  const rec = await prisma.recommendation.findUnique({ where: { id: params.id } });
  if (!rec) {
    return NextResponse.json({ ok: false, error: "not_found", message: "推荐记录不存在" }, { status: 404 });
  }

  const [project, candidate] = await Promise.all([
    prisma.project.findUnique({
      where: { id: rec.projectId },
      select: { id: true, title: true, ownerId: true, mainConsultantId: true },
    }),
    prisma.candidate.findUnique({
      where: { id: rec.candidateId },
      select: { id: true, name: true },
    }),
  ]);

  const candidateName = candidate?.name ?? "";
  const projectTitle = project?.title ?? "";
  const actorName = (user as any).name || user.id;

  // ---------- 重新提交审核 ----------
  if (action === "resubmit") {
    if (rec.sentById !== user.id) {
      return NextResponse.json(
        { ok: false, error: "forbidden", message: "只有推荐人可以重新提交审核" },
        { status: 403 }
      );
    }
    if (normalizeReviewStatus(rec.reviewStatus) !== "rejected") {
      return NextResponse.json(
        { ok: false, error: "not_rejected", message: "只有已驳回的推荐可以重新提交审核" },
        { status: 409 }
      );
    }

    try {
      const updated = await prisma.recommendation.update({
        where: { id: rec.id },
        data: { reviewStatus: "pending", reviewedById: null, reviewedAt: null, reviewNote: null },
      });

      const reviewerIds = await resolveRecommendationReviewers({
        projectId: rec.projectId,
        projectOwnerId: project?.ownerId,
        mainConsultantId: project?.mainConsultantId,
        submitterId: user.id,
      });
      if (reviewerIds.length > 0) {
        void notifyReviewEvent({
          workspaceId: rec.workspaceId,
          type: "recommendation_review_submitted",
          recipientIds: reviewerIds,
          excludeUserId: user.id,
          payload: {
            recommendationId: rec.id,
            projectId: rec.projectId,
            submitterId: user.id,
            action: "resubmitted",
          },
          title: `推荐报告待审核 · ${candidateName}`,
          lines: [
            `**候选人**: ${candidateName}`,
            `**项目**: ${projectTitle}`,
            `**推荐人**: ${actorName}`,
            "请审核：通过后才计入推荐报告绩效",
          ],
          tone: "orange",
          url: `${appBaseUrl()}/recommendations`,
        });
      }

      return NextResponse.json({ ok: true, recommendation: updated });
    } catch (e: any) {
      return NextResponse.json(
        { ok: false, error: "update_failed", message: e?.message || String(e) },
        { status: 500 }
      );
    }
  }

  // ---------- 通过 / 驳回 ----------
  if (normalizeReviewStatus(rec.reviewStatus) !== "pending") {
    return NextResponse.json(
      { ok: false, error: "not_pending", message: "该推荐当前不是待审核状态，无法重复审核" },
      { status: 409 }
    );
  }

  const allowed = await canReviewRecommendation(rec, { id: project?.id, ownerId: project?.ownerId, mainConsultantId: project?.mainConsultantId }, user.id);
  if (!allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: "forbidden",
        message: "只有审核人（项目主顾问、创建者、项目成员，或主管/管理员/老板兜底）可以审核该推荐报告",
      },
      { status: 403 }
    );
  }

  const passed = action === "approve";
  try {
    const updated = await prisma.recommendation.update({
      where: { id: rec.id },
      data: {
        reviewStatus: passed ? "approved" : "rejected",
        reviewedById: user.id,
        reviewedAt: new Date(),
        reviewNote: note,
      },
    });

    // 通知推荐人 (排除操作人, best-effort)
    void notifyReviewEvent({
      workspaceId: rec.workspaceId,
      type: "recommendation_review_result",
      recipientIds: [rec.sentById],
      excludeUserId: user.id,
      payload: {
        recommendationId: rec.id,
        projectId: rec.projectId,
        action,
        note,
        reviewerId: user.id,
      },
      title: `推荐报告审核${passed ? "通过" : "驳回"} · ${candidateName}`,
      lines: [
        `**候选人**: ${candidateName}`,
        `**项目**: ${projectTitle}`,
        `**审核结果**: ${passed ? "通过" : "驳回"}`,
        `**审核人**: ${actorName}`,
        note ? `**审核意见**: ${note}` : "",
      ],
      tone: passed ? "green" : "red",
      url: `${appBaseUrl()}/recommendations`,
    });

    return NextResponse.json({ ok: true, recommendation: updated });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
