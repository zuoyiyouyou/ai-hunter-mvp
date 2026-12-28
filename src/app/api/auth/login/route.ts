// AI Hunter · 登录 API (v0.7.7.5)
// POST /api/auth/login
//   body: { phone, password }
//   200:  { ok: true, user: { id, name, role }, mustChangePassword }
//   401:  { error: "invalid_credentials" }
//   400:  { error: "missing_fields" | "invalid_phone" | "invalid_password" }
//
// 决策: 用 Prisma 查 user (account = phone), 验证 scrypt 哈希
//       写 2 个 cookie: ai-hunter-user-id + ai-hunter-session (HMAC 签名)
//       mustChangePassword=true 时返 mustChangePassword=true, 前端跳 /change-password

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyPassword, signSession, isValidPhone, COOKIE_NAMES, isValidPassword } from "@/lib/auth";
import { isInactiveUserStatus } from "@/lib/user-status";
import { primeUserSnapshot } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SESSION_MAX_AGE = 24 * 60 * 60; // 24h (秒) — 不勾"记住我"时的 session cookie 语义
const REMEMBER_MAX_AGE = 7 * 24 * 60 * 60; // 7 天 (秒) — 勾选"7 天内自动登录"时

// 2026-09-11 交接优化: 登录限速 (进程内滑动窗口, 防密码爆破)
//   维度: phone|ip, 15 分钟窗口内失败 >= 10 次直接 429; 登录成功清零
//   取舍: 单实例进程内 Map (同 xiaoyou chat 限速模式), 重启清零 — 对爆破防护够用
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILS = 10;
const loginFailBuckets = new Map<string, number[]>();

function loginFailKey(phone: string, req: NextRequest): string {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  return `${phone}|${ip}`;
}
function isLoginLocked(key: string): boolean {
  const now = Date.now();
  const arr = (loginFailBuckets.get(key) || []).filter((t) => now - t < LOGIN_WINDOW_MS);
  loginFailBuckets.set(key, arr);
  return arr.length >= LOGIN_MAX_FAILS;
}
function recordLoginFail(key: string): void {
  const arr = loginFailBuckets.get(key) || [];
  arr.push(Date.now());
  loginFailBuckets.set(key, arr);
}

