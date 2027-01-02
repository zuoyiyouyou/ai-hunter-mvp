// AI Hunter · 候选人列表 API (v0.7.10.1 新增)
// GET /api/advisor/candidates
// 鉴权: 登录用户即可
// 范围 (2026-12-31 与 MCP 对齐): 候选人按 workspace 隔离, 不再按 owner 上下级过滤
//   —— 维护者口径「别人的候选人看到没关系」。
//
// 注: 之前的候选人列表是 data.ts 静态, 这次新增 prisma 列表 API (E2E 验证用)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { getSession } = await import("@/lib/admin-auth");
  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });

  const workspaceId = await resolveDefaultWorkspaceId();
  const candidates = await (prisma as any).candidate.findMany({
    where: { workspaceId },
    orderBy: { createdAt: "desc" },
    take: 200,
  });

  return NextResponse.json({
    ok: true,
    candidates,
    scope: "workspace",
    me: { id: me.id, role: me.role },
  });
}
