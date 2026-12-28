"use client";

// AI Hunter · 客户合同管理 (2026-12-22 品聘借鉴)
//   · 合同列表: 标题/金额/起止/状态/关联项目/备注 + 到期提示 (已到期 / 临期 ≤30 天)
//   · 新增合同 / 编辑合同 (adv-modal 弹窗, 走 /api/advisor/contracts)
// 样式: 现有 adv-* 与 ds-field__control; 不新增 CSS, 不写内联 style.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, CardHeader, EmptyState, Tag } from "@/components/ds";

export type ContractRow = {
  id: string;
  title: string;
  amount: number;
  startDate?: string | null;
  endDate?: string | null;
  status: string;
  note?: string | null;
  projectId?: string | null;
  project?: { id: string; title: string } | null;
  createdById?: string;
  createdBy?: { id: string; name: string } | null;
};

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  signed: "已签",
  expired: "已到期",
  cancelled: "已取消",
};

const STATUS_TONE: Record<string, "neutral" | "ok" | "warn" | "danger"> = {
  draft: "neutral",
  signed: "ok",
  expired: "danger",
  cancelled: "neutral",
};

function fmtDate(v?: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("zh-CN");
}

function daysLeft(endDate?: string | null): number | null {
  if (!endDate) return null;
  const t = new Date(endDate).getTime();
  if (Number.isNaN(t)) return null;
  return Math.ceil((t - Date.now()) / 86400000);
}

type FormState = {
  id?: string;
  title: string;
  amount: string;
  startDate: string;
  endDate: string;
  status: string;
  projectId: string;
  note: string;
};

const EMPTY_FORM: FormState = {
  title: "",
  amount: "",
  startDate: "",
  endDate: "",
  status: "draft",
  projectId: "",
  note: "",
};

function toForm(c: ContractRow): FormState {
  return {
    id: c.id,
    title: c.title,
    amount: String(c.amount ?? ""),
    startDate: c.startDate ? String(c.startDate).slice(0, 10) : "",
    endDate: c.endDate ? String(c.endDate).slice(0, 10) : "",
    status: c.status || "draft",
    projectId: c.projectId || "",
    note: c.note || "",
  };
}

export function ContractSection({
  clientId,
  contracts,
  projects = [],
  currentUserId,
  role,
}: {
  clientId: string;
  contracts: ContractRow[];
  projects?: Array<{ id: string; title: string }>;
  currentUserId: string;
  role: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function startNew() {
    setForm(EMPTY_FORM);
    setError(null);
    setOpen(true);
  }
  function startEdit(c: ContractRow) {
    setForm(toForm(c));
    setError(null);
    setOpen(true);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {
        clientId,
        title: form.title,
        amount: form.amount,
        startDate: form.startDate || null,
        endDate: form.endDate || null,
        status: form.status,
        note: form.note || null,
        projectId: form.projectId || null,
      };
      const url = form.id ? `/api/advisor/contracts/${encodeURIComponent(form.id)}` : "/api/advisor/contracts";
      const r = await fetch(url, {
        method: form.id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) throw new Error(j.message || `保存失败 (HTTP ${r.status})`);
      setOpen(false);
      router.refresh();
    } catch (e: any) {
      setError(e?.message || "保存失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card padded={false}>
      <CardHeader
        title="合同"
        extra={
          <Button variant="primary" size="sm" onClick={startNew}>
            新增合同
          </Button>
        }
      />
      <CardBody>
        {contracts.length === 0 ? (
          <EmptyState title="暂无合同" description="点击右上角「新增合同」录入" />
        ) : (
          <div className="adv-stack">
            {contracts.map((c) => {
              const dl = daysLeft(c.endDate);
              const expired = c.status !== "cancelled" && dl != null && dl < 0;
              const expiring = c.status !== "cancelled" && dl != null && dl >= 0 && dl <= 30;
              const canEdit = role === "admin" || c.createdById === currentUserId;
              return (
                <div key={c.id} className="adv-row adv-row--wrap">
                  <span className="adv-strong">{c.title}</span>
                  <Tag tone={expired ? "danger" : STATUS_TONE[c.status] || "neutral"} size="sm">
                    {expired ? "已到期" : STATUS_LABEL[c.status] || c.status}
                  </Tag>
                  {expiring ? (
                    <Tag tone="warn" size="sm">
                      还剩 {dl} 天
                    </Tag>
                  ) : null}
                  <span className="adv-sub">¥{Number(c.amount || 0).toLocaleString()}</span>
                  <span className="adv-sub">
                    {fmtDate(c.startDate)} ~ {fmtDate(c.endDate)}
                  </span>
                  {c.project?.title ? <span className="adv-sub">项目：{c.project.title}</span> : null}
                  {c.note ? <span className="adv-sub">备注：{c.note}</span> : null}
                  {canEdit ? (
                    <Button variant="ghost" size="sm" onClick={() => startEdit(c)}>
                      编辑
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </CardBody>

      {open ? (
        <div className="adv-modal-mask" onClick={() => setOpen(false)}>
          <div className="adv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="adv-modal__hd">
              <span className="adv-modal__title">{form.id ? "编辑合同" : "新增合同"}</span>
            </div>
            <div className="adv-modal__bd">
              <div className="adv-field">
                <span className="adv-field__label">
                  合同标题<span className="adv-required">*</span>
                </span>
                <input
                  className="ds-field__control"
                  value={form.title}
                  onChange={(e) => setForm({ ...form, title: e.target.value })}
                  maxLength={200}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">
                  金额（元）<span className="adv-required">*</span>
                </span>
                <input
                  className="ds-field__control"
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">开始日期</span>
                <input
                  className="ds-field__control"
                  type="date"
                  value={form.startDate}
                  onChange={(e) => setForm({ ...form, startDate: e.target.value })}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">结束日期</span>
                <input
                  className="ds-field__control"
                  type="date"
                  value={form.endDate}
                  onChange={(e) => setForm({ ...form, endDate: e.target.value })}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">状态</span>
                <select
                  className="ds-field__control"
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                >
                  <option value="draft">草稿</option>
                  <option value="signed">已签</option>
                  <option value="expired">已到期</option>
                  <option value="cancelled">已取消</option>
                </select>
              </div>
              {projects.length > 0 ? (
                <div className="adv-field">
                  <span className="adv-field__label">关联项目</span>
                  <select
                    className="ds-field__control"
                    value={form.projectId}
                    onChange={(e) => setForm({ ...form, projectId: e.target.value })}
                  >
                    <option value="">不关联项目</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <div className="adv-field">
                <span className="adv-field__label">备注</span>
                <input
                  className="ds-field__control"
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                  maxLength={1000}
                />
              </div>
              {error ? (
                <div role="alert" className="ds-field__error">
                  {error}
                </div>
              ) : null}
              <div className="adv-row">
                <Button variant="primary" size="sm" disabled={busy} onClick={save}>
                  保存
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => setOpen(false)}>
                  取消
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
