// AI Hunter · 删除单个附件 API (v0.7.31 新增)
// DELETE /api/admin/candidates/[id]/attachments/[attId]
// 权限: requireBusinessUser (advisor/leader/boss, admin/finance 排除, 避免误删)

import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string; attId: string }>; }

export async function DELETE(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = await requireBusinessUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const att = await prisma.candidateAttachment.findUnique({
    where: { id: params.attId },
    select: { id: true, candidateId: true, storageKey: true, storageBackend: true, filename: true, type: true },
  });
  if (!att) {
    return NextResponse.json({ ok: false, error: "attachment_not_found" }, { status: 404 });
  }
  if (att.candidateId !== params.id) {
    return NextResponse.json({ ok: false, error: "candidate_mismatch", message: "附件不属于该候选人" }, { status: 400 });
  }

  // 1. 删 DB 记录
  await prisma.candidateAttachment.delete({ where: { id: att.id } });

  // 2. 删存储 (失败不回滚 DB, 但记录日志)
  try {
    const storage = getStorage();
    await storage.delete(att.storageKey);
  } catch (e: any) {
    console.error(`[attachment delete] storage delete failed (DB 已删, 留孤儿文件):`, e?.message);
  }

  return NextResponse.json({
    ok: true,
    removed: {
      id: att.id,
      type: att.type,
      filename: att.filename,
    },
  });
}
