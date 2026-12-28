// AI Hunter · /settings/calendar
// 通用设置 → 日历
// 3 字段 (默认视图 / 任务提醒 / 任务共享) + 飞书 CalDAV 双向同步
// 鉴权: admin + boss 角色可读写, 其他角色只读
// 视觉: 设计系统 v2 (PageHeader + Card + Field + Banner)

"use client";

// v0.8.32 hotfix (D-35/D-36 铁律): settings 需要 admin/boss session 才能渲染,
// build 阶段没 session 触发 prerender 失败 (实战: /settings/company "Cannot read properties of undefined (reading 'run')")。
// force-dynamic 让 next 14 build 跳过 prerender, 只走运行时 render。
export const dynamic = 'force-dynamic';

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Banner, Button, Card, CardBody, CardHeader, Field, PageHeader } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface CalendarData {
  calendarDefaultView: "day" | "week" | "month";
  calendarTaskReminder: number;
  calendarTaskShare: "private" | "team" | "public";
}

interface CompanySetting extends CalendarData {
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
  themeNavBgColor: string;
  themeSidebarBgColor: string;
  themeDarkLogo: string | null;
  themeAllowUserCustom: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
}

interface UserSession { id: string; role: string; name: string; }

const VIEW_OPTIONS = [
  { value: "day",   label: "日" },
  { value: "week",  label: "周" },
  { value: "month", label: "月" },
] as const;

const SHARE_OPTIONS = [
  { value: "private", label: "私密", desc: "所有用户仅可在日历中查看你的闲忙情况, 无法在任务列表中搜索到你的任务信息" },
  { value: "team",    label: "团队", desc: "仅所在团队成员可以在日历与任务列表查看你的任务详情信息" },
  { value: "public",  label: "全公开", desc: "所有用户都可以在日历与任务列表查看你的任务详情信息" },
] as const;

const REMINDER_PRESETS = [0, 5, 10, 15, 30, 60, 120, 1440];

