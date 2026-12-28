// AI Hunter · 忘记密码 · 申请重置码 (2026-11-25 维护者拍板)
// POST /api/auth/forgot-password
//   body: { phone }
//   200:  { ok: true, message: "重置码已通过飞书发送给系统管理员, 15 分钟内有效" }
//   400:  { error: "missing_phone" | "invalid_phone" }
//   404:  { error: "user_not_found" }
//
// 决策:
//   - 重置码 6 位随机数字 (crypto.randomInt, 非 Math.random), 只存 sha256 (不存明文)
//   - 码通过飞书推给管理员 (feishu.ts 硬编码了管理员 openId)
//   - 响应绝不回传码本身 (防码被中间人截获)
//   - 15 分钟有效期, 同一手机号旧 pending 码作废 (只留最新一个)
//   - 手机号不存在 → 明确报错 (内部系统, 仅 1 个 user, 不做防枚举话术)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isValidPhone } from "@/lib/auth";
import { createHash, randomInt } from "crypto";
// 2026-11-25: 必须用 feishu-notify (直接调飞书 OpenAPI HTTP)
//   - feishu.ts 的 sendFeishuText 走 lark-cli, lh 端没装 lark-cli → 必然失败
//   - feishu-notify.ts 直接调 open.feishu.cn, 用 env 里的 APP_ID/SECRET
//     (next-server 启动时 Next.js 加载 .env.local, 该进程有 secret)
import { sendNotifyText } from "@/lib/feishu-notify";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CODE_TTL_MS = 15 * 60_000; // 15 分钟
const CODE_LENGTH = 6;
const RESEND_COOLDOWN_MS = 60_000; // 同手机号 60 秒内只能申请一次 (防刷飞书推送)

function hashCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

function genCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += String(randomInt(0, 10));
  return code;
}

/**
 * 脱敏: 把错误信息里的 6 位重置码替换掉
 * 2026-11-25 实战: 之前 lark-cli 报错把整条命令 (含明文码) 写进了 db note
 */
function sanitize(msg: string | undefined): string {
  if (!msg) return "未知错误";
  return msg
    .replace(/\b\d{6}\b/g, "******")
    .slice(0, 200);
}

export async function POST(req: NextRequest) {
  let body: { phone?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const phone = String(body.phone || "").trim();
  if (!phone) {
    return NextResponse.json({ error: "missing_phone", message: "请输入手机号" }, { status: 400 });
  }
  if (!isValidPhone(phone)) {
    return NextResponse.json({ error: "invalid_phone", message: "手机号格式错误" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { phone } });
  if (!user) {
    return NextResponse.json(
      { error: "user_not_found", message: "该手机号未注册, 请联系系统管理员" },
      { status: 404 }
    );
  }

  // 限速: 60 秒内重复申请直接拒 (防刷飞书推送骚扰)
  const recent = await prisma.passwordResetToken.findFirst({
    where: { phone, createdAt: { gte: new Date(Date.now() - RESEND_COOLDOWN_MS) } },
    orderBy: { createdAt: "desc" },
  });
  if (recent) {
    const waitSec = Math.max(
      1,
      Math.ceil((recent.createdAt.getTime() + RESEND_COOLDOWN_MS - Date.now()) / 1000)
    );
    return NextResponse.json(
      { error: "too_frequent", message: `请 ${waitSec} 秒后再试` },
      { status: 429 }
    );
  }

  // 同手机号旧的 pending 码作废 (只保留最新一个)
  await prisma.passwordResetToken.updateMany({
    where: { phone, status: "pending" },
    data: { status: "cancelled" },
  });

  const code = genCode();
  const now = new Date();
  const token = await prisma.passwordResetToken.create({
    data: {
      phone,
      codeHash: hashCode(code),
      status: "pending",
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    },
  });

  // 飞书推送给管理员 (失败不阻断流程)
  let delivered = false;
  let deliveryError: string | undefined;
  try {
    const minutes = Math.round(CODE_TTL_MS / 60_000);
    const text = [
      "🔐 AI Hunter 密码重置申请",
      `手机号: ${phone}`,
      `重置码: ${code}`,
      `有效期: ${minutes} 分钟`,
      "",
      "请把重置码告知申请人, 由其在登录页「忘记密码」处完成重置。",
      `(系统内部账号 ${user.name}, 申请单 ${token.id})`,
    ].join("\n");
    const r = await sendNotifyText(text);
    delivered = Boolean(r?.ok);
    if (!r?.ok) deliveryError = r?.error || "未知错误";
  } catch (e: any) {
    deliveryError = e?.message || String(e);
  }

  await prisma.passwordResetToken.update({
    where: { id: token.id },
    data: {
      deliveredBy: delivered ? "feishu" : "none",
      deliveredAt: delivered ? new Date() : null,
      note: delivered ? null : `飞书投递失败: ${sanitize(deliveryError)}`,
    },
  });

  return NextResponse.json({
    ok: true,
    message: delivered
      ? `重置码已通过飞书发送给系统管理员, ${Math.round(CODE_TTL_MS / 60_000)} 分钟内有效`
      : `重置码已生成 (${Math.round(CODE_TTL_MS / 60_000)} 分钟内有效), 但飞书投递失败, 请联系系统管理员`,
  });
}
