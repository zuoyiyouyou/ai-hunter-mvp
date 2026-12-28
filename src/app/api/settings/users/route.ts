// AI Hunter · /api/settings/users (v0.8.13 参考同类 ATS)
// 用户管理 UI 后端 (admin 增删改, 启禁用)
//
// GET    /api/settings/users                 列表
// POST   /api/settings/users                 新增 (admin + boss)
// PUT    /api/settings/users/[id]            改 (角色/启禁用/title/name)
// DELETE /api/settings/users/[id]            删 (仅自定义可删, 5 个 mock + user-default-001 不允许)
//
// 鉴权: admin + boss 可写, advisor/leader 可读

import { NextRequest } from "next/server";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { scryptSync, randomBytes } from "crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRITABLE_ROLES = new Set(["admin", "boss"]);
const VALID_ROLES = new Set(["advisor", "leader", "boss", "admin", "finance"]);
// 内置账号 (维护者 5 角色 + user-default-001 共 6 个), 不允许删
const BUILTIN_USER_IDS = new Set(["u-1", "u-7", "u-8", "u-9", "u-10", "user-default-001"]);

async function getCurrentWorkspaceId(): Promise<string | null> {
  const ws = await prisma.workspace.findFirst({ select: { id: true } });
  return ws?.id || null;
}

export async function GET(_req: NextRequest) {
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }

  const users = await prisma.user.findMany({
    select: {
      id: true, email: true, name: true, role: true, title: true, avatar: true,
      phone: true, status: true, mustChangePassword: true,
      createdAt: true, updatedAt: true, managerId: true,
    },
    orderBy: [{ role: "asc" }, { createdAt: "asc" }],
  });

  return new Response(JSON.stringify({ users, count: users.length }), {
    status: 200,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function POST(req: NextRequest) {
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!WRITABLE_ROLES.has(session.role)) {
    return new Response(
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 可创建用户" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  let body: any;
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const name = String(body.name || "").trim().slice(0, 50);
  const email = String(body.email || "").trim().toLowerCase().slice(0, 100);
  const phone = String(body.phone || "").trim().slice(0, 20);
  const password = String(body.password || "");
  const role = String(body.role || "advisor");
  const title = body.title ? String(body.title).trim().slice(0, 100) : null;
  const avatar = body.avatar ? String(body.avatar).slice(0, 50) : null;

  if (!name) {
    return new Response(JSON.stringify({ error: "invalid_name", message: "姓名必填" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return new Response(JSON.stringify({ error: "invalid_email", message: "邮箱格式错误" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }
  if (!/^1[3-9]\d{9}$/.test(phone)) {
    return new Response(JSON.stringify({ error: "invalid_phone", message: "手机号格式错误 (11 位 1[3-9]xxxxxxx)" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }
  if (password.length < 6 || password.length > 64) {
    return new Response(JSON.stringify({ error: "invalid_password", message: "密码长度 6-64 位" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }
  if (!VALID_ROLES.has(role)) {
    return new Response(JSON.stringify({ error: "invalid_role", message: `role 必须是 ${[...VALID_ROLES].join(" | ")}` }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  // 查 email/phone 重复
  const exist = await prisma.user.findFirst({
    where: { OR: [{ email }, { phone }] },
  });
  if (exist) {
    return new Response(JSON.stringify({ error: "duplicate", message: `email 或 phone 已被使用` }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) {
    return new Response(JSON.stringify({ error: "no_workspace" }), { status: 500, headers: { "Content-Type": "application/json" } });
  }

  // 跟 src/lib/auth.ts hashPassword 一致: Buffer salt + 显式 scrypt 参数
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const passwordHash = `$scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;

  const id = `u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const u = await prisma.user.create({
    data: {
      id, name, email, phone, role, title, avatar,
      workspaceId, passwordHash,
      mustChangePassword: true,  // 首次登录强制改密
    },
    select: { id: true, name: true, email: true, phone: true, role: true, status: true, mustChangePassword: true },
  });
  return new Response(JSON.stringify({ ok: true, data: u }), { status: 200, headers: { "Content-Type": "application/json" } });
}
