// AI Hunter · 面试纪要评估 API (2026-12-17)
//
// GET  /api/candidates/[id]/interview-evaluations
//   → { ok: true, evaluations: [...] }  按 createdAt 倒序, 最近 10 条
//
// POST /api/candidates/[id]/interview-evaluations
//   body: { notes, projectId?, interviewId?, round? }
//   → { ok: true, evaluation: {...} }  (已落库; 写 InterviewScore 需另调 [eid] 确认)
//
// 为什么先落评估、再人工点「确认写入访谈评分」:
//   评估里的四项软技能分是模型判断, 未经人确认直接写 InterviewScore 会以
//   measured(强度 0.95) 进人才画像, 等于让模型猜测冒充高置信证据。
//   所以本接口只生成评估记录; 写画像走 [eid]/route.ts 的 apply-score 动作。
//
// 鉴权复用 withAuth (advisor 及以上), 与同目录 interview-scores 保持一致。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/with-auth";
import { apiError, handleApiError } from "@/lib/api-errors";
import { getOrGenTraceId } from "@/lib/trace-id";
import { evaluateInterview } from "@/lib/interview-evaluation-llm";
import { parseJobBrief } from "@/lib/job-brief";
import { validateNotes, normalizeRound } from "@/lib/interview-evaluation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300; // 2 次 LLM 尝试 × 最多 120s, 与 /api/mcp 对齐 (实测 45-205s)

function readCandidateId(req: NextRequest): string | null {
  const m = req.nextUrl.pathname.match(/\/api\/candidates\/([^/]+)\/interview-evaluations/);
  return m ? m[1] : null;
}

type EvaluationRow = {
  id: string;
  candidateId: string;
  projectId: string | null;
  projectCandidateId: string | null;
  interviewId: string | null;
  round: number;
  notes: string;
  result: string;
  overallScore: number | null;
  recommendation: string | null;
  appliedScoreId: string | null;
  appliedAt: Date | null;
  createdById: string | null;
  createdAt: Date;
};

function serializeEvaluation(row: EvaluationRow) {
  let result: any = null;
  try {
    result = JSON.parse(row.result);
  } catch {
    result = null;
  }
  return {
    id: row.id,
    candidateId: row.candidateId,
    projectId: row.projectId,
    projectCandidateId: row.projectCandidateId,
    interviewId: row.interviewId,
    round: row.round,
    notes: row.notes,
    result,
    overallScore: row.overallScore,
    recommendation: row.recommendation,
    appliedScoreId: row.appliedScoreId,
    appliedAt: row.appliedAt,
    createdById: row.createdById,
    createdAt: row.createdAt,
  };
}

