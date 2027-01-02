// AI Hunter · 候选人基础信息 + 简历原文 API
//
// GET /api/candidates/[id]
//   → { ok, id, name, currentCompany, currentPosition, rawResumeText }
//
// 为什么有它: /fcg-recommend/new 选候选人后会 fetch(`/api/candidates/${id}`) 预填简历文本,
//   但这个路由一直不存在 (实测生产 404) ⇒ 「选候选人自动填简历」从来填不进去,
//   从候选人详情点「推荐报告」进来也只能手粘简历。本路由补上。
//
// 鉴权: 登录用户; 2026-12-31 与 MCP 对齐 —— 候选人按 workspace 隔离, 全员可读
//   (不再按 ownerId + 上下级范围过滤), 跨 workspace 一律 404 (不泄漏存在性)。

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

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

  // 2026-12-31: 候选人详情对全员可见 (只按 workspace 隔离, 与 MCP 口径一致)
  const itemWs = await resolveDefaultWorkspaceId();
  const where = { id: params.id, workspaceId: itemWs };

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
