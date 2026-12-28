"use client";

// AI Hunter · 候选人附件 Section
// 嵌入 /advisor/candidates/[id] 页面"画像匹配卡"上方
// 10 种附件类型 (OA 系统对齐) - 简历原件/推荐报告/面试评估报告/背景调查/
//                         Floating 报告/学历验证/照片/录用通知书/流水证明/电话录音
//
// 交互:
//   - 默认折叠, 10 个 type 卡片平铺, 每个卡片显示该 type 的现有附件数量 + 上传按钮
//   - 点 "上传" → 弹文件选择器 → 上传后立即刷新
//   - 附件列表项: 替换/删除/下载 三个按钮
//   - 上传中 / 错误 / 成功 都用状态条展示
//
// 风格: 0 emoji, 单一强调色 + 中性灰

import { useState, useRef } from "react";
import { Tag } from "@/components/ds";
import { Icon, type IconName } from "@/components/ui/Icon";
import { ATTACHMENT_TYPES, ATTACHMENT_TYPE_KEYS, getAttachmentTypeMeta, type AttachmentType } from "@/lib/attachment-types";

interface Attachment {
  id: string;
  type: string;
  typeLabel: string;
  filename: string;
  sizeBytes: number;
  mimeType: string | null;
  notes: string | null;
  uploadedById: string | null;
  uploadedAt: string;
  downloadUrl: string;
}

