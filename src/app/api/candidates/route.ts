// AI Hunter · 候选人列表 API (轻量)
//
// GET /api/candidates?limit=50
//   → { ok, candidates: [{ id, name, currentCompany, currentPosition }], count }
//
// 为什么有它: /fcg-recommend/new 拉候选人下拉时 fetch("/api/candidates?limit=50"),
//   但这个路由一直不存在 (实测生产 404) ⇒ 推荐报告页的候选人下拉永远是空的。
//
// 鉴权: 登录用户; admin/finance 看全部, 其余按 #6 隐私 scope (getScopedUserIds → ownerId 范围),
//   与 /advisor/candidates 列表页一致。

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse, getScopedUserIds } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const url = new URL(req.url);
  const limitRaw = parseInt(url.searchParams.get("limit") || "50", 10);
  const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? limitRaw : 50, 1), 200);

  const scopedIds = await getScopedUserIds(me.id);
  const where = scopedIds ? { ownerId: { in: scopedIds } } : {};

  const candidates = await prisma.candidate.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, name: true, currentCompany: true, currentPosition: true },
  });

  return NextResponse.json({ ok: true, candidates, count: candidates.length });
}
