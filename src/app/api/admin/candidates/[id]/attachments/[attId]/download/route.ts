// AI Hunter · 下载附件 API (v0.7.31 新增)
// GET /api/admin/candidates/[id]/attachments/[attId]/download
// 权限: requireUser (任何登录用户能下载, 用于简历分享/转发场景)
//
// 流程:
//   1. 校验附件存在 + candidateId 匹配
//   2. 读 storage key 拿到 Buffer
//   3. 返 Response (正确 Content-Type + Content-Disposition: attachment; filename*=UTF-8''xxx)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { getStorage } from "@/lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string; attId: string }>; }

export async function GET(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const att = await prisma.candidateAttachment.findUnique({
    where: { id: params.attId },
    select: {
      id: true, candidateId: true, filename: true, mimeType: true,
      storageKey: true, storageBackend: true, type: true, sizeBytes: true,
    },
  });
  if (!att) {
    return NextResponse.json({ ok: false, error: "attachment_not_found" }, { status: 404 });
  }
  if (att.candidateId !== params.id) {
    return NextResponse.json({ ok: false, error: "candidate_mismatch" }, { status: 400 });
  }

  let buf: Buffer;
  try {
    const storage = getStorage();
    buf = await storage.get(att.storageKey);
  } catch (e: any) {
    if (e?.code === "ENOENT") {
      return NextResponse.json({ ok: false, error: "file_missing", message: "存储文件丢失 (可能磁盘清理/迁移造成)" }, { status: 410 });
    }
    return NextResponse.json({ ok: false, error: "storage_failed", message: e?.message || String(e) }, { status: 500 });
  }

  // Content-Disposition: filename*=UTF-8''<encoded> (RFC 5987, 支持中文)
  const encoded = encodeURIComponent(att.filename);
  const headers = new Headers();
  headers.set("content-type", att.mimeType || "application/octet-stream");
  headers.set("content-disposition", `attachment; filename="${att.filename.replace(/[^\w.\-]/g, "_")}"; filename*=UTF-8''${encoded}`);
  headers.set("content-length", String(buf.length));
  headers.set("cache-control", "private, max-age=3600");

  return new NextResponse(new Uint8Array(buf), { status: 200, headers });
}
