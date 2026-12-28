// AI Hunter · P1-7 智能面试安排历史 (M3 阶段三, 2026-08-04)
//
// GET /api/interview/ai-suggest/history?candidateId=xxx&limit=10
//   → 拉 AI 推荐历史 (Communication type="ai_suggest", 按时间倒序)
//
// 鉴权: advisor+ (跟 ai-suggest 一致)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const url = new URL(req.url);
  const candidateId = url.searchParams.get("candidateId");
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "10", 10) || 10, 50);

  if (!candidateId) {
    return NextResponse.json({ ok: false, error: "missing_candidateId" }, { status: 400 });
  }

  try {
    const items = await prisma.communication.findMany({
      where: {
        candidateId,
        type: "ai_suggest",
      },
      orderBy: { occurredAt: "desc" },
      take: limit,
      select: {
        id: true,
        subject: true,
        content: true,
        occurredAt: true,
      },
    });

    // 解析 content JSON
    const parsed = items.map((item) => {
      let payload: any = null;
      try {
        payload = JSON.parse(item.content || "{}");
      } catch {
        payload = null;
      }
      return {
        id: item.id,
        subject: item.subject,
        occurredAt: item.occurredAt,
        suggestedInterviewers: payload?.suggestedInterviewers || [],
        suggestedSlots: payload?.suggestedSlots || [],
        inviteText: payload?.inviteText || null,
        agenda: payload?.agenda || null,
        model: payload?.model,
        durationMs: payload?.durationMs,
      };
    });

    return NextResponse.json({
      ok: true,
      total: parsed.length,
      items: parsed,
    });
  } catch (e: any) {
    console.error("[api/interview/ai-suggest/history GET] error:", e);
    return NextResponse.json({
      ok: false,
      error: "fetch_failed",
      message: e?.message || "查询失败",
    }, { status: 500 });
  }
}
