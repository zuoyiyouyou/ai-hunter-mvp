"use client";

/**
 * AI Hunter · 简历脱敏弹窗
 * 用途: HR 在候选人详情页打开, 实时调 /api/resume/redact, 显示 diff, 导出 txt/md/复制
 *
 * 设计铁律:
 *  - 无 emoji (统一用 Icon 图标)
 *  - 单一强调色 + 语义色, 颜色全部走设计系统 token
 *  - 按钮用设计系统 Button
 *  - 弹窗: 等级选择 + 实时脱敏 + diff + 导出按钮
 *
 * API 契约:
 *  - 后端 /api/resume/redact 接受 level 字段 (light/standard/aggressive 3 档脱敏策略)
 *  - 鉴权走 cookie (credentials: same-origin), 不透传 x-user-id
 *  - persist: true 默认落审计日志
 */

import { useState, useCallback, useEffect, useRef } from "react";
import { Button } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import styles from "./ResumeRedactor.module.css";

// ============== 类型 ==============

export interface HiddenField {
  type: string;       // "手机号" | "邮箱" | "身份证" | ...
  original: string;
}

export interface ResumeRedactorProps {
  /** 候选人姓名 (显示用) */
  candidateName: string;
  /** 候选人 ID (透传给 API, 便于审计) */
  candidateId: string;
  /** 原始简历文本 (从 DB 查 rawUrl / resumeText, 或前端 mock) */
  rawResumeText: string;
  /** 关闭弹窗 */
  onClose: () => void;
}

interface RedactApiResult {
  ok: boolean;
  redactedText?: string;
  hiddenFields?: HiddenField[];
  fieldCount?: number;
  model?: string;
  durationMs?: number;
  error?: string;
  message?: string;
}

type RedactLevel = "light" | "standard" | "aggressive";

interface LevelMeta {
  key: RedactLevel;
  label: string;
  desc: string;
  detail: string;
}

const LEVELS: LevelMeta[] = [
  {
    key: "light",
    label: "轻量",
    desc: "仅脱敏手机号",
    detail: "适用于初步沟通, 客户先看能力评估",
  },
  {
    key: "standard",
    label: "标准",
    desc: "手机 + 邮箱 + 身份证",
    detail: "推荐档 · 适用于正式推荐报告",
  },
  {
    key: "aggressive",
    label: "激进",
    desc: "全部 PII + 公司名隐去",
    detail: "客户试水阶段, 避免泄露工作背景",
  },
];

function levelLabel(key: string): string {
  return LEVELS.find((l) => l.key === key)?.label ?? key;
}

// ============== 工具 ==============

function nowTs() {
  return new Date().toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}

/**
 * 下载文本为文件
 */
