"use client";

/**
 * AI Hunter · 简历图片 OCR 弹窗
 * 用途: HR 在候选人详情页打开, 上传截图/扫描简历,
 *       调 /api/candidates/[id]/ocr (图片识别 + 脱敏),
 *       显示识别原文 + 脱敏后 + 字段统计
 *
 * 设计:
 *   - 单一强调色 + 语义色, 颜色走设计系统 token
 *   - 图标统一用 Icon (无 emoji)
 *   - 弹窗: 上传图 → 自动识别 → 显示脱敏后/原文 + 字段数 + 耗时
 */

import { useState, useRef } from "react";
import { Button, Select, Tabs } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import styles from "./ResumeRedactor.module.css";

// ============== 类型 (跟 /api/candidates/[id]/ocr route 返参一致) ==============

export interface OcrResult {
  ok: boolean;
  candidateId: string;
  candidateName: string;
  level: "light" | "standard" | "aggressive";
  ocrText: string;
  redactedText: string;
  hiddenFields: Array<{ type: string; original: string }>;
  fieldCount: number;
  ocrDurationMs: number;
  durationMs: number;
  error?: string;
}

export interface ResumeOcrProps {
  candidateId: string;
  candidateName: string;
  onClose: () => void;
}

type RedactLevel = "light" | "standard" | "aggressive";

const LEVEL_OPTIONS: { value: RedactLevel; label: string }[] = [
  { value: "light", label: "轻量" },
  { value: "standard", label: "标准" },
  { value: "aggressive", label: "激进" },
];

const LEVEL_HINT: Record<RedactLevel, string> = {
  light: "仅手机号 (1 个字段)",
  standard: "手机 + 邮箱 + 身份证 + 住址 (8 个字段, 默认档)",
  aggressive: "全部敏感信息 + 公司/学校, 并智能识别 5 类 (23 个字段)",
};

function levelLabel(key: string): string {
  return LEVEL_OPTIONS.find((l) => l.value === key)?.label ?? key;
}

// ============== Modal 弹窗 ==============

