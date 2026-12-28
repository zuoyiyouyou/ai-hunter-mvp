// AI Hunter · 用户状态词表统一 (2026-12-04 第二批-c)
//
// 背景: 词表有两套且互不相认 ——
//   mock   src/lib/data.ts:9            UserStatus = 'active' | 'offboarded'
//   prisma prisma/schema.prisma:34      status = "active" | "disabled" | "locked"
//   而 admin-auth.ts 里 7 处 `status !== "offboarded"` 检查的对象来自 TEAM_MEMBERS,
//   那 10 个成员【全都没有 status 字段】⇒ u.status 恒为 undefined ⇒ 检查恒真
//   ⇒ 被软删除 (offboarded) / 被禁用 (disabled) / 被锁定 (locked) 的用户,
//     只要 HMAC session 还没过期, 仍能正常进系统。
//
// 口径: 三个「非在职」词一律视为不可登录, 与用哪个词存无关。

export const ACTIVE_USER_STATUS = "active";

/** 一律视为「不可登录」的状态词 */
export const INACTIVE_USER_STATUSES = ["offboarded", "disabled", "locked"] as const;

export type InactiveUserStatus = (typeof INACTIVE_USER_STATUSES)[number];

/** 是否为不可登录状态 (未设状态 = 在职) */
export function isInactiveUserStatus(status?: string | null): boolean {
  if (!status) return false;
  const s = String(status).trim().toLowerCase();
  return (INACTIVE_USER_STATUSES as readonly string[]).includes(s);
}

/** 是否为可登录状态 */
export function isActiveUserStatus(status?: string | null): boolean {
  return !isInactiveUserStatus(status);
}