function downloadFile(filename: string, content: string, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 把 hiddenFields 列表转成 markdown 报告的 "PII 摘要" 段落
 */
function buildMdReport(candidateName: string, level: RedactLevel, redactedText: string, fields: HiddenField[], durationMs: number): string {
  const fieldSummary = fields.length
    ? fields.map((f) => `- **${f.type}**: \`${f.original}\``).join("\n")
    : "- (无识别到的敏感字段)";

  return `# ${candidateName} - 脱敏简历

> 脱敏等级: **${levelLabel(level)}**
> 处理耗时: ${durationMs}ms
> 生成时间: ${nowTs()}
> 由 AI Hunter 自动生成

---

## PII 脱敏摘要

共识别 **${fields.length}** 个敏感字段:

${fieldSummary}

---

## 脱敏后简历

\`\`\`
${redactedText}
\`\`\`

---

*本报告由 AI Hunter 自动生成 · 仅供内部推荐使用 · 转发客户前请二次审核*
`;
}

// ============== 主组件 ==============

export function ResumeRedactor({ candidateName, candidateId, rawResumeText, onClose }: ResumeRedactorProps) {
  const [level, setLevel] = useState<RedactLevel>("standard");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<RedactApiResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"redacted" | "summary" | null>(null);
  const [feishuLoading, setFeishuLoading] = useState(false);
  const [feishuResult, setFeishuResult] = useState<{ ok: boolean; docUrl?: string; error?: string } | null>(null);
  const [feishuFormat, setFeishuFormat] = useState<"md" | "txt">("md");
  const inputRef = useRef<HTMLDivElement>(null);

  // 打开时自动 focus, Esc 关闭
  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // 调 /api/resume/redact (接 level + cookie 鉴权)
  const runRedact = useCallback(async () => {
    if (!rawResumeText.trim()) {
      setError("简历文本为空,无法脱敏");
      return;
    }
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/resume/redact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          text: rawResumeText,
          candidateId,
          level,
          persist: true,
        }),
      });
      const data: RedactApiResult = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.message || data.error || `HTTP ${res.status}`);
      }
      setResult(data);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "脱敏失败";
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [rawResumeText, candidateId, level]);

  // 打开弹窗后自动跑一次 (默认 standard)
  useEffect(() => {
    runRedact();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 等级切换: 重新跑 (自动重跑脱敏)
  const handleLevelChange = (newLevel: RedactLevel) => {
    if (newLevel === level) return;
    setLevel(newLevel);
    setResult(null);
    setError(null);
    // 自动重跑 (用新 level 调 API)
    setTimeout(() => runRedactRef.current?.(), 0);
  };

  // 让 handleLevelChange 拿到最新 runRedact (避免闭包过期)
  const runRedactRef = useRef(runRedact);
  useEffect(() => { runRedactRef.current = runRedact; }, [runRedact]);

  // 拉历史脱敏记录
  const [history, setHistory] = useState<Array<any>>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const loadHistory = useCallback(async () => {
    if (!candidateId) return;
    setLoadingHistory(true);
    try {
      const res = await fetch(`/api/resume/redact?candidateId=${encodeURIComponent(candidateId)}`, {
        credentials: "same-origin",
      });
      const j = await res.json();
      if (j.ok) setHistory(j.history || []);
    } catch {
      /* ignore */
    } finally {
      setLoadingHistory(false);
    }
  }, [candidateId]);
  useEffect(() => { loadHistory(); }, [loadHistory]);

  // ============== 导出 ==============

  const handleCopy = async (which: "redacted" | "summary") => {
    if (!result?.redactedText) return;
    const text = which === "redacted"
      ? result.redactedText
      : buildMdReport(candidateName, level, result.redactedText, result.hiddenFields || [], result.durationMs || 0);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      setTimeout(() => setCopied(null), 1800);
    } catch {
      // fallback: 选中文本让用户手动复制
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(which);
      setTimeout(() => setCopied(null), 1800);
    }
  };

  const handleFeishuDoc = useCallback(async () => {
    if (!result?.ok || feishuLoading) return;
    setFeishuLoading(true);
    setFeishuResult(null);
    try {
      const res = await fetch(`/api/candidates/${candidateId}/export-feishu`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ format: feishuFormat, level }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.message || data.error || `HTTP ${res.status}`);
      }
      setFeishuResult({ ok: true, docUrl: data.docUrl });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "飞书云文档推送失败";
      setFeishuResult({ ok: false, error: msg });
    } finally {
      setFeishuLoading(false);
    }
  }, [result, candidateId, level, feishuFormat, feishuLoading]);

  const handleBatchExport = useCallback(() => {
    window.location.href = "/advisor/candidates?batch_export=1";
  }, []);

  const handleExportTxt = () => {
    if (!result?.redactedText) return;
    const safeName = candidateName.replace(/[^\w一-龥]/g, "_");
    const filename = `${safeName}-脱敏简历-${levelLabel(level)}-${Date.now()}.txt`;
    const content =
      `${candidateName} · 脱敏简历\n` +
      `脱敏等级: ${levelLabel(level)}\n` +
      `生成时间: ${nowTs()}\n` +
      `字段数: ${result.fieldCount || 0}\n` +
      `---\n\n` +
      result.redactedText;
    downloadFile(filename, content);
  };

  const handleExportMd = () => {
    if (!result?.redactedText) return;
    const safeName = candidateName.replace(/[^\w一-龥]/g, "_");
    const filename = `${safeName}-脱敏简历-${levelLabel(level)}-${Date.now()}.md`;
    const content = buildMdReport(
      candidateName,
      level,
      result.redactedText,
      result.hiddenFields || [],
      result.durationMs || 0
    );
    downloadFile(filename, content, "text/markdown;charset=utf-8");
  };

  const feishuHistory = history.filter((h: any) => h.metadata?.feishuDocUrl || h.type === "resume_feishu_export");

  // ============== 渲染 ==============

  return (
    <>
      {/* 背景遮罩 */}
      <div className={styles.backdrop} onClick={onClose} aria-hidden="true" />

      {/* 弹窗本体 */}
      <div
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="resume-redactor-title"
        ref={inputRef}
        tabIndex={-1}
      >
        {/* 头部 */}
        <div className={styles.header}>
          <div className={styles.headerLeft}>
            <div className={styles.headerIcon}>
              <Icon name="lock" size={20} />
            </div>
            <div>
              <div id="resume-redactor-title" className={styles.title}>
                简历脱敏导出
              </div>
              <div className={styles.subtitle}>
                {candidateName} · 由 AI Hunter 自动脱敏
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className={styles.closeBtn}
            aria-label="关闭"
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        {/* 等级选择 */}
        <div className={styles.section}>
          <div className={styles.sectionLabel}>脱敏等级</div>
          <div className={styles.levelGrid} role="radiogroup" aria-label="脱敏等级">
            {LEVELS.map((lv) => (
              <label
                key={lv.key}
                className={`${styles.levelOption} ${level === lv.key ? styles.levelActive : ""}`}
              >
                <input
                  type="radio"
                  name="redact-level"
                  value={lv.key}
                  checked={level === lv.key}
                  onChange={() => handleLevelChange(lv.key)}
                  className={styles.levelRadio}
                />
                <div className={styles.levelLabel}>{lv.label}</div>
                <div className={styles.levelDesc}>{lv.desc}</div>
                <div className={styles.levelDetail}>{lv.detail}</div>
              </label>
            ))}
          </div>
          <div className={styles.levelHint}>
            <span className={styles.lockIcon}>
              <Icon name="lock" size={12} />
            </span>
            <strong>{levelLabel(level)}</strong>
            {" "}档实时生效 · 支持 3 档分档脱敏 + 审计留痕
          </div>
        </div>

        {/* 状态 + 字段摘要 */}
        <div className={styles.section}>
          <div className={styles.sectionLabel}>
            脱敏结果
            {loading && <span className={styles.loadingDot}>处理中…</span>}
            {!loading && result?.ok && (
              <span className={styles.successBadge}>
                <Icon name="check-circle" size={12} />
                已脱敏 {result.fieldCount || 0} 个字段 · {result.durationMs}ms
              </span>
            )}
            {!loading && error && (
              <span className={styles.errorBadge}>脱敏失败: {error}</span>
            )}
          </div>

          {result?.ok && result.hiddenFields && result.hiddenFields.length > 0 && (
            <div className={styles.fieldList}>
              {result.hiddenFields.map((f, i) => (
                <span key={i} className={styles.fieldChip}>
                  <span className={styles.fieldType}>{f.type}</span>
                  <span className={styles.fieldOriginal}>{f.original}</span>
                </span>
              ))}
            </div>
          )}

          {result?.ok && result.hiddenFields && result.hiddenFields.length === 0 && (
            <div className={styles.emptyField}>未识别到敏感字段</div>
          )}
        </div>

        {/* diff 预览 */}
        <div className={styles.section}>
          <div className={styles.sectionLabel}>
            脱敏后预览
            <span className={styles.diffStats}>
              原文 {rawResumeText.length} 字符 → 脱敏 {result?.redactedText?.length || "-"} 字符
            </span>
          </div>
          {loading && (
            <div className={styles.skelBox}>
              <div className={`${styles.skelLine} uim-rr-skel-90`} />
              <div className={`${styles.skelLine} uim-rr-skel-75`} />
              <div className={`${styles.skelLine} uim-rr-skel-85`} />
              <div className={`${styles.skelLine} uim-rr-skel-60`} />
              <div className={`${styles.skelLine} uim-rr-skel-70`} />
            </div>
          )}
          {!loading && result?.redactedText && (
            <pre className={styles.preview}>
              {result.redactedText}
            </pre>
          )}
          {!loading && error && (
            <div className={styles.errorBox}>
              <div>脱敏失败, 请检查:</div>
              <ul className={styles.errorList}>
                <li>简历文本是否超过 10000 字上限</li>
                <li>当前账号是否有脱敏权限</li>
                <li>智能识别服务是否正常</li>
              </ul>
              <Button variant="default" size="sm" onClick={runRedact}>
                重试
              </Button>
            </div>
          )}
        </div>

        {/* 历史脱敏记录 (1 键切换到历史版本) */}
        {candidateId && history.length > 0 && (
          <div className={styles.section}>
            <div className={styles.sectionLabel}>
              历史脱敏记录
              <span className={styles.historyMeta}>
                最近 {history.length} 次 · 点击切换
              </span>
            </div>
            <div className={styles.fieldList}>
              {history.slice(0, 5).map((h: any) => (
                <button
                  key={h.id}
                  type="button"
                  onClick={() => {
                    setResult({
                      ok: true,
                      redactedText: h.redactedText || h.text || "",
                      fieldCount: h.fieldCount || 0,
                      hiddenFields: h.hiddenFields || [],
                      model: h.model || "历史",
                      durationMs: h.durationMs || 0,
                    });
                    setError(null);
                  }}
                  className={styles.historyChip}
                  title={`点击加载此历史版本 (${levelLabel(h.level)} 档, ${h.fieldCount} 项, ${new Date(h.occurredAt).toLocaleString("zh-CN", { hour12: false })})`}
                  aria-label={`加载历史 ${levelLabel(h.level)} 档脱敏记录`}
                >
                  <span className={styles.fieldType}>{levelLabel(h.level)}</span>
                  <span className={styles.historyMeta}>
                    {h.fieldCount} 项 · {new Date(h.occurredAt).toLocaleString("zh-CN", { hour12: false })}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* 已发送飞书云文档历史 (跟历史脱敏记录区分) */}
        {candidateId && feishuHistory.length > 0 && (
          <div className={styles.section}>
            <div className={styles.sectionLabel}>
              已发送飞书云文档
              <span className={styles.historyMeta}>
                共 {feishuHistory.length} 条
              </span>
            </div>
            <div className={styles.fieldList}>
              {feishuHistory.slice(0, 5).map((h: any) => (
                <a
                  key={h.id}
                  href={h.metadata?.feishuDocUrl || h.feishuDocUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${styles.fieldChip} ${styles.historyLink}`}
                  title={`打开飞书云文档: ${h.metadata?.feishuDocUrl || h.feishuDocUrl}`}
                >
                  <span className={styles.fieldType}>
                    <Icon name="file" size={12} />
                  </span>
                  <span className={styles.historyMeta}>
                    {h.level || "md"} · {new Date(h.occurredAt).toLocaleString("zh-CN", { hour12: false })}
                  </span>
                </a>
              ))}
            </div>
          </div>
        )}

        {/* 底部操作 */}
        <div className={styles.footer}>
          <div className={styles.footerLeft}>
            <span className={styles.tipText}>
              导出文件仅供内部推荐使用 · 转发客户前请二次审核
            </span>
          </div>
          <div className={styles.footerRight}>
            <Button
              variant="default"
              size="sm"
              icon={<Icon name="clipboard" size={12} />}
              onClick={() => handleCopy("redacted")}
              disabled={!result?.ok}
            >
              {copied === "redacted" ? "已复制" : "复制到剪贴板"}
            </Button>
            <Button
              variant="default"
              size="sm"
              icon={<Icon name="file" size={12} />}
              onClick={handleExportTxt}
              disabled={!result?.ok}
            >
              导出 txt
            </Button>
            <Button
              variant="primary"
              size="sm"
              icon={<Icon name="download" size={12} />}
              onClick={handleExportMd}
              disabled={!result?.ok}
            >
              导出 md
            </Button>
            {/* 批量导出 zip (跳候选人列表页做批量选择) */}
            <Button
              variant="default"
              size="sm"
              icon={<Icon name="folder" size={12} />}
              onClick={handleBatchExport}
              title="批量导出 zip - 跳候选人列表页选择多人"
            >
              批量导出 zip
            </Button>
            {/* 飞书云文档格式切换 (md / txt) */}
            <div role="radiogroup" aria-label="飞书云文档格式" className={styles.formatToggle}>
              <button
                type="button"
                onClick={() => setFeishuFormat("md")}
                aria-pressed={feishuFormat === "md"}
                className={`${styles.formatToggleBtn} ${feishuFormat === "md" ? styles.formatToggleBtnOn : ""}`}
                title="Markdown 格式 (推荐, 飞书云文档支持完整渲染)"
              >
                md
              </button>
              <button
                type="button"
                onClick={() => setFeishuFormat("txt")}
                aria-pressed={feishuFormat === "txt"}
                className={`${styles.formatToggleBtn} ${feishuFormat === "txt" ? styles.formatToggleBtnOn : ""}`}
                title="纯文本格式 (飞书云文档作为纯文本插入)"
              >
                txt
              </button>
            </div>
            {/* 飞书云文档推送 (单候选人) */}
            <Button
              variant="default"
              size="sm"
              icon={<Icon name="external" size={12} />}
              onClick={handleFeishuDoc}
              disabled={!result?.ok || feishuLoading}
              title={`推送到飞书云文档 (${feishuFormat} 格式) - 自动创建 doc + 写脱敏后内容`}
            >
              {feishuLoading ? "推送中..." : `飞书云文档 (${feishuFormat})`}
            </Button>
          </div>
          {/* 飞书云文档结果提示 */}
          {feishuResult && (
            <div className={styles.copyHint} role="status" aria-live="polite">
              {feishuResult.ok ? (
                <>
                  飞书云文档已创建:{" "}
                  <a href={feishuResult.docUrl} target="_blank" rel="noopener noreferrer" className={styles.copyLink}>
                    {feishuResult.docUrl}
                  </a>
                </>
              ) : (
                <span className={styles.errorText}>推送失败: {feishuResult.error}</span>
              )}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ============== 触发按钮 (拆出来, server page 引用) ==============

export function ResumeRedactorTrigger({
  candidateName,
  candidateId,
  rawResumeText,
}: Omit<ResumeRedactorProps, "onClose">) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant="default"
        size="sm"
        icon={<Icon name="lock" size={14} />}
        onClick={() => setOpen(true)}
        aria-label="脱敏导出"
        title="脱敏导出 - 自动隐藏 PII, 生成可发客户的简历"
      >
        脱敏导出
      </Button>
      {open && (
        <ResumeRedactor
          candidateName={candidateName}
          candidateId={candidateId}
          rawResumeText={rawResumeText}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
