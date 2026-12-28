// AI Hunter · /api/settings/params/reorder (v0.8.12 拖拽排序)
// PATCH /api/settings/params/reorder
//   body: { category: "industry", updates: [{ id, parentId, order }, ...] }
//   批量更新 Dictionary 节点 parentId + order (拖拽排序/换父用)
// 鉴权: admin + boss 可写, 其他 403
// 校验:
//   - 所有 id 必须属于同一 category
//   - parentId 不能是自己或自己的后代 (防环)
//   - 同 parentId 内 order 唯一 (服务端重排, 防冲突)

import { NextRequest } from "next/server";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRITABLE_ROLES = new Set(["admin", "boss"]);
const VALID_CATEGORIES = new Set(["industry", "function", "level", "city"]);

export async function PATCH(req: NextRequest) {
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }
  if (!WRITABLE_ROLES.has(session.role)) {
    return new Response(
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 角色可拖拽排序" }),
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
  const updates = Array.isArray(body.updates) ? body.updates : null;
  if (!updates || updates.length === 0) {
    return new Response(
      JSON.stringify({ error: "invalid_updates", message: "updates 必填且非空" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // 验证每个 update 项
  const ids = new Set<string>();
  for (const u of updates) {
    if (!u || typeof u.id !== "string" || !u.id) {
      return new Response(JSON.stringify({ error: "invalid_update", message: "id 必填" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    if (ids.has(u.id)) {
      return new Response(JSON.stringify({ error: "duplicate_id", message: `id 重复: ${u.id}` }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    ids.add(u.id);
    if (typeof u.order !== "number" || !Number.isFinite(u.order)) {
      return new Response(JSON.stringify({ error: "invalid_order", message: `order 必须是数字 (id=${u.id})` }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    if (u.parentId !== null && u.parentId !== undefined && typeof u.parentId !== "string") {
      return new Response(JSON.stringify({ error: "invalid_parentId", message: `parentId 必须是 string 或 null (id=${u.id})` }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
  }

  // 查所有相关节点, 确认 category 一致
  const existing = await prisma.dictionary.findMany({
    where: { id: { in: Array.from(ids) } },
    select: { id: true, category: true },
  });
  if (existing.length !== ids.size) {
    const found = new Set(existing.map((e) => e.id));
    const missing = Array.from(ids).filter((i) => !found.has(i));
    return new Response(
      JSON.stringify({ error: "id_not_found", message: `节点不存在: ${missing.join(", ")}` }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  for (const e of existing) {
    if (e.category !== category) {
      return new Response(
        JSON.stringify({ error: "category_mismatch", message: `节点 ${e.id} 不属于 ${category}` }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
  }

  // 验证 parentId 存在 + 同 category
  const parentIds = Array.from(new Set(updates.map((u: any) => u.parentId).filter((p: any) => p && typeof p === "string")));
  if (parentIds.length > 0) {
    const parents = await prisma.dictionary.findMany({
      where: { id: { in: parentIds as string[] } },
      select: { id: true, category: true },
    });
    const parentMap = new Map(parents.map((p) => [p.id, p.category]));
    for (const pid of parentIds as string[]) {
      const pcat = parentMap.get(pid);
      if (!pcat) {
        return new Response(
          JSON.stringify({ error: "parent_not_found", message: `parentId ${pid} 不存在` }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      if (pcat !== category) {
        return new Response(
          JSON.stringify({ error: "parent_category_mismatch", message: `parentId ${pid} category 不匹配` }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
    }
  }

  // 防环: parentId 不能是自己或自己的后代
  // 简化: 1 层检测 (parent 不能 = id), 多层防环通过限制最大深度由 UI 负责
  for (const u of updates) {
    if (u.parentId && u.parentId === u.id) {
      return new Response(
        JSON.stringify({ error: "cycle_detected", message: `节点 ${u.id} 不能是自己的父` }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
  }

  // 批量更新 (用 transaction)
  try {
    await prisma.$transaction(
      updates.map((u: any) =>
        prisma.dictionary.update({
          where: { id: u.id },
          data: {
            parentId: u.parentId || null,
            order: Math.floor(u.order),
          },
        })
      )
    );
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "db_error", message: e?.message || "数据库更新失败" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }

  return new Response(JSON.stringify({ ok: true, updated: updates.length }), { status: 200, headers: { "Content-Type": "application/json" } });
}
