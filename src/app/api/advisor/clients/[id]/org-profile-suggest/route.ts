// AI Hunter · 客户组织画像建议 API (2026-12-10)
//
// POST /api/advisor/clients/[id]/org-profile-suggest
//   → 读客户 + 在招岗位 JD → LLM 给组织画像建议 → 返回建议 (不写库)
//
// 设计照搬 stage-advisor 的既定口径:
//   "AI 是建议不是自动, HR 一键接受" —— 本端点**只读不写**,
//   顾问确认后走 PATCH /api/advisor/clients/[id] 落库。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, authErrorResponse } from "@/lib/admin-auth";
import { suggestOrgProfile } from "@/lib/org-profile-suggest";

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

  const clientId = params.id;
  const client = await (prisma as any).client.findUnique({ where: { id: clientId } });
  if (!client) {
    return NextResponse.json({ error: "not_found", message: "客户不存在" }, { status: 404 });
  }

  // 可选: 调用方补充上下文 (JD 片段 / 沟通摘要)
  let extra: any = {};
  try {
    extra = await req.json();
  } catch {
    extra = {};
  }

  // 服务端自取: 该客户下在招项目的 JD 与岗位标题 (有则建议更准)
  let jdText: string | null = null;
  let jobTitles: string[] = [];
  try {
    const projects = await (prisma as any).project.findMany({
      where: { clientId },
      select: { title: true, jdText: true },
      take: 5,
      orderBy: { updatedAt: "desc" },
    });
    jobTitles = projects.map((p: any) => p.title).filter(Boolean);
    const withJd = projects.find((p: any) => p.jdText && String(p.jdText).trim());
    if (withJd) jdText = String(withJd.jdText);
  } catch {
    /* 项目查不到不影响建议 (只是会准一点少一点) */
  }

  const result = await suggestOrgProfile({
    clientName: client.name,
    industry: client.industry,
    size: client.size,
    funding: client.funding,
    website: client.website,
    jdText: jdText ?? extra.jdText ?? null,
    jobTitles,
    communicationSummary: extra.communicationSummary ?? null,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: "suggest_failed", message: result.error ?? "组织画像建议生成失败" },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    clientId,
    suggestions: result.suggestions,
    rejected: result.rejected,
    // 已填字段 (UI 提示"这些字段已有值, 是否覆盖")
    existing: {
      orgStage: client.orgStage ?? null,
      decisionStyle: client.decisionStyle ?? null,
      reportingLine: client.reportingLine ?? null,
      incentiveStructure: client.incentiveStructure ?? null,
      cultureKeywords: client.cultureKeywords ?? null,
    },
  });
}
