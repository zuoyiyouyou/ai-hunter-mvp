// AI Hunter · 修改密码 API (v0.7.7.5)
// POST /api/auth/change-password
//   body: { oldPassword, newPassword }
//   200:  { ok: true }
//   401:  { error: "unauthorized" | "invalid_credentials" }
//   400:  { error: "missing_fields" | "invalid_password" }
//
// 流程: 验证当前 session → 验旧密 → 哈希新密 → UPDATE passwordHash + mustChangePassword=false + lastPasswordChangeAt=now
//       同时刷新 session cookie (新 expiry)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyPassword, hashPassword, signSession, verifySession, isValidPassword, COOKIE_NAMES } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SESSION_MAX_AGE = 24 * 60 * 60; // 24h

export async function POST(req: NextRequest) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { oldPassword, newPassword } = body;
  if (typeof oldPassword !== "string" || typeof newPassword !== "string") {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }
  const pwdCheck = isValidPassword(newPassword);
  if (!pwdCheck.ok) {
    return NextResponse.json({ error: "invalid_password", message: pwdCheck.reason }, { status: 400 });
  }

  // 验 session
  const sessionToken = req.cookies.get(COOKIE_NAMES.session)?.value;
  const cookieUserId = verifySession(sessionToken) ?? req.cookies.get(COOKIE_NAMES.userId)?.value;
  if (!cookieUserId) {
    return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  }

  // v0.7.7.5: 反向映射 cookie userId (TEAM_MEMBERS u-N) → prisma userId (user-default-001 等)
  // prisma User 表存的真实 id 跟 TEAM_MEMBERS 演示 id 不一致, login 路由做了 ROLE → teamId 映射
  // change-password 走反方向: cookie teamId (u-9) → 查 prisma by role → 拿真实 id
  // 注: prisma 4.16.2 BoolFilter 不支持 `in`, 直接用 role 查 (默认 workspace 唯一, 应该就 1 条)
  const { TEAM_MEMBERS } = await import("@/lib/data");
  const teamUser = TEAM_MEMBERS.find((m) => m.id === cookieUserId);
  const prismaUserId = teamUser
    ? (await (prisma as any).user.findFirst({
        where: { role: teamUser.role },
        select: { id: true },
      }))?.id
    : cookieUserId; // 如果 cookieUserId 已经是 prisma id (e.g. user-default-001)

  const user = await (prisma as any).user.findUnique({ where: { id: prismaUserId } });
  if (!user || !user.passwordHash) {
    return NextResponse.json({ error: "unauthorized", message: "用户不存在" }, { status: 401 });
  }

  // 验旧密
  if (!verifyPassword(oldPassword, user.passwordHash)) {
    return NextResponse.json({ error: "invalid_credentials", message: "旧密码错误" }, { status: 401 });
  }

  // 不允许新密 = 旧密
  if (oldPassword === newPassword) {
    return NextResponse.json({ error: "same_password", message: "新密码不能与旧密码相同" }, { status: 400 });
  }

  // 更新
  const newHash = hashPassword(newPassword);
  await (prisma as any).user.update({
    where: { id: user.id },
    data: {
      passwordHash: newHash,
      mustChangePassword: false,
      lastPasswordChangeAt: new Date(),
    },
  });

  // 2026-12-04 (第二批-c): 跟 login 保持一致 —— session 签【prisma 用户自己的 id】,
  //   不再按 role 认领别人的账号 (旧 ROLE_TO_TEAM_ID[role] 会把任何 advisor 映射成 u-1 ⇒ 身份坍缩)。
  //   详见 src/app/api/auth/login/route.ts 的同段注释。
  const newCookieUserId = user.id;

  // 刷新 session cookie
  const res = NextResponse.json({ ok: true, message: "密码已修改" });
  // 2026-11-25 (维护者拍板): 改密后重签 cookie 要【保持原有"记住我"语义】
  //
  // 实现要点 (第一版踩坑): 不能读 req.cookies.get(...).expires ——
  //   Next.js 的 RequestCookie 类型只有 { name, value }, 没有 expires 属性!
  //   那样写永远读到 undefined, 每次改密都把持久 cookie 降级成 session cookie。
  //   正确做法: 从 session token 内嵌的 expiry 反推 (token 格式 userId.expiry.sig)
  //     persistent 登录签 7 天 / session 登录签 24h → 剩余 > 48h 即 persistent
  //
  // 保持【剩余时长】而不是重新给 7 天: 改密不该延长用户登录时定的期限。
  const prevToken = req.cookies.get(COOKIE_NAMES.session)?.value ?? "";
  const prevExpiry = Number(prevToken.split(".")[1]);
  const remainingMs = Number.isFinite(prevExpiry) ? prevExpiry - Date.now() : 0;
  const isPersistent = remainingMs > 48 * 60 * 60 * 1000; // > 48h ⇒ 之前勾了"记住我"
  let keepMaxAge: number | undefined;
  if (isPersistent) {
    const capMs = 7 * 24 * 60 * 60 * 1000;
    keepMaxAge = Math.max(60, Math.floor(Math.min(remainingMs, capMs) / 1000));
  }
  const keepTtlMs = keepMaxAge ? keepMaxAge * 1000 : SESSION_MAX_AGE * 1000;
  const finalSession = signSession(newCookieUserId, keepTtlMs);
  const baseOpts = { path: "/", sameSite: "lax" as const };
  res.cookies.set(
    COOKIE_NAMES.userId,
    newCookieUserId,
    keepMaxAge ? { ...baseOpts, maxAge: keepMaxAge } : baseOpts
  );
  res.cookies.set(
    COOKIE_NAMES.session,
    finalSession,
    keepMaxAge
      ? { ...baseOpts, maxAge: keepMaxAge, httpOnly: true }
      : { ...baseOpts, httpOnly: true }
  );
  return res;
}