// 附件类型 → 图标 (代替旧的 emoji 图标)
const ATTACHMENT_ICON: Record<string, IconName> = {
  resume: "file",
  recommendation: "clipboard",
  "interview-report": "memo",
  "background-check": "search",
  "floating-report": "chart",
  "degree-verification": "memo",
  photo: "user",
  "offer-letter": "file",
  "bank-statement": "money",
  "phone-recording": "robot",
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function AttachmentSection({
  candidateId,
  initialCount = 0,
}: {
  candidateId: string;
  /** 服务端预取的附件总数 (标题上显示; 折叠状态下也能看到总件数) */
  initialCount?: number;
}) {
  const [grouped, setGrouped] = useState<Record<string, Attachment[]>>({});
  const [loading, setLoading] = useState(false);
  const [uploadingType, setUploadingType] = useState<AttachmentType | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadSuccess, setUploadSuccess] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false);
  const [totalCount, setTotalCount] = useState(initialCount);
  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});

  // 懒加载: 右栏默认折叠, 点「展开附件」时再拉列表 (标题件数由服务端预取)
  const fetchList = async () => {
    setLoading(true);
    setUploadError(null);
    try {
      const r = await fetch(`/api/admin/candidates/${candidateId}/attachments`, { credentials: "same-origin" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.message || `HTTP ${r.status}`);
      const flat = j.flat || [];
      setGrouped(j.grouped || {});
      setTotalCount(flat.length);
      setLoaded(true);
    } catch (e: any) {
      setUploadError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  };

  const handleToggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    if (!loaded && !loading) fetchList();
  };

  // 上传处理器
  const handleUpload = async (type: AttachmentType, file: File) => {
    if (!file) return;
    setUploadingType(type);
    setUploadError(null);
    setUploadSuccess(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("type", type);
      const r = await fetch(`/api/admin/candidates/${candidateId}/attachments`, {
        method: "POST",
        body: fd,
        credentials: "same-origin",
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.message || `HTTP ${r.status}`);
      setUploadSuccess(`${getAttachmentTypeMeta(type).label} 上传成功 (${formatSize(j.attachment.sizeBytes)})`);
      await fetchList(); // 刷新
    } catch (e: any) {
      setUploadError(e?.message || "上传失败");
    } finally {
      setUploadingType(null);
    }
  };

  // 删除处理器
  const handleDelete = async (att: Attachment) => {
    if (!confirm(`确定删除「${att.filename}」? 删除后不可恢复。`)) return;
    setDeletingId(att.id);
    setUploadError(null);
    try {
      const r = await fetch(`/api/admin/candidates/${candidateId}/attachments/${att.id}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.message || `HTTP ${r.status}`);
      setUploadSuccess(`已删除 ${att.filename}`);
      await fetchList();
    } catch (e: any) {
      setUploadError(`删除失败: ${e?.message || "未知错误"}`);
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section id="section-attachments" aria-label="附件" className="v740-side-card">
      <h2 className="v740-side-card-hd">
        附件
        <span className="att-count">共 {totalCount} 件</span>
      </h2>
      <div className="v740-side-card-bd">
        <button
          type="button"
          className="ds-btn ds-btn--default ds-btn--sm"
          onClick={handleToggle}
          disabled={loading}
          aria-expanded={open}
          aria-controls="attachments-panel"
        >
          {open ? "收起附件" : "展开附件"}
        </button>

        {/* 状态条 (error / success) */}
        <div aria-live="polite">
          {loading && (
            <div className="att-loading">加载中...</div>
          )}
          {(uploadError || uploadSuccess) && (
            <div
              className={`pg-notice ${uploadError ? "pg-notice--danger" : "pg-notice--ok"} att-notice`}
            >
              <Icon name={uploadError ? "x-circle" : "check-circle"} size={14} />
              <span>{uploadError || uploadSuccess}</span>
            </div>
          )}
        </div>

        {open && loaded && (
          <div
            id="attachments-panel"
            className="pg-att-grid att-grid"
          >
            {ATTACHMENT_TYPE_KEYS.map((type) => {
              const meta = ATTACHMENT_TYPES[type];
              const atts = grouped[type] || [];
              const isUploading = uploadingType === type;
              return (
                <div key={type} className="pg-att-card att-card">
                  {/* type 头 */}
                  <div className="pg-att-card__hd">
                    <div className="pg-grow">
                      <div className="pg-row pg-icon-text">
                        <Icon name={ATTACHMENT_ICON[type] || "file"} size={14} />
                        <span className="pg-strong att-card-label">{meta.label}</span>
                        {atts.length > 0 && <Tag tone="neutral" size="sm">{atts.length}</Tag>}
                      </div>
                      <div className="pg-muted pg-mt-2 att-desc">{meta.description}</div>
                    </div>
                    <label
                      className="ds-btn ds-btn--default ds-btn--sm att-upload-label"
                      style={{ cursor: isUploading ? "not-allowed" : "pointer", opacity: isUploading ? 0.5 : 1 }}
                    >
                      {isUploading
                        ? `上传中...`
                        : atts.length > 0
                          ? `替换 ${meta.label}`
                          : `上传 ${meta.label}`}
                      <input
                        ref={(el) => { fileInputRefs.current[type] = el; }}
                        type="file"
                        className="att-file-input"
                        disabled={isUploading}
                        aria-label={`上传 ${meta.label}`}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleUpload(type, f);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>

                  {/* 该 type 的附件列表 */}
                  {atts.length === 0 ? (
                    <div className="pg-muted att-desc">暂无附件</div>
                  ) : (
                    <div className="pg-stack pg-stack--tight">
                      {atts.map((att) => (
                        <div key={att.id} className="pg-att-item">
                          <div className="pg-att-item__name" title={att.filename}>
                            {att.filename}
                          </div>
                          <div className="pg-muted pg-mt-2 att-desc">
                            {formatSize(att.sizeBytes)} · {formatDate(att.uploadedAt)}
                          </div>
                          <div className="pg-row pg-mt-2">
                            <a
                              href={att.downloadUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="ds-btn ds-btn--ghost ds-btn--sm"
                              aria-label={`下载 ${att.filename}`}
                            >下载</a>
                            <button
                              className="ds-btn ds-btn--ghost ds-btn--sm pg-btn-danger"
                              onClick={() => handleDelete(att)}
                              disabled={deletingId === att.id}
                              aria-label={`删除 ${att.filename}`}
                            >
                              {deletingId === att.id ? "删除中..." : "删除"}
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
