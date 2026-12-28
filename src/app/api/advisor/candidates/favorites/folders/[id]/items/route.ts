// AI Hunter · 人才收藏夹条目 API (2026-12-28 品聘借鉴 第 1 项)
// POST   /api/advisor/candidates/favorites/folders/[id]/items —— { candidateIds: string[] } 加入收藏夹
// DELETE /api/advisor/candidates/favorites/folders/[id]/items —— { candidateIds: string[] } 移出收藏夹
//
// 权限: owner 或 已共享 (team/all) 收藏夹的协作者 (canEditFolderItems); 别人私有的不能动

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { canEditFolderItems } from "@/app/advisor/candidates/candidate-list-utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function resolveWorkspaceId(userId: string): Promise<string> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { workspaceId: true } });
  return u?.workspaceId ?? (await resolveDefaultWorkspaceId());
}

function parseIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.map((x) => String(x ?? "").trim()).filter(Boolean)));
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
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
  if (!canEditFolderItems(folder, user.id)) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }

  let body: { candidateIds?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const candidateIds = parseIds(body.candidateIds);
  if (candidateIds.length === 0) {
    return NextResponse.json({ ok: false, error: "missing_candidate_ids" }, { status: 400 });
  }

  // 只接受当前 workspace 里存在的候选人
  const valid = await prisma.candidate.findMany({
    where: { id: { in: candidateIds }, workspaceId },
    select: { id: true },
  });
  const validIds = valid.map((c) => c.id);

  const existing = await prisma.candidateFavoriteItem.findMany({
    where: { folderId: folder.id, candidateId: { in: validIds } },
    select: { candidateId: true },
  });
  const existingSet = new Set(existing.map((e) => e.candidateId));

  let added = 0;
  for (const candidateId of validIds) {
    if (existingSet.has(candidateId)) continue;
    try {
      await prisma.candidateFavoriteItem.create({
        data: { workspaceId, folderId: folder.id, candidateId, addedById: user.id },
      });
      added += 1;
    } catch {
      // 并发下唯一约束冲突: 视为已存在, 跳过
    }
  }

  return NextResponse.json({
    ok: true,
    added,
    skipped: validIds.length - added,
    notFound: candidateIds.length - validIds.length,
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
  if (!canEditFolderItems(folder, user.id)) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }

  let body: { candidateIds?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const candidateIds = parseIds(body.candidateIds);
  if (candidateIds.length === 0) {
    return NextResponse.json({ ok: false, error: "missing_candidate_ids" }, { status: 400 });
  }

  const del = await prisma.candidateFavoriteItem.deleteMany({
    where: { folderId: folder.id, candidateId: { in: candidateIds } },
  });

  return NextResponse.json({ ok: true, removed: del.count });
}