export function ResumeOcr({ candidateId, candidateName, onClose }: ResumeOcrProps) {
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [level, setLevel] = useState<RedactLevel>("standard");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<OcrResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 成功提示与错误分通道 (之前复制成功也走 setError, 显示成红色错误)
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<"redacted" | "ocr">("redacted");

  const onPickFile = (f: File | null) => {
    setFile(f);
    setError(null);
    setResult(null);
    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
      setPreviewUrl(null);
    }
    if (f) {
      const url = URL.createObjectURL(f);
      setPreviewUrl(url);
    }
  };

  const onSubmit = async () => {
    if (!file) {
      setError("请先选择简历图片 (PNG/JPG/WEBP, ≤ 10MB)");
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append("image", file);
      fd.append("level", level);
      const r = await fetch(`/api/candidates/${candidateId}/ocr`, {
        method: "POST",
        body: fd,
        credentials: "same-origin",
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        const errMsg = j.message || `HTTP ${r.status}`;
        setError(errMsg);
        return;
      }
      setResult(j as OcrResult);
    } catch (e: any) {
      setError(e?.message || "识别失败");
    } finally {
      setLoading(false);
    }
  };

  const onCopy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("已复制到剪贴板");
      setTimeout(() => setNotice(null), 2000);
    } catch {
      setError("复制失败 (浏览器不支持)");
    }
  };

  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div
        className={styles.modal}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-labelledby="resume-ocr-title"
      >
        {/* 头部 */}
        <div className={styles.header}>
          <h3 id="resume-ocr-title" className={styles.title}>
            <Icon name="file" size={18} />
            图片简历识别 · {candidateName}
          </h3>
          <button
            type="button"
            className={styles.closeBtn}
            onClick={onClose}
            aria-label="关闭"
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        {/* 主体 */}
        <div className={styles.body}>
          {/* 上传区 + 脱敏档位 */}
          {!result && (
            <>
              <div className={styles.section}>
                <label className={styles.label}>
                  简历图片 (PNG / JPG / WEBP, ≤ 10MB)
                </label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/jpg,image/webp"
                  onChange={(e) => onPickFile(e.target.files?.[0] || null)}
                  className={styles.fileInput}
                />
                {previewUrl && (
                  <div className={styles.uploadPreview}>
                    <img src={previewUrl} alt="简历预览" />
                  </div>
                )}
              </div>

              <div className={styles.section}>
                <Select
                  label="脱敏档位"
                  value={level}
                  onChange={(e) => setLevel(e.target.value as RedactLevel)}
                  options={LEVEL_OPTIONS}
                  hint={LEVEL_HINT[level]}
                />
              </div>

              {error && (
                <div className={styles.inlineError}>{error}</div>
              )}
            </>
          )}

          {/* 结果区 */}
          {result && (
            <>
              <div className={styles.metaRow}>
                <span>识别耗时 <strong>{result.ocrDurationMs}ms</strong></span>
                <span>·</span>
                <span>总耗时 <strong>{result.durationMs}ms</strong></span>
                <span>·</span>
                <span>脱敏档位 <strong>{levelLabel(result.level)}</strong></span>
                <span>·</span>
                <span>脱敏字段 <strong>{result.fieldCount}</strong></span>
              </div>

              {/* 切换 脱敏后 / 原文 */}
              <Tabs
                items={[
                  { key: "redacted", label: "脱敏后", badge: `${result.redactedText.length} 字` },
                  { key: "ocr", label: "原文", badge: `${result.ocrText.length} 字` },
                ]}
                active={tab}
                render={(item) => (
                  <button
                    type="button"
                    className={styles.tabBtn}
                    onClick={() => setTab(item.key as "redacted" | "ocr")}
                  >
                    {item.label}
                  </button>
                )}
              />

              <pre className={styles.codeBlock}>
                {tab === "redacted" ? result.redactedText : result.ocrText}
              </pre>

              {result.hiddenFields.length > 0 && (
                <details className={styles.detailsBox}>
                  <summary className={styles.detailsSummary}>
                    脱敏字段详情 ({result.hiddenFields.length} 个)
                  </summary>
                  <ul className={styles.detailsList}>
                    {result.hiddenFields.map((f, i) => (
                      <li key={i}>
                        <code className={styles.detailsCode}>{f.type}</code>: {f.original.slice(0, 30)}{f.original.length > 30 ? "..." : ""}
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {error && (
                <div className={styles.errorText}>{error}</div>
              )}
              {notice && (
                <div className={styles.noticeText}>{notice}</div>
              )}
            </>
          )}
        </div>

        {/* 底部 */}
        <div className={styles.footer}>
          {!result ? (
            <>
              <Button variant="default" size="sm" onClick={onClose} disabled={loading}>
                取消
              </Button>
              <Button variant="primary" size="sm" onClick={onSubmit} disabled={loading || !file}>
                {loading ? "识别中..." : "开始识别并脱敏"}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="default"
                size="sm"
                onClick={() => {
                  setResult(null);
                  setFile(null);
                  if (previewUrl) URL.revokeObjectURL(previewUrl);
                  setPreviewUrl(null);
                }}
              >
                重新上传
              </Button>
              <Button
                variant="default"
                size="sm"
                icon={<Icon name="clipboard" size={12} />}
                onClick={() => onCopy(tab === "redacted" ? result.redactedText : result.ocrText)}
              >
                复制{tab === "redacted" ? "脱敏后" : "原文"}
              </Button>
              <Button variant="primary" size="sm" onClick={onClose}>
                完成
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ============== 触发按钮 (跟 ResumeRedactorTrigger 风格一致) ==============

export function ResumeOcrTrigger({
  candidateId,
  candidateName,
}: Omit<ResumeOcrProps, "onClose">) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="default"
        size="sm"
        icon={<Icon name="file" size={14} />}
        onClick={() => setOpen(true)}
        aria-label="图片简历识别"
        title="图片简历识别 - 上传截图/扫描简历, 自动识别并脱敏"
      >
        图片简历 OCR
      </Button>
      {open && (
        <ResumeOcr
          candidateId={candidateId}
          candidateName={candidateName}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
