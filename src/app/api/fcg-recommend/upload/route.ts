// AI Hunter · 推荐报告 手动上传已有报告 (2026-12-29)
//
// POST /api/fcg-recommend/upload  (multipart/form-data)
//   fields: candidateId (必填), projectId?, clientName?, jobTitle?, notes?
//   files : file (可传多个, 每个 ≤ 20MB, 最多 5 个)
//   → 创建 source="manual" 的 FcgRecommendReport + 文件写入候选人附件 (type=recommendation) 并关联 reportId
//   → 返回 { ok, reportId } 前端跳报告详情页
//
// 背景: AI 生成只是推荐报告的一种来源。顾问也可以直接把做好的推荐报告 (Word / PDF)
//   录入系统, 走同样的报告列表 / 详情页 / 登记推荐 / 审核反馈流程。
//
// 手动报告约定:
//   - source = "manual"; sections 存 "{}" 占位 (无 7 段结构)
//   - overallScore / matchScore / confidence / strengths / concerns 均为 null
//   - recommendation = "manual" (占位, 不参与 AI 推荐结论展示/统计)
//   - model = "manual"; promptTokens / completionTokens / durationMs = 0
//
// 鉴权: requireBusinessUser (与候选人附件上传一致: advisor / leader / boss)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { getStorage, buildAttachmentKey } from "@/lib/storage";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { normalizeReviewStatus } from "@/lib/review-shared";
import { REPORT_SOURCE_MANUAL, MANUAL_RECOMMENDATION } from "@/lib/fcg-recommend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_FILE_BYTES = 20 * 1024 * 1024; // 与候选人附件接口一致 ≤ 20MB
const MAX_FILES = 5;

