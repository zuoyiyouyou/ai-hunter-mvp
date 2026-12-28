// AI Hunter · /api/settings/users/[id] (v0.8.13)
// 改 (PUT) / 删 (DELETE) 用户
// 内置账号 (5 个 mock + user-default-001) 不允许删, 允许改 name/title/status
import { NextRequest } from "next/server";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRITABLE_ROLES = new Set(["admin", "boss"]);
const VALID_ROLES = new Set(["advisor", "leader", "boss", "admin", "finance"]);
const BUILTIN_USER_IDS = new Set(["u-1", "u-7", "u-8", "u-9", "u-10", "user-default-001"]);

export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!WRITABLE_ROLES.has(session.role)) {
    return new Response(
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 可修改用户" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  const id = params.id;
  const existing = await prisma.user.findUnique({ where: { id } });
  if (!existing) {
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }

  let body: any;
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const updateData: any = {};
  if (typeof body.name === "string") updateData.name = body.name.slice(0, 50);
  if (typeof body.title === "string" || body.title === null) updateData.title = body.title ? body.title.slice(0, 100) : null;
  if (typeof body.avatar === "string" || body.avatar === null) updateData.avatar = body.avatar ? body.avatar.slice(0, 50) : null;
  if (typeof body.role === "string") {
    if (!VALID_ROLES.has(body.role)) {
      return new Response(JSON.stringify({ error: "invalid_role", message: `role 必须是 ${[...VALID_ROLES].join(" | ")}` }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    updateData.role = body.role;
  }
  if (typeof body.status === "string" && ["active", "disabled", "locked"].includes(body.status)) {
    updateData.status = body.status;
  }
  if (body.mustChangePassword === true) updateData.mustChangePassword = true;
  if (body.mustChangePassword === false) updateData.mustChangePassword = false;

  // 防自降级: admin 不能把自己的 role 改成非 admin (避免锁死)
  if (existing.id === session.id && updateData.role && updateData.role !== "admin") {
    return new Response(
      JSON.stringify({ error: "self_demote", message: "不能修改自己的角色" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  // 防禁用自己
  if (existing.id === session.id && updateData.status === "disabled") {
    return new Response(
      JSON.stringify({ error: "self_disable", message: "不能禁用自己" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const u = await prisma.user.update({ where: { id }, data: updateData });
  return new Response(JSON.stringify({ ok: true, data: { id: u.id, name: u.name, role: u.role, status: u.status, mustChangePassword: u.mustChangePassword } }), { status: 200, headers: { "Content-Type": "application/json" } });
}

export async function DELETE(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!WRITABLE_ROLES.has(session.role)) {
    return new Response(
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 可删除用户" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  const id = params.id;
  if (BUILTIN_USER_IDS.has(id)) {
    return new Response(
      JSON.stringify({ error: "builtin_protected", message: "内置账号不允许删除, 可改为 disabled 状态" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  if (id === session.id) {
    return new Response(
      JSON.stringify({ error: "self_delete", message: "不能删除自己" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const existing = await prisma.user.findUnique({ where: { id } });
  if (!existing) {
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }

  // 检查关联: user 有关联 okrs/projects/candidates 时不允许删
  const [okrs, projects, candidates] = await Promise.all([
    prisma.okr.count({ where: { userId: id } }),
    prisma.project.count({ where: { OR: [{ ownerId: id }, { mainConsultantId: id }] } }),
    prisma.candidate.count({ where: { ownerId: id } }),
  ]);
  if (okrs + projects + candidates > 0) {
    return new Response(
      JSON.stringify({ error: "has_relations", message: `用户有关联数据 (okr=${okrs}, project=${projects}, candidate=${candidates}), 改为 disabled 而非删除` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  await prisma.user.delete({ where: { id } });
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
}
