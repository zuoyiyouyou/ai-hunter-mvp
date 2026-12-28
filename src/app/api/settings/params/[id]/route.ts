// AI Hunter · /api/settings/params/[id] (v0.8.11)
// 改 (PUT) / 删 (DELETE) 字典节点
// 删时检查无子节点, 有子节点返 400 has_children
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
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 角色可修改系统参数" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  const id = params.id;
  const existing = await prisma.dictionary.findUnique({ where: { id } });
  if (!existing) {
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }

  let body: any;
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const updateData: any = {};
  if (typeof body.nameZh === "string") updateData.nameZh = body.nameZh.slice(0, 50);
  if (typeof body.nameEn === "string" || body.nameEn === null) updateData.nameEn = body.nameEn ? body.nameEn.slice(0, 50) : null;
  if (typeof body.order === "number") updateData.order = Math.floor(body.order);
  if (typeof body.isLeaf === "boolean") updateData.isLeaf = body.isLeaf;
  if (typeof body.status === "string" && (body.status === "enabled" || body.status === "disabled")) {
    updateData.status = body.status;
  }
  if (body.parentId !== undefined) {
    if (body.parentId === null || body.parentId === "") {
      updateData.parentId = null;
    } else {
      const parent = await prisma.dictionary.findUnique({ where: { id: body.parentId } });
      if (!parent || parent.category !== existing.category) {
        return new Response(
          JSON.stringify({ error: "invalid_parent", message: "parentId 不存在或 category 不匹配" }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      updateData.parentId = body.parentId;
    }
  }

  const d = await prisma.dictionary.update({ where: { id }, data: updateData });
  return new Response(JSON.stringify({ ok: true, data: d }), { status: 200, headers: { "Content-Type": "application/json" } });
}

export async function DELETE(_req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!WRITABLE_ROLES.has(session.role)) {
    return new Response(
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 角色可删除系统参数" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  const id = params.id;
  const existing = await prisma.dictionary.findUnique({ where: { id } });
  if (!existing) {
    return new Response(JSON.stringify({ error: "not_found" }), { status: 404, headers: { "Content-Type": "application/json" } });
  }

  // 查子节点
  const children = await prisma.dictionary.count({ where: { parentId: id } });
  if (children > 0) {
    return new Response(
      JSON.stringify({ error: "has_children", message: `该节点有 ${children} 个子节点, 请先删子节点` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  await prisma.dictionary.delete({ where: { id } });
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } });
}
