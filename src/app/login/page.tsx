
// AI Hunter · 登录页 v4.0 (2026-11-26 设计系统 v2)
// v3.0 基础: 左右分栏 + 几何符号 logo
// v4.0 变更 (维护者拍板「单一强调色 + 浅底高对比」):
//   1. 去掉 macOS 窗口框与交通灯 —— 那是装饰, 不是这个系统该有的东西
//   2. 去掉背景模糊光斑与噪点纹理 —— 同上
//   3. 保留蓝色系(旧登录页原生蓝 #2563eb), 与主应用统一成一套视觉
//   4. 去掉 emoji 与版本号脚注
//   5. 表单控件走设计系统 v2 的 token

"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

interface PublicCompanySetting {
  shortName: string;
  loginLogo: string | null;
  favicon: string | null;
  loginBackground: string | null;
  companyUrl: string | null;
}

const FALLBACK = {
  shortName: "左宜右有",
  loginLogo: null,
  favicon: null,
  loginBackground: null,
  companyUrl: null,
} as const;

// 公司文字 logo
const COMPANY = "左宜右有";

// 几何符号 logo: 严格轴对称双三角 (关于 x=32 完全镜像, 面积相同)
// 左实心「宜」= 已就位 / 右粗描边「有」= 待寻访 —— 一虚一实, 但几何完全对称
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

export default function LoginPage() {
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [showPwd, setShowPwd] = useState(false);
  const [remember, setRemember] = useState(true);
  const [capsOn, setCapsOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cs, setCs] = useState<PublicCompanySetting>(FALLBACK);

  const phoneWrapRef = useRef<HTMLDivElement | null>(null);
  const pwdWrapRef = useRef<HTMLDivElement | null>(null);
  const errorTipRef = useRef<HTMLDivElement | null>(null);
  const btnTextRef = useRef<HTMLSpanElement | null>(null);

  // 加载公司信息
  useEffect(() => {
    fetch("/api/public/company-setting", { credentials: "omit" })
      .then((r) => (r.ok ? r.json() : FALLBACK))
      .then((d) => setCs({ ...FALLBACK, ...d }))
      .catch(() => setCs(FALLBACK));
  }, []);

  function showError(msg: string, wrap?: HTMLDivElement | null) {
    setError(msg);
    // 强制重排触发 shake 动画
    if (errorTipRef.current) {
      errorTipRef.current.classList.remove("lg-shake");
      void errorTipRef.current.offsetWidth;
      errorTipRef.current.classList.add("lg-shake");
    }
    if (wrap) wrap.classList.add("lg-invalid");
  }

  function clearInvalid(wraps: (HTMLDivElement | null)[]) {
    for (const w of wraps) w?.classList.remove("lg-invalid");
  }

  function setLoadingState(loading: boolean) {
    setLoading(loading);
    if (btnTextRef.current) {
      btnTextRef.current.textContent = loading ? "登录中" : "登 录";
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    clearInvalid([phoneWrapRef.current, pwdWrapRef.current]);

    const p = phone.trim();
    if (!p) { showError("请输入手机号", phoneWrapRef.current); return; }
    if (!/^1[3-9]\d{9}$/.test(p)) { showError("手机号格式不正确, 请检查", phoneWrapRef.current); return; }
    if (!password) { showError("请输入密码", pwdWrapRef.current); return; }
    if (password.length < 6) { showError("密码长度至少 6 位", pwdWrapRef.current); return; }

    setLoadingState(true);
    try {
      const r = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: p, password, remember }),
      });
      const data = await r.json();
      if (!r.ok) {
        showError(data.message ?? data.error ?? "手机号或密码错误");
        setLoadingState(false);
        return;
      }
      if (btnTextRef.current) btnTextRef.current.textContent = "登录成功";
      setTimeout(() => {
        if (data.mustChangePassword) {
          router.push("/change-password?reason=first_login");
        } else {
          router.push("/");
        }
        router.refresh();
      }, 400);
    } catch (err: any) {
      showError(err?.message ?? "网络异常, 请稍后重试");
      setLoadingState(false);
    }
  }

  return (
    <div
      className="lg-root"
      style={cs.loginBackground ? { backgroundImage: `url(${cs.loginBackground})`, backgroundSize: "cover" } : undefined}
    >
      <div className="lg-card">
        {/* 几何符号 + 文字 logo */}
        <div className="lg-brand">
          <div className="lg-brand__mark">
            <BrandMark />
          </div>
          <div>
            <div className="lg-brand__name">{COMPANY}</div>
            <div className="lg-brand__sub">AI Hunter · 智能猎头系统</div>
          </div>
        </div>

        <h1 className="lg-title">登录</h1>
        <p className="lg-desc">顾问、Leader、老板、管理员、财务五角色端。从寻访、推荐、面试到入职，每个环节深度嵌入 AI。</p>

        <form onSubmit={handleSubmit} noValidate>
          <div className="lg-field" ref={phoneWrapRef}>
            <input
              className="lg-input"
              type="tel"
              inputMode="numeric"
              maxLength={11}
              autoComplete="username"
              placeholder="手机号"
              aria-label="手机号"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value.replace(/\D/g, "").slice(0, 11));
                clearInvalid([phoneWrapRef.current]);
              }}
            />
          </div>

          <div className="lg-field" ref={pwdWrapRef}>
            <div className="lg-input-wrap">
              <input
                className="lg-input lg-input--with-eye"
                type={showPwd ? "text" : "password"}
                autoComplete="current-password"
                placeholder="密码"
                aria-label="密码"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  clearInvalid([pwdWrapRef.current]);
                }}
                onKeyUp={(e) => {
                  if (e.getModifierState) setCapsOn(e.getModifierState("CapsLock"));
                }}
                onBlur={() => setCapsOn(false)}
              />
              <button
                type="button"
                className="lg-eye"
                onClick={() => setShowPwd((v) => !v)}
                title="显示或隐藏密码"
                aria-label={showPwd ? "隐藏密码" : "显示密码"}
                tabIndex={-1}
              >
                {showPwd ? (
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M17.94 17.94A10.6 10.6 0 0 1 12 19c-6.5 0-10-7-10-7a17.6 17.6 0 0 1 4.06-4.94M9.9 4.24A9.5 9.5 0 0 1 12 5c6.5 0 10 7 10 7a17.7 17.7 0 0 1-2.16 3.19M14.12 14.12A3 3 0 1 1 9.88 9.88" />
                    <line x1="2" y1="2" x2="22" y2="22" />
                  </svg>
                ) : (
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
            {capsOn ? <div className="lg-hint">大写锁定已开启</div> : null}
          </div>

          <div className="lg-row">
            <label className="lg-remember">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              7 天内自动登录
            </label>
            <Link className="lg-forgot" href="/forgot-password">
              忘记密码
            </Link>
          </div>

          <button type="submit" className="lg-submit" disabled={loading}>
            {loading ? <span className="lg-spinner" aria-hidden="true" /> : null}
            <span ref={btnTextRef}>{loading ? "登录中" : "登 录"}</span>
          </button>
          <div className="lg-error" ref={errorTipRef} role="alert">{error}</div>
        </form>

        <div className="lg-foot">内部系统 · 仅限授权员工</div>
      </div>
    </div>
  );
}
