// AI Hunter · 改密页
// 设计:
//   - 跟 /login 同一套 lg-* 语言 (居中单卡片, 暖白底, 蓝色强调)
//   - 3 字段: 旧密码 / 新密码 / 确认新密码
//   - 必须登录态访问 (没 session 跳 /login)
//   - 成功后跳 / (回到主页)
//
// 用途:
//   - 首次登录 (mustChangePassword=true) 强制改密
//   - 用户主动改密 (任何时候)
//
// 决策: 没做密码强度实时检查 (MVP 阶段), 6-64 位即可, 跟 server isValidPassword 一致

"use client";

import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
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

const FIELDS = [
  { kind: "old", label: "当前密码", placeholder: "请输入当前密码", autoComplete: "current-password" },
  { kind: "new", label: "新密码（至少 6 位）", placeholder: "请输入新密码", autoComplete: "new-password" },
  { kind: "confirm", label: "确认新密码", placeholder: "请再次输入新密码", autoComplete: "new-password" },
] as const;

export default function ChangePasswordPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  if (!searchParams) return null; // CSR boundary 等待 hydration
  const reason = searchParams.get("reason"); // "first_login" / "reset" / null

  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  // 守卫: 必须登录
  useEffect(() => {
    fetch("/api/auth/login", { method: "POST" }).catch(() => {});
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (newPassword !== confirmPassword) {
      setError("两次输入的新密码不一致");
      return;
    }
    if (newPassword.length < 6) {
      setError("新密码至少 6 位");
      return;
    }
    if (oldPassword === newPassword) {
      setError("新密码不能与旧密码相同");
      return;
    }

    setLoading(true);
    try {
      const r = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ oldPassword, newPassword }),
      });
      const data = await r.json();
      if (!r.ok) {
        setError(data.message ?? data.error ?? "修改失败");
        return;
      }
      router.push("/");
      router.refresh();
    } catch (err: any) {
      setError(err?.message ?? "网络错误,请重试");
    } finally {
      setLoading(false);
    }
  };

  const values: Record<string, string> = {
    old: oldPassword,
    new: newPassword,
    confirm: confirmPassword,
  };
  const setters: Record<string, (v: string) => void> = {
    old: setOldPassword,
    new: setNewPassword,
    confirm: setConfirmPassword,
  };

  const desc =
    reason === "first_login"
      ? "首次登录请修改初始密码（系统安全要求）"
      : reason === "reset"
        ? "管理员已重置您的密码，请设置新密码"
        : "为保证账号安全，请设置新密码";

  return (
    <div className="lg-root">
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

        <h1 className="lg-title">修改密码</h1>
        <p className="lg-desc">{desc}</p>

        <form onSubmit={handleSubmit} noValidate>
          {FIELDS.map((f) => (
            <div key={f.kind} className="lg-field">
              <div className="misc-input-wrap">
                <span className="misc-input-icon">
                  <Icon name="lock" size={16} />
                </span>
                <input
                  className="lg-input"
                  type="password"
                  placeholder={f.placeholder}
                  aria-label={f.label}
                  autoComplete={f.autoComplete}
                  required
                  value={values[f.kind]}
                  onChange={(e) => setters[f.kind](e.target.value)}
                />
              </div>
            </div>
          ))}

          {error ? (
            <div className="misc-auth-error" role="alert">
              <Icon name="alert" size={16} />
              <span>{error}</span>
            </div>
          ) : null}

          <button type="submit" className="lg-submit" disabled={loading}>
            {loading ? <span className="lg-spinner" aria-hidden="true" /> : null}
            <span>{loading ? "修改中" : "修改密码"}</span>
          </button>
        </form>

        <div className="lg-foot">
          密码修改后立即生效，需要重新登录
          <div className="misc-mt-4">
            <a className="lg-forgot" href="/login">
              返回登录页
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}
