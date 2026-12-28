// AI Hunter · P1-2 AI 推荐报告 详情 API
//
// GET /api/fcg-recommend/[id]
//   → 报告详情 (含 sections 反序列化 + candidate/project 元信息)
// PATCH /api/fcg-recommend/[id]
//   → 在线编辑报告 (整体替换 sections + 同步顶层评估字段)

import { parseJsonLoose } from "@/lib/json-safe";
import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { parseSections, VALID_RECOMMENDATIONS } from "@/lib/fcg-recommend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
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

  try {
    const report = await prisma.fcgRecommendReport.findUnique({
      where: { id: reportId },
      include: {
        candidate: {
          select: {
            id: true, name: true, currentCompany: true, currentPosition: true,
            currentLevel: true, location: true, totalWorkYears: true,
          },
        },
        project: {
          select: { id: true, title: true, clientId: true },
        },
      },
    });

    if (!report) {
      return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
    }

    // 反序列化 sections
    const sections = parseSections(report.sections);

    return NextResponse.json({
      ok: true,
      report: {
        id: report.id,
        candidateId: report.candidateId,
        projectId: report.projectId,
        clientName: report.clientName,
        jobTitle: report.jobTitle,
        title: report.title,
        overallScore: report.overallScore,
        matchScore: report.matchScore,
        recommendation: report.recommendation,
        confidence: report.confidence,
        strengths: report.strengths ? parseJsonLoose(report.strengths) : null,
        concerns: report.concerns ? parseJsonLoose(report.concerns) : null,
        // v0.8.50 v1.1 3 维度
        profileMatch: report.profileMatch ?? null,
        interviewStage: report.interviewStage ?? null,
        offerProbability: report.offerProbability ?? null,
        offerProbabilityModel: report.offerProbabilityModel ?? null,
        offerProbabilityReason: report.offerProbabilityReason ?? null,
        model: report.model,
        promptTokens: report.promptTokens,
        completionTokens: report.completionTokens,
        durationMs: report.durationMs,
        createdById: report.createdById,
        createdAt: report.createdAt,
        sections,
        sectionsRaw: report.sections,
        candidate: report.candidate,
        project: report.project,
      },
    });
  } catch (e: any) {
    console.error("[api/fcg-recommend/[id] GET] error:", e);
    return NextResponse.json({
      ok: false,
      error: "fetch_failed",
      message: e?.message || "查询失败",
    }, { status: 500 });
  }
}

// ============== PATCH: 在线编辑报告 ==============
//
// 权限口径 (与报告详情页 canEdit 一致):
//   报告创建者本人, 或 role 属于 admin / boss / leader
const REPORT_EDITOR_ROLES = ["admin", "boss", "leader"];

function isPlainObject(v: unknown): v is Record<string, any> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** 校验字符串数组: 逐项 trim + 过滤空串; 含非字符串项返回 null (校验失败) */
function normalizeStringArray(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const item of v) {
    if (typeof item !== "string") return null;
    const s = item.trim();
    if (s) out.push(s);
  }
  return out;
}

