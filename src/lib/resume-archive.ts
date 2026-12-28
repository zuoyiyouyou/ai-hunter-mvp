// AI Hunter · 简历归档助手 (2026-12-22 品聘借鉴)
//
// 品聘批量导入「重复简历」有三种策略 (不入库 / 替换且旧简历存附件 / 重复存成附件)。
// 我们的 ingest 各分支已将旧 rawResumeText 压进 rawResumeHistory, 这里再补一份
// 可下载的 CandidateAttachment (文本文件), 让旧简历在附件区可见/可导出。

import { prisma } from "@/lib/prisma";
import { getStorage, buildAttachmentKey } from "@/lib/storage";

/**
 * 把一段简历原文存成 txt 附件挂到候选人名下。
 * 失败不抛 (归档失败不能阻塞入库主流程), 返回附件 id 或 null。
 */
export async function archiveResumeTextAsAttachment(params: {
  candidateId: string;
  rawText: string;
  label?: string;      // 例 "旧简历" / "重复简历"
  uploadedById?: string | null;
  note?: string;
}): Promise<string | null> {
  const raw = (params.rawText || "").trim();
  if (!raw || !params.candidateId) return null;
  try {
    const storage = getStorage();
    const dateTag = new Date().toISOString().slice(0, 10);
    const filename = `${params.label || "旧简历"}-${dateTag}.txt`;
    const key = buildAttachmentKey(params.candidateId, "resume", filename);
    const buf = Buffer.from(raw, "utf8");
    const put = await storage.put(key, buf, "text/plain");
    const row = await (prisma as any).candidateAttachment.create({
      data: {
        candidateId: params.candidateId,
        type: "resume",
        filename,
        storageKey: put.key,
        storageBackend: storage.backend,
        sizeBytes: put.sizeBytes,
        mimeType: "text/plain",
        uploadedById: params.uploadedById || null,
        notes: params.note || "覆盖前旧简历 (品聘借鉴)",
        uploadedAt: new Date(),
        updatedAt: new Date(),
      },
    });
    return row?.id || null;
  } catch (e: any) {
    console.warn("[resume-archive] 旧简历存附件失败 (不阻塞):", e?.message || e);
    return null;
  }
}
