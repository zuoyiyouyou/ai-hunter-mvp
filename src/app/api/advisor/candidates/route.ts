// AI Hunter · 候选人列表 API (v0.7.10.1 新增)
// GET /api/advisor/candidates
// 鉴权 (#8 Pipeline 范围 - v0.7.10 P1 业务规则):
//   - admin/finance: 看全部候选人
//   - advisor/leader/boss: 只看自己 + 下级链加入项目的候选人 (ProjectCandidate 关联过滤)
//   - 其他: 无权限
//
// 注: 之前的候选人列表是 data.ts 静态, 这次新增 prisma 列表 API (E2E 验证用)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, getScopedUserIds } from "@/lib/admin-auth";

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

  // 走 ProjectCandidate 关联查候选人 (因为候选人表里没 "加入人" 字段, 通过 ProjectCandidate.project.ownerId 关联)
  const scopedIds = await getScopedUserIds(me.id);

  if (scopedIds === null) {
    // admin/finance: 全部
    const all = await (prisma as any).candidate.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
    return NextResponse.json({
      ok: true,
      candidates: all,
      scope: "all",
      me: { id: me.id, role: me.role },
    });
  }

  // 走 prisma 不能直接 join user-joined, 走 ProjectCandidate 中间表
  // 步骤: 1) 找 ownerId/mainConsultantId 在 scopedIds 的项目
  //      2) 找这些项目的 ProjectCandidate.candidateId (去重)
  //      3) 拿候选人详情
  const inScopeProjects = await (prisma as any).project.findMany({
    where: {
      OR: [
        { ownerId: { in: scopedIds } },
        { mainConsultantId: { in: scopedIds } },
        // 2026-12-24: 项目成员也算在范围内
        { members: { some: { userId: { in: scopedIds } } } },
      ],
    },
    select: { id: true },
  });
  const projectIds = inScopeProjects.map((p: any) => p.id);

  if (projectIds.length === 0) {
    return NextResponse.json({
      ok: true,
      candidates: [],
      scope: "scoped",
      me: { id: me.id, role: me.role },
      myScopeIds: scopedIds,
    });
  }

  const pcs = await (prisma as any).projectCandidate.findMany({
    where: { projectId: { in: projectIds } },
    select: { candidateId: true },
    distinct: ["candidateId"],
  });
  const candidateIds = pcs.map((pc: any) => pc.candidateId).filter(Boolean);

  if (candidateIds.length === 0) {
    return NextResponse.json({
      ok: true,
      candidates: [],
      scope: "scoped",
      me: { id: me.id, role: me.role },
      myScopeIds: scopedIds,
    });
  }

  const candidates = await (prisma as any).candidate.findMany({
    where: { id: { in: candidateIds } },
    orderBy: { createdAt: "desc" },
    take: 200,
  });

  return NextResponse.json({
    ok: true,
    candidates,
    scope: "scoped",
    me: { id: me.id, role: me.role },
    myScopeIds: scopedIds,
  });
}