export default function CalendarPage() {
  const router = useRouter();
  const [session, setSession] = useState<UserSession | null>(null);
  const [form, setForm] = useState<CompanySetting | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // CalDAV 双向同步状态
  const [caldavTesting, setCaldavTesting] = useState(false);
  const [caldavTestResult, setCaldavTestResult] = useState<null | { ok: boolean; message: string; calendars?: number }>(null);
  const [caldavSyncing, setCaldavSyncing] = useState(false);
  const [caldavSyncResult, setCaldavSyncResult] = useState<null | {
    ok: boolean;
    pushed: number;
    created: number;
    updated: number;
    deleted: number;
    durationMs: number;
    error?: string;
  }>(null);

  const isReadOnly = session ? !["admin", "boss"].includes(session.role) : true;

  useEffect(() => {
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((s) => {
        if (!s?.id) {
          router.push("/login?from=" + encodeURIComponent("/settings/calendar"));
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

  // CalDAV 测试连接
  const onTestCalDav = useCallback(async () => {
    setCaldavTesting(true);
    setCaldavTestResult(null);
    try {
      const r = await fetch("/api/settings/caldav/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
        credentials: "same-origin",
      });
      const j = await r.json();
      setCaldavTestResult({
        ok: !!j.ok,
        message: j.message || j.error || (j.ok ? "连接成功" : "连接失败"),
        calendars: j.calendars,
      });
    } catch (e: any) {
      setCaldavTestResult({ ok: false, message: e?.message || "请求失败" });
    } finally {
      setCaldavTesting(false);
    }
  }, []);

  // CalDAV 手动双向同步
  const onSyncCalDav = useCallback(async () => {
    setCaldavSyncing(true);
    setCaldavSyncResult(null);
    try {
      const r = await fetch("/api/settings/caldav/sync", {
        method: "POST",
        credentials: "same-origin",
      });
      const j = await r.json();
      if (j.ok) {
        setCaldavSyncResult({
          ok: true,
          pushed: j.pushed || 0,
          created: j.created || 0,
          updated: j.updated || 0,
          deleted: j.deleted || 0,
          durationMs: j.durationMs || 0,
        });
      } else {
        setCaldavSyncResult({
          ok: false,
          pushed: 0,
          created: 0,
          updated: 0,
          deleted: 0,
          durationMs: 0,
          error: j.error || j.message || "同步失败",
        });
      }
    } catch (e: any) {
      setCaldavSyncResult({
        ok: false,
        pushed: 0,
        created: 0,
        updated: 0,
        deleted: 0,
        durationMs: 0,
        error: e?.message || "请求失败",
      });
    } finally {
      setCaldavSyncing(false);
    }
  }, []);

  if (!form) {
    return <div className="st-card">加载中…</div>;
  }

  // chip 控件
  const Chip = <T extends string | number>(opts: readonly { value: T; label: string }[], value: T, onChange: (v: T) => void) => (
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
        title="日历"
        description="默认视图 / 任务提醒 / 共享"
        breadcrumb={
          <span className="st-crumb">
            <a href="/settings">设置</a>
            <span className="st-crumb__sep">/</span>
            <span className="st-crumb__current">日历</span>
          </span>
        }
      />

      {isReadOnly && (
        <Banner tone="warn" icon={<Icon name="alert" size={16} />} className="st-mb-4">
          当前角色「{labelOf(ROLE_LABEL, session?.role ?? "")}」只读, 仅管理员 / 老板可修改日历设置
        </Banner>
      )}

      <Card>
        <CardHeader title="日历" />
        <CardBody>
          {/* 默认视图 */}
          <Field label="默认视图" className="st-mb-4">
            {Chip(VIEW_OPTIONS, form.calendarDefaultView, (v) => setForm({ ...form, calendarDefaultView: v as any }))}
          </Field>

          {/* 任务提醒 */}
          <Field label="任务提醒" className="st-mb-4">
            <div className="st-media">
              <input
                type="number"
                className="ds-field__control st-cal-reminder-input"
                min={0}
                max={1440}
                value={form.calendarTaskReminder}
                onChange={(e) => setForm({ ...form, calendarTaskReminder: Number(e.target.value) })}
                disabled={isReadOnly}
              />
              <span className="st-sub">分钟前提醒</span>
              <div className="st-chip-row">
                {REMINDER_PRESETS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={isReadOnly}
                    onClick={() => !isReadOnly && setForm({ ...form, calendarTaskReminder: m })}
                    className={`st-chip${form.calendarTaskReminder === m ? " is-active" : ""}`}
                    aria-pressed={form.calendarTaskReminder === m}
                  >
                    {m === 0 ? "不提醒" : m < 60 ? `${m}分` : m === 60 ? "1小时" : m === 120 ? "2小时" : "1天"}
                  </button>
                ))}
              </div>
            </div>
          </Field>

          {/* 任务共享 (3 选 1 toggle) */}
          <Field label="任务共享" className="st-mb-4">
            <div className="st-seg">
              {SHARE_OPTIONS.map((o) => (
                <button
                  key={o.value}
                  type="button"
                  disabled={isReadOnly}
                  onClick={() => !isReadOnly && setForm({ ...form, calendarTaskShare: o.value as any })}
                  className={`st-seg__btn${form.calendarTaskShare === o.value ? " is-active" : ""}`}
                  aria-pressed={form.calendarTaskShare === o.value}
                >
                  {o.label}
                </button>
              ))}
            </div>
            <div className="st-sub st-cal-share-desc">
              {SHARE_OPTIONS.find((o) => o.value === form.calendarTaskShare)?.desc}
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

      {/* 飞书 CalDAV 双向同步 (跟主日历设置分开, 单独成卡片) */}
      <Card className="st-mt-5">
        <CardHeader title="飞书 CalDAV 双向同步" />
        <CardBody>
          <p className="st-sub st-sub--flush-top">
            通过 CalDAV 协议把 AI Hunter 任务双向同步到飞书日历。
            <br />
            凭证由管理员在服务器端配置。
            <br />
            配置完成后，点击「测试连接」验证，再点「立即同步」进行双向同步。
          </p>

          {/* 凭证状态 */}
          <Field label="凭证状态" className="st-mb-4">
            <div className="st-media">
              <span
                className={`st-dot${caldavTestResult?.ok ? " st-dot--ok" : caldavTestResult ? " st-dot--danger" : ""}`}
                aria-hidden="true"
              />
              <span className="st-sub">
                {caldavTestResult?.ok
                  ? `已连接 (${caldavTestResult.calendars || 0} 个日历)`
                  : caldavTestResult
                    ? "未连接"
                    : "未测试"}
              </span>
            </div>
          </Field>

          {/* 操作按钮 */}
          {!isReadOnly && (
            <div className="st-quick-row">
              <Button
                type="button"
                variant="default"
                onClick={onTestCalDav}
                disabled={caldavTesting || caldavSyncing}
                loading={caldavTesting}
              >
                {caldavTesting ? "测试中…" : "测试连接"}
              </Button>
              <Button
                type="button"
                variant="primary"
                onClick={onSyncCalDav}
                disabled={caldavTesting || caldavSyncing}
                loading={caldavSyncing}
              >
                {caldavSyncing ? "同步中…" : "立即同步"}
              </Button>
              {caldavTestResult && (
                <span className={`st-savebar__status ${caldavTestResult.ok ? "st-savebar__status--ok" : "st-savebar__status--danger"}`}>
                  <Icon name={caldavTestResult.ok ? "check-circle" : "x-circle"} size={14} />
                  {caldavTestResult.message}
                </span>
              )}
            </div>
          )}

          {/* 同步结果 */}
          {caldavSyncResult && (
            <Banner
              tone={caldavSyncResult.ok ? "ok" : "danger"}
              icon={<Icon name={caldavSyncResult.ok ? "check-circle" : "x-circle"} size={16} />}
              className="st-mt-4"
            >
              {caldavSyncResult.ok ? (
                <>
                  <b>同步完成</b> ({caldavSyncResult.durationMs}ms)
                  <br />
                  推: {caldavSyncResult.pushed} · 拉新建: {caldavSyncResult.created} · 拉更新: {caldavSyncResult.updated} · 拉删除: {caldavSyncResult.deleted}
                </>
              ) : (
                <>
                  <b>同步失败</b>
                  <br />
                  {caldavSyncResult.error}
                </>
              )}
            </Banner>
          )}

          {/* 工作流说明 */}
          <details className="st-details">
            <summary>同步流程说明</summary>
            <div className="st-details__body">
              <b>推 (本地 → 飞书)</b>: 把待同步 / 同步失败的待办写入飞书日历，并在飞书端新建或更新对应日程。
              <br />
              <b>拉 (飞书 → 本地)</b>: 读取飞书日历中的全部待办，按唯一标识与本地待办逐条对齐：
              <ul className="st-details__list">
                <li>飞书有 + 本地无 → 本地新建待办（归属默认负责人，状态为待处理）</li>
                <li>飞书有 + 本地有 + 内容有更新 → 用飞书最新内容覆盖本地</li>
                <li>本地有 + 飞书无 → 标记为已删除（不真正删除，保留记录）</li>
                <li>非本应用创建的其他来源飞书待办 → 跳过，不处理</li>
              </ul>
              <b>自动同步</b>: 由定时任务每 5 分钟自动同步一次。
            </div>
          </details>
        </CardBody>
      </Card>
    </div>
  );
}
