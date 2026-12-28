// AI Hunter · User 多角色 helpers (v0.8.48 新增)
//
// 用途:
//   - User + UserRole 多对多表支持 1 个 user 持有多个 role
//   - 5 角色: admin / advisor / leader / boss / finance
//   - User.role 保留为主角色 / 默认展示 role (activeRole fallback)
//   - UI 切换角色写 cookie activeRole, 鉴权走 hasRole(activeRole, allowedRoles[])
//
// 用法:
//   import { getUserRoles, hasRole, addUserRole, removeUserRole } from "@/lib/user-roles";
//
// 设计:
//   - 优先查 prisma.userRole 表 (多对多)
//   - 兜底用 User.role 字段 (老数据 / 没建多对多记录的 user)
//   - hasRole 多语义: 查 user 是否"声明拥有"该 role (从 UserRole 表 + User.role 任一)
//
// v0.8.48 决策:
//   - 跟 prisma schema 同步, UserRole @@unique([userId, role])
//   - 不缓存, 每次走 prisma (多角色场景简单, 缓存收益小)
//   - 失败 throw (跟 prisma 行为一致, 调用方 try/catch)

import { prisma } from "@/lib/prisma";

/** v0.8.48: 5 个合法 role 列表 (跟 ROLE_PERMISSION_MAP 同步) */
export const ALL_ROLES = ["admin", "advisor", "leader", "boss", "finance"] as const;
export type Role = (typeof ALL_ROLES)[number];

/**
 * 检查 role 字符串是否合法
 */
export function isValidRole(role: string): role is Role {
  return (ALL_ROLES as readonly string[]).includes(role);
}

/**
 * 拿 user 的所有 role (UserRole 多对多表 + User.role 兜底)
 * @returns 去重排序后的 role 数组, e.g. ["admin", "advisor", "boss", "finance", "leader"]
 */
export async function getUserRoles(userId: string): Promise<string[]> {
  if (!userId) return [];

  // 1. UserRole 多对多表
  const userRoles = await prisma.userRole.findMany({
    where: { userId },
    select: { role: true },
  });
  const roleSet = new Set<string>(userRoles.map((r) => r.role));

  // 2. User.role 兜底 (老数据兼容)
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  if (user?.role) roleSet.add(user.role);

  // 3. 去重 + 排序 (跟 ALL_ROLES 顺序一致)
  return ALL_ROLES.filter((r) => roleSet.has(r));
}

/**
 * 给 user 加一个 role (幂等: 已存在不报错)
 * @returns true = 新增, false = 已存在
 */
export async function addUserRole(userId: string, role: string): Promise<boolean> {
  if (!isValidRole(role)) {
    throw new Error(`无效 role: ${role}, 合法值: ${ALL_ROLES.join(", ")}`);
  }
  if (!userId) throw new Error("userId 必填");

  // 用 raw SQL 拿 cuId 生成 + INSERT OR IGNORE (幂等)
  const { randomBytes } = await import("crypto");
  const id = `ur_${randomBytes(8).toString("hex")}`;
  const result = await prisma.$executeRawUnsafe(
    `INSERT OR IGNORE INTO "UserRole" ("id", "userId", "role", "createdAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
    id,
    userId,
    role
  );
  return result > 0;
}

/**
 * 删 user 的一个 role
 * @returns true = 实际删了, false = 不存在
 *
 * 注: 不删 User.role (兜底字段, 保留作为 default 角色)
 *     只删 UserRole 表的多对多记录
 */
export async function removeUserRole(userId: string, role: string): Promise<boolean> {
  if (!isValidRole(role)) {
    throw new Error(`无效 role: ${role}`);
  }
  if (!userId) throw new Error("userId 必填");

  const result = await prisma.userRole.deleteMany({
    where: { userId, role },
  });
  return result.count > 0;
}

/**
 * 查 user 是否"声明拥有"该 role (UserRole 表 OR User.role 兜底)
 *
 * 注意: 这是"声明"检查, 不等于"activeRole 是这个"
 *       activeRole 看 cookie (active-role.ts), 鉴权走 hasRole(activeRole, allowed)
 */
export async function hasRole(userId: string, role: string): Promise<boolean> {
  if (!userId || !isValidRole(role)) return false;

  // 1. UserRole 表
  const userRole = await prisma.userRole.findUnique({
    where: { userId_role: { userId, role } },
    select: { id: true },
  });
  if (userRole) return true;

  // 2. User.role 兜底
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { role: true },
  });
  return user?.role === role;
}

/**
 * 查 user 是否拥有任一 role (or 语义)
 */
export async function hasAnyRole(userId: string, roles: string[]): Promise<boolean> {
  if (!userId || roles.length === 0) return false;
  for (const role of roles) {
    if (await hasRole(userId, role)) return true;
  }
  return false;
}

/**
 * 查 user 是否拥有全部 role (and 语义)
 */
export async function hasAllRoles(userId: string, roles: string[]): Promise<boolean> {
  if (!userId || roles.length === 0) return false;
  for (const role of roles) {
    if (!(await hasRole(userId, role))) return false;
  }
  return true;
}