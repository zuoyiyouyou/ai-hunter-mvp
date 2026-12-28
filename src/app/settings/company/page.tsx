// AI Hunter · /settings/company
// 通用设置 → 公司信息
// 8 字段 (公司简称 / 登录页 Logo / 顶部导航栏 Logo / 网站图标 / 登录页轮播图 / 登录页背景图 / 公司地址 / 会议室设置)
// 鉴权: admin + boss 角色可读写, 其他角色只读
// 视觉: 设计系统 v2 (PageHeader + Card + Field + Banner)

"use client";

// v0.8.32 hotfix (D-35/D-36 铁律): settings 需要 admin/boss session 才能渲染,
// build 阶段没 session 触发 prerender 失败 (实战: /settings/company "Cannot read properties of undefined (reading 'run')")。
// force-dynamic 让 next 14 build 跳过 prerender, 只走运行时 render。
export const dynamic = 'force-dynamic';

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Banner, Button, Card, CardBody, CardHeader, Field, Input, PageHeader } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface CompanySetting {
  workspaceId: string;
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

interface UserSession { id: string; role: string; name: string; workspaceId?: string; }

const IMAGE_SIZE_HINT: Record<string, string> = {
  loginLogo: "格式 png/ico · 32×32px",
  navLogo: "格式 png/ico · 顶部导航栏 Logo",
  favicon: "格式 png/ico · 32×32px · 网站标签页图标",
  loginCarousel: "大小 <1MB · 建议比例 16:10 · 登录页轮播图",
  loginBackground: "大小 <1MB · 建议比例 16:10 · 登录页背景图",
};

const IMAGE_FIELDS: (keyof CompanySetting)[] = [
  "loginLogo", "navLogo", "favicon", "loginCarousel", "loginBackground",
];

export default function CompanySettingsPage() {
  const router = useRouter();
  const [session, setSession] = useState<UserSession | null>(null);
  const [data, setData] = useState<CompanySetting | null>(null);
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
          router.push("/login?from=" + encodeURIComponent("/settings/company"));
          return;
        }
        setSession(s);
        return fetch("/api/settings/company", { credentials: "same-origin" });
      })
      .then((r) => r?.json())
      .then((d) => {
        if (d) {
          setData(d);
          setForm(d);
        }
      })
      .catch((e) => setError(e?.message || "加载失败"));
  }, [router]);

  // 上传图片 (转 base64 data URI 存 PUT)
  const onUpload = useCallback(async (field: keyof CompanySetting, file: File | null) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      alert(`${IMAGE_SIZE_HINT[field] || field} - 文件超过 2MB`);
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const dataUrl = ev.target?.result as string;
      setForm((prev) => (prev ? { ...prev, [field]: dataUrl } : prev));
    };
    reader.readAsDataURL(file);
  }, []);

  const clearImage = useCallback((field: keyof CompanySetting) => {
    setForm((prev) => (prev ? { ...prev, [field]: null } : prev));
  }, []);

  // 提交保存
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
      setData(j.data);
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

  return (
    <div>
      <PageHeader
        title="公司信息"
        description="公司名称、各处标识与地址"
        breadcrumb={
          <span className="st-crumb">
            <a href="/settings">设置</a>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">公司信息</span>
          </span>
        }
      />

      {isReadOnly && (
        <Banner
          tone="warn"
          icon={<Icon name="alert" size={16} />}
          className="st-mb-4"
        >
          当前角色「{labelOf(ROLE_LABEL, session?.role ?? "")}」只读, 仅管理员 / 老板可修改公司信息
        </Banner>
      )}

      <Card>
        <CardHeader title="公司信息" />
        <CardBody>
          {/* 公司简称 (text) */}
          <div className="st-mb-4">
            <Input
              label="公司简称"
              value={form.shortName || ""}
              onChange={(e) => setForm({ ...form, shortName: e.target.value || null })}
              placeholder="例如 AI Hunter"
              disabled={isReadOnly}
              maxLength={100}
            />
          </div>

          {/* 5 个图片字段 */}
          {IMAGE_FIELDS.map((field) => (
            <Field key={field} label={LABEL_MAP[field] || field} className="st-mb-4">
              <div className="st-media">
                {form[field] ? (
                  <>
                    <img
                      src={form[field] as string}
                      alt={LABEL_MAP[field] || field}
                      className="st-media__preview"
                    />
                    <span className="st-media__meta">
                      {(form[field] as string).slice(0, 60)}…
                    </span>
                    {!isReadOnly && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => clearImage(field)}
                      >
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
                        onChange={(e) => onUpload(field, e.target.files?.[0] || null)}
                        disabled={isReadOnly}
                      />
                    </label>
                    <span className="st-sub">{IMAGE_SIZE_HINT[field]}</span>
                  </>
                )}
              </div>
            </Field>
          ))}

          {/* 公司地址 (text) */}
          <div className="st-mb-4">
            <Input
              label="公司地址"
              value={form.companyUrl || ""}
              onChange={(e) => setForm({ ...form, companyUrl: e.target.value || null })}
              placeholder="例如 aihunter.example.com"
              disabled={isReadOnly}
              maxLength={200}
            />
          </div>

          {/* 会议室设置 (chip 开关) */}
          <Field label="会议室设置" className="st-mb-4">
            <button
              type="button"
              className={`st-toggle${form.meetingRoomRememberUsername ? " is-on" : ""}`}
              onClick={() => !isReadOnly && setForm({ ...form, meetingRoomRememberUsername: !form.meetingRoomRememberUsername })}
              disabled={isReadOnly}
              aria-pressed={form.meetingRoomRememberUsername}
            >
              {form.meetingRoomRememberUsername && <Icon name="check-circle" size={14} />}
              记住用户名
            </button>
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

          {data?.updatedAt && (
            <div className="st-updated">
              最后更新: {new Date(data.updatedAt).toLocaleString("zh-CN", { hour12: false })}
              {data.updatedBy && ` · by ${data.updatedBy}`}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

const LABEL_MAP: Record<string, string> = {
  loginLogo: "登录页 Logo",
  navLogo: "顶部导航栏 Logo",
  favicon: "网站图标",
  loginCarousel: "登录页轮播图",
  loginBackground: "登录页背景图",
};
