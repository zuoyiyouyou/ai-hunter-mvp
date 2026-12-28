import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { PublicPoolClient } from "./PublicPoolClient";

// AI Hunter · 公共人才库 (内部人才市场) · 列表页 (v0.7.32 新增)
//
// 路线: 维护者 18:30 B 路线决策 — 全员可见 + 一键认领 (贴 OA 9077 "所有人才")
// 页面:
//   - 顶部统计: 总候选人/被认领/认领率/Top 10 认领人/Top 10 原 owner
//   - 筛选区: 关键字/行业/职能/状态/年限/owner
//   - 候选人列表: 卡片/表格 (默认排除"我是 owner"的, 可 includeMine=1 看自己的)
//   - 每行右侧: "查看" / "认领" 按钮 (非自己)
//
// 权限: requireUser (全员可看, 包括 admin/finance)
// 风格: 跟 advisor/candidates 列表一致 (单一靛蓝 + 中性灰, 苹方, 0 emoji 文本标签)

export const dynamic = "force-dynamic";

async function getInitialData(currentUserId: string) {
  const [candidates, total, claimedCount, topOwnersRaw, topOriginalOwnersRaw, statusDistRaw] = await Promise.all([
    (prisma as any).candidate.findMany({
      // 2026-12-11: 原来这里排除 owner = 当前用户 ⇒ 自己录入的人在公共人才库**看不到**
      //   (维护者批量导入 12 人后打开就是「没有符合条件的候选人」)。
      //   公共人才库是"内部人才市场, 全员可见", 自己负责的自然也该在列表里
      //   (行尾标「已是您的」); 想只看别人负责的, 在筛选面板勾那个开关。
      where: {},
      select: {
        id: true, name: true, currentCompany: true, currentPosition: true,
        currentLevel: true, location: true, totalWorkYears: true, expectedSalary: true,
        status: true, ownerId: true, originalOwnerId: true, updatedAt: true,
        owner: { select: { id: true, name: true } },
        originalOwner: { select: { id: true, name: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 30,
    }),
    (prisma as any).candidate.count(),
    (prisma as any).candidate.count({ where: { NOT: { originalOwnerId: null } } }),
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

  // 拉 user 名字
  const userIds = Array.from(new Set([
    ...topOwnersRaw.map((x: any) => x.ownerId).filter(Boolean),
    ...topOriginalOwnersRaw.map((x: any) => x.originalOwnerId).filter(Boolean),
    ...candidates.map((c: any) => c.ownerId).filter(Boolean),
    ...candidates.map((c: any) => c.originalOwnerId).filter(Boolean),
  ]));
  const users = userIds.length > 0
    ? await (prisma as any).user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, role: true },
      })
    : [];
  const userMap: Record<string, { id: string; name: string; role: string | null }> = {};
  for (const u of users) userMap[u.id] = u;

  return {
    candidates: candidates.map((c: any) => ({
      ...c,
      claimed: !!c.originalOwnerId && c.originalOwnerId !== c.ownerId,
    })),
    total,
    claimedCount,
    claimRate: total > 0 ? Math.round((claimedCount / total) * 100) : 0,
    topOwners: topOwnersRaw.map((x: any) => ({
      userId: x.ownerId,
      name: userMap[x.ownerId]?.name || x.ownerId,
      role: userMap[x.ownerId]?.role,
      count: x._count._all,
    })),
    topOriginalOwners: topOriginalOwnersRaw.map((x: any) => ({
      userId: x.originalOwnerId,
      name: userMap[x.originalOwnerId]?.name || x.originalOwnerId,
      role: userMap[x.originalOwnerId]?.role,
      count: x._count._all,
    })),
    statusDistribution: statusDistRaw.map((x: any) => ({
      status: x.status || "(空)",
      count: x._count._all,
    })),
    userMap,
  };
}

export default async function PublicPoolPage() {
  const me = await getSessionFromCookiesAsync();
  if (!me) redirect("/login?from=/advisor/public-pool");
  const data = await getInitialData(me.id);

  return (
    <PublicPoolClient
      me={me}
      initialData={data}
    />
  );
}
