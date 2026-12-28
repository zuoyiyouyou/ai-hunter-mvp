// AI Hunter · 项目关注切换 API (2026-12-28, 品聘借鉴「我关注的项目」)
// POST /api/advisor/projects/[id]/favorite
//   body 可选 { favorite?: boolean } —— 传布尔值则显式设置; 不传则按当前值取反 (切换)
//   鉴权: 登录 session (getSessionFromCookiesAsync) + 项目可见性 (getProjectAccess, 同详情接口口径)
//   返回: { ok: true, projectId, favorite }

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getProjectAccess } from "@/lib/project-visibility";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;

  let session: Awaited<ReturnType<typeof getSessionFromCookiesAsync>> = null;
  try {
    session = await getSessionFromCookiesAsync();
  } catch {
    session = null;
  }
  if (!session) {
    return NextResponse.json({ ok: false, error: "unauthorized", message: "请先登录" }, { status: 401 });
  }

  // 2026-12-24 项目只对项目成员可见 (admin / isShared 例外) —— 复用统一可见性 helper
  const access = await getProjectAccess(session.id, params.id);
  if (!access.exists) {
    return NextResponse.json({ ok: false, error: "not_found", message: "项目不存在" }, { status: 404 });
  }
  if (!access.canView) {
    return NextResponse.json(
      { ok: false, error: "forbidden", message: "无权操作该项目（仅项目成员可见）" },
      { status: 403 }
    );
  }

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    body = {};
  }
  const explicit = typeof body?.favorite === "boolean" ? body.favorite : null;

  try {
    const current = await prisma.project.findUnique({
      where: { id: params.id },
      select: { favorite: true },
    });
    if (!current) {
      return NextResponse.json({ ok: false, error: "not_found", message: "项目不存在" }, { status: 404 });
    }
    const next = explicit !== null ? explicit : !Boolean(current.favorite);
    await prisma.project.update({
      where: { id: params.id },
      data: { favorite: next },
    });
    return NextResponse.json({ ok: true, projectId: params.id, favorite: next });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
