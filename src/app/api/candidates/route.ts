// AI Hunter · 候选人列表 API (轻量)
//
// GET /api/candidates?limit=50
//   → { ok, candidates: [{ id, name, currentCompany, currentPosition }], count }
//
// 为什么有它: /fcg-recommend/new 拉候选人下拉时 fetch("/api/candidates?limit=50"),
//   但这个路由一直不存在 (实测生产 404) ⇒ 推荐报告页的候选人下拉永远是空的。
//
// 鉴权: 登录用户; 2026-12-31 与 MCP 对齐 —— 候选人按 workspace 隔离, 全员可读
//   (不再按 ownerId + 上下级范围过滤), 与 /advisor/candidates 列表页一致。

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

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

  // 2026-12-31: 候选人对全员可见 (只按 workspace 隔离, 与 MCP 口径一致)
  const listWs = await resolveDefaultWorkspaceId();
  const where = { workspaceId: listWs };

  const candidates = await prisma.candidate.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: limit,
    select: { id: true, name: true, currentCompany: true, currentPosition: true },
  });

  return NextResponse.json({ ok: true, candidates, count: candidates.length });
}
