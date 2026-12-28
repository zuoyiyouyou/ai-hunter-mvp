// AI Hunter · 客户关注切换 (2026-12-28 品聘借鉴 · 客户模块)
// POST /api/advisor/clients/[id]/favorite
// Body: { favorite?: boolean } —— 传 boolean 直接设值; 不传则按当前值取反
// 鉴权: 已登录业务角色 (requireNonAdmin) + workspace 隔离

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const clientId = decodeURIComponent(params.id);

  let me;
  try {
    me = await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json({ ok: false, ...r.body }, { status: r.status });
    throw e;
  }

  let body: { favorite?: boolean } = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  if (body.favorite !== undefined && typeof body.favorite !== "boolean") {
    return NextResponse.json(
      { ok: false, error: "invalid_favorite", message: "favorite 必须是布尔值" },
      { status: 400 },
    );
  }

  try {
    const workspaceId = await resolveDefaultWorkspaceId();
    const client = await (prisma as any).client.findUnique({ where: { id: clientId } });
    if (!client || client.workspaceId !== workspaceId) {
      return NextResponse.json(
        { ok: false, error: "client_not_found", message: "客户不存在" },
        { status: 404 },
      );
    }
    const next = typeof body.favorite === "boolean" ? body.favorite : !Boolean(client.favorite);
    const updated = await (prisma as any).client.update({
      where: { id: clientId },
      data: { favorite: next },
      select: { id: true, favorite: true },
    });
    return NextResponse.json({
      ok: true,
      clientId: updated.id,
      favorite: Boolean(updated.favorite),
      by: me.id,
    });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "favorite_failed", message: e?.message || String(e) },
      { status: 500 },
    );
  }
}
