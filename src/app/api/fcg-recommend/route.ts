// AI Hunter · P1-2 AI 推荐报告 API (M3 阶段三)
//
// POST /api/fcg-recommend (生成报告)
//   body: { candidateId, projectId?, clientName, jobTitle, rawResumeText, projectContext? }
//   → 调 LLM 生成 7 段结构, 落 FcgRecommendReport 表
//
// GET /api/fcg-recommend?candidateId=xxx&limit=20
//   → 拉历史报告列表 (按候选人和时间倒序)
//
// GET /api/fcg-recommend/[id] (在 [id]/route.ts)
//   → 报告详情 (含 sections 反序列化)
//
// GET /api/fcg-recommend/[id]/export?format=md|docx
//   → 导出 markdown 或 docx
//
// 鉴权: advisor+ (跟 v1.0 一致)
// 实战铁律:
//   - LLM 慢 (60-120s), maxDuration = 180s
//   - 失败不抛, 返 ok: false + error

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { generateFcgReport, parseSections } from "@/lib/fcg-recommend";
import { apiError, apiErrorByCode, handleApiError } from "@/lib/api-errors";
import { withAuth } from "@/lib/with-auth";
import { getOrGenTraceId } from "@/lib/trace-id";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { normalizeReviewStatus } from "@/lib/review-shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 180s timeout - M3 7 段结构化输出慢, 兜底
export const maxDuration = 180;

// ============== POST 生成报告 ==============

// D-12 阶段 2 试水: withAuth 替代 try-catch + requireUser + authErrorResponse (8 行 → 1 行)
export const POST = withAuth(async (req: NextRequest, user) => {
  const t0 = Date.now();
  // D-12 阶段 4: trace id
  const traceId = getOrGenTraceId(req);

  let body: any;
  try {
    body = await req.json();
  } catch {
    return apiErrorByCode("invalid_json", "请求体 JSON 解析失败", undefined, traceId);
  }

  const candidateId = body?.candidateId;
  const clientName = body?.clientName?.toString().trim();
  const jobTitle = body?.jobTitle?.toString().trim();
  const rawResumeText = body?.rawResumeText;
  const projectId = body?.projectId || undefined;
  const projectContext = body?.projectContext || undefined;

  // 基础入参校验 (lib 内会再校验)
  if (!candidateId || typeof candidateId !== "string") {
    return apiErrorByCode("missing_candidateId", "candidateId 必填且必须是字符串", undefined, traceId);
  }
  if (!rawResumeText || typeof rawResumeText !== "string" || rawResumeText.trim().length === 0) {
    return apiErrorByCode("missing_rawResumeText", "rawResumeText 必填且不能为空", undefined, traceId);
  }
  if (rawResumeText.length > 10_000) {
    return apiError("validation_error", "resume_too_long", `简历长度 ${rawResumeText.length} 超过上限 10000`, 400, { maxLength: 10_000 }, traceId);
  }
  if (!clientName || !jobTitle) {
    return apiErrorByCode("missing_clientName_or_jobTitle", "clientName + jobTitle 必填 (至少一个)", undefined, traceId);
  }

  // 2026-12-15: 仅当指定 projectId 时校验项目职位审核状态 (projectId 为空 = 通用推荐模式, 不拦)
  //   project 不存在仍按原逻辑交给 lib 返回 project_not_found
  if (projectId) {
    const gateProject = await prisma.project
      .findUnique({
        where: { id: projectId },
        select: { id: true, title: true, reviewStatus: true },
      })
      .catch(() => null);
    if (gateProject && normalizeReviewStatus(gateProject.reviewStatus) !== "approved") {
      return apiError(
        "validation_error",
        "project_not_approved" as any,
        `项目「${gateProject.title}」尚未通过审核，审核通过后才能继续操作`,
        409,
        { projectId, title: gateProject.title },
        traceId
      );
    }
  }

  // 拿 user workspaceId
  const u = await prisma.user.findUnique({
    where: { id: user.id },
    select: { workspaceId: true },
  }).catch(() => null);
  const workspaceId = u?.workspaceId || (await resolveDefaultWorkspaceId());

  try {
    const result = await generateFcgReport({
      candidateId,
      projectId,
      clientName,
      jobTitle,
      rawResumeText,
      projectContext,
      workspaceId,
      createdById: user.id,
      // 2026-12-10: 想换一版时传 noCache=true 绕过 LLM 结果缓存
      noCache: body?.noCache === true,
    });

    if (!result.ok) {
      // 旧: result.error 是 string (missing_candidateId/candidate_not_found/llm_failed/...)
      // 新: 包装成 { category, sub_code, message } (D-12 阶段 1 试水, 兼容旧 sub_code)
      const subCode = (result.error as any) || "internal_error";
      // 2026-12-09: 额度窗口用尽 (llm_quota_exhausted) 单独映射成 429 + quota_error
      //   ⇒ 前端能识别"等一会就好", 不再当成 502 服务故障弹错误页。
      const isQuota = subCode === "llm_quota_exhausted";
      const status = isQuota ? 429
        : subCode === "candidate_not_found" || subCode === "project_not_found"
        ? 404
        : subCode === "llm_failed" || subCode === "json_parse_failed" || subCode === "schema_invalid"
        ? 502
        : 500;
      return apiError(
        isQuota ? "validation_error" :
        subCode === "candidate_not_found" || subCode === "project_not_found" ? "not_found_error" :
        subCode === "llm_failed" || subCode === "json_parse_failed" || subCode === "schema_invalid" ? "internal_error" :
        "validation_error",
        subCode,
        result.message || "fcg 报告生成失败",
        status,
        { durationMs: result.durationMs, totalDurationMs: Date.now() - t0 },
        traceId
      );
    }

    return NextResponse.json({
      ok: true,
      reportId: result.reportId,
      title: `${clientName} · ${(await prisma.candidate.findUnique({ where: { id: candidateId }, select: { name: true } }).catch(() => null))?.name || "?"} 推荐报告`,
      overallScore: result.overallScore,
      matchScore: result.matchScore,
      recommendation: result.recommendation,
      confidence: result.confidence,
      strengths: result.strengths,
      concerns: result.concerns,
      // v0.8.50 v1.1 3 维度
      profileMatch: result.profileMatch ?? null,
      interviewStage: result.interviewStage ?? null,
      offerProbability: result.offerProbability ?? null,
      offerProbabilityModel: result.offerProbabilityModel ?? null,
      offerProbabilityReason: result.offerProbabilityReason ?? null,
      sections: result.sections,
      model: result.model,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      durationMs: result.durationMs,
      totalDurationMs: Date.now() - t0,
      by: user.id,
    });
  } catch (e: any) {
    console.error("[api/fcg-recommend POST] error:", e);
    return handleApiError(e, "api/fcg-recommend POST", "unhandled_error", getOrGenTraceId(req));
  }
});

