// AI Hunter · 单个面试 API (v0.7.34 新增)
// PATCH  /api/admin/candidates/[id]/interviews/[ivId]   - 更新 (录反馈/评分/推荐)
// DELETE /api/admin/candidates/[id]/interviews/[ivId]   - 删除
// 权限: requireBusinessUser (advisor/leader/boss, admin/finance 排除)

import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { ensureRecommendation, advanceProjectStage } from "@/lib/pipeline-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string; ivId: string }>; }

export async function PATCH(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = await requireBusinessUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  // 验证面试存在 + 候选人匹配
  // 2026-12-25: 多取 projectCandidate 的 id / projectId / stage, 供面试结论联动阶段
  const iv = await (prisma as any).interview.findUnique({
    where: { id: params.ivId },
    select: {
      id: true,
      projectCandidateId: true,
      projectCandidate: {
        select: { id: true, candidateId: true, projectId: true, stage: true },
      },
    },
  });
  if (!iv) {
    return NextResponse.json({ ok: false, error: "interview_not_found" }, { status: 404 });
  }
  if (iv.projectCandidate?.candidateId !== params.id) {
    return NextResponse.json({ ok: false, error: "candidate_mismatch" }, { status: 400 });
  }

  let body: any;
  try { body = await req.json(); } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const updates: any = {};
  if (body.round !== undefined) updates.round = Math.max(1, Math.min(99, Number(body.round)));
  if (body.type !== undefined) updates.type = String(body.type).trim();
  if (body.scheduledAt !== undefined) updates.scheduledAt = new Date(body.scheduledAt);
  if (body.durationMin !== undefined) updates.durationMin = Number(body.durationMin);
  if (body.location !== undefined) updates.location = String(body.location).trim().slice(0, 500) || null;
  if (body.interviewerIds !== undefined) {
    updates.interviewerIds = Array.isArray(body.interviewerIds) ? JSON.stringify(body.interviewerIds) : null;
  }
  // 2026-12-22 品聘借鉴: 面试官姓名文本 (选填, 空串/空白 → null)
  if (body.interviewerNames !== undefined) {
    updates.interviewerNames = body.interviewerNames != null
      ? String(body.interviewerNames).trim().slice(0, 200) || null
      : null;
  }
  if (body.feedback !== undefined) updates.feedback = String(body.feedback).slice(0, 10000);
  if (body.score !== undefined) {
    updates.score = Number.isFinite(Number(body.score)) ? Math.max(0, Math.min(100, Number(body.score))) : null;
  }
  if (body.recommendation !== undefined) updates.recommendation = String(body.recommendation).slice(0, 50);
  if (body.dimensions !== undefined) {
    updates.dimensions = body.dimensions && typeof body.dimensions === "object" ? JSON.stringify(body.dimensions) : null;
  }
  if (body.status !== undefined) updates.status = String(body.status).trim();

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ ok: false, error: "no_fields" }, { status: 400 });
  }

  try {
    const updated = await (prisma as any).interview.update({
      where: { id: params.ivId },
      data: updates,
    });

    // 2026-12-25 「动作即状态」: 录面试结论 → 联动阶段 / 结局 / 推荐状态
    // 全程 try/catch, 不得影响 PATCH 返回
    try {
      const recForLink = updates.recommendation !== undefined ? String(updates.recommendation || "").trim() : "";
      await applyInterviewOutcome({
        pc: iv.projectCandidate,
        recommendation: recForLink,
        feedback: updated.feedback,
        byUserId: user.id,
      });
    } catch (e: any) {
      console.warn("[interview PATCH] 面试结论联动失败:", e?.message || e);
    }

    return NextResponse.json({
      ok: true,
      interview: {
        id: updated.id,
        round: updated.round,
        type: updated.type,
        scheduledAt: updated.scheduledAt,
        durationMin: updated.durationMin,
        location: updated.location,
        interviewerIds: safeJSON(updated.interviewerIds, []),
        interviewerNames: updated.interviewerNames ?? null,
        feedback: updated.feedback,
        score: updated.score,
        recommendation: updated.recommendation,
        dimensions: safeJSON(updated.dimensions, {}),
        status: updated.status,
        updatedAt: updated.updatedAt,
      },
    });
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: "update_failed", message: e?.message }, { status: 500 });
  }
}

export async function DELETE(_req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = await requireBusinessUser(_req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const iv = await (prisma as any).interview.findUnique({
    where: { id: params.ivId },
    select: { id: true, projectCandidate: { select: { candidateId: true } } },
  });
  if (!iv) {
    return NextResponse.json({ ok: false, error: "interview_not_found" }, { status: 404 });
  }
  if (iv.projectCandidate?.candidateId !== params.id) {
    return NextResponse.json({ ok: false, error: "candidate_mismatch" }, { status: 400 });
  }

  await (prisma as any).interview.delete({ where: { id: params.ivId } });
  return NextResponse.json({ ok: true, removed: { id: iv.id } });
}

function safeJSON(s: string | null, fb: any) {
  if (!s) return fb;
  try { return JSON.parse(s); } catch { return fb; }
}

// 2026-12-25: 面试结论 → 阶段 / 结局 / 推荐状态 联动 (best-effort, 调用方 catch)
//   strong-yes / yes  → 补推荐 + 阶段至少 interview + 结局 passed_waiting_interview; 推荐 sent/read → interview
//   no / strong-no    → 仅当阶段在 sourced/recommended/screened/interview 时置 rejected + client_rejected; 推荐 sent/read → rejected
//   declined          → 同上, 结局 candidate_declined (候选人放弃)
//   其他 (maybe / 未传) → 不动阶段与结局
async function applyInterviewOutcome(opts: {
  pc: { id: string; candidateId: string; projectId: string; stage: string } | null | undefined;
  recommendation: string;
  feedback: string | null | undefined;
  byUserId: string;
}) {
  const { pc, recommendation } = opts;
  if (!pc?.id || !recommendation) return;

  const fb = String(opts.feedback || "").trim();
  const reason100 = fb ? fb.slice(0, 100) : null;
  const recSyncWhere = {
    candidateId: pc.candidateId,
    projectId: pc.projectId,
    status: { in: ["sent", "read"] },
  };

  if (recommendation === "strong-yes" || recommendation === "yes") {
    await ensureRecommendation({
      candidateId: pc.candidateId,
      projectId: pc.projectId,
      byUserId: opts.byUserId,
    });
    await advanceProjectStage({
      pcId: pc.id,
      toStage: "interview",
      byUserId: opts.byUserId,
      note: "面试通过",
      outcome: "passed_waiting_interview",
      outcomeReason: reason100,
      onlyIfBehind: true,
    });
    await (prisma as any).recommendation.updateMany({
      where: recSyncWhere,
      data: { status: "interview" },
    });
    return;
  }

  if (recommendation === "no" || recommendation === "strong-no" || recommendation === "declined") {
    const isDeclined = recommendation === "declined";
    // 已被录入职/在职等后段阶段不做降级
    if (["sourced", "recommended", "screened", "interview"].includes(pc.stage)) {
      await advanceProjectStage({
        pcId: pc.id,
        toStage: "rejected",
        byUserId: opts.byUserId,
        note: isDeclined ? "候选人放弃" : "面试未通过",
        outcome: isDeclined ? "candidate_declined" : "client_rejected",
        outcomeReason: reason100,
      });
    }
    await (prisma as any).recommendation.updateMany({
      where: recSyncWhere,
      data: { status: "rejected" },
    });
  }
}
