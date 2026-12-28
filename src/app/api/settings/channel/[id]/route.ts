// AI Hunter · /api/settings/channel/[id] (v0.8.10)
// 改 (PUT) / 删 (DELETE) 招聘渠道
// 内置渠道 (workspaceId=null) 不允许改/删, 只能改 status (disable 隐藏)
import { NextRequest } from "next/server";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRITABLE_ROLES = new Set(["admin", "boss"]);

export async function PUT(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!WRITABLE_ROLES.has(session.role)) {
    return new Response(
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 角色可修改招聘渠道" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  const id = params.id;
  const existing = await prisma.channel.findUnique({ where: { id } });
  if (!existing) {
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }

  let body: any;
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const updateData: any = {};
  // 内置渠道 (workspaceId=null) 只允许改 status
  const isBuiltin = existing.workspaceId === null;
  if (typeof body.status === "string" && (body.status === "enabled" || body.status === "disabled")) {
    updateData.status = body.status;
  }
  if (!isBuiltin) {
    if (typeof body.nameZh === "string") updateData.nameZh = body.nameZh.slice(0, 50);
    if (typeof body.nameEn === "string") updateData.nameEn = body.nameEn.slice(0, 50);
    if (typeof body.order === "number") updateData.order = Math.floor(body.order);
  } else {
    if (body.nameZh !== undefined || body.nameEn !== undefined || body.order !== undefined) {
      return new Response(
        JSON.stringify({ error: "builtin_readonly", message: "内置渠道只能改 status (启用/禁用)" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
  }

  const ch = await prisma.channel.update({ where: { id }, data: updateData });
  return new Response(JSON.stringify({ ok: true, data: ch }), { status: 200, headers: { "Content-Type": "application/json" } });
}

export async function DELETE(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!WRITABLE_ROLES.has(session.role)) {
    return new Response(
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 角色可删除招聘渠道" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  const id = params.id;
  const existing = await prisma.channel.findUnique({ where: { id } });
  if (!existing) {
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }
  if (existing.workspaceId === null) {
    return new Response(
      JSON.stringify({ error: "builtin_protected", message: "内置渠道不允许删除, 可改为 disabled 隐藏" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  await prisma.channel.delete({ where: { id } });
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
}
