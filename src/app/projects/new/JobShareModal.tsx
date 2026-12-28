"use client";

import { useState } from "react";

// AI Hunter · 朋友圈招聘分享链接 (T3.4 / D1 #12)
// 弹窗组件 — HR/顾问在项目创建后,生成朋友圈招聘链接
//
// 用法:
//   <JobShareModal
//     projectId="proj-xxx"
//     jdText="岗位: ..."
//     projectName="蚂蚁集团 · 高级产品经理"
//     onClose={() => setOpen(false)}
//   />
//
// 行为:
//   1. 用户选 hideCompany + hideAddress + 填 region + 选 expiresInDays
//   2. 调 POST /api/job-share/create
//   3. 拿到 shareUrl + qrcodeDataUrl 后,弹窗切到"结果视图":
//      - 二维码 (dataURL img)
//      - 链接 (复制按钮)
//      - "下载海报"按钮 (调 /api/job-share/{token}/poster)
//      - 复制文案 (朋友圈分享话术)
//
// 风格: 跟主站设计系统保持一致 (ds-btn / ds-tag / --ds-* token), 无渐变无毛玻璃

import { Banner, Button, Field } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface JobShareModalProps {
  projectId: string;
  jdText: string;
  projectName: string;
  onClose: () => void;
}

interface ShareResult {
  shareToken: string;
  shareUrl: string;
  qrcodeDataUrl: string;
  expiresAt: string;
  hideCompany: boolean;
  hideAddress: boolean;
  region: string | null;
}

const EXPIRES_OPTIONS = [
  { value: 7, label: "7 天" },
  { value: 14, label: "14 天" },
  { value: 30, label: "30 天 (推荐)" },
  { value: 60, label: "60 天" },
  { value: 90, label: "90 天" },
];

const REGION_PRESETS = [
  "上海徐汇区",
  "上海浦东新区",
  "北京朝阳区",
  "北京海淀区",
  "深圳南山区",
  "深圳福田区",
  "杭州西湖区",
  "杭州余杭区",
  "广州天河区",
  "成都高新区",
];

