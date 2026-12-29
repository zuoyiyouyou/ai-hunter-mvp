// AI Hunter · 候选人附件 API (v0.7.31 新增)
// GET  /api/admin/candidates/[id]/attachments  - 列表 (按 type 分组)
// POST /api/admin/candidates/[id]/attachments  - 上传 (multipart, field=file + field=type + field=notes?)
//
// 权限:
//   - GET  : requireUser (任何登录用户能看)
//   - POST : requireBusinessUser (advisor/leader/boss, admin/finance 排除)
//
// 存储: StorageAdapter (本地 fs MVP, v0.7.32 切 COS)
// 限制: ≤ 20MB (附件大文件), MIME 类型不限 (但前端会建议 PDF/Word/图片/音频)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { getStorage, buildAttachmentKey } from "@/lib/storage";
import { isAttachmentType, ATTACHMENT_TYPE_KEYS, getAttachmentTypeMeta } from "@/lib/attachment-types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

interface RouteParams { params: Promise<{ id: string }>; }

const MAX_BYTES = 20 * 1024 * 1024; // 20MB

export async function GET(_req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = requireUser(_req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: { id: true, name: true, workspaceId: true },
  });
  if (!candidate) {
    return NextResponse.json({ ok: false, error: "candidate_not_found" }, { status: 404 });
  }

  const list = await prisma.candidateAttachment.findMany({
    where: { candidateId: params.id },
    orderBy: [{ type: "asc" }, { uploadedAt: "desc" }],
  });

  // 按 type 分组, 客户端 UI 更好展示
  const grouped: Record<string, any[]> = {};
  for (const t of ATTACHMENT_TYPE_KEYS) grouped[t] = [];
  for (const att of list) {
    if (!grouped[att.type]) grouped[att.type] = [];
    grouped[att.type].push({
      id: att.id,
      type: att.type,
      typeLabel: getAttachmentTypeMeta(att.type).label,
      filename: att.filename,
      sizeBytes: att.sizeBytes,
      mimeType: att.mimeType,
      notes: att.notes,
      uploadedById: att.uploadedById,
      uploadedAt: att.uploadedAt,
      downloadUrl: `/api/admin/candidates/${params.id}/attachments/${att.id}/download`,
    });
  }

  return NextResponse.json({
    ok: true,
    candidateId: candidate.id,
    candidateName: candidate.name,
    total: list.length,
    grouped,
    flat: list.map((att) => ({
      id: att.id,
      type: att.type,
      typeLabel: getAttachmentTypeMeta(att.type).label,
      filename: att.filename,
      sizeBytes: att.sizeBytes,
      mimeType: att.mimeType,
      notes: att.notes,
      uploadedById: att.uploadedById,
      uploadedAt: att.uploadedAt,
      downloadUrl: `/api/admin/candidates/${params.id}/attachments/${att.id}/download`,
    })),
  });
}

export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = await requireBusinessUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: { id: true, name: true, workspaceId: true },
  });
  if (!candidate) {
    return NextResponse.json({ ok: false, error: "candidate_not_found", message: `候选人 ${params.id} 不存在` }, { status: 404 });
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: "invalid_form", message: `multipart 解析失败: ${e?.message || String(e)}` }, { status: 400 });
  }

  const file = formData.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json({ ok: false, error: "missing_file", message: "需要 file 字段" }, { status: 400 });
  }

  const blob = file as File;
  if (blob.size === 0) {
    return NextResponse.json({ ok: false, error: "empty_file", message: "文件为空" }, { status: 400 });
  }
  if (blob.size > MAX_BYTES) {
    return NextResponse.json({ ok: false, error: "file_too_large", message: `文件 ${(blob.size / 1024 / 1024).toFixed(2)}MB 超 20MB` }, { status: 413 });
  }

  // type 字段必填, 必须合法
  const typeRaw = formData.get("type");
  const type = typeof typeRaw === "string" ? typeRaw : "";
  if (!type) {
    return NextResponse.json({ ok: false, error: "missing_type", message: "需要 type 字段 (附件类型)" }, { status: 400 });
  }
  if (!isAttachmentType(type)) {
    return NextResponse.json({
      ok: false,
      error: "invalid_type",
      message: `不支持的附件类型: ${type}, 必须是 ${ATTACHMENT_TYPE_KEYS.join("|")} 之一`,
    }, { status: 400 });
  }

  const notes = (formData.get("notes") || "").toString().trim().slice(0, 500) || null;

  // 2026-12-29: 可选 reportId — 从推荐报告详情页上传时关联到该报告 (手动上传的已有报告附件也走这里)
  const reportIdRaw = formData.get("reportId");
  const reportId = typeof reportIdRaw === "string" && reportIdRaw.trim() ? reportIdRaw.trim() : null;
  if (reportId) {
    const rep = await prisma.fcgRecommendReport
      .findUnique({ where: { id: reportId }, select: { id: true, candidateId: true } })
      .catch(() => null);
    if (!rep) {
      return NextResponse.json(
        { ok: false, error: "report_not_found", message: `报告 ${reportId} 不存在` },
        { status: 404 },
      );
    }
    if (rep.candidateId !== candidate.id) {
      return NextResponse.json(
        { ok: false, error: "report_candidate_mismatch", message: "该报告不属于此候选人" },
        { status: 400 },
      );
    }
  }

  // 1. 写存储
  const storage = getStorage();
  const buf = Buffer.from(await blob.arrayBuffer());
  const key = buildAttachmentKey(candidate.id, type, blob.name || "unnamed");
  const putResult = await storage.put(key, buf, blob.type);

  // 2. 写 DB
  let created;
  try {
    created = await prisma.candidateAttachment.create({
      data: {
        candidateId: candidate.id,
        type,
        filename: blob.name || "unnamed",
        storageKey: putResult.key,
        storageBackend: storage.backend,
        sizeBytes: putResult.sizeBytes,
        mimeType: blob.type || null,
        uploadedById: (user as any)?.id || null,
        notes,
        reportId,
      },
    });
  } catch (e: any) {
    // DB 失败时回滚存储
    await storage.delete(key).catch(() => {});
    return NextResponse.json({ ok: false, error: "db_create_failed", message: e?.message || String(e) }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    attachment: {
      id: created.id,
      type: created.type,
      typeLabel: getAttachmentTypeMeta(created.type).label,
      filename: created.filename,
      sizeBytes: created.sizeBytes,
      mimeType: created.mimeType,
      notes: created.notes,
      reportId: created.reportId,
      uploadedById: created.uploadedById,
      uploadedAt: created.uploadedAt,
      downloadUrl: `/api/admin/candidates/${candidate.id}/attachments/${created.id}/download`,
    },
  });
}