export const GET = withAuth(async (req: NextRequest, _user) => {
  const traceId = getOrGenTraceId(req);
  const candidateId = readCandidateId(req);
  if (!candidateId) {
    return apiError("validation_error", "missing_candidateId", "缺少候选人 id", 400, undefined, traceId);
  }

  try {
    const candidate = await prisma.candidate.findUnique({ where: { id: candidateId }, select: { id: true } });
    if (!candidate) {
      return apiError("not_found_error", "candidate_not_found", `候选人 ${candidateId} 不存在`, 404, undefined, traceId);
    }
    const rows = await (prisma as any).interviewEvaluation.findMany({
      where: { candidateId },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    return NextResponse.json({
      ok: true,
      candidateId,
      count: rows.length,
      evaluations: rows.map(serializeEvaluation),
    });
  } catch (e) {
    return handleApiError(e, "candidates/interview-evaluations.GET", "db_failed", traceId);
  }
});

export const POST = withAuth(async (req: NextRequest, user) => {
  const traceId = getOrGenTraceId(req);
  const candidateId = readCandidateId(req);
  if (!candidateId) {
    return apiError("validation_error", "missing_candidateId", "缺少候选人 id", 400, undefined, traceId);
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return apiError("validation_error", "invalid_json", "请求体不是合法 JSON", 400, undefined, traceId);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return apiError("validation_error", "invalid_request", "请求体必须是 JSON 对象", 400, undefined, traceId);
  }

  const notesCheck = validateNotes(body.notes);
  if (!notesCheck.ok) {
    return apiError("validation_error", "invalid_request", notesCheck.message, 400, undefined, traceId);
  }
  const notes = notesCheck.value;
  const round = normalizeRound(body.round);

  try {
    const candidate = await prisma.candidate.findUnique({
      where: { id: candidateId },
      select: {
        id: true,
        name: true,
        currentCompany: true,
        currentPosition: true,
        currentLevel: true,
        totalWorkYears: true,
        skills: true,
        rawResumeText: true,
      },
    });
    if (!candidate) {
      return apiError("not_found_error", "candidate_not_found", `候选人 ${candidateId} 不存在`, 404, undefined, traceId);
    }

    // 关联面试记录 (可选): 从 interview 反推 projectCandidate / projectId
    let interviewId: string | null = null;
    let projectCandidateId: string | null = null;
    let projectId: string | null = typeof body.projectId === "string" && body.projectId.trim() ? body.projectId.trim() : null;

    if (typeof body.interviewId === "string" && body.interviewId.trim()) {
      const iv = await (prisma as any).interview.findUnique({
        where: { id: body.interviewId.trim() },
        select: {
          id: true,
          projectCandidate: { select: { id: true, candidateId: true, projectId: true } },
        },
      });
      if (!iv || iv.projectCandidate?.candidateId !== candidateId) {
        return apiError("validation_error", "invalid_request", "面试记录不存在或不属于该候选人", 400, undefined, traceId);
      }
      interviewId = iv.id;
      projectCandidateId = iv.projectCandidate?.id ?? null;
      if (!projectId) projectId = iv.projectCandidate?.projectId ?? null;
    }

    if (projectId && !projectCandidateId) {
      const pc = await prisma.projectCandidate.findUnique({
        where: { projectId_candidateId: { projectId, candidateId } },
        select: { id: true },
      });
      projectCandidateId = pc?.id ?? null;
    }

    // 读取职位要求 (jobBrief / JD / 客户名)
    let project: { title?: string | null; clientName?: string | null; jobBrief?: any; jdText?: string | null } | null = null;
    if (projectId) {
      const p = await prisma.project.findUnique({
        where: { id: projectId },
        select: { id: true, title: true, jobBrief: true, jdText: true, clientId: true },
      });
      if (!p) {
        return apiError("not_found_error", "project_not_found", `项目 ${projectId} 不存在`, 404, undefined, traceId);
      }
      let clientName: string | null = null;
      if (p.clientId) {
        const c = await prisma.client.findUnique({ where: { id: p.clientId }, select: { name: true } });
        clientName = c?.name ?? null;
      }
      project = {
        title: p.title,
        clientName,
        jobBrief: p.jobBrief ? parseJobBrief(p.jobBrief) : null,
        jdText: p.jdText,
      };
    }

    const result = await evaluateInterview({
      candidate: {
        name: candidate.name,
        currentCompany: candidate.currentCompany,
        currentPosition: candidate.currentPosition,
        currentLevel: candidate.currentLevel,
        totalWorkYears: candidate.totalWorkYears,
        skills: candidate.skills,
        rawResumeText: candidate.rawResumeText,
      },
      project,
      round,
      notes,
    });

    const created = await (prisma as any).interviewEvaluation.create({
      data: {
        candidateId,
        projectId,
        projectCandidateId,
        interviewId,
        round,
        notes,
        result: JSON.stringify(result),
        overallScore: result.overallScore,
        recommendation: result.recommendation,
        createdById: user.id ?? null,
      },
    });

    console.log(
      `[candidates/interview-evaluations.POST] traceId=${traceId} userId=${user.id} candidateId=${candidateId} evalId=${created.id} round=${round}`
    );

    return NextResponse.json({ ok: true, evaluation: serializeEvaluation(created) }, { status: 201 });
  } catch (e: any) {
    // LLM 失败 (重试耗尽) 单独给 502, 前端提示"评估失败, 可重试"
    if (String(e?.message || "").includes("面试评估失败")) {
      console.error(`[candidates/interview-evaluations.POST] LLM failed traceId=${traceId}:`, e?.message);
      return apiError("internal_error", "llm_failed", e.message, 502, undefined, traceId);
    }
    return handleApiError(e, "candidates/interview-evaluations.POST", "persist_failed", traceId);
  }
});
