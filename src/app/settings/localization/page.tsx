// AI Hunter · /settings/localization
// 通用设置 → 本地化
// 6 字段 (默认语言 / 每周开始 / 日期格式 / 英文版简历日期 / 时间格式 / 财年开始)
// 鉴权: admin + boss 角色可读写, 其他角色只读
// 视觉: 设计系统 v2 (PageHeader + Card + Field + Banner)

"use client";

// v0.8.32 hotfix (D-35/D-36 铁律): settings 需要 admin/boss session 才能渲染,
// build 阶段没 session 触发 prerender 失败 (实战: /settings/company "Cannot read properties of undefined (reading 'run')")。
// force-dynamic 让 next 14 build 跳过 prerender, 只走运行时 render。
export const dynamic = 'force-dynamic';

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Banner, Button, Card, CardBody, CardHeader, Field, PageHeader, Select } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface Localization {
  defaultLanguage: "zh-CN" | "en" | "zh-TW";
  weekStart: "monday" | "sunday";
  dateFormat: "YYYY/MM/DD" | "DD/MM/YYYY" | "MM/DD/YYYY" | "YYYY-MM-DD";
  resumeDateFormatEn: "Jan 2024" | "January 2024" | "2024-01" | "2024/01";
  timeFormat: "12h" | "24h";
  fiscalYearStartMonth: number;
}

interface CompanySetting extends Localization {
  shortName: string | null;
  companyUrl: string | null;
  meetingRoomRememberUsername: boolean;
  loginLogo: string | null;
  navLogo: string | null;
  favicon: string | null;
  loginCarousel: string | null;
  loginBackground: string | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

interface UserSession { id: string; role: string; name: string; }

const LANG_OPTIONS = [
  { value: "zh-CN", label: "简体中文" },
  { value: "en", label: "English" },
  { value: "zh-TW", label: "繁体中文" },
] as const;

const WEEK_OPTIONS = [
  { value: "monday", label: "周一" },
  { value: "sunday", label: "周日" },
] as const;

const DATE_OPTIONS = [
  { value: "YYYY/MM/DD", label: "2026/07/29" },
  { value: "YYYY-MM-DD", label: "2026-07-29" },
  { value: "DD/MM/YYYY", label: "29/07/2026" },
  { value: "MM/DD/YYYY", label: "07/29/2026" },
] as const;

const RESUME_DATE_OPTIONS = [
  { value: "Jan 2024", label: "Jan 2024" },
  { value: "January 2024", label: "January 2024" },
  { value: "2024-01", label: "2024-01" },
  { value: "2024/01", label: "2024/01" },
] as const;

const TIME_OPTIONS = [
  { value: "24h", label: "24 小时" },
  { value: "12h", label: "12 小时" },
] as const;

const MONTH_OPTIONS = [
  { value: 1, label: "1 月" },
  { value: 2, label: "2 月" },
  { value: 3, label: "3 月" },
  { value: 4, label: "4 月" },
  { value: 5, label: "5 月" },
  { value: 6, label: "6 月" },
  { value: 7, label: "7 月" },
  { value: 8, label: "8 月" },
  { value: 9, label: "9 月" },
  { value: 10, label: "10 月" },
  { value: 11, label: "11 月" },
  { value: 12, label: "12 月" },
] as const;

export default function LocalizationPage() {
  const router = useRouter();
  const [session, setSession] = useState<UserSession | null>(null);
  const [form, setForm] = useState<CompanySetting | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isReadOnly = session ? !["admin", "boss"].includes(session.role) : true;

  // 加载 session + 数据
  useEffect(() => {
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((s) => {
        if (!s?.id) {
          router.push("/login?from=" + encodeURIComponent("/settings/localization"));
          return;
        }
        setSession(s);
        return fetch("/api/settings/company", { credentials: "same-origin" });
      })
      .then((r) => r?.json())
      .then((d) => {
        if (d) setForm(d);
      })
      .catch((e) => setError(e?.message || "加载失败"));
  }, [router]);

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
      setForm(j.data);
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

  // 分段控件
  const Seg = <T extends string | number>(opts: readonly { value: T; label: string }[], value: T, onChange: (v: T) => void) => (
    <div className="st-seg">
      {opts.map((o) => (
        <button
          key={String(o.value)}
          type="button"
          disabled={isReadOnly}
          onClick={() => !isReadOnly && onChange(o.value)}
          className={`st-seg__btn${value === o.value ? " is-active" : ""}`}
          aria-pressed={value === o.value}
        >
          {o.label}
        </button>
      ))}
    </div>
  );

  return (
    <div>
      <PageHeader
        title="本地化"
        description="语言 / 日期 / 时间 / 财年"
        breadcrumb={
          <span className="st-crumb">
            <a href="/settings">设置</a>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">本地化</span>
          </span>
        }
      />

      {isReadOnly && (
        <Banner tone="warn" icon={<Icon name="alert" size={16} />} className="st-mb-4">
          当前角色「{labelOf(ROLE_LABEL, session?.role ?? "")}」只读, 仅管理员 / 老板可修改本地化
        </Banner>
      )}

      <Card>
        <CardHeader title="本地化" />
        <CardBody>
          {/* 默认语言 */}
          <Field label="默认语言" className="st-mb-4">
            {Seg(LANG_OPTIONS, form.defaultLanguage, (v) => setForm({ ...form, defaultLanguage: v as any }))}
          </Field>

          {/* 每周开始 */}
          <Field label="每周开始" className="st-mb-4">
            {Seg(WEEK_OPTIONS, form.weekStart, (v) => setForm({ ...form, weekStart: v as any }))}
          </Field>

          {/* 日期时间格式 (嵌套) */}
          <Field label="日期时间格式" className="st-mb-4">
            <div className="st-stack st-stack--tight">
              <div>
                <div className="st-sub st-loc-label">日期</div>
                {Seg(DATE_OPTIONS, form.dateFormat, (v) => setForm({ ...form, dateFormat: v as any }))}
              </div>
              <div>
                <div className="st-sub st-loc-label">英文版简历日期</div>
                {Seg(RESUME_DATE_OPTIONS, form.resumeDateFormatEn, (v) => setForm({ ...form, resumeDateFormatEn: v as any }))}
              </div>
              <div>
                <div className="st-sub st-loc-label">时间</div>
                {Seg(TIME_OPTIONS, form.timeFormat, (v) => setForm({ ...form, timeFormat: v as any }))}
              </div>
            </div>
          </Field>

          {/* 财年开始 (下拉) */}
          <div className="st-mb-4">
            <Select
              label="财年开始 (月)"
              value={form.fiscalYearStartMonth}
              disabled={isReadOnly}
              onChange={(e) => setForm({ ...form, fiscalYearStartMonth: Number(e.target.value) })}
              className="st-loc-fy-select"
              options={MONTH_OPTIONS.map((m) => ({ value: String(m.value), label: m.label }))}
            />
          </div>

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
