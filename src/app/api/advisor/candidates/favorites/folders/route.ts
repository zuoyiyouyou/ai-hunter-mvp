// AI Hunter · 人才收藏夹 folders API (2026-12-28 品聘借鉴 第 1 项)
// GET  /api/advisor/candidates/favorites/folders —— 列出当前用户可见的收藏夹 (自己的 + 别人共享的)
// POST /api/advisor/candidates/favorites/folders —— 新建收藏夹 { name, parentId?, shareScope? }
//
// 鉴权: requireUser (任意已登录角色)
// 工作区: 当前用户 workspaceId (取不到回落 resolveDefaultWorkspaceId)
// 权限口径见 src/app/advisor/candidates/candidate-list-utils.ts (canViewFolder / canManageFolder)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { normalizeShareScope } from "@/app/advisor/candidates/candidate-list-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function resolveWorkspaceId(userId: string): Promise<string> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
  return u?.workspaceId ?? (await resolveDefaultWorkspaceId());
}

export async function GET(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const workspaceId = await resolveWorkspaceId(user.id);
  const rows = await prisma.candidateFavoriteFolder.findMany({
    where: {
      workspaceId,
      OR: [{ ownerId: user.id }, { shareScope: { in: ["team", "all"] } }],
    },
    orderBy: [{ createdAt: "asc" }],
  });

  const counts = await prisma.candidateFavoriteItem.groupBy({
    by: ["folderId"],
    where: { folderId: { in: rows.map((r) => r.id) } },
    _count: { _all: true },
  });
  const countByFolder = new Map<string, number>(
    counts.map((c) => [c.folderId, (c as { _count?: { _all?: number } })._count?._all ?? 0] as [string, number]),
  );

  const ownerIds = Array.from(new Set(rows.map((r) => r.ownerId)));
  const owners = ownerIds.length
    ? await prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true } })
    : [];
  const ownerName = new Map<string, string>(owners.map((u) => [u.id, u.name] as [string, string]));

  return NextResponse.json({
    ok: true,
    folders: rows.map((r) => ({
      id: r.id,
      name: r.name,
      ownerId: r.ownerId,
      ownerName: ownerName.get(r.ownerId) ?? "",
      parentId: r.parentId,
      shareScope: r.shareScope,
      itemCount: countByFolder.get(r.id) ?? 0,
      isOwner: r.ownerId === user.id,
      createdAt: r.createdAt,
    })),
  });
}

export async function POST(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: { name?: unknown; parentId?: unknown; shareScope?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const name = String(body.name ?? "").trim();
  if (!name) return NextResponse.json({ ok: false, error: "missing_name" }, { status: 400 });
  if (name.length > 60) return NextResponse.json({ ok: false, error: "name_too_long" }, { status: 400 });

  const workspaceId = await resolveWorkspaceId(user.id);
  const parentId = typeof body.parentId === "string" && body.parentId.trim() ? body.parentId.trim() : null;

  if (parentId) {
    const parent = await prisma.candidateFavoriteFolder.findUnique({ where: { id: parentId } });
    if (!parent || parent.workspaceId !== workspaceId) {
      return NextResponse.json({ ok: false, error: "parent_not_found" }, { status: 404 });
    }
    if (parent.ownerId !== user.id && parent.shareScope === "private") {
      return NextResponse.json({ ok: false, error: "parent_forbidden" }, { status: 403 });
    }
  }

  const shareScope = normalizeShareScope(body.shareScope);
  const created = await prisma.candidateFavoriteFolder.create({
    data: { workspaceId, name, ownerId: user.id, parentId, shareScope },
  });

  return NextResponse.json({
    ok: true,
    folder: {
      id: created.id,
      name: created.name,
      ownerId: created.ownerId,
      parentId: created.parentId,
      shareScope: created.shareScope,
      itemCount: 0,
      isOwner: true,
    },
  });
}
