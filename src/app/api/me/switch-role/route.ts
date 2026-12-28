// AI Hunter · 切换 activeRole API (v0.8.48 新增)
//
// POST /api/me/switch-role
//   body: { role: "advisor" | "leader" | "boss" | "admin" | "finance" }
//   200:  { ok: true, activeRole, userRoles }
//   403:  { error: "forbidden", message: "user 没声明该 role" }
//   400:  { error: "invalid_role" | "missing_role" }
//
// 设计:
//   - 必须 user "声明拥有" 该 role (UserRole 表 OR User.role 兜底)
//   - 校验失败返 403 (不是 401), 因为已登录, 只是没权限切到这个 role
//   - 写 cookie ai-hunter-active-role (24h, 跟 session 同生命周期)
//   - 返回 userRoles 列表 + 当前 activeRole (给前端 useRoleSwitch 同步状态)
//
// 兼容:
//   - 老 RoleSwitcher.tsx 走 cookie ai-hunter-user-id, 不受影响
//   - 这个 API 是新机制, 老 UI 没接也没事 (fallback 走 User.role)

import { NextRequest, NextResponse } from "next/server";
import { getSession, AuthError, authErrorResponse } from "@/lib/admin-auth";
import { getUserRoles, hasRole } from "@/lib/user-roles";
import { setActiveRoleCookie, ACTIVE_ROLE_COOKIE } from "@/lib/active-role";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  // 1. 鉴权: 必须登录
  let user;
  try {
    user = getSession(req);
    if (!user) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    if (e instanceof AuthError) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: e.status });
    }
    throw e;
  }

  // 2. 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "body 必须是 JSON" }, { status: 400 });
  }
  const { role } = body;
  if (typeof role !== "string") {
    return NextResponse.json({ error: "missing_role", message: "role 必填" }, { status: 400 });
  }

  // 3. 校验 user 声明拥有该 role
  const owned = await hasRole(user.id, role);
  if (!owned) {
    const userRoles = await getUserRoles(user.id);
    return NextResponse.json(
      {
        error: "forbidden",
        message: `user ${user.id} 没声明 role=${role}, 当前拥有: [${userRoles.join(", ")}]`,
      },
      { status: 403 }
    );
  }

  // 4. 写 cookie + 返结果
  const res = NextResponse.json({
    ok: true,
    activeRole: role,
    userRoles: await getUserRoles(user.id),
  });
  setActiveRoleCookie(res.cookies, role);
  return res;
}

/** DELETE: 清 activeRole cookie, fallback 到 User.role */
export async function DELETE(req: NextRequest) {
  let user;
  try {
    user = getSession(req);
    if (!user) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    if (e instanceof AuthError) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: e.status });
    }
    throw e;
  }

  const res = NextResponse.json({
    ok: true,
    activeRole: user.role, // fallback
    userRoles: await getUserRoles(user.id),
  });
  res.cookies.set(ACTIVE_ROLE_COOKIE, "", { path: "/", maxAge: 0 });
  return res;
}