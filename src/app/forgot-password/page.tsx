"use client";

// AI Hunter · 忘记密码 · 自助重置
// 两步:
//   第 1 步: 填手机号 → 申请重置码 (码通过飞书发给系统管理员)
//   第 2 步: 填重置码 + 新密码 → 完成重置 → 强制改密
// 视觉: 与 /login 同一套 lg-* 语言 (居中单卡片, 暖白底, 蓝色强调)

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/Icon";

/** 几何符号 logo: 与登录页一致 (严格轴对称双三角, 左实心 / 右粗描边) */
function BrandMark({ className }: { className?: string }) {
  return (
    <span className={className} aria-hidden="true">
      <svg viewBox="0 0 64 64" focusable="false">
        <path d="M11 13 L32 32 L11 51 Z" fill="currentColor" />
        <path d="M53 13 L32 32 L53 51 Z" fill="none" stroke="currentColor" strokeWidth={8} strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/** 眼睛图标 (显示 / 隐藏密码) */
function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {off ? (
        <>
          <path d="M17.94 17.94A10.6 10.6 0 0 1 12 19c-6.5 0-10-7-10-7a17.6 17.6 0 0 1 4.06-4.94M9.9 4.24A9.5 9.5 0 0 1 12 5c6.5 0 10 7 10 7a17.7 17.7 0 0 1-2.16 3.19M14.12 14.12A3 3 0 1 1 9.88 9.88" />
          <line x1="2" y1="2" x2="22" y2="22" />
        </>
      ) : (
        <>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  );
}

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [step, setStep] = useState<1 | 2>(1);
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPwd, setConfirmPwd] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function requestCode(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const p = phone.trim();
    if (!/^1[3-9]\d{9}$/.test(p)) {
      setError("请输入正确的 11 位手机号");
      return;
    }
    setLoading(true);
    try {
      const r = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: p }),
      });
      const data = await r.json();
      if (!r.ok) {
        setError(data.message ?? data.error ?? "申请失败, 请稍后重试");
        setLoading(false);
        return;
      }
      setNotice(data.message ?? "重置码已发送");
      setStep(2);
      setLoading(false);
    } catch (err: any) {
      setError(err?.message ?? "网络异常, 请稍后重试");
      setLoading(false);
    }
  }

  async function doReset(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!code.trim()) {
      setError("请输入重置码");
      return;
    }
    if (newPassword.length < 6) {
      setError("新密码至少 6 位");
      return;
    }
    if (newPassword !== confirmPwd) {
      setError("两次输入的新密码不一致");
      return;
    }

    setLoading(true);
    try {
      const r = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: phone.trim(), code: code.trim(), newPassword }),
      });
      const data = await r.json();
      if (!r.ok) {
        setError(data.message ?? data.error ?? "重置失败, 请稍后重试");
        setLoading(false);
        return;
      }
      setNotice("密码重置成功, 正在前往登录页…");
      setTimeout(() => router.push("/login?reset=1"), 1200);
    } catch (err: any) {
      setError(err?.message ?? "网络异常, 请稍后重试");
      setLoading(false);
    }
  }

  return (
    <div className="lg-root misc-auth-root">
      <div className="lg-card">
        <div className="lg-brand">
          <div className="lg-brand__mark">
            <BrandMark />
          </div>
          <div>
            <div className="lg-brand__name">左宜右有</div>
            <div className="lg-brand__sub">AI Hunter · 智能猎头系统</div>
          </div>
        </div>

        <h1 className="lg-title">重置密码</h1>
        <div className="misc-auth-steps">
          <span className={step === 1 ? "misc-auth-step misc-auth-step--active" : "misc-auth-step"}>
            <Icon name="check-circle" size={14} />
            第 1 步 · 申请重置码
          </span>
          <span className={step === 2 ? "misc-auth-step misc-auth-step--active" : "misc-auth-step"}>
            <Icon name="key" size={14} />
            第 2 步 · 设置新密码
          </span>
        </div>

        {notice ? (
          <div className="misc-auth-notice" role="status">
            <Icon name="check-circle" size={16} />
            <span>{notice}</span>
          </div>
        ) : null}

        {step === 1 ? (
          <form onSubmit={requestCode} noValidate>
            <div className="lg-field">
              <div className="misc-input-wrap">
                <span className="misc-input-icon">
                  <Icon name="user" size={16} />
                </span>
                <input
                  className="lg-input"
                  type="tel"
                  inputMode="numeric"
                  maxLength={11}
                  autoComplete="username"
                  placeholder="注册手机号"
                  aria-label="注册手机号"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value.replace(/\D/g, "").slice(0, 11))}
                />
              </div>
            </div>

            <button type="submit" className="lg-submit" disabled={loading}>
              {loading ? <span className="lg-spinner" aria-hidden="true" /> : null}
              <span>{loading ? "提交中" : "获取重置码"}</span>
            </button>

            <div className="misc-auth-foot">
              重置码将通过飞书发送给系统管理员，<b>15 分钟</b>内有效
            </div>
          </form>
        ) : (
          <form onSubmit={doReset} noValidate>
            <div className="lg-field">
              <div className="misc-input-wrap">
                <span className="misc-input-icon">
                  <Icon name="key" size={16} />
                </span>
                <input
                  className="lg-input"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="6 位重置码"
                  aria-label="6 位重置码"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                />
              </div>
            </div>

            <div className="lg-field">
              <div className="misc-input-wrap misc-input-wrap--pw">
                <span className="misc-input-icon">
                  <Icon name="lock" size={16} />
                </span>
                <input
                  className="lg-input"
                  type={showPwd ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="新密码（至少 6 位）"
                  aria-label="新密码"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="lg-eye"
                  onClick={() => setShowPwd((v) => !v)}
                  title="显示或隐藏密码"
                  aria-label={showPwd ? "隐藏密码" : "显示密码"}
                  tabIndex={-1}
                >
                  <EyeIcon off={showPwd} />
                </button>
              </div>
            </div>

            <div className="lg-field">
              <div className="misc-input-wrap">
                <span className="misc-input-icon">
                  <Icon name="lock" size={16} />
                </span>
                <input
                  className="lg-input"
                  type={showPwd ? "text" : "password"}
                  autoComplete="new-password"
                  placeholder="再次输入新密码"
                  aria-label="确认新密码"
                  value={confirmPwd}
                  onChange={(e) => setConfirmPwd(e.target.value)}
                />
              </div>
            </div>

            <button type="submit" className="lg-submit" disabled={loading}>
              {loading ? <span className="lg-spinner" aria-hidden="true" /> : null}
              <span>{loading ? "提交中" : "重置密码"}</span>
            </button>

            <div className="misc-auth-foot">
              手机号：<b>{phone}</b>
              <div>
                <button
                  type="button"
                  className="misc-link"
                  onClick={() => {
                    setStep(1);
                    setCode("");
                    setError(null);
                  }}
                >
                  重新申请重置码
                </button>
              </div>
            </div>
          </form>
        )}

        {error ? (
          <div className="misc-auth-error" role="alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        ) : null}
      </div>

      <div className="lg-foot misc-auth-pagefoot">左宜右有 · AI Hunter 智能猎头管理系统</div>
    </div>
  );
}
