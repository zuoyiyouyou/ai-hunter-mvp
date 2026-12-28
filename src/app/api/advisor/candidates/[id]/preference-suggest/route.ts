// AI Hunter · 候选人偏好提取建议 API (2026-12-10)
//
// POST /api/advisor/candidates/[id]/preference-suggest
//   → 读候选人 + 最近的沟通记录 → LLM 提取偏好建议 → 返回建议 (不写库)
//
// 与 clients 的 org-profile-suggest 同一口径:
//   "AI 是建议不是自动" —— 本端点**只读不写**,
//   顾问确认后走 POST /api/advisor/candidates/[id]/preferences 落库。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, authErrorResponse } from "@/lib/admin-auth";
import { suggestCandidatePreferences } from "@/lib/candidate-preference-suggest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const candidateId = params.id;
  const cand = await (prisma as any).candidate.findUnique({
    where: { id: candidateId },
    select: {
      id: true,
      name: true,
      currentPosition: true,
      currentCompany: true,
      totalWorkYears: true,
      currentLevel: true,
    },
  });
  if (!cand) {
    return NextResponse.json({ error: "not_found", message: "候选人不存在" }, { status: 404 });
  }

  // 可选: 顾问补充上下文
  let extra: any = {};
  try {
    extra = await req.json();
  } catch {
    extra = {};
  }

  // 最近的沟通记录 (原料)
  const comms = await (prisma as any).communication.findMany({
    where: { candidateId },
    orderBy: { occurredAt: "desc" },
    take: 20,
    select: {
      id: true,
      type: true,
      occurredAt: true,
      content: true,
      transcript: true,
      aiSummary: true,
    },
  });

  // 简历要点摘要 (弱信号, 置信度天然低一档)
  let resumeSummary: string | null = null;
  try {
    const c = await (prisma as any).candidate.findUnique({
      where: { id: candidateId },
      select: {
        currentPosition: true,
        currentCompany: true,
        currentLevel: true,
        totalWorkYears: true,
        skills: true,
        techStack: true,
        languages: true,
        certifications: true,
        managementExp: true,
      },
    });
    if (c) {
      const parts = [
        c.currentPosition ? `当前职位: ${c.currentPosition}` : "",
        c.currentCompany ? `当前公司: ${c.currentCompany}` : "",
        c.currentLevel ? `职级: ${c.currentLevel}` : "",
        typeof c.totalWorkYears === "number" ? `工作年限: ${c.totalWorkYears}` : "",
        c.skills ? `技能: ${String(c.skills).slice(0, 300)}` : "",
        c.managementExp ? `管理经验: ${String(c.managementExp).slice(0, 200)}` : "",
      ].filter(Boolean);
      resumeSummary = parts.join("; ");
    }
  } catch {
    /* 简历摘要取不到不影响提取 */
  }

  const result = await suggestCandidatePreferences({
    candidateName: cand.name,
    currentPosition: cand.currentPosition,
    currentCompany: cand.currentCompany,
    totalWorkYears: cand.totalWorkYears,
    resumeSummary,
    communications: comms.map((c: any) => ({
      id: c.id,
      type: c.type,
      occurredAt: c.occurredAt ? new Date(c.occurredAt).toISOString() : null,
      content: c.content,
      transcript: c.transcript,
      aiSummary: c.aiSummary,
    })),
    extraContext: extra.extraContext ?? null,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: "suggest_failed", message: result.error ?? "偏好提取失败" },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    candidateId,
    suggestions: result.suggestions,
    rejected: result.rejected,
    /** 本次用了多少条沟通记录 —— 让顾问知道依据够不够 */
    usedCommunications: comms.length,
  });
}
