// AI Hunter · 公共人才库 · 候选人 "加入项目" API (v0.7.32.1 新增)
//
// 维护者 19:42 决策: 取消"认领"概念, 改为"加入项目"
//   - 评估合适 → 顾问把候选人加入自己的项目 → ownerId 不变
//   - 已经在项目 → 409 already_in_project
//   - candidate 在另一个项目处于 Offer 阶段 → 409 candidate_in_offer
//
// POST /api/public-pool/candidates/[id]/add-to-project
//   body: { projectId: string, role?: "consultant" | "leader" | "observer" }
//   response: { ok, projectCandidateId, action: "created" | "already_in_project" }
//
// 权限: requireUser + 业务角色 (advisor/leader/boss)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { normalizeReviewStatus } from "@/lib/review-shared";
import { projectNotApprovedResponse } from "@/lib/review-guard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string }>; }

export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  if (user.role === "admin" || user.role === "finance") {
    return NextResponse.json(
      { ok: false, error: "role_forbidden", message: `${user.role} 角色不能加入候选人到项目` },
      { status: 403 }
    );
  }

  let body: { projectId?: string; role?: string };
  try { body = await req.json(); } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const { projectId, role = "consultant" } = body;
  if (!projectId) {
    return NextResponse.json({ ok: false, error: "missing_projectId" }, { status: 400 });
  }

  try {
    // 2026-12-15: 项目存在性 + 项目职位审核状态
    const project = await (prisma as any).project.findUnique({
      where: { id: projectId },
      select: { id: true, title: true, reviewStatus: true },
    });
    if (!project) {
      return NextResponse.json(
        { ok: false, error: "project_not_found", message: `项目 ${projectId} 不存在` },
        { status: 404 }
      );
    }
    if (normalizeReviewStatus(project.reviewStatus) !== "approved") {
      return projectNotApprovedResponse(project.title);
    }

    const candidate = await (prisma as any).candidate.findUnique({
      where: { id: params.id },
      select: { id: true, name: true, ownerId: true },
    });
    if (!candidate) {
      return NextResponse.json({ ok: false, error: "not_found", message: `候选人 ${params.id} 不存在` }, { status: 404 });
    }

    // 已经在项目里?
    const existing = await (prisma as any).projectCandidate.findUnique({
      where: { projectId_candidateId: { projectId, candidateId: params.id } },
      select: { id: true, stage: true },
    });
    if (existing) {
      return NextResponse.json(
        { ok: false, error: "already_in_project", message: `候选人 ${candidate.name} 已在项目中`, projectCandidateId: existing.id },
        { status: 409 }
      );
    }

    // v0.7.9: Offer 状态人才锁定 — 候选人在另一个项目处于 Offer 阶段
    const activeOffer = await (prisma as any).offer.findFirst({
      where: {
        candidateId: params.id,
        status: { in: ["draft", "issued", "accepted"] },
      },
      include: { project: { select: { title: true } } },
    });
    if (activeOffer) {
      return NextResponse.json(
        { ok: false, error: "candidate_in_offer", message: `候选人 ${candidate.name} 已在项目「${activeOffer.project?.title || activeOffer.projectId}」的 Offer 阶段, 需先释放` },
        { status: 409 }
      );
    }

    const pc = await (prisma as any).projectCandidate.create({
      data: {
        projectId,
        candidateId: params.id,
        stage: "sourced",
        stageHistory: JSON.stringify([{ stage: "sourced", at: new Date().toISOString(), by: user.id }]),
      },
      select: { id: true, stage: true, createdAt: true },
    });

    return NextResponse.json({
      ok: true,
      message: `已将候选人 ${candidate.name} 加入项目`,
      action: "created",
      projectCandidateId: pc.id,
      stage: pc.stage,
      createdAt: pc.createdAt,
    });
  } catch (e: any) {
    if (e?.code === "P2002") {
      return NextResponse.json(
        { ok: false, error: "already_in_project" },
        { status: 409 }
      );
    }
    console.error("[add-to-project] error:", e?.message);
    return NextResponse.json(
      { ok: false, error: "add_failed", message: e?.message || "加入失败" },
      { status: 500 }
    );
  }
}
