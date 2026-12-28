// AI Hunter · 默认 owner 解析 (2026-12-10)
//
// ============== 为什么有这个文件 ==============
//
// 起因是一个**真实生产缺陷**: `/api/extension/ingest` 的 ownerId 取
//   `process.env.DEFAULT_OWNER_ID || "user-default-001"`
// 而生产 User 表里根本没有 "user-default-001" 这个 id (只有一行 u-9 示例用户)。
// ⇒ 任何经这个端点入库的简历都会在 `prisma.candidate.create()` 上撞
//   "Foreign key constraint failed on the field: `foreign key`" ⇒ **建不出人**。
//   浏览器插件 / 扩展这条路线完全走不通 (实测 2026-12-10)。
//
// ============== 口径 (与 resolveDefaultWorkspaceId 同构) ==============
//
//   1. env `DEFAULT_OWNER_ID`, **且该 User 在库里真实存在** ⇒ 用它
//      (校验存在是新增的: env 配了但库被重置/换机 ⇒ 照样会外键失败)
//   2. 否则取 User 表里最早创建的一个
//   3. 都没有 ⇒ 抛错 —— 宁可明确报错, 也不写一个不存在的 id 去制造外键失败
//
// 抽成纯函数 `pickOwnerId` 是为了能被性质测试直接覆盖 (不碰 DB)。

import { prisma } from "@/lib/prisma";

/**
 * 纯函数版: 从库里真实存在的 id 列表里挑 owner。
 * @param existingIds 库里真实存在的 User id (顺序: 最早创建的在前)
 * @param envId env 里配的 DEFAULT_OWNER_ID
 * @returns 选中的 id; 库里没有任何 User 时返回 null
 */
export function pickOwnerId(existingIds: string[], envId?: string | null): string | null {
  const ids = (existingIds || []).filter(Boolean);
  if (!ids.length) return null;
  if (envId && ids.includes(envId)) return envId;
  return ids[0];
}

/** 解析默认 ownerId (库里必须真的存在这个 User) */
export async function resolveDefaultOwnerId(): Promise<string> {
  const fromEnv = process.env.DEFAULT_OWNER_ID?.trim() || null;

  // env 里配了 ⇒ 先验证它真的存在 (换机/重置库后 env 可能还留着老值)
  if (fromEnv) {
    const u = await prisma.user.findUnique({ where: { id: fromEnv }, select: { id: true } });
    if (u) return u.id;
    console.warn(
      `[owner-default] env DEFAULT_OWNER_ID=${fromEnv} 在 User 表里不存在, 忽略并回退到库内第一个`,
    );
  }

  const users = await prisma.user.findMany({
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  const picked = pickOwnerId(users.map((u) => u.id), fromEnv);
  if (!picked) {
    throw new Error("resolveDefaultOwnerId: User 表为空, 无法确定 ownerId (候选人入库必须有 owner)");
  }
  return picked;
}
