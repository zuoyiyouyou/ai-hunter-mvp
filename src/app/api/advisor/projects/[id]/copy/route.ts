// AI Hunter · 复制项目 API (2026-12-28, 品聘借鉴「复制项目」)
// POST /api/advisor/projects/[id]/copy
//   克隆基础字段: title 加 "（副本）" + clientId / jdText / jdParsed / jobBrief / profileRaw / profile /
//     profilePresetId / budget / feePercent + v0.7.28 基础字段 (clientContact / priority / industry /
//     jobFunction / city / address / feeRate / guaranteeMonths / dateNeeded / exclusivity / companySize /
//     urgentReason / salaryMin / salaryMax / highlight)
//   不复制: 候选人 / 推荐 / 面试 / Offer / 发票 / 成员 / 报告 / 沟通 / 阶段历史
//   归属: 当前登录用户 (ownerId = session.id) + 当前 workspace; stage=sourced, status=active, favorite=false, isShared=false
//   鉴权: 登录 session (getSessionFromCookiesAsync) + 项目可见性 (getProjectAccess)
//   返回: { ok: true, id, projectId, project }

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getProjectAccess } from "@/lib/project-visibility";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import {
  resolveProjectInitialReview,
  getProjectReviewerId,
  notifyReviewEvent,
  appBaseUrl,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  let session: Awaited<ReturnType<typeof getSessionFromCookiesAsync>> = null;
  try {
    session = await getSessionFromCookiesAsync();
  } catch {
    session = null;
  }
  if (!session) {
    return NextResponse.json({ ok: false, error: "unauthorized", message: "请先登录" }, { status: 401 });
  }

  // 只能复制自己看得见的项目 (成员 / 共享 / admin 例外, 同详情接口)
  const access = await getProjectAccess(session.id, params.id);
  if (!access.exists) {
    return NextResponse.json({ ok: false, error: "not_found", message: "项目不存在" }, { status: 404 });
  }
  if (!access.canView) {
    return NextResponse.json(
      { ok: false, error: "forbidden", message: "无权复制该项目（仅项目成员可见）" },
      { status: 403 }
    );
  }

  const source = await prisma.project.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      workspaceId: true,
      title: true,
      clientId: true,
      jdText: true,
      jdParsed: true,
      jobBrief: true,
      profileRaw: true,
      profile: true,
      profilePresetId: true,
      budget: true,
      feePercent: true,
      clientContact: true,
      priority: true,
      industry: true,
      jobFunction: true,
      city: true,
      address: true,
      feeRate: true,
      guaranteeMonths: true,
      dateNeeded: true,
      exclusivity: true,
      companySize: true,
      urgentReason: true,
      salaryMin: true,
      salaryMax: true,
      highlight: true,
    },
  });
  if (!source) {
    return NextResponse.json({ ok: false, error: "not_found", message: "项目不存在" }, { status: 404 });
  }

  const ownerId = session.id;
  const workspaceId = (session as any).workspaceId || source.workspaceId || (await resolveDefaultWorkspaceId());
  const initialReview = await resolveProjectInitialReview(ownerId);

  const {
    id: _sourceId,
    workspaceId: _sourceWorkspaceId,
    title: sourceTitle,
    ...cloneFields
  } = source;

  try {
    const created = await prisma.project.create({
      data: {
        ...cloneFields,
        workspaceId,
        title: `${sourceTitle}（副本）`,
        ownerId,
        stage: "sourced",
        status: "active",
        stalledDays: 0,
        favorite: false,
        isShared: false,
        mainConsultantId: null,
        reviewStatus: initialReview.reviewStatus,
        reviewedById: initialReview.reviewedById,
        reviewedAt: initialReview.reviewedAt,
        reviewNote: initialReview.reviewNote,
      },
      select: { id: true, title: true, clientId: true, ownerId: true, workspaceId: true, createdAt: true },
    });

    // 待审核: 通知创建者直属上级 (与新建项目同口径, best-effort 不阻塞响应)
    if (initialReview.reviewStatus === "pending") {
      const reviewerId = await getProjectReviewerId(ownerId).catch(() => null);
      if (reviewerId && reviewerId !== ownerId) {
        void notifyReviewEvent({
          workspaceId,
          type: "project_review_submitted",
          recipientIds: [reviewerId],
          excludeUserId: ownerId,
          payload: { projectId: created.id, projectTitle: created.title, ownerId, copiedFrom: source.id },
          title: `项目职位待审核 · ${created.title}`,
          lines: [
            `**项目职位**: ${created.title}`,
            `**来源**: 复制自项目 ${source.title}`,
            "请审核：通过后项目职位才生效",
          ],
          tone: "orange",
          url: `${appBaseUrl()}/advisor/projects/${created.id}`,
        });
      }
    }

    return NextResponse.json({ ok: true, id: created.id, projectId: created.id, project: created });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "copy_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
