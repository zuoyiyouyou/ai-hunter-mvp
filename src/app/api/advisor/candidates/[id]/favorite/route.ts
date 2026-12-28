// AI Hunter · 候选人收藏 toggle (v0.7.28 新增, OA 字段对齐 路线 A Day 2)
// PATCH /api/advisor/candidates/[id]/favorite
// Body: { favorite: boolean }
//
// 鉴权: 任何已登录用户 (requireUser, 5 角色都允许)
// 业务规则: 候选人必须存在, 状态可以 toggle (favorite 0/1)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // v0.7.9: URL 中文 ID 编码, server 拿的是 encoded (维护者 16:11 反馈)
  const candidateId = decodeURIComponent(params.id);

  let body: { favorite?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  if (typeof body.favorite !== "boolean") {
    return NextResponse.json(
      { ok: false, error: "missing_favorite_boolean" },
      { status: 400 }
    );
  }

  // 验候选人存在
  const exists = await (prisma as any).candidate.findUnique({
    where: { id: candidateId },
    select: { id: true },
  });
  if (!exists) {
    return NextResponse.json({ ok: false, error: "candidate_not_found" }, { status: 404 });
  }

  // 改 favorite
  const updated = await (prisma as any).candidate.update({
    where: { id: candidateId },
    data: { favorite: body.favorite ? 1 : 0 },
    select: { id: true, favorite: true },
  });

  return NextResponse.json({
    ok: true,
    candidate: { id: updated.id, favorite: Boolean(updated.favorite) },
  });
}
