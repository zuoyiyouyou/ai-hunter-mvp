// AI Hunter · 单条面试评估动作 API (2026-12-17)
//
// PATCH /api/candidates/[id]/interview-evaluations/[eid]
//   body: { overwrite?: boolean }
//   动作: 把该评估里的四项软技能分写入 InterviewScore (source="ai")。
//   - 同候选人同轮已有评分 → 默认 409 duplicate_round (不覆盖别人的判断);
//     前端确认后带 overwrite=true 才覆盖
//   - 已写入过的评估再调 → 幂等返回已关联的评分
//
// 为什么要人工确认这一步:
//   评估里的软技能分是模型判断; 只有顾问明确点了"确认写入", 才让它以 measured(0.95)
//   进人才画像。评估记录本身一直保留 (未经确认就只是参考意见)。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/with-auth";
import { apiError, handleApiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import {
  normalizeInterviewEvaluation,
  evaluableSoftScoreCount,
  toInterviewScoreFields,
  buildInterviewScoreNote,
} from "@/lib/interview-evaluation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function readIds(req: NextRequest): { candidateId: string; eid: string } | null {
  const m = req.nextUrl.pathname.match(
    /\/api\/candidates\/([^/]+)\/interview-evaluations\/([^/]+)/
  );
  return m ? { candidateId: m[1], eid: m[2] } : null;
}

export const PATCH = withAuth(async (req: NextRequest, user) => {
  const traceId = getOrGenTraceId(req);
  const ids = readIds(req);
  if (!ids) {
    return apiError("validation_error", "missing_candidateId", "缺少候选人或评估 id", 400, undefined, traceId);
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const overwrite = body?.overwrite === true;

  try {
    const evaluation = await (prisma as any).interviewEvaluation.findFirst({
      where: { id: ids.eid, candidateId: ids.candidateId },
    });
    if (!evaluation) {
      return apiError("not_found_error", "report_not_found", "评估记录不存在", 404, undefined, traceId);
    }

    // 幂等: 已经写入过, 直接返回关联的评分
    if (evaluation.appliedScoreId) {
      const existing = await prisma.interviewScore.findUnique({ where: { id: evaluation.appliedScoreId } });
      if (existing) {
        return NextResponse.json({ ok: true, alreadyApplied: true, score: existing });
      }
    }

    let parsed: any = null;
    try {
      parsed = JSON.parse(evaluation.result);
    } catch {
      parsed = null;
    }
    const result = normalizeInterviewEvaluation(parsed);
    if (evaluableSoftScoreCount(result) === 0) {
      return apiError(
        "validation_error",
        "invalid_request",
        "这条评估没有可写入的软技能分 (四项均无证据)",
        400,
        undefined,
        traceId
      );
    }

    const fields = toInterviewScoreFields(result);
    const note = buildInterviewScoreNote(result);
    const round = evaluation.round ?? 1;

    const dup = await prisma.interviewScore.findFirst({
      where: { candidateId: ids.candidateId, round },
      orderBy: { createdAt: "desc" },
      select: { id: true, interviewer: true, interviewedAt: true, createdAt: true, note: true },
    });

    if (dup && !overwrite) {
      return NextResponse.json(
        {
          ok: false,
          error: "duplicate_round",
          message: `第 ${round} 轮已有面试评分 (${dup.interviewer || "未署名"}), 确认覆盖后才写入`,
          existing: { ...dup, note: dup.note ? dup.note.slice(0, 60) : null },
          traceId,
        },
        { status: 409 }
      );
    }

    // 覆盖存量评分时保留原记录的日期与项目 (那是这轮面试真实发生的时间和归属);
    // interviewer 仍改为「AI 面试评估」—— 数字现在是 AI 给的, 不能还挂在原面试官名下。
    const data = {
      projectId: dup?.projectId ?? evaluation.projectId ?? null,
      round,
      interviewer: "AI 面试评估",
      interviewedAt: dup?.interviewedAt ?? new Date(),
      ...fields,
      note,
      source: "ai",
    };

    let score: any;
    let overwritten = false;
    if (dup) {
      score = await prisma.interviewScore.update({ where: { id: dup.id }, data });
      overwritten = true;
    } else {
      score = await prisma.interviewScore.create({
        data: { candidateId: ids.candidateId, ...data },
      });
    }

    await (prisma as any).interviewEvaluation.update({
      where: { id: evaluation.id },
      data: { appliedScoreId: score.id, appliedAt: new Date() },
    });

    console.log(
      `[candidates/interview-evaluations.PATCH] traceId=${traceId} userId=${user.id} candidateId=${ids.candidateId} evalId=${evaluation.id} scoreId=${score.id} round=${round} overwritten=${overwritten}`
    );

    return NextResponse.json({ ok: true, score, overwritten });
  } catch (e) {
    return handleApiError(e, "candidates/interview-evaluations.PATCH", "persist_failed", traceId);
  }
});