export async function POST(req: NextRequest) {
  let user;
  try {
    user = await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "invalid_form", message: `multipart 解析失败: ${e?.message || String(e)}` },
      { status: 400 },
    );
  }

  const candidateId = (formData.get("candidateId") || "").toString().trim();
  if (!candidateId) {
    return NextResponse.json(
      { ok: false, error: "missing_candidateId", message: "candidateId 必填" },
      { status: 400 },
    );
  }

  const candidate = await prisma.candidate
    .findUnique({
      where: { id: candidateId },
      select: { id: true, name: true, workspaceId: true },
    })
    .catch(() => null);
  if (!candidate) {
    return NextResponse.json(
      { ok: false, error: "candidate_not_found", message: `候选人 ${candidateId} 不存在` },
      { status: 404 },
    );
  }

  // 关联项目 (可选): 校验存在 + 审核状态 (与 AI 生成接口同一口径)
  const projectIdRaw = (formData.get("projectId") || "").toString().trim();
  const projectId = projectIdRaw || null;
  let projectClientName = "";
  let projectTitle = "";
  if (projectId) {
    const proj = await prisma.project
      .findUnique({
        where: { id: projectId },
        select: { id: true, title: true, reviewStatus: true, client: { select: { name: true } } },
      })
      .catch(() => null);
    if (!proj) {
      return NextResponse.json(
        { ok: false, error: "project_not_found", message: `项目 ${projectId} 不存在` },
        { status: 404 },
      );
    }
    if (normalizeReviewStatus(proj.reviewStatus) !== "approved") {
      return NextResponse.json(
        {
          ok: false,
          error: "project_not_approved",
          message: `项目「${proj.title}」尚未通过审核，审核通过后才能继续操作`,
        },
        { status: 409 },
      );
    }
    projectTitle = proj.title || "";
    projectClientName = proj.client?.name || "";
  }

  // 文件 (至少 1 个, 最多 5 个, 每个 ≤ 20MB)
  const rawFiles = formData.getAll("file").filter((f): f is File => typeof f !== "string");
  const files = rawFiles.filter((f) => f.size > 0);
  if (files.length === 0) {
    return NextResponse.json(
      { ok: false, error: "missing_file", message: "请选择要上传的推荐报告文件 (file 字段)" },
      { status: 400 },
    );
  }
  if (files.length > MAX_FILES) {
    return NextResponse.json(
      { ok: false, error: "too_many_files", message: `最多上传 ${MAX_FILES} 个文件` },
      { status: 400 },
    );
  }
  for (const f of files) {
    if (f.size > MAX_FILE_BYTES) {
      return NextResponse.json(
        {
          ok: false,
          error: "file_too_large",
          message: `文件「${f.name || "未命名"}」${(f.size / 1024 / 1024).toFixed(2)}MB 超过 20MB`,
        },
        { status: 413 },
      );
    }
  }

  // 客户名 / 岗位可选; 未填用关联项目的客户名 / 岗位名兜底
  const clientName = ((formData.get("clientName") || "").toString().trim() || projectClientName).slice(0, 100);
  const jobTitle = ((formData.get("jobTitle") || "").toString().trim() || projectTitle).slice(0, 100);
  const notes = (formData.get("notes") || "").toString().trim().slice(0, 500) || null;

  // workspaceId: 偏 user 的 workspaceId, 兜底默认工作区 (与 AI 生成接口一致)
  const u = await prisma.user
    .findUnique({ where: { id: user.id }, select: { workspaceId: true } })
    .catch(() => null);
  const workspaceId = u?.workspaceId || (await resolveDefaultWorkspaceId());

  const title = clientName
    ? `${clientName} · ${candidate.name} 推荐报告`
    : `${candidate.name} 推荐报告`;

  // 1. 先建报告记录 (拿到 reportId 给附件关联)
  let report;
  try {
    report = await prisma.fcgRecommendReport.create({
      data: {
        candidateId: candidate.id,
        projectId,
        clientName,
        jobTitle,
        title,
        sections: "{}",
        source: REPORT_SOURCE_MANUAL,
        overallScore: null,
        matchScore: null,
        recommendation: MANUAL_RECOMMENDATION,
        confidence: null,
        strengths: null,
        concerns: null,
        model: MANUAL_RECOMMENDATION,
        promptTokens: 0,
        completionTokens: 0,
        durationMs: 0,
        createdById: user.id,
        workspaceId,
      },
    });
  } catch (e: any) {
    console.error("[api/fcg-recommend/upload] create report failed:", e);
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message || "创建报告失败" },
      { status: 500 },
    );
  }

  // 2. 文件写存储 + 写候选人附件 (type=recommendation, reportId 关联报告)
  const storage = getStorage();
  const createdKeys: string[] = [];
  const createdAttachmentIds: string[] = [];
  try {
    for (const f of files) {
      const buf = Buffer.from(await f.arrayBuffer());
      const filename = (f.name || "推荐报告").slice(0, 200);
      const key = buildAttachmentKey(candidate.id, "recommendation", filename);
      const put = await storage.put(key, buf, f.type || undefined);
      createdKeys.push(key);
      const att = await prisma.candidateAttachment.create({
        data: {
          candidateId: candidate.id,
          type: "recommendation",
          filename,
          storageKey: put.key,
          storageBackend: storage.backend,
          sizeBytes: put.sizeBytes,
          mimeType: f.type || null,
          uploadedById: user.id,
          notes,
          reportId: report.id,
        },
      });
      createdAttachmentIds.push(att.id);
    }
  } catch (e: any) {
    // 回滚: 删已建附件 (DB + 存储) + 删报告
    for (const id of createdAttachmentIds) {
      await prisma.candidateAttachment.delete({ where: { id } }).catch(() => {});
    }
    for (const key of createdKeys) {
      await storage.delete(key).catch(() => {});
    }
    await prisma.fcgRecommendReport.delete({ where: { id: report.id } }).catch(() => {});
    console.error("[api/fcg-recommend/upload] save attachments failed:", e);
    return NextResponse.json(
      { ok: false, error: "upload_failed", message: e?.message || "上传推荐报告失败" },
      { status: 500 },
    );
  }

  return NextResponse.json({
    ok: true,
    reportId: report.id,
    title: report.title,
    attachmentCount: createdAttachmentIds.length,
  });
}
