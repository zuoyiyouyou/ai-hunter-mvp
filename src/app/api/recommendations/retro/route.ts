// AI Hunter · 推荐质量复盘 API (2026-12-17)
// GET /api/recommendations/retro?projectId=&days=180
//   days 默认 180; days=0 或 days=all = 全部时间
// 返回: { ok: true, retro: RecommendationRetro }
// 鉴权: requireUser(req) + authErrorResponse
// 范围: workspace 取 resolveDefaultWorkspaceId() (与 /api/recommendations/stats 一致),
//       可选 projectId, 时间范围作用于 sentAt / feedback.createdAt / 评估 / 面试 / Offer。

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { buildRecommendationRetro } from "@/lib/recommendation-retro";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEFAULT_DAYS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 解析 days: 默认 180; 0/all → null (全部); 其他正数 → 天数; 非法 → 默认 180 */
function parseDays(raw: string | null): number | null {
  if (raw === null) return DEFAULT_DAYS;
  const s = raw.trim().toLowerCase();
  if (!s) return DEFAULT_DAYS;
  if (s === "all" || s === "0") return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_DAYS;
  return Math.min(Math.floor(n), 3650);
}

export async function GET(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const authErr = authErrorResponse(e);
    if (authErr) return NextResponse.json(authErr.body, { status: authErr.status });
    throw e;
  }
  void user;

  const { searchParams } = new URL(req.url);
  const projectId = searchParams.get("projectId") || undefined;
  const days = parseDays(searchParams.get("days"));
  const since = days === null ? null : new Date(Date.now() - days * DAY_MS);
  const workspaceId = await resolveDefaultWorkspaceId();

  const recWhere: any = { workspaceId };
  if (projectId) recWhere.projectId = projectId;
  if (since) recWhere.sentAt = { gte: since };

  const recs = await prisma.recommendation.findMany({
    where: recWhere,
    orderBy: { sentAt: "desc" },
    include: {
      candidate: { select: { id: true, name: true } },
      project: { select: { id: true, title: true } },
      feedbacks: true,
    },
  });

  if (recs.length === 0) {
    return NextResponse.json({
      ok: true,
      retro: buildRecommendationRetro({ recommendations: [], jobBriefByProject: {} }),
    });
  }

  const candidateIds = Array.from(new Set(recs.map((r) => r.candidateId)));
  const projectIds = Array.from(new Set(recs.map((r) => r.projectId)));

  // 反馈: 同一轮查询里已带出, 这里只按时间范围收口
  const feedbacks = recs
    .flatMap((r) => r.feedbacks)
    .filter((fb) => !since || new Date(fb.createdAt).getTime() >= since.getTime());

  // 项目候选人阶段 (面试/Offer/入职漏斗口径 + 面试归属)
  const projectCandidates = await prisma.projectCandidate.findMany({
    where: { projectId: { in: projectIds }, candidateId: { in: candidateIds } },
    select: { id: true, candidateId: true, projectId: true, stage: true },
  });
  const pcIds = projectCandidates.map((pc) => pc.id);

  const interviews = pcIds.length
    ? await prisma.interview.findMany({
        where: {
          projectCandidateId: { in: pcIds },
          ...(since ? { scheduledAt: { gte: since } } : {}),
        },
        select: { id: true, projectCandidateId: true, status: true, scheduledAt: true },
      })
    : [];

  const offers = await prisma.offer.findMany({
    where: {
      workspaceId,
      projectId: projectId ? projectId : { in: projectIds },
      candidateId: { in: candidateIds },
      ...(since ? { createdAt: { gte: since } } : {}),
    },
    select: { id: true, candidateId: true, projectId: true, status: true, createdAt: true },
  });

  const evalWhere: any = { candidateId: { in: candidateIds } };
  if (projectId) evalWhere.projectId = projectId;
  else evalWhere.OR = [{ projectId: { in: projectIds } }, { projectId: null }];
  if (since) evalWhere.createdAt = { gte: since };

  const evaluations = await prisma.interviewEvaluation.findMany({
    where: evalWhere,
    select: {
      id: true,
      candidateId: true,
      projectId: true,
      projectCandidateId: true,
      interviewId: true,
      round: true,
      result: true,
      overallScore: true,
      recommendation: true,
      createdAt: true,
    },
  });

  const scoreWhere: any = { candidateId: { in: candidateIds } };
  if (projectId) scoreWhere.projectId = projectId;
  else scoreWhere.OR = [{ projectId: { in: projectIds } }, { projectId: null }];
  if (since) scoreWhere.interviewedAt = { gte: since };

  const interviewScores = await prisma.interviewScore.findMany({
    where: scoreWhere,
    select: {
      id: true,
      candidateId: true,
      projectId: true,
      collaboration: true,
      resilience: true,
      innovation: true,
      cultureFit: true,
      interviewedAt: true,
    },
  });

  const projects = await prisma.project.findMany({
    where: { id: { in: projectIds } },
    select: { id: true, jobBrief: true },
  });
  const jobBriefByProject: Record<string, string | null> = {};
  for (const p of projects) jobBriefByProject[p.id] = p.jobBrief ?? null;

  const retro = buildRecommendationRetro({
    recommendations: recs.map((r) => ({
      id: r.id,
      projectId: r.projectId,
      candidateId: r.candidateId,
      sentAt: r.sentAt,
      status: r.status,
      candidate: r.candidate,
      project: r.project,
    })),
    feedbacks: feedbacks.map((fb) => ({
      id: fb.id,
      recommendationId: fb.recommendationId,
      result: fb.result,
      rejectReason: fb.rejectReason,
      rejectNote: fb.rejectNote,
      createdAt: fb.createdAt,
    })),
    evaluations,
    interviewScores,
    interviews,
    offers,
    projectCandidates,
    jobBriefByProject,
  });

  return NextResponse.json({ ok: true, retro });
}