// ============== GET 列表 ==============

// D-12 阶段 2 试水: withAuth 替代 try-catch + requireUser + authErrorResponse
export const GET = withAuth(async (req: NextRequest, _user) => {
  void _user;
  // D-12 阶段 4: trace id
  const traceId = getOrGenTraceId(req);

  const url = new URL(req.url);
  const candidateId = url.searchParams.get("candidateId") || undefined;
  const projectId = url.searchParams.get("projectId") || undefined;
  const recommendation = url.searchParams.get("recommendation") || undefined;
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 100);
  const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);

  try {
    const where: any = {};
    if (candidateId) where.candidateId = candidateId;
    if (projectId) where.projectId = projectId;
    if (recommendation) where.recommendation = recommendation;

    const [items, total] = await Promise.all([
      prisma.fcgRecommendReport.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: limit,
        skip: offset,
        select: {
          id: true,
          candidateId: true,
          projectId: true,
          clientName: true,
          jobTitle: true,
          title: true,
          overallScore: true,
          matchScore: true,
          recommendation: true,
          confidence: true,
          // v0.8.50 v1.1 3 维度 (列表里展示)
          profileMatch: true,
          interviewStage: true,
          offerProbability: true,
          offerProbabilityModel: true,
          offerProbabilityReason: true,
          model: true,
          promptTokens: true,
          completionTokens: true,
          durationMs: true,
          createdById: true,
          createdAt: true,
          candidate: { select: { id: true, name: true, currentCompany: true, currentPosition: true } },
          project: { select: { id: true, title: true } },
        },
      }),
      prisma.fcgRecommendReport.count({ where }),
    ]);

    return NextResponse.json({
      ok: true,
      total,
      limit,
      offset,
      items,
    });
  } catch (e: any) {
    console.error("[api/fcg-recommend GET] error:", e);
    return handleApiError(e, "api/fcg-recommend GET", "fetch_failed", traceId);
  }
});
