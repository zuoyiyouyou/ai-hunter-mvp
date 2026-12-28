// AI Hunter · 候选人画像匹配卡 toggle API (v0.7.31 新增)
// PUT /api/admin/candidates/[id]/auto-regenerate-toggle
// Body: { enabled: boolean }
// 作用: 改 Candidate.autoRegenerateOnJoin 字段 (默认 false, 维护者 13:30 决策)
//
// 含义:
//   true: 下次"加入项目"时, AI 结合具体项目 JD + 候选人简历重新生成画像
//   false: 加入项目时用候选人现有画像评分 (跟现状一致)
//
// 权限: requireUser (任何登录用户能 toggle, 包括 admin 都能改, 只是个开关)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string }>; }

export async function PUT(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const enabled = Boolean(body.enabled);
  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: { id: true, name: true },
  });
  if (!candidate) {
    return NextResponse.json({ ok: false, error: "candidate_not_found" }, { status: 404 });
  }

  await prisma.candidate.update({
    where: { id: candidate.id },
    data: { autoRegenerateOnJoin: enabled },
  });

  return NextResponse.json({
    ok: true,
    candidateId: candidate.id,
    autoRegenerateOnJoin: enabled,
  });
}

export async function GET(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: { id: true, name: true, autoRegenerateOnJoin: true },
  });
  if (!candidate) {
    return NextResponse.json({ ok: false, error: "candidate_not_found" }, { status: 404 });
  }

  return NextResponse.json({
    ok: true,
    candidateId: candidate.id,
    autoRegenerateOnJoin: candidate.autoRegenerateOnJoin,
  });
}
