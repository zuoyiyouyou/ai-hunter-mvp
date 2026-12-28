// AI Hunter · 公共人才库 · 统计 API (v0.7.32 新增)
//
// GET /api/public-pool/stats
//   返回:
//     - totalCandidates: 总候选人
//     - claimedCandidates: 被认领过的(原始 owner != 当前 owner)
//     - claimTopOwners: Top 10 认领人(被认领次数)
//     - topOriginalOwners: Top 10 原始 owner(候选人原归属)
//     - statusDistribution: 按 status 分布
//     - roleDistribution: 按候选人 owner 角色分布
//
// 权限: requireUser (全员可见, 老板/leader 看团队统计)
//
// 风格: prisma groupBy + count

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest) {
  let user;
  try { user = requireUser(_req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  try {
    const [
      totalCandidates,
      claimedCandidates,
      topOwnersRaw,
      topOriginalOwnersRaw,
      statusDistRaw,
    ] = await Promise.all([
      (prisma as any).candidate.count(),
      (prisma as any).candidate.count({ where: { NOT: { originalOwnerId: null } } }),
      // 认领次数 = ownerId != originalOwnerId 的候选人按 ownerId 分组
      (prisma as any).candidate.groupBy({
        by: ["ownerId"],
        where: { NOT: { originalOwnerId: { equals: null } } },
        _count: { _all: true },
        orderBy: { _count: { ownerId: "desc" } },
        take: 10,
      }),
      (prisma as any).candidate.groupBy({
        by: ["originalOwnerId"],
        where: { NOT: { originalOwnerId: null } },
        _count: { _all: true },
        orderBy: { _count: { originalOwnerId: "desc" } },
        take: 10,
      }),
      (prisma as any).candidate.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
    ]);

    // 拉 user 名字映射
    const userIds = Array.from(new Set([
      ...topOwnersRaw.map((x: any) => x.ownerId).filter(Boolean),
      ...topOriginalOwnersRaw.map((x: any) => x.originalOwnerId).filter(Boolean),
    ]));
    const users = userIds.length > 0
      ? await (prisma as any).user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true, role: true },
        })
      : [];
    const userMap: Map<string, { id: string; name: string; role: string | null }> = new Map(users.map((u: any) => [u.id, u]));

    return NextResponse.json({
      ok: true,
      totalCandidates,
      claimedCandidates,
      claimRate: totalCandidates > 0 ? Math.round((claimedCandidates / totalCandidates) * 100) : 0,
      topOwners: topOwnersRaw.map((x: any) => {
        const u = userMap.get(x.ownerId);
        return {
          userId: x.ownerId,
          name: u?.name || x.ownerId,
          role: u?.role,
          count: x._count._all,
        };
      }),
      topOriginalOwners: topOriginalOwnersRaw.map((x: any) => {
        const u = userMap.get(x.originalOwnerId);
        return {
          userId: x.originalOwnerId,
          name: u?.name || x.originalOwnerId,
          role: u?.role,
          count: x._count._all,
        };
      }),
      statusDistribution: statusDistRaw.map((x: any) => ({
        status: x.status || "(空)",
        count: x._count._all,
      })),
    });
  } catch (e: any) {
    console.error("[public-pool stats] error:", e?.message);
    return NextResponse.json(
      { ok: false, error: "stats_failed", message: e?.message || "统计失败" },
      { status: 500 }
    );
  }
}
