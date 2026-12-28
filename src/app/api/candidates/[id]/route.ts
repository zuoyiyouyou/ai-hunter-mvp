// AI Hunter · 候选人基础信息 + 简历原文 API
//
// GET /api/candidates/[id]
//   → { ok, id, name, currentCompany, currentPosition, rawResumeText }
//
// 为什么有它: /fcg-recommend/new 选候选人后会 fetch(`/api/candidates/${id}`) 预填简历文本,
//   但这个路由一直不存在 (实测生产 404) ⇒ 「选候选人自动填简历」从来填不进去,
//   从候选人详情点「推荐报告」进来也只能手粘简历。本路由补上。
//
// 鉴权: 登录用户; admin/finance 看全部, 其余按 #6 隐私 scope (getScopedUserIds → ownerId 范围),
//   范围外一律 404 (与候选人详情页 where 口径一致, 不泄漏存在性)。

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse, getScopedUserIds } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, props: RouteParams) {
  const params = await props.params;

  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const scopedIds = await getScopedUserIds(me.id);
  const where: { id: string; ownerId?: { in: string[] } } = { id: params.id };
  if (scopedIds) where.ownerId = { in: scopedIds };

  const candidate = await prisma.candidate.findFirst({
    where,
    select: {
      id: true,
      name: true,
      currentCompany: true,
      currentPosition: true,
      rawResumeText: true,
    },
  });

  if (!candidate) {
    return NextResponse.json(
      { ok: false, error: "candidate_not_found", message: "候选人不存在或无权限查看" },
      { status: 404 }
    );
  }

  return NextResponse.json({
    ok: true,
    id: candidate.id,
    name: candidate.name,
    currentCompany: candidate.currentCompany,
    currentPosition: candidate.currentPosition,
    rawResumeText: candidate.rawResumeText,
  });
}
