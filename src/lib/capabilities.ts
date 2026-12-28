// AI Hunter · 能力判定 (capability-based authz)
//
// 这是**确定性**的能力判定: 用户的角色集合 (UserRole 多对多 + User.role 兜底) 是否覆盖
// 动作所需角色集合的交集 —— 不是让模型/LLM 猜身份。
// 一人多角色 = 能力并集: 只要拥有任意一个命中所需集合的角色就具备该能力, 不再需要切换 activeRole。
//
// 口径逐条来自原先按 activeRole 的守卫, 不合并/不放宽:
//   - business.write   ← 原 requireBusinessUser  (advisor / leader / boss; 不含 admin、finance)
//   - business.operate ← 原 requireNonAdmin       (advisor / leader / boss / finance; 只排除 admin)
//   - share.create     ← 原 requireAdvisorOrLeader(advisor / leader)
//   - admin.manage     ← admin
//   - finance.manage   ← finance / admin
//
// fail-closed: 查不到角色 (抛错/空 userId) 一律当没有权限, 不当有。

import { getUserRoles } from "@/lib/user-roles";

// 角色 → 能力 (口径逐条来自原先按 activeRole 的守卫, 不要合并/放宽)
export const CAPABILITY_ROLES = {
  "business.write": ["advisor", "leader", "boss"], // 原 requireBusinessUser
  "business.operate": ["advisor", "leader", "boss", "finance"], // 原 requireNonAdmin (含读接口)
  "share.create": ["advisor", "leader"], // 原 requireAdvisorOrLeader
  "admin.manage": ["admin"],
  "finance.manage": ["finance", "admin"],
} as const;

export type Capability = keyof typeof CAPABILITY_ROLES;

/**
 * 取用户角色集合 (UserRole 表 + User.role 兜底)
 * 抛错 / 空 userId → 返回 [] (fail-closed: 查不到角色就当没权限)
 */
export async function rolesOf(userId: string): Promise<string[]> {
  if (!userId) return [];
  try {
    return await getUserRoles(userId);
  } catch {
    return [];
  }
}

/**
 * 该用户是否具备某能力: 用户角色集合与 CAPABILITY_ROLES[cap] 有交集
 */
export async function hasCapability(userId: string, cap: Capability): Promise<boolean> {
  const required = CAPABILITY_ROLES[cap];
  if (!required) return false;
  const roles = await rolesOf(userId);
  return roles.some((r) => (required as readonly string[]).includes(r));
}

/**
 * 该用户拥有的全部能力 (导航 / UI 可按需使用)
 */
export async function capabilitiesOf(userId: string): Promise<Capability[]> {
  const roles = await rolesOf(userId);
  if (roles.length === 0) return [];
  return (Object.keys(CAPABILITY_ROLES) as Capability[]).filter((cap) =>
    roles.some((r) => (CAPABILITY_ROLES[cap] as readonly string[]).includes(r))
  );
}

/**
 * 命中 CAPABILITY_ROLES[cap] 的第一个用户角色 (写操作身份归属 / 日志用)
 * 未命中返回 null
 */
export async function actingRoleFor(userId: string, cap: Capability): Promise<string | null> {
  const required = CAPABILITY_ROLES[cap];
  if (!required) return null;
  const roles = await rolesOf(userId);
  for (const r of required) {
    if (roles.includes(r)) return r;
  }
  return null;
}
