// AI Hunter · /api/settings/params (v0.8.11 参考同类 ATS)
// 系统参数 4 类字典 (industry / function / level / city) + 树状结构
// GET    /api/settings/params?category=industry  列表
// POST   /api/settings/params                     新增节点
// PUT    /api/settings/params/[id]                改 (status / nameZh / nameEn / order / parentId / isLeaf)
// DELETE /api/settings/params/[id]                删 (无子节点才能删)
//
// 鉴权: admin + boss 可写, 其他只读

import { NextRequest } from "next/server";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRITABLE_ROLES = new Set(["admin", "boss"]);

const VALID_CATEGORIES = new Set(["industry", "function", "level", "city"]);

export async function GET(req: NextRequest) {
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }

  const url = new URL(req.url);
  const category = url.searchParams.get("category");

  // 不指定 category 返所有 (按 category 分组)
  if (!category) {
    const all = await prisma.dictionary.findMany({
      orderBy: [{ category: "asc" }, { order: "asc" }, { code: "asc" }],
    });
    // 按 category 分组
    const grouped: Record<string, any[]> = {};
    for (const d of all) {
      if (!grouped[d.category]) grouped[d.category] = [];
      grouped[d.category].push(d);
    }
    return new Response(JSON.stringify({ grouped, count: all.length }), {
      status: 200,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }

  if (!VALID_CATEGORIES.has(category)) {
    return new Response(
      JSON.stringify({ error: "invalid_category", message: `category 必须是 ${[...VALID_CATEGORIES].join(" | ")}` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const items = await prisma.dictionary.findMany({
    where: { category },
    orderBy: [{ order: "asc" }, { code: "asc" }],
  });
  return new Response(JSON.stringify({ category, items, count: items.length }), {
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
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 角色可修改系统参数" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  let body: any;
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const category = String(body.category || "");
  if (!VALID_CATEGORIES.has(category)) {
    return new Response(
      JSON.stringify({ error: "invalid_category", message: `category 必须是 ${[...VALID_CATEGORIES].join(" | ")}` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  const code = String(body.code || "").trim().slice(0, 50);
  const nameZh = String(body.nameZh || "").trim().slice(0, 50);
  if (!/^[a-z0-9_]+$/i.test(code)) {
    return new Response(
      JSON.stringify({ error: "invalid_code", message: "code 必填且只能含字母/数字/下划线" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  if (!nameZh) {
    return new Response(
      JSON.stringify({ error: "invalid_nameZh", message: "中文名必填" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  const nameEn = body.nameEn ? String(body.nameEn).trim().slice(0, 50) : null;
  const order = typeof body.order === "number" ? Math.floor(body.order) : 0;
  const parentId = body.parentId ? String(body.parentId).slice(0, 50) : null;
  const isLeaf = body.isLeaf === undefined ? true : !!body.isLeaf;
  const status = body.status === "disabled" ? "disabled" : "enabled";

  // 查 code 是否已存在
  const exist = await prisma.dictionary.findUnique({
    where: { category_code: { category, code } },
  });
  if (exist) {
    return new Response(
      JSON.stringify({ error: "duplicate_code", message: `${category}/${code} 已存在` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // 验证 parentId 存在
  if (parentId) {
    const parent = await prisma.dictionary.findUnique({ where: { id: parentId } });
    if (!parent || parent.category !== category) {
      return new Response(
        JSON.stringify({ error: "invalid_parent", message: "parentId 不存在或 category 不匹配" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
  }

  const d = await prisma.dictionary.create({
    data: {
      id: `dict-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      category,
      parentId,
      code,
      nameZh,
      nameEn,
      order,
      isLeaf,
      status,
    },
  });
  return new Response(JSON.stringify({ ok: true, data: d }), { status: 200, headers: { "Content-Type": "application/json" } });
}
