// AI Hunter · 人才收藏夹单个 folder API (2026-12-28 品聘借鉴 第 1 项)
// PATCH  /api/advisor/candidates/favorites/folders/[id] —— 改名 / 改共享范围 / 移动 (仅 owner)
// DELETE /api/advisor/candidates/favorites/folders/[id] —— 删除 (仅 owner; 连同夹内条目)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import {
  normalizeShareScope,
  canManageFolder,
  canMoveFolderTo,
} from "@/app/advisor/candidates/candidate-list-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function resolveWorkspaceId(userId: string): Promise<string> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
  return u?.workspaceId ?? (await resolveDefaultWorkspaceId());
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { id } = await props.params;
  const folder = await prisma.candidateFavoriteFolder.findUnique({ where: { id } });
  if (!folder) return NextResponse.json({ ok: false, error: "folder_not_found" }, { status: 404 });

  const workspaceId = await resolveWorkspaceId(user.id);
  if (folder.workspaceId !== workspaceId) {
    return NextResponse.json({ ok: false, error: "folder_not_found" }, { status: 404 });
  }
  if (!canManageFolder(folder, user.id)) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }

  let body: { name?: unknown; shareScope?: unknown; parentId?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const data: { name?: string; shareScope?: string; parentId?: string | null } = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return NextResponse.json({ ok: false, error: "missing_name" }, { status: 400 });
    if (name.length > 60) return NextResponse.json({ ok: false, error: "name_too_long" }, { status: 400 });
    data.name = name;
  }
  if (body.shareScope !== undefined) data.shareScope = normalizeShareScope(body.shareScope);
  if (body.parentId !== undefined) {
    const nextParent = typeof body.parentId === "string" && body.parentId.trim() ? body.parentId.trim() : null;
    if (nextParent !== folder.parentId) {
      const all = await prisma.candidateFavoriteFolder.findMany({
        where: { workspaceId },
        select: { id: true, ownerId: true, parentId: true, shareScope: true },
      });
      if (nextParent && !all.some((f) => f.id === nextParent)) {
        return NextResponse.json({ ok: false, error: "parent_not_found" }, { status: 404 });
      }
      if (!canMoveFolderTo(all, folder.id, nextParent)) {
        return NextResponse.json({ ok: false, error: "invalid_parent" }, { status: 400 });
      }
      data.parentId = nextParent;
    }
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ ok: false, error: "nothing_to_update" }, { status: 400 });
  }

  const updated = await prisma.candidateFavoriteFolder.update({ where: { id: folder.id }, data });
  return NextResponse.json({
    ok: true,
    folder: {
      id: updated.id,
      name: updated.name,
      ownerId: updated.ownerId,
      parentId: updated.parentId,
      shareScope: updated.shareScope,
    },
  });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { id } = await props.params;
  const folder = await prisma.candidateFavoriteFolder.findUnique({ where: { id } });
  if (!folder) return NextResponse.json({ ok: false, error: "folder_not_found" }, { status: 404 });

  const workspaceId = await resolveWorkspaceId(user.id);
  if (folder.workspaceId !== workspaceId) {
    return NextResponse.json({ ok: false, error: "folder_not_found" }, { status: 404 });
  }
  if (!canManageFolder(folder, user.id)) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }

  await prisma.candidateFavoriteItem.deleteMany({ where: { folderId: folder.id } });
  await prisma.candidateFavoriteFolder.updateMany({
    where: { workspaceId, parentId: folder.id },
    data: { parentId: null },
  });
  await prisma.candidateFavoriteFolder.delete({ where: { id: folder.id } });

  return NextResponse.json({ ok: true });
}