function normalizeSections(raw: any): { ok: true; sections: any } | { ok: false; message: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, message: "sections 必须是对象" };
  }

  const basicInfo = raw.basicInfo;
  if (!isPlainObject(basicInfo) || typeof basicInfo.name !== "string" || !basicInfo.name.trim()) {
    return { ok: false, message: "basicInfo.name 必须是非空字符串" };
  }
  if (typeof raw.selfEvaluation !== "string") {
    return { ok: false, message: "selfEvaluation 必须是字符串" };
  }
  if (!Array.isArray(raw.education)) {
    return { ok: false, message: "education 必须是数组" };
  }
  if (!Array.isArray(raw.workExperience)) {
    return { ok: false, message: "workExperience 必须是数组" };
  }
  if (!Array.isArray(raw.projects)) {
    return { ok: false, message: "projects 必须是数组" };
  }

  const ai = raw.aiRecommendation;
  if (!isPlainObject(ai)) {
    return { ok: false, message: "aiRecommendation 必须是对象" };
  }
  if (
    typeof ai.recommendation !== "string" ||
    !(VALID_RECOMMENDATIONS as readonly string[]).includes(ai.recommendation)
  ) {
    return {
      ok: false,
      message: `aiRecommendation.recommendation 必须是 ${VALID_RECOMMENDATIONS.join("|")} 之一`,
    };
  }
  if (
    typeof ai.overallScore !== "number" ||
    !Number.isFinite(ai.overallScore) ||
    ai.overallScore < 0 ||
    ai.overallScore > 100
  ) {
    return { ok: false, message: "aiRecommendation.overallScore 必须是 0-100 的数字" };
  }
  if (
    typeof ai.confidence !== "number" ||
    !Number.isFinite(ai.confidence) ||
    ai.confidence < 0 ||
    ai.confidence > 1
  ) {
    return { ok: false, message: "aiRecommendation.confidence 必须是 0-1 的数字" };
  }
  if (ai.matchScore !== undefined && ai.matchScore !== null) {
    if (
      typeof ai.matchScore !== "number" ||
      !Number.isFinite(ai.matchScore) ||
      ai.matchScore < 0 ||
      ai.matchScore > 100
    ) {
      return { ok: false, message: "aiRecommendation.matchScore 必须是 0-100 的数字" };
    }
  }
  const strengths = normalizeStringArray(ai.strengths);
  if (!strengths) {
    return { ok: false, message: "aiRecommendation.strengths 必须是字符串数组" };
  }
  const concerns = normalizeStringArray(ai.concerns);
  if (!concerns) {
    return { ok: false, message: "aiRecommendation.concerns 必须是字符串数组" };
  }
  const keyPoints = normalizeStringArray(ai.keyPoints);
  if (!keyPoints) {
    return { ok: false, message: "aiRecommendation.keyPoints 必须是字符串数组" };
  }

  const normalizedAi: any = {
    strengths,
    concerns,
    overallScore: ai.overallScore,
    recommendation: ai.recommendation,
    confidence: ai.confidence,
    keyPoints,
  };
  if (typeof ai.matchScore === "number") {
    normalizedAi.matchScore = ai.matchScore;
  }

  const sections: any = {
    basicInfo: { ...basicInfo, name: basicInfo.name.trim() },
    selfEvaluation: raw.selfEvaluation,
    education: raw.education,
    salary: isPlainObject(raw.salary) ? raw.salary : {},
    workExperience: raw.workExperience,
    projects: raw.projects,
    aiRecommendation: normalizedAi,
  };

  return { ok: true, sections };
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体不是合法 JSON" },
      { status: 400 },
    );
  }
  if (!isPlainObject(body)) {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体必须是 JSON 对象" },
      { status: 400 },
    );
  }

  const reportId = params.id;

  try {
    const report = await prisma.fcgRecommendReport.findUnique({
      where: { id: reportId },
      select: { id: true, createdById: true, matchScore: true },
    });
    if (!report) {
      return NextResponse.json({ ok: false, error: "not_found" }, { status: 404 });
    }

    const canEdit =
      report.createdById === user.id || REPORT_EDITOR_ROLES.includes(user.role);
    if (!canEdit) {
      return NextResponse.json(
        { ok: false, error: "forbidden", message: "只有报告创建者或管理员可以编辑" },
        { status: 403 },
      );
    }

    const v = normalizeSections(body.sections);
    if (!v.ok) {
      return NextResponse.json(
        { ok: false, error: "invalid_sections", message: v.message },
        { status: 400 },
      );
    }
    const normalized = v.sections;
    const ai = normalized.aiRecommendation;

    // matchScore 不凭空虚构: ai.matchScore 为数字时取整; 否则保留原非空值, 原为 null 则仍为 null
    let matchScore: number | null = null;
    if (typeof ai.matchScore === "number" && Number.isFinite(ai.matchScore)) {
      matchScore = Math.round(ai.matchScore);
    } else if (report.matchScore != null) {
      matchScore = report.matchScore;
    }

    const data: any = {
      sections: JSON.stringify(normalized),
      overallScore: Math.round(ai.overallScore),
      recommendation: ai.recommendation,
      confidence: ai.confidence,
      strengths: JSON.stringify(ai.strengths),
      concerns: JSON.stringify(ai.concerns),
      matchScore,
    };
    for (const key of ["title", "clientName", "jobTitle"] as const) {
      const val = body[key];
      if (typeof val === "string" && val.trim()) {
        data[key] = val.trim();
      }
    }

    const updated = await prisma.fcgRecommendReport.update({
      where: { id: reportId },
      data,
    });

    return NextResponse.json({
      ok: true,
      report: {
        id: updated.id,
        title: updated.title,
        clientName: updated.clientName,
        jobTitle: updated.jobTitle,
        overallScore: updated.overallScore,
        matchScore: updated.matchScore,
        recommendation: updated.recommendation,
        confidence: updated.confidence,
        strengths: ai.strengths,
        concerns: ai.concerns,
        sections: normalized,
        updatedAt: updated.updatedAt,
      },
    });
  } catch (e: any) {
    console.error("[api/fcg-recommend/[id] PATCH] error:", e);
    return NextResponse.json({
      ok: false,
      error: "update_failed",
      message: e?.message || "保存失败",
    }, { status: 500 });
  }
}

