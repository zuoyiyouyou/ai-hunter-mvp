// AI Hunter · 当前用户信息 + 权限码 (v0.7.33 新增)
// GET /api/auth/me
// 返: { id, name, role, title, avatar, permissions: PermissionCode[], userRoles: string[], activeRole: string }
// 用法: usePermission() 客户端 hook 拉一次, 缓存到 React Context
//
// v0.7.33 决策:
//   - 不引入 Zustand, 用 React Context 简单够用
//   - 不持久化 (cookie 失效就重新拉)
//   - role 字符串 + PermissionCode 列表, 跟服务端 ROLE_PERMISSION_MAP 同步
//
// v0.8.48 新增:
//   - userRoles: user 声明拥有的所有 role (UserRole 多对多表 + User.role 兜底)
//   - activeRole: 当前激活 role (cookie ai-hunter-active-role, fallback User.role)

import { NextRequest, NextResponse } from "next/server";
import { requireExplicitUser, authErrorResponse } from "@/lib/admin-auth";
import { getRolePermissions, ALL_PERMISSIONS, type PermissionCode } from "@/lib/permission-codes";
import { getUserRoles } from "@/lib/user-roles";
import { getActiveRoleFromRequest, resolveActiveRole } from "@/lib/active-role";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  // 2026-09-02 鉴权加固盲点 (M5 P4 #2): 改用 requireExplicitUser
  //   旧: getSession 永远兜底 u-1, 陌生人能拿到 fallback user info
  //   新: 没显式凭证 (cookie/header/query) 直接 401, 不走兜底
  let user;
  try {
    user = requireExplicitUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // v0.8.48: 取 userRoles + activeRole
  const userRoles = await getUserRoles(user.id);
  const cookieActiveRole = getActiveRoleFromRequest(req);
  const activeRole = resolveActiveRole(user.role, cookieActiveRole);

  // v0.8.48: 鉴权走 activeRole (而不是 user.role)
  //   如果 user 有多 role, 用 activeRole 算权限码 (跟 UI 看到的对得上)
  const effectiveRole = activeRole;
  const permissions: PermissionCode[] =
    effectiveRole === "admin" ? ALL_PERMISSIONS : getRolePermissions(effectiveRole);

  return NextResponse.json({
    id: user.id,
    name: user.name,
    role: user.role, // 主角色 (兜底)
    activeRole, // 当前激活角色 (cookie 优先)
    userRoles, // 用户声明拥有的全部 role
    title: user.title,
    avatar: user.avatar,
    initials: (user as any).initials,
    email: user.email,
    permissions,
  });
}
