// AI Hunter · 项目职位审核 API (2026-12-15)
// POST /api/advisor/projects/[id]/review
//   body: { action: "approve" | "reject", note?: string }
//   审核人: 创建者 (ownerId) 的直属上级; admin/boss 兜底; 创建者不可自审 (由 canReviewProject 判定)
//   权限: requireUser + canReviewProject (不用 requireBusinessUser, 避免纯 admin 被挡)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { normalizeReviewStatus } from "@/lib/review-shared";
import { canReviewProject, notifyReviewEvent, appBaseUrl } from "@/lib/review";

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
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json(
      { ok: false, error: "invalid_action", message: "action 必须是 approve 或 reject" },
      { status: 400 }
    );
  }
  const note =
    body?.note === undefined || body?.note === null
      ? null
      : String(body.note).trim().slice(0, 500) || null;

  const project = await prisma.project.findUnique({
    where: { id: params.id },
    select: { id: true, title: true, ownerId: true, reviewStatus: true, workspaceId: true },
  });
  if (!project) {
    return NextResponse.json({ ok: false, error: "not_found", message: "项目不存在" }, { status: 404 });
  }

  if (normalizeReviewStatus(project.reviewStatus) !== "pending") {
    return NextResponse.json(
      { ok: false, error: "not_pending", message: "该项目职位当前不是待审核状态，无法重复审核" },
      { status: 409 }
    );
  }

  const allowed = await canReviewProject(project, user.id);
  if (!allowed) {
    return NextResponse.json(
      {
        ok: false,
        error: "forbidden",
        message: "只有创建者的直属上级（或管理员/老板兜底）可以审核该项目职位",
      },
      { status: 403 }
    );
  }

  const passed = action === "approve";
  try {
    const updated = await prisma.project.update({
      where: { id: project.id },
      data: {
        reviewStatus: passed ? "approved" : "rejected",
        reviewedById: user.id,
        reviewedAt: new Date(),
        reviewNote: note,
      },
    });

    // 通知项目 owner (排除操作人, best-effort)
    const reviewerName = (user as any).name || user.id;
    void notifyReviewEvent({
      workspaceId: project.workspaceId,
      type: "project_review_result",
      recipientIds: [project.ownerId],
      excludeUserId: user.id,
      payload: { projectId: project.id, action, note, reviewerId: user.id },
      title: `项目职位审核${passed ? "通过" : "驳回"} · ${project.title}`,
      lines: [
        `**项目职位**: ${project.title}`,
        `**审核结果**: ${passed ? "通过" : "驳回"}`,
        `**审核人**: ${reviewerName}`,
        note ? `**审核意见**: ${note}` : "",
      ],
      tone: passed ? "green" : "red",
      url: `${appBaseUrl()}/advisor/projects/${project.id}`,
    });

    return NextResponse.json({ ok: true, project: updated });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
