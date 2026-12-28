// AI Hunter · v0.7.30.5 重新解析 PDF API
// POST /api/admin/candidates/[id]/re-parse-pdf
// 入参: multipart/form-data, file 字段 (PDF/DOCX 二进制)
// 流程:
//   1. 鉴权 (requireBusinessUser - 顾问/leader/boss 可改)
//   2. 解析 multipart 拿 file (PDF/DOCX, ≤ 5MB)
//   3. 调 pdf-parse / mammoth 提纯文字
//   4. prisma candidate.update rawResumeText = 提取的文字
//   5. 返回 { ok, rawResumeText, charCount, parsedAt }
// 用途:
//   - 老数据脏 (rawResumeText 是 JSON 包装占位符) 时让顾问重新上传 PDF
//   - PDF 升级 (新版简历) 后重新解析
//   - 比走 /api/resume/parse + 重建候选人更轻量, 不影响 30 字段

import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { extractPdfText, extractDocxText } from "@/lib/resume-parser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60; // PDF 解析一般 < 5s, 给 60s 兜底

interface RouteParams {
  params: Promise<{ id: string }>;
}

const MAX_BYTES = 5 * 1024 * 1024; // 5MB
const ALLOWED_MIME = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // 1. 鉴权
  let user;
  try {
    user = await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2. 校验候选人存在
  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: { id: true, name: true, workspaceId: true },
  });
  if (!candidate) {
    return NextResponse.json(
      { ok: false, error: "candidate_not_found", message: `候选人 ${params.id} 不存在` },
      { status: 404 }
    );
  }

  // 3. 解析 multipart
  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "invalid_form", message: `multipart 解析失败: ${e?.message || String(e)}` },
      { status: 400 }
    );
  }

  const file = formData.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json(
      { ok: false, error: "missing_file", message: "需要 file 字段 (PDF/DOCX 二进制)" },
      { status: 400 }
    );
  }

  const blob = file as File;
  if (blob.size === 0) {
    return NextResponse.json(
      { ok: false, error: "empty_file", message: "文件为空" },
      { status: 400 }
    );
  }
  if (blob.size > MAX_BYTES) {
    return NextResponse.json(
      { ok: false, error: "file_too_large", message: `文件大小 ${(blob.size / 1024 / 1024).toFixed(2)}MB 超 5MB` },
      { status: 413 }
    );
  }

  // 4. 校验类型 (按扩展名, mime 可能不靠谱)
  const fileName = blob.name || "upload";
  const lowerName = fileName.toLowerCase();
  let kind: "pdf" | "docx" | "unknown" = "unknown";
  if (lowerName.endsWith(".pdf") || blob.type === "application/pdf") kind = "pdf";
  else if (lowerName.endsWith(".docx") || blob.type.includes("officedocument.wordprocessingml")) kind = "docx";

  if (kind === "unknown") {
    return NextResponse.json(
      { ok: false, error: "unsupported_type", message: `仅支持 PDF/DOCX, 当前文件: ${fileName} (${blob.type || "未知类型"})` },
      { status: 400 }
    );
  }

  // 5. 调 pdf-parse / mammoth 提取
  const buf = Buffer.from(await blob.arrayBuffer());
  let extractedText = "";
  try {
    if (kind === "pdf") {
      extractedText = await extractPdfText(buf);
    } else {
      extractedText = await extractDocxText(buf);
    }
  } catch (e: any) {
    console.error(`[re-parse-pdf] extract ${kind} failed:`, e?.message || String(e));
    return NextResponse.json(
      { ok: false, error: "extract_failed", message: `${kind.toUpperCase()} 解析失败: ${(e?.message || String(e)).slice(0, 200)}` },
      { status: 500 }
    );
  }

  if (!extractedText || extractedText.trim().length < 10) {
    return NextResponse.json(
      { ok: false, error: "extract_empty", message: `PDF 解析出的文字太短 (${extractedText.length} 字), 可能是扫描版/图片 PDF, 请先 OCR` },
      { status: 422 }
    );
  }

  // 截断到 50k (跟 parseResumeFromInput 一致)
  const truncated = extractedText.slice(0, 50_000);

  // 6. 写回 rawResumeText
  try {
    const updated = await prisma.candidate.update({
      where: { id: candidate.id },
      data: { rawResumeText: truncated },
      select: { id: true, name: true, rawResumeText: true },
    });
    return NextResponse.json({
      ok: true,
      candidate: {
        id: updated.id,
        name: updated.name,
        rawResumeText: updated.rawResumeText,
        charCount: (updated.rawResumeText || "").length,
      },
      source: kind,
      filename: fileName,
      sizeBytes: blob.size,
      operatorId: (user as any)?.id,
      parsedAt: new Date().toISOString(),
    });
  } catch (e: any) {
    console.error(`[re-parse-pdf] prisma update failed:`, e?.message || String(e));
    return NextResponse.json(
      { ok: false, error: "db_update_failed", message: `数据库更新失败: ${(e?.message || String(e)).slice(0, 200)}` },
      { status: 500 }
    );
  }
}

export async function GET(_req: NextRequest, props: RouteParams) {
  const params = await props.params;
  return NextResponse.json({
    ok: true,
    name: "AI Hunter · 重新解析候选人简历",
    version: "0.7.30.5",
    method: "POST (multipart/form-data, file=<PDF/DOCX>)",
    params: { id: "候选人 ID (path param)" },
    limits: { maxBytes: MAX_BYTES, allowedMime: Array.from(ALLOWED_MIME) },
    purpose: "把候选人 rawResumeText 字段重写为 PDF/DOCX 提取的纯文字 (老数据脏时一键修复)",
  });
}
