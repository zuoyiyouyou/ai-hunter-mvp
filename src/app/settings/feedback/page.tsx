// AI Hunter · /settings/feedback 问题反馈（参考 DS Bot「报告问题」）
//
// 做什么:
//   1) 「发生了什么？」文本框: 你做了什么、期望什么、实际发生了什么
//   2) 诊断信息: 版本 / 构建 / 运行方式 / 页面 / 浏览器 / 语言 / 时区 + 最近错误
//      （手机号、邮箱、用户目录、API Key、令牌自动隐藏）— 可展开查看 / 一键复制
//   3) 在 GitHub 上报告: 打开仓库的「新建 issue」页（bug 模板, 预填上面内容）
//      —— 不会自动发送任何东西, 提交前由用户自己检查
//   4) 最近错误列表（客户端记录, 最多 20 条）: 页面脚本错误 + 失败的接口请求
//
// 视觉: 设计系统 v2 —— PageHeader + Card + Button; 不硬编码色值、无 emoji

"use client";

export const dynamic = "force-dynamic";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Card, CardBody, CardHeader, PageHeader, Tag } from "@/components/ds";
import {
  buildDiagnosticsMarkdown,
  buildIssueUrl,
  clearClientErrors,
  copyText,
  formatErrorLine,
  getClientErrors,
  readAppVersion,
  WHAT_MAX,
  type ClientErrorEntry,
} from "@/lib/client-diagnostics";

export default function SettingsFeedbackPage() {
  const pathname = usePathname() || "/settings/feedback";
  const [what, setWhat] = useState("");
  const [diag, setDiag] = useState("");
  const [preview, setPreview] = useState(false);
  const [note, setNote] = useState("");
  const [issueLink, setIssueLink] = useState<string | null>(null);
  const [errors, setErrors] = useState<ClientErrorEntry[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const md = await buildDiagnosticsMarkdown(pathname);
    setDiag(md);
    setErrors(getClientErrors());
    return md;
  }, [pathname]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const copyReport = async () => {
    const md = await refresh();
    const ok = await copyText(md);
    setNote(ok ? "已复制诊断信息。" : "无法复制。请展开诊断信息，手动选中文字复制。");
    if (!ok) setPreview(true);
  };

  const openIssue = async () => {
    if (busy) return;
    setBusy(true);
    setIssueLink(null);
    try {
      const md = await refresh();
      const version = await readAppVersion();
      const local = md.includes("运行方式 | 本机");
      const versionText = version ? `${version}（${local ? "本机 / macOS 本地版" : "服务部署"}）` : "";
      const { url, inline } = buildIssueUrl({ what, diagnostics: md, version: versionText });
      let copied = false;
      if (!inline) copied = await copyText(md);

      const win = window.open(url, "_blank", "noopener,noreferrer");
      setIssueLink(url);
      if (win) {
        setNote(
          inline
            ? "已在新窗口打开 GitHub 新建 issue，内容已预填好，提交前请检查一遍。"
            : copied
              ? "已打开 GitHub 新建 issue；诊断信息较长，已复制到剪贴板，请粘贴到「日志或截图」里。"
              : "已打开 GitHub 新建 issue；诊断信息较长，请展开下面的诊断信息复制后粘贴。",
        );
      } else {
        setNote("浏览器拦截了新窗口，请点这里手动打开：");
      }
      if (!inline && !copied) setPreview(true);
    } finally {
      setBusy(false);
    }
  };

  const clearAll = () => {
    clearClientErrors();
    setErrors([]);
    void refresh();
    setNote("已清空本机记录的最近错误。");
  };

  const total = errors.length;
  const shown = errors.slice(-8).reverse();

  return (
    <div>
      <PageHeader
        title="问题反馈"
        description="使用中遇到报错、页面异常或数据不对时，在这里写清楚发生了什么，附上诊断信息去 GitHub 提 issue。"
        breadcrumb={
          <span className="st-crumb">
            <Link href="/settings">设置</Link>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">问题反馈</span>
          </span>
        }
      />

      <Card>
        <CardHeader title="发生了什么？" description="你做了什么、期望什么、实际发生了什么。会写进 issue。" />
        <CardBody>
          <div className="fb-what">
            <textarea
              id="fb-what"
              className="ds-field__control fb-textarea"
              value={what}
              maxLength={WHAT_MAX}
              onChange={(e) => setWhat(e.target.value)}
              placeholder="例如：我在新建推荐报告时点了「生成报告」，页面提示生成失败。"
              aria-label="发生了什么"
            />
            <div className="fb-counter">
              {what.length} / {WHAT_MAX}
            </div>
          </div>
        </CardBody>
      </Card>

      <Card className="st-mt-5">
        <CardHeader
          title="诊断信息"
          description="版本、运行方式、浏览器和最近的错误。已保存的密钥、令牌和你的用户目录都已隐藏。"
        />
        <CardBody>
          <div className="fb-actions">
            <button
              type="button"
              className="ds-btn ds-btn--default ds-btn--sm"
              onClick={() => setPreview((v) => !v)}
              aria-expanded={preview}
            >
              {preview ? "收起" : "查看"}
            </button>
            <button type="button" className="ds-btn ds-btn--default ds-btn--sm" onClick={copyReport}>
              复制
            </button>
          </div>
          {preview ? (
            <pre className="fb-pre" tabIndex={0} aria-label="诊断信息">
              {diag || "加载中..."}
            </pre>
          ) : null}
        </CardBody>
      </Card>

      <Card className="st-mt-5">
        <CardHeader
          title="GitHub issue"
          description="打开 GitHub 仓库的新建 issue 页面，并把上面内容预填进去。你在 GitHub 上提交之前，什么都不会发出。"
        />
        <CardBody>
          <div className="fb-actions">
            <button
              type="button"
              className="ds-btn ds-btn--primary ds-btn--md"
              onClick={openIssue}
              disabled={busy}
            >
              {busy ? "准备中..." : "在 GitHub 上报告"}
            </button>
            <span className="fb-tip">提交前请确认 issue 里没有真实候选人隐私信息。</span>
          </div>
          {note ? (
            <div className="fb-note" role="status">
              {note}
              {issueLink ? (
                <>
                  {" "}
                  <a href={issueLink} target="_blank" rel="noopener noreferrer" className="ai-link">
                    打开 issue
                  </a>
                </>
              ) : null}
            </div>
          ) : null}
        </CardBody>
      </Card>

      <Card className="st-mt-5">
        <CardHeader
          title={total > 0 ? `最近错误 · ${total}` : "最近错误"}
          description="页面脚本错误与失败的接口请求，只保存在本机，最多 20 条。"
        />
        <CardBody>
          {shown.length === 0 ? (
            <div className="fb-empty">还没有记录到错误。</div>
          ) : (
            <ul className="fb-errors">
              {shown.map((e, i) => (
                <li key={`${e.time}-${i}`} className="fb-entry">
                  <div className="fb-entry__main">
                    <span className="fb-entry__text">{e.text}</span>
                    <span className="fb-entry__meta">{formatErrorLine(e)}</span>
                  </div>
                  <Tag tone={e.level === "error" ? "danger" : "warn"} size="sm">
                    {e.source === "api" ? "接口" : "页面"}
                  </Tag>
                </li>
              ))}
            </ul>
          )}
          <div className="fb-actions fb-actions--foot">
            <button type="button" className="ds-btn ds-btn--default ds-btn--sm" onClick={clearAll} disabled={total === 0}>
              清空错误记录
            </button>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
