// AI Hunter · 管理员重置用户密码 API (v0.7.7.5)
// POST /api/admin/users/[id]/reset-password (admin only)
//   body: { newPassword }  // 不传则生成 8 位随机
//   200:  { ok: true, newPassword, mustChangePassword: true }
//   403/404
//
// 决策: admin 在 admin UI 点 "重置密码" → 后端生成新密码 (或 admin 自定) → UPDATE passwordHash + mustChangePassword=true
//       返明文密码给 admin 一次, 方便 admin 告知用户

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashPassword, isValidPassword } from "@/lib/auth";
import { randomBytes } from "crypto";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function generatePassword(): string {
  // 8 位字母+数字 (排除易混字符 0/O/1/l/I)
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let pwd = "";
  for (let i = 0; i < 8; i++) pwd += chars[bytes[i] % chars.length];
  return pwd;
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const userId = params.id;
  const user = await (prisma as any).user.findUnique({ where: { id: userId } });
  if (!user) {
    return NextResponse.json({ error: "not_found", message: "用户不存在" }, { status: 404 });
  }

  // 解析 body (可选 newPassword)
  let newPassword: string | undefined;
  try {
    const body = await req.json();
    if (typeof body?.newPassword === "string" && body.newPassword.length > 0) {
      const check = isValidPassword(body.newPassword);
      if (!check.ok) {
        return NextResponse.json({ error: "invalid_password", message: check.reason }, { status: 400 });
      }
      newPassword = body.newPassword;
    }
  } catch {
    // 没 body 走随机
  }

  if (!newPassword) {
    newPassword = generatePassword();
  }

  const passwordHash = hashPassword(newPassword);
  await (prisma as any).user.update({
    where: { id: userId },
    data: { passwordHash, mustChangePassword: true, lastPasswordChangeAt: null },
  });

  return NextResponse.json({
    ok: true,
    userId,
    newPassword,  // 返明文给 admin 一次
    mustChangePassword: true,
  });
}
