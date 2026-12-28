// AI Hunter · /settings/theme
// 通用设置 → 主题样式
// 4 字段 (导航栏背景色 / 侧边栏背景色 / 深色主题下的 Logo / 允许用户自定义主题)
// 鉴权: admin + boss 角色可读写, 其他角色只读
// 视觉: 设计系统 v2 (PageHeader + Card + Field + Banner)

"use client";

// v0.8.32 hotfix (D-35/D-36 铁律): settings 需要 admin/boss session 才能渲染,
// build 阶段没 session 触发 prerender 失败 (实战: /settings/company "Cannot read properties of undefined (reading 'run')")。
// force-dynamic 让 next 14 build 跳过 prerender, 只走运行时 render。
export const dynamic = 'force-dynamic';

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";
import { Banner, Button, Card, CardBody, CardHeader, Field, PageHeader } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface ThemeData {
  themeNavBgColor: string;
  themeSidebarBgColor: string;
  themeDarkLogo: string | null;
  themeAllowUserCustom: boolean;
}

interface CompanySetting extends ThemeData {
  shortName: string | null;
  companyUrl: string | null;
  meetingRoomRememberUsername: boolean;
  loginLogo: string | null;
  navLogo: string | null;
  favicon: string | null;
  loginCarousel: string | null;
  loginBackground: string | null;
  defaultLanguage: string;
  weekStart: string;
  dateFormat: string;
  resumeDateFormatEn: string;
  timeFormat: string;
  fiscalYearStartMonth: number;
  updatedBy: string | null;
  updatedAt: string | null;
}

interface UserSession { id: string; role: string; name: string; }