export default function JobShareModal({
  projectId,
  jdText,
  projectName,
  onClose,
}: JobShareModalProps) {
  const [hideCompany, setHideCompany] = useState(true);
  const [hideAddress, setHideAddress] = useState(true);
  const [region, setRegion] = useState(REGION_PRESETS[0]);
  const [regionCustom, setRegionCustom] = useState("");
  const [expiresInDays, setExpiresInDays] = useState(30);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ShareResult | null>(null);
  const [copied, setCopied] = useState(false);

  const finalRegion = regionCustom.trim() || region;

  const handleCreate = async () => {
    setCreating(true);
    setError(null);
    try {
      const r = await fetch("/api/job-share/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          jdText,
          hideCompany,
          hideAddress,
          region: finalRegion,
          expiresInDays,
        }),
      });
      const data = await r.json();
      if (!r.ok || !data.ok) {
        setError(data.message || data.error || "创建失败");
        return;
      }
      setResult({
        shareToken: data.share.shareToken,
        shareUrl: data.share.shareUrl,
        qrcodeDataUrl: data.share.qrcodeDataUrl,
        expiresAt: data.share.expiresAt,
        hideCompany: data.share.hideCompany,
        hideAddress: data.share.hideAddress,
        region: data.share.region,
      });
    } catch (e: any) {
      setError("网络错误: " + (e?.message || String(e)));
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 降级:用 prompt
      window.prompt("复制链接:", result.shareUrl);
    }
  };

  const handleCopyWechatText = async () => {
    if (!result) return;
    const text = `${projectName} 招聘中\n` +
      `工作区域: ${finalRegion}\n` +
      `投递链接: ${result.shareUrl}\n` +
      `链接 ${expiresInDays} 天内有效, 扫码即可投递\n` +
      `— 由 AI Hunter 智能招聘平台生成`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("复制朋友圈文案:", text);
    }
  };

  // ============== 渲染 ==============

  return (
    <div
      role="dialog"
      aria-label="生成朋友圈招聘链接"
      onClick={onClose}
      className="pg-modal"
    >
      <div
        role="document"
        onClick={(e) => e.stopPropagation()}
        className="pg-modal__panel"
      >
        {/* 顶部标题栏 */}
        <div className="pg-modal__hd">
          <div>
            <div className="pg-modal__title pg-icon-text">
              <Icon name="send" size={16} />
              生成朋友圈招聘链接
            </div>
            <div className="pg-muted">{projectName}</div>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="关闭">
            <Icon name="close" size={16} />
          </Button>
        </div>

        {!result ? (
          // ============== 配置视图 ==============
          <div className="pg-modal__bd">
            {/* 脱敏开关 */}
            <div className="pg-mb-4">
              <div className="pg-sec-title pg-icon-text">
                <Icon name="lock" size={14} />
                隐私脱敏
              </div>
              <div className="pg-stack--tight pg-stack">
                <Toggle
                  checked={hideCompany}
                  onChange={setHideCompany}
                  label="隐藏客户公司名"
                  desc="公开页 / 海报 / 朋友圈文案都显示「XX 公司」"
                />
                <Toggle
                  checked={hideAddress}
                  onChange={setHideAddress}
                  label="隐藏具体地址 (脱敏到 区/县)"
                  desc="路/街/号/大厦 替换为「(大致位置)」"
                />
              </div>
            </div>

            {/* 区域 */}
            <div className="pg-mb-4">
              <div className="pg-sec-title pg-icon-text">
                <Icon name="pin" size={14} />
                工作区域
              </div>
              <div className="pg-share__pills">
                {REGION_PRESETS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => {
                      setRegion(r);
                      setRegionCustom("");
                    }}
                    className={`pg-chip ${region === r && !regionCustom ? "pg-chip--on" : ""}`}
                  >
                    {r}
                  </button>
                ))}
              </div>
              <Field label="或自定义区域">
                <input
                  className="ds-field__control"
                  value={regionCustom}
                  onChange={(e) => setRegionCustom(e.target.value)}
                  placeholder="例: 上海长宁区"
                />
              </Field>
            </div>

            {/* 过期时间 */}
            <div className="pg-mb-4">
              <div className="pg-sec-title pg-icon-text">
                <Icon name="calendar" size={14} />
                链接有效期
              </div>
              <div className="pg-share__pills">
                {EXPIRES_OPTIONS.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    onClick={() => setExpiresInDays(o.value)}
                    className={`pg-chip ${expiresInDays === o.value ? "pg-chip--on" : ""}`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            {error && (
              <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="pg-mb-4">
                {error}
              </Banner>
            )}

            {/* 操作按钮 */}
            <div className="pg-modal__ft pg-modal__ft--between">
              <Button variant="default" onClick={onClose}>
                取消
              </Button>
              <Button
                variant="primary"
                onClick={handleCreate}
                disabled={creating}
                loading={creating}
                icon={creating ? undefined : <Icon name="sparkles" size={16} />}
              >
                {creating ? "生成中..." : "生成链接 + 二维码"}
              </Button>
            </div>
          </div>
        ) : (
          // ============== 结果视图 ==============
          <div className="pg-modal__bd">
            <div className="pg-share__result">
              <div className="pg-share__result-title pg-icon-text">
                <Icon name="check-circle" size={16} />
                招聘链接已生成
              </div>
              <div className="pg-muted">
                {expiresInDays} 天有效 · {result.region || "区域未填"}
                {result.hideCompany && " · 客户名已脱敏"}
                {result.hideAddress && " · 地址已脱敏"}
              </div>
            </div>

            {/* 二维码 */}
            <div className="pg-share__qr pg-mb-4">
              <img src={result.qrcodeDataUrl} alt="招聘二维码" />
            </div>

            {/* 链接 */}
            <div className="pg-mb-4">
              <div className="pg-sec-title pg-icon-text">
                <Icon name="link" size={14} />
                投递链接
              </div>
              <div className="pg-share__link">
                <input
                  className="ds-field__control"
                  readOnly
                  value={result.shareUrl}
                  onClick={(e) => e.currentTarget.select()}
                />
                <Button
                  variant={copied ? "default" : "primary"}
                  onClick={handleCopy}
                  icon={<Icon name={copied ? "check-circle" : "clipboard"} size={14} />}
                >
                  {copied ? "已复制" : "复制链接"}
                </Button>
              </div>
            </div>

            {/* 操作按钮组 */}
            <div className="pg-row pg-mb-4">
              <a
                href={`/api/job-share/${result.shareToken}/poster`}
                download={`招聘海报-${projectName}.png`}
                className="pg-btn-link pg-btn-link--ghost pg-grow"
              >
                <Icon name="download" size={14} />
                下载海报
              </a>
              <a
                href={`/api/job-share/${result.shareToken}/stats`}
                target="_blank"
                rel="noopener"
                className="pg-btn-link pg-btn-link--ghost pg-grow"
              >
                <Icon name="chart" size={14} />
                查看统计
              </a>
              <button
                type="button"
                onClick={handleCopyWechatText}
                className="pg-btn-link pg-btn-link--ghost pg-grow"
              >
                <Icon name="clipboard" size={14} />
                复制朋友圈文案
              </button>
            </div>

            {/* 提示 */}
            <div className="pg-notice pg-notice--warn">
              <Icon name="bulb" size={14} />
              <span>
                <strong>使用建议</strong>: 二维码可保存到手机相册, 微信扫一扫即可; 朋友圈文案已自动生成, 直接粘贴发圈; 海报可下载打印贴线下。
              </span>
            </div>

            <div className="pg-modal__ft pg-modal__ft--between pg-mt-4">
              <span className="pg-muted">链接生成后可随时关闭本窗口</span>
              <Button variant="primary" onClick={onClose}>
                完成
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ============== 小组件: Toggle ==============

function Toggle({
  checked,
  onChange,
  label,
  desc,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  desc: string;
}) {
  return (
    <label className={`pg-switch-row ${checked ? "pg-switch-row--on" : ""}`}>
      <span
        className={`pg-switch ${checked ? "pg-switch--on" : ""}`}
        onClick={(e) => {
          e.preventDefault();
          onChange(!checked);
        }}
        role="switch"
        aria-checked={checked}
        aria-label={label}
      >
        <span className="pg-switch__track" />
        <span className="pg-switch__thumb" />
      </span>
      <span className="pg-grow">
        <span className="pg-switch-row__label">{label}</span>
        <span className="pg-switch-row__desc">{desc}</span>
      </span>
    </label>
  );
}
