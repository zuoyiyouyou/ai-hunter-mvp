// AI Hunter · ProjectCandidate 阶段回退 API (2026-12-25)
// POST /api/admin/project-candidate/[id]/stage-undo
//
// 用途: 候选人详情「项目进展」回退上一步 —— 把 pc.stage 回退为最新一条阶段事件的 fromStage
//   - 找该 pc 最新一条 ProjectCandidateStageEvent (orderBy at desc)
//   - 没有 → 400 no_history
//   - 回退目标 = event.fromStage (null → sourced)
//   - 同步追加老 stageHistory JSON + 新建一条 StageEvent (from=当前, to=回退)
//   - 不改结局 outcome / 入职日期 onboardDate / probationEndDate
//
// 权限: requireUser + 项目级 checkProjectMemberOrEditor (同 stage PATCH 路由)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, checkProjectMemberOrEditor, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;  // projectCandidate.id
}

export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const pc = await (prisma as any).projectCandidate.findUnique({
      where: { id: params.id },
    });
    if (!pc) {
      return NextResponse.json(
        { ok: false, error: "not_found", message: `ProjectCandidate ${params.id} 不存在` },
        { status: 404 }
      );
    }

    // 项目级权限校验 (跟 stage PATCH 一致)
    try {
      const access = await checkProjectMemberOrEditor(req, pc.projectId);
      if (!access.allowed) {
        return NextResponse.json(
          { ok: false, error: "project_forbidden", message: access.reason || `无权操作项目 ${pc.projectId}` },
          { status: 403 }
        );
      }
    } catch (e) {
      const r = authErrorResponse(e);
      if (r) return NextResponse.json(r.body, { status: r.status });
      throw e;
    }

    // 最新一条阶段事件
    const lastEvent = await (prisma as any).projectCandidateStageEvent.findFirst({
      where: { projectCandidateId: pc.id },
      orderBy: { at: "desc" },
    });
    if (!lastEvent) {
      return NextResponse.json(
        { ok: false, error: "no_history", message: "没有可回退的阶段记录" },
        { status: 400 }
      );
    }

    const currentStage: string = pc.stage;
    const revertStage: string = lastEvent.fromStage || "sourced";

    // 老 stageHistory JSON 字段兼容追加 (直到 v1.0 删)
    let history: any[] = [];
    try {
      history = pc.stageHistory ? JSON.parse(pc.stageHistory) : [];
    } catch {
      history = [];
    }
    history.push({
      stage: revertStage,
      at: new Date().toISOString(),
      note: "回退上一步",
      by: user.id,
    });

    // 2026-12-25: 从「已淘汰」回退到主流程阶段时, 顺手清掉淘汰类结局, 避免「面试中 + 客户淘汰」并存的矛盾
    const updateData: Record<string, any> = {
      stage: revertStage,
      stageHistory: JSON.stringify(history),
    };
    // 2026-12-27: 回退到主流程阶段时同步清掉「未通过保证期」结局
    const CLEARABLE_OUTCOMES = ["client_rejected", "candidate_declined", "failed_probation"];
    if (revertStage !== "rejected" && CLEARABLE_OUTCOMES.includes(pc.outcome)) {
      updateData.outcome = null;
      updateData.outcomeReason = null;
      updateData.outcomeAt = null;
    }

    const [updated] = await (prisma as any).$transaction([
      (prisma as any).projectCandidate.update({
        where: { id: pc.id },
        data: updateData,
      }),
      (prisma as any).projectCandidateStageEvent.create({
        data: {
          projectCandidateId: pc.id,
          fromStage: currentStage,
          toStage: revertStage,
          note: "回退上一步",
          byUserId: user.id,
        },
      }),
    ]);

    return NextResponse.json({ ok: true, projectCandidate: updated });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "undo_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
