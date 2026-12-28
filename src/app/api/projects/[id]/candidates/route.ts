// AI Hunter 扩展 API · 加候选人到项目
// GET  /api/projects/[id]/candidates - 列项目候选人 (v0.7.32.1 新增, 修 B1 跳 404)
// POST /api/projects/[id]/candidates - 加候选人到项目
// Body: { candidateId }
// Response: { ok, id, action: 'created' | 'already_in_project' | 'candidate_in_offer' }
//
// v0.7.9 改: #1 Offer 状态人才锁定 (维护者 14:46 决策)
//   候选人如果在另一个项目处于 Offer 阶段 (active offer), 不能加入新项目
//   校验: 查 Offer 表, status in ('draft', 'issued', 'accepted') + candidateId 匹配
//   返回 409 'candidate_in_offer', 提示用户在哪个项目

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { normalizeReviewStatus } from "@/lib/review-shared";
import { projectNotApprovedResponse } from "@/lib/review-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// v0.7.32.1: GET 列表 (项目详情页 "候选人 (N)" 用)
export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let me;
  try { me = requireUser(_req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2026-12-24: 项目候选人列表仅项目成员可见
  const { getProjectAccess } = await import("@/lib/project-visibility");
  const access = await getProjectAccess(me.id, params.id);
  if (!access.exists) return NextResponse.json({ error: "project_not_found" }, { status: 404 });
  if (!access.canView) {
    return NextResponse.json(
      { error: "forbidden", message: "无权查看该项目（仅项目成员可见）" },
      { status: 403 }
    );
  }

  const items = await (prisma as any).projectCandidate.findMany({
    where: { projectId: params.id },
    orderBy: { createdAt: "desc" },
    include: {
      candidate: {
        select: {
          id: true, name: true, currentCompany: true, currentPosition: true,
          currentLevel: true, location: true, status: true,
        },
      },
    },
  });

  return NextResponse.json({
    ok: true,
    projectId: params.id,
    total: items.length,
    items: items.map((pc: any) => ({
      id: pc.id,
      candidateId: pc.candidateId,
      stage: pc.stage,
      // 2026-12-22 品聘借鉴: 阶段 + 结局 双层
      outcome: pc.outcome || null,
      outcomeReason: pc.outcomeReason || null,
      outcomeAt: pc.outcomeAt,
      // 2026-12-27: 入职/保证期 (项目详情候选人表展示用)
      onboardDate: pc.onboardDate || null,
      probationEndDate: pc.probationEndDate || null,
      createdAt: pc.createdAt,
      candidate: pc.candidate,
    })),
  });
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let me;
  try { me = requireUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  let body: { candidateId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { candidateId } = body;
  const projectId = params.id;

  if (!candidateId) {
    return NextResponse.json({ error: "missing_candidateId" }, { status: 400 });
  }

  try {
    // 验证 project 存在
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, title: true, reviewStatus: true },
    });
    if (!project) {
      return NextResponse.json({ error: "project_not_found" }, { status: 404 });
    }
    // 2026-12-24: 只有项目成员 (或 admin) 才能往项目里加候选人
    const { getProjectAccess } = await import("@/lib/project-visibility");
    const access = await getProjectAccess(me.id, projectId);
    if (!access.canView) {
      return NextResponse.json(
        { error: "forbidden", message: "无权操作该项目（仅项目成员可见）" },
        { status: 403 }
      );
    }

    // 验证 candidate 存在
    const candidate = await prisma.candidate.findUnique({
      where: { id: candidateId },
      select: { id: true, name: true },
    });
    if (!candidate) {
      return NextResponse.json({ error: "candidate_not_found" }, { status: 404 });
    }

    // 2026-12-15: 项目职位未通过审核时禁止加候选人 (在 Offer 校验之前拦截)
    if (normalizeReviewStatus(project.reviewStatus) !== "approved") {
      return projectNotApprovedResponse(project.title);
    }

    // v0.7.9.1: #1 Offer 状态人才锁定 — 候选人已有 active offer 时拒绝
    const activeOffer = await (prisma as any).offer.findFirst({
      where: {
        candidateId,
        status: { in: ["draft", "issued", "accepted"] },
      },
      include: { project: { select: { id: true, title: true } }, client: { select: { name: true } } },
    });
    if (activeOffer) {
      return NextResponse.json(
        {
          error: "candidate_in_offer",
          message: `候选人「${candidate.name}」已处于 Offer 阶段, 无法加入新项目 (Offer 项目: ${activeOffer.project?.title || "?"}, 客户: ${activeOffer.client?.name || "?"}, Offer 状态: ${activeOffer.status})。需要先关闭该 Offer 才能加入新项目。`,
          offerId: activeOffer.id,
          offerStatus: activeOffer.status,
          offerProjectId: activeOffer.projectId,
          offerProjectTitle: activeOffer.project?.title,
        },
        { status: 409 }
      );
    }

    // 检查是否已在项目中
    const existing = await prisma.projectCandidate.findFirst({
      where: { projectId, candidateId },
    });
    if (existing) {
      return NextResponse.json({
        ok: true,
        action: "already_in_project",
        id: existing.id,
        projectTitle: project.title,
        candidateName: candidate.name,
      });
    }

    // 创建关联
    const created = await prisma.projectCandidate.create({
      data: {
        projectId,
        candidateId,
        stage: "sourced",
      },
    });

    return NextResponse.json({
      ok: true,
      action: "created",
      id: created.id,
      projectTitle: project.title,
      candidateName: candidate.name,
    });
  } catch (e: any) {
    console.error("[projects/[id]/candidates] error:", e);
    return NextResponse.json(
      { error: "internal_error", message: e?.message || "未知错误" },
      { status: 500 }
    );
  }
}
