// AI Hunter · /api/settings/channel (v0.8.10 参考同类 ATS)
// 招聘渠道字典, 给候选人 source 字段用
//
// GET    /api/settings/channel         列表 (内置 + workspace 自定义)
// POST   /api/settings/channel         新增 (admin + boss)
// PUT    /api/settings/channel/[id]    改
// DELETE /api/settings/channel/[id]    删
//
// 鉴权: admin + boss 可写, 其他只读

import { NextRequest } from "next/server";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRITABLE_ROLES = new Set(["admin", "boss"]);

async function getCurrentWorkspaceId(): Promise<string | null> {
  const ws = await prisma.workspace.findFirst({ select: { id: true } });
  return ws?.id || null;
}

export async function GET(_req: NextRequest) {
  const session = await getSessionFromCookiesAsync();
  if (!session) {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401, headers: { "Content-Type": "application/json" } });
  }

  // 返所有: workspaceId = null (内置) + workspaceId = 当前 workspace (自定义)
  // 按 order 升序, 同 order 按 code
  const channels = await prisma.channel.findMany({
    orderBy: [{ order: "asc" }, { code: "asc" }],
  });

  return new Response(JSON.stringify({ channels }), {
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
      JSON.stringify({ error: "forbidden", message: "仅 admin / boss 角色可修改招聘渠道" }),
      { status: 403, headers: { "Content-Type": "application/json" } }
    );
  }

  let body: any;
  try { body = await req.json(); } catch {
    return new Response(JSON.stringify({ error: "invalid_json" }), { status: 400, headers: { "Content-Type": "application/json" } });
  }

  const code = String(body.code || "").trim().slice(0, 50);
  const nameZh = String(body.nameZh || "").trim().slice(0, 50);
  const nameEn = String(body.nameEn || "").trim().slice(0, 50);
  if (!code || !/^[a-z0-9_]+$/i.test(code)) {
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
  if (!nameEn) {
    return new Response(
      JSON.stringify({ error: "invalid_nameEn", message: "英文名必填" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const workspaceId = await getCurrentWorkspaceId();
  const order = typeof body.order === "number" ? Math.floor(body.order) : 0;
  const status = body.status === "disabled" ? "disabled" : "enabled";

  const ch = await prisma.channel.create({
    data: {
      id: `ch-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      workspaceId,  // 当前 workspace 自定义
      code,
      nameZh,
      nameEn,
      status,
      order,
      createdBy: session.id,
    },
  });
  return new Response(JSON.stringify({ ok: true, data: ch }), { status: 200, headers: { "Content-Type": "application/json" } });
}
