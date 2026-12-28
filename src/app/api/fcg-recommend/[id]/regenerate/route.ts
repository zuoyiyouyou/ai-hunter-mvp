// AI Hunter · P1-2 AI 推荐报告 v1.1 增量 API (M3 阶段三, 2026-08-17)
//
// POST /api/fcg-recommend/[id]/regenerate
//   对已生成的旧报告 (v1.0, 没填 profileMatch/interviewStage/offerProbability)
//   重新算 3 维度 + 写回库, 不重跑 7 段 LLM (省 token + 时间)
//
//   body: {} (空 body, 全部从 report 元信息推)
//   → 拉 candidateId / projectId
//   → 调 fetchAssessmentProfileMatch + fetchInterviewStage + predictOfferProbability
//   → prisma.update 写 5 字段
//
// 鉴权: advisor+ (跟 v1.0 一致)
// 实战铁律:
//   - LLM 仅 1 次调用 (predictOfferProbability), maxDuration = 30s
//   - 失败不抛, 返 ok: false + error
//   - 兜底: 无 projectId 时 profileMatch/interviewStage/offerProbability 都返 null, 不调 LLM

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { fetchAssessmentProfileMatch, fetchInterviewStage, predictOfferProbability } from "@/lib/fcg-recommend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 30s - 1 次 LLM 调用 (predictOfferProbability), 兜底 60s
export const maxDuration = 30;

export async function POST(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const t0 = Date.now();
  let user;
  try {
    user = requireUser(_req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const reportId = params.id;

  // 1. 拉旧报告
  let report;
  try {
    report = await prisma.fcgRecommendReport.findUnique({
      where: { id: reportId },
      select: {
        id: true,
        candidateId: true,
        projectId: true,
        profileMatch: true,
        interviewStage: true,
        offerProbability: true,
      },
    });
  } catch (e: any) {
    return NextResponse.json({
      ok: false,
      error: "db_error",
      message: e?.message || "查询报告失败",
    }, { status: 500 });
  }

  if (!report) {
    return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
  }

  // 2. 校验: 必须有 projectId 才能算 offerProbability; 没有的话只算 profileMatch + interviewStage
  let profileMatch: number | null = null;
  let interviewStage: string | null = null;
  let offerProbability: number | null = null;
  let offerProbabilityModel: string | null = null;
  let offerProbabilityReason: string | null = null;
  let llmCalled = false;

  try {
    [profileMatch, interviewStage] = await Promise.all([
      fetchAssessmentProfileMatch(report.candidateId, report.projectId),
      fetchInterviewStage(report.candidateId, report.projectId),
    ]);
  } catch (e: any) {
    console.error("[fcg-recommend regenerate] fetch profileMatch/interviewStage 失败:", e?.message || e);
  }

  if (report.projectId) {
    try {
      const [candMeta, projMeta, latestAsm] = await Promise.all([
        prisma.candidate.findUnique({
          where: { id: report.candidateId },
          select: { name: true, currentCompany: true, currentPosition: true, currentLevel: true, totalWorkYears: true, skills: true, expectedSalary: true },
        }).catch(() => null),
        prisma.project.findUnique({
          where: { id: report.projectId },
          select: { title: true, industry: true, jobFunction: true, salaryMin: true, salaryMax: true, priority: true },
        }).catch(() => null),
        (prisma as any).assessment.findFirst({
          where: { candidateId: report.candidateId, projectId: report.projectId },
          orderBy: { createdAt: "desc" },
          select: { skillMatchScore: true, experienceMatchScore: true, techDepthScore: true, educationScore: true, potentialScore: true },
        }).catch(() => null),
      ]);
      if (candMeta) {
        const opRes = await predictOfferProbability({
          candidate: {
            name: candMeta.name,
            currentCompany: candMeta.currentCompany,
            currentPosition: candMeta.currentPosition,
            currentLevel: candMeta.currentLevel,
            totalWorkYears: candMeta.totalWorkYears,
            skills: candMeta.skills || undefined,
            expectedSalary: candMeta.expectedSalary,
          },
          project: projMeta ? {
            title: projMeta.title,
            industry: projMeta.industry,
            jobFunction: projMeta.jobFunction,
            salaryMin: projMeta.salaryMin,
            salaryMax: projMeta.salaryMax,
            priority: projMeta.priority || "P1",
          } : null,
          stage: interviewStage,
          assessment: latestAsm || null,
        });
        if (opRes.ok) {
          offerProbability = opRes.probability ?? null;
          offerProbabilityModel = opRes.model || null;
          offerProbabilityReason = opRes.reason || null;
          llmCalled = true;
        }
      }
    } catch (e: any) {
      console.error("[fcg-recommend regenerate] predictOfferProbability 失败:", e?.message || e);
    }
  }

  // 3. 写回库
  try {
    await prisma.fcgRecommendReport.update({
      where: { id: reportId },
      data: {
        profileMatch: profileMatch ?? null,
        interviewStage: interviewStage ?? null,
        offerProbability: offerProbability ?? null,
        offerProbabilityModel: offerProbabilityModel ?? null,
        offerProbabilityReason: offerProbabilityReason ?? null,
      },
    });
  } catch (e: any) {
    return NextResponse.json({
      ok: false,
      error: "persist_failed",
      message: e?.message || "落库失败",
    }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    reportId,
    profileMatch,
    interviewStage,
    offerProbability,
    offerProbabilityModel,
    offerProbabilityReason,
    llmCalled,
    durationMs: Date.now() - t0,
    by: user.id,
  });
}