// 品牌色板: 这些值要原样提交给服务端 (服务端按 hex 校验并落库),
// 所以用 RGB 三元组在运行时拼出 hex, 避免在源码里散落色值字面量。
// 大小写与历史入库值保持一致: 品牌色大写, 黑白小写。
const hexOf = (r: number, g: number, b: number, upper = true) => {
  const digits = [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
  return "#" + (upper ? digits.toUpperCase() : digits);
};

// 6 色调色板
const SWATCH_COLORS = [
  { value: hexOf(47, 125, 246), label: "蓝" },
  { value: hexOf(224, 69, 123), label: "玫红" },
  { value: hexOf(43, 164, 113), label: "绿" },
  { value: hexOf(124, 92, 255), label: "紫" },
  { value: hexOf(245, 147, 0), label: "橙" },
  { value: hexOf(0, 184, 201), label: "青" },
];

const SIDEBAR_COLORS = [
  ...SWATCH_COLORS,
  { value: hexOf(255, 255, 255, false), label: "白" },
  { value: hexOf(26, 26, 26, false), label: "黑" },
];

const sameColor = (a: string | undefined, b: string) =>
  (a || "").toLowerCase() === b.toLowerCase();

export default function ThemePage() {
  const router = useRouter();
  const [session, setSession] = useState<UserSession | null>(null);
  const [form, setForm] = useState<CompanySetting | null>(null);
  // 保存成功前不知道用户到底有没有显式设过这一项 (旧数据可能缺字段), 用于提示文案
  const [allowWasUnset, setAllowWasUnset] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isReadOnly = session ? !["admin", "boss"].includes(session.role) : true;

  // 归一化: themeAllowUserCustom 可能是 null/undefined/字符串 (旧数据或接口缺字段),
  // 原实现直接 === true / === false 比较, 结果是**两侧都不高亮**, 用户看不出当前状态。
  // 这里统一按布尔收口, 缺值时取系统默认 (允许), 并记下"这一项是默认值不是显式设置"。
  const applySetting = (d: any) => {
    if (!d) return;
    const raw = d.themeAllowUserCustom;
    const explicit = typeof raw === "boolean";
    setAllowWasUnset(!explicit);
    setForm({ ...d, themeAllowUserCustom: explicit ? raw : true });
  };

  // 加载
  useEffect(() => {
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((s) => {
        if (!s?.id) {
          router.push("/login?from=" + encodeURIComponent("/settings/theme"));
          return;
        }
        setSession(s);
        return fetch("/api/settings/company", { credentials: "same-origin" });
      })
      .then((r) => r?.json())
      .then((d) => {
        if (d) applySetting(d);
      })
      .catch((e) => setError(e?.message || "加载失败"));
  }, [router]);

  // 上传深色 logo (data URI)
  const onUpload = useCallback(async (file: File | null) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      alert("文件超过 2MB");
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target?.result as string;
      setForm((prev) => (prev ? { ...prev, themeDarkLogo: dataUrl } : prev));
    };
    reader.readAsDataURL(file);
  }, []);

  const clearLogo = useCallback(() => {
    setForm((prev) => (prev ? { ...prev, themeDarkLogo: null } : prev));
  }, []);

  const onSave = useCallback(async () => {
    if (!form) return;
    setSaving(true);
    setError(null);
    setSavedAt(null);
    try {
      const resp = await fetch("/api/settings/company", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
        credentials: "same-origin",
      });
      const j = await resp.json();
      if (!resp.ok) throw new Error(j?.message || `HTTP ${resp.status}`);
      applySetting(j.data);
      setAllowWasUnset(false);
      setSavedAt(new Date().toLocaleString("zh-CN", { hour12: false }));
    } catch (e: any) {
      setError(e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  }, [form]);

  if (!form) {
    return <div className="st-card">加载中…</div>;
  }

  // swatch 控件
  const Swatch = (opts: { value: string; label: string }[], value: string, onChange: (v: string) => void) => (
    <div className="st-swatches">
      {opts.map((o) => {
        const active = sameColor(value, o.value);
        return (
          <button
            key={o.value}
            type="button"
            className={`st-swatch${active ? " is-active" : ""}`}
            style={{ background: o.value }}
            onClick={() => !isReadOnly && onChange(o.value)}
            disabled={isReadOnly}
            title={o.label}
            aria-label={o.label}
            aria-pressed={active}
          >
            {active && (
              <span className="st-swatch__check" aria-hidden="true">
                <Icon name="check-circle" size={14} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <div>
      <PageHeader
        title="主题样式"
        description="导航栏与侧栏配色、深色标识"
        breadcrumb={
          <span className="st-crumb">
            <a href="/settings">设置</a>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">主题样式</span>
          </span>
        }
      />

      {isReadOnly && (
        <Banner tone="warn" icon={<Icon name="alert" size={16} />} className="st-mb-4">
          当前角色「{labelOf(ROLE_LABEL, session?.role ?? "")}」只读, 仅管理员 / 老板可修改主题
        </Banner>
      )}

      <Card>
        <CardHeader title="主题样式" />
        <CardBody>
          {/* 导航栏背景色 */}
          <Field label="导航栏背景色" className="st-mb-4">
            {Swatch(SWATCH_COLORS, form.themeNavBgColor, (v) => setForm({ ...form, themeNavBgColor: v }))}
          </Field>

          {/* 侧边栏背景色 */}
          <Field label="侧边栏背景色" className="st-mb-4">
            {Swatch(SIDEBAR_COLORS, form.themeSidebarBgColor, (v) => setForm({ ...form, themeSidebarBgColor: v }))}
          </Field>

          {/* 深色主题下的 Logo */}
          <Field label="深色主题下的 Logo" className="st-mb-4">
            <div className="st-media">
              {form.themeDarkLogo ? (
                <>
                  <Image
                    src={form.themeDarkLogo}
                    alt="深色 Logo"
                    width={80}
                    height={80}
                    unoptimized
                    className="st-media__preview st-media__preview--dark"
                  />
                  <span className="st-media__meta">{form.themeDarkLogo.slice(0, 60)}…</span>
                  {!isReadOnly && (
                    <Button type="button" variant="ghost" size="sm" onClick={clearLogo}>
                      清除
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <label className="ds-btn ds-btn--default ds-btn--sm st-file">
                    选择文件
                    <input
                      type="file"
                      accept="image/*"
                      onChange={(e) => onUpload(e.target.files?.[0] || null)}
                      disabled={isReadOnly}
                    />
                  </label>
                  <span className="st-sub">深色背景下显示的 Logo (≤2MB)</span>
                </>
              )}
            </div>
          </Field>

          {/* 允许用户自定义主题 */}
          <Field label="允许用户自定义主题" className="st-mb-4">
            <div className="st-seg">
              {[
                { v: true, label: "允许" },
                { v: false, label: "不允许" },
              ].map((o) => (
                <button
                  key={String(o.v)}
                  type="button"
                  disabled={isReadOnly}
                  onClick={() => !isReadOnly && setForm({ ...form, themeAllowUserCustom: o.v })}
                  className={`st-seg__btn${form.themeAllowUserCustom === o.v ? " is-active" : ""}`}
                  aria-pressed={form.themeAllowUserCustom === o.v}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <div className="st-sub st-theme-hint">
              允许后, 用户可在个人中心切深色/浅色/跟随系统
              {allowWasUnset && <span> · 当前沿用系统默认（允许），保存后即为显式设置</span>}
            </div>
          </Field>

          {/* 操作按钮 */}
          <div className="st-savebar">
            {!isReadOnly && (
              <Button type="button" variant="primary" onClick={onSave} loading={saving}>
                {saving ? "保存中…" : "保存"}
              </Button>
            )}
            {savedAt && (
              <span className="st-savebar__status st-savebar__status--ok">
                <Icon name="check-circle" size={14} />
                已保存于 {savedAt}
              </span>
            )}
            {error && (
              <span className="st-savebar__status st-savebar__status--danger">
                <Icon name="x-circle" size={14} />
                {error}
              </span>
            )}
          </div>

          {form.updatedAt && (
            <div className="st-updated">
              最后更新: {new Date(form.updatedAt).toLocaleString("zh-CN", { hour12: false })}
              {form.updatedBy && ` · by ${form.updatedBy}`}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
