// AI Hunter · 扩展令牌签发端点 (2026-12-10)
//
// POST /api/extension/token
//   body: { phone, password, name?, scopes?, ttlDays? }
//   返:   { ok, token, scopes, expiresAt, id }   ← 明文 token 只在这里出现一次
//
// 为什么要有这个端点:
//   浏览器扩展要调 /api/extension/ingest 与 /api/extension/check-duplicate 把简历录进系统。
//   那两个端点原本只认**人的** session cookie ⇒ 扩展要么共用人的会话凭据
//   (等于把人的会话密钥放进扩展), 要么没有身份。
//   这个端点用账号密码换一枚**只有查重+录入权限**的窄令牌, 库里只存 hash。
//
// 限速 (2026-12-10): 与登录端点同口径 —— phone|ip, 15 分钟内失败 >= 10 次直接 429。
//   没有限速的话, 这个端点就是一个现成的撞库入口 (它比登录还宽松: 换到的是长期令牌)。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifyPassword, isValidPhone } from "@/lib/auth";
import { isInactiveUserStatus } from "@/lib/user-status";
import {
  issueExtensionToken,
  EXTENSION_SCOPES,
  DEFAULT_TOKEN_TTL_DAYS,
  MAX_TOKEN_TTL_DAYS,
  type ExtensionScope,
} from "@/lib/extension-token";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ---- 限速 (进程内滑动窗口, 与登录端点同口径) ----
const WINDOW_MS = 15 * 60_000;
const MAX_FAILS = 10;
const failBuckets = new Map<string, number[]>();

function failKey(phone: string, req: NextRequest): string {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  return `${phone}|${ip}`;
}
function isLocked(key: string): boolean {
  const now = Date.now();
  const arr = (failBuckets.get(key) || []).filter((t) => now - t < WINDOW_MS);
  failBuckets.set(key, arr);
  return arr.length >= MAX_FAILS;
}
function recordFail(key: string): void {
  const arr = failBuckets.get(key) || [];
  arr.push(Date.now());
  failBuckets.set(key, arr);
}

export async function POST(req: NextRequest) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体不是合法 JSON" }, { status: 400 });
  }

  const { phone, password, name, scopes, ttlDays } = body || {};
  if (typeof phone !== "string" || typeof password !== "string") {
    return NextResponse.json({ error: "missing_fields", message: "phone 与 password 必填" }, { status: 400 });
  }
  if (!isValidPhone(phone)) {
    return NextResponse.json({ error: "invalid_phone", message: "手机号格式错误" }, { status: 400 });
  }

  const key = failKey(phone, req);
  if (isLocked(key)) {
    return NextResponse.json(
      { error: "too_many_attempts", message: "失败次数过多, 请 15 分钟后再试" },
      { status: 429 },
    );
  }

  // 校验账号
  // ⚠️ User 表的唯一标识字段是 phone, 没有 account (2026-12-10 实测修)
  const user = await prisma.user.findUnique({ where: { phone } });
  if (!user || !verifyPassword(password, user.passwordHash)) {
    recordFail(key);
    return NextResponse.json({ error: "invalid_credentials", message: "手机号或密码错误" }, { status: 401 });
  }
  if (isInactiveUserStatus(user.status)) {
    return NextResponse.json({ error: "account_inactive", message: "账号已停用" }, { status: 403 });
  }
  failBuckets.set(key, []); // 成功清零

  const ttl = Math.min(Math.max(Number(ttlDays ?? DEFAULT_TOKEN_TTL_DAYS) || DEFAULT_TOKEN_TTL_DAYS, 1), MAX_TOKEN_TTL_DAYS);

  try {
    const issued = await issueExtensionToken({
      name: String(name || `${user.name} 的扩展令牌`),
      scopes,
      ttlDays: ttl,
      createdById: user.id,
    });
    return NextResponse.json({
      ok: true,
      token: issued.token,
      id: issued.id,
      scopes: issued.scopes,
      expiresAt: issued.expiresAt,
      notice: "token 明文只返回这一次, 库里只存 hash; 请立刻存进扩展的本地存储",
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "issue_failed", message: String(e?.message || e).slice(0, 200) },
      { status: 500 },
    );
  }
}

/** GET: 告知可申请的权限与默认有效期 (扩展首次配置时拉一次) */
export async function GET() {
  return NextResponse.json({
    ok: true,
    scopes: EXTENSION_SCOPES,
    defaultScopes: ["dup:check", "candidate:create"],
    defaultTtlDays: DEFAULT_TOKEN_TTL_DAYS,
    maxTtlDays: MAX_TOKEN_TTL_DAYS,
  });
}