export async function POST(req: NextRequest) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { phone, password, remember } = body;
  if (typeof phone !== "string" || typeof password !== "string") {
    return NextResponse.json({ error: "missing_fields" }, { status: 400 });
  }
  if (!isValidPhone(phone)) {
    return NextResponse.json({ error: "invalid_phone", message: "手机号格式错误" }, { status: 400 });
  }
  const pwdCheck = isValidPassword(password);
  if (!pwdCheck.ok) {
    return NextResponse.json({ error: "invalid_password", message: pwdCheck.reason }, { status: 400 });
  }

  const failKey = loginFailKey(phone, req);
  if (isLoginLocked(failKey)) {
    return NextResponse.json(
      { error: "too_many_attempts", message: "尝试次数过多, 请 15 分钟后再试" },
      { status: 429 },
    );
  }

  // 查 user (by phone)
  const user = await (prisma as any).user.findUnique({ where: { phone } });
  if (!user || !user.passwordHash) {
    recordLoginFail(failKey);
    return NextResponse.json({ error: "invalid_credentials", message: "手机号或密码错误" }, { status: 401 });
  }

  // 2026-12-04 (第二批-c): 状态校验 —— 离职 / 禁用 / 锁定 一律拒绝登录
  //   之前 admin-auth 里 7 处 `status !== "offboarded"` 检查的对象来自 TEAM_MEMBERS (无 status 字段)
  //   ⇒ 恒真 ⇒ 禁用用户照样能登录。词表统一见 src/lib/user-status.ts。
  if (isInactiveUserStatus(user.status)) {
    recordLoginFail(failKey);
    return NextResponse.json(
      { error: "account_inactive", message: "账号已停用或离职, 请联系管理员" },
      { status: 403 },
    );
  }

  // 验密
  if (!verifyPassword(password, user.passwordHash)) {
    recordLoginFail(failKey);
    return NextResponse.json({ error: "invalid_credentials", message: "手机号或密码错误" }, { status: 401 });
  }

  // 登录成功, 清失败计数
  loginFailBuckets.delete(failKey);

  // 2026-12-04 (第二批-c): session 签【prisma 用户自己的 id】, 不再按 role 认领别人的账号。
  //
  // 旧实现 (v0.7.7.5 起一直用): ROLE_TO_TEAM_ID[role] —— prisma role=advisor → 恒等于 u-1。
  //   ⇒ 任何 prisma advisor 用户登录后, session 里装的都是 u-1 (示例用户):
  //     · 身份坍缩: 7 个 advisor 真实用户全部变成 u-1 (本地库实测)
  //     · 审计日志 / ownerId 归属全记到 u-1 头上
  //
  // 为什么直接用自己的 id 不会打断人:
  //   · 生产: 唯一可登录的是 u-9 (admin) —— 旧映射也是 u-9 ⇒ 完全一致
  //   · 本地: 可登录的 u-1 / u-7 / u-8 / u-9 / u-10, 它们的 prisma id 本来就在 TEAM_MEMBERS 里 ⇒ 完全一致
  //   · 只有那些合成的测试用户 (u-agent-ctx-test / user-default-001 等, 无 phone/passwordHash,
  //     本来就登不进来) 会变成「auth 层解析不到 ⇒ 401」—— 这是期望行为 (fail-closed)。
  const ROLE_TO_TEAM_ID: Record<string, string> = {
    admin: "u-9", leader: "u-7", boss: "u-8", advisor: "u-1", finance: "u-10",
  };
  const cookieUserId = user.id;
  void ROLE_TO_TEAM_ID; // 保留历史映射表, 供需要按 role 反查的场景 (如 admin 面板), 不再用于签 session

  // 写 cookie (2 个, 兼容 + 新机制)
  //
  // 2026-11-25 (维护者拍板): "7 天内自动登录" 之前是摆设 ——
  //   前端传了 remember 但这里没读, cookie maxAge 硬编码 24h。
  // 现在按 remember 分两种语义:
  //   勾选   → 7 天持久化 (cookie maxAge + session token 内嵌 expiry 都 7 天)
  //   不勾选 → 当次会话 (session cookie, 不设 maxAge; 关掉浏览器就失效)
  //
  // 注意: cookie maxAge 与 session token 的 expiry 必须一致,
  //       否则会出现"cookie 还在但 token 已过期"的半失效状态。
  const isPersistent = remember === true;
  const cookieMaxAge = isPersistent ? REMEMBER_MAX_AGE : undefined;
  const sessionTtlMs = (isPersistent ? REMEMBER_MAX_AGE : SESSION_MAX_AGE) * 1000;
  const session = signSession(cookieUserId, sessionTtlMs);
  const res = NextResponse.json({
    ok: true,
    user: { id: cookieUserId, name: user.name, role: user.role, title: user.title ?? null, avatar: user.avatar ?? null },
    mustChangePassword: user.mustChangePassword ?? false,
    remembered: isPersistent,
  });
  // 2026-12-11: 登录成功立刻把身份写进进程内快照 ——
  //   否则"不在 TEAM_MEMBERS 静态名单里的真实账号"在下一次快照刷新(≤60s)前会被判未登录。
  primeUserSnapshot({
    id: cookieUserId,
    name: user.name,
    role: user.role,
    title: user.title,
    email: (user as any).email,
    avatar: user.avatar,
    status: (user as any).status,
  });
  const baseOpts = { path: "/", sameSite: "lax" as const };
  const userIdOpts = cookieMaxAge ? { ...baseOpts, maxAge: cookieMaxAge } : baseOpts;
  const sessionOpts = cookieMaxAge ? { ...baseOpts, maxAge: cookieMaxAge, httpOnly: true } : { ...baseOpts, httpOnly: true };
  res.cookies.set(COOKIE_NAMES.userId, cookieUserId, userIdOpts);
  res.cookies.set(COOKIE_NAMES.session, session, sessionOpts);
  return res;
}
