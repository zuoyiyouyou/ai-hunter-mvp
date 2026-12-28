// AI Hunter · 忘记密码 · 用码重置 (2026-11-25 维护者拍板)
// POST /api/auth/reset-password
//   body: { phone, code, newPassword }
//   200: { ok: true, mustChangePassword: true }
//   400: { error: "missing_fields" | "invalid_code" | "too_many_attempts" | "invalid_password" }
//   404: { error: "token_not_found" | "user_not_found" }
//
// 安全:
//   - code 校验用 sha256 比对 (库里没明文)
//   - 5 次错误尝试后作废该 token
//   - 用后立刻标 used (不能重复用)
//   - 重置后 mustChangePassword=true → 登录后强制走 /change-password

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashPassword, isValidPassword } from "@/lib/auth";
import { createHash } from "crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_ATTEMPTS = 5;

function hashCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

export async function POST(req: NextRequest) {
  let body: { phone?: string; code?: string; newPassword?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const phone = String(body.phone || "").trim();
  const code = String(body.code || "").trim();
  const newPassword = String(body.newPassword || "");

  if (!phone || !code || !newPassword) {
    return NextResponse.json({ error: "missing_fields", message: "请填写完整" }, { status: 400 });
  }

  const pwdCheck = isValidPassword(newPassword);
  if (!pwdCheck.ok) {
    return NextResponse.json({ error: "invalid_password", message: pwdCheck.reason }, { status: 400 });
  }

  const token = await prisma.passwordResetToken.findFirst({
    where: { phone, status: "pending" },
    orderBy: { createdAt: "desc" },
  });

  if (!token) {
    return NextResponse.json(
      { error: "token_not_found", message: "重置码不存在或已失效, 请重新申请" },
      { status: 404 }
    );
  }

  if (token.expiresAt.getTime() < Date.now()) {
    await prisma.passwordResetToken.update({
      where: { id: token.id },
      data: { status: "expired" },
    });
    return NextResponse.json(
      { error: "token_expired", message: "重置码已过期, 请重新申请" },
      { status: 400 }
    );
  }

  if (token.attempts >= MAX_ATTEMPTS) {
    await prisma.passwordResetToken.update({
      where: { id: token.id },
      data: { status: "cancelled" },
    });
    return NextResponse.json(
      { error: "too_many_attempts", message: "错误次数过多, 请重新申请重置码" },
      { status: 400 }
    );
  }

  if (token.codeHash !== hashCode(code)) {
    const attempts = token.attempts + 1;
    await prisma.passwordResetToken.update({
      where: { id: token.id },
      data: { attempts },
    });
    return NextResponse.json(
      {
        error: "invalid_code",
        message: `重置码不正确 (还可尝试 ${MAX_ATTEMPTS - attempts} 次)`,
      },
      { status: 400 }
    );
  }

  const user = await prisma.user.findUnique({ where: { phone } });
  if (!user) {
    return NextResponse.json({ error: "user_not_found", message: "该手机号未注册" }, { status: 404 });
  }

  const passwordHash = hashPassword(newPassword);
  await prisma.$transaction([
    prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        mustChangePassword: true,
        lastPasswordChangeAt: new Date(),
      },
    }),
    prisma.passwordResetToken.update({
      where: { id: token.id },
      data: { status: "used", usedAt: new Date() },
    }),
  ]);

  return NextResponse.json({ ok: true, mustChangePassword: true });
}
