"use client";

// AI Hunter · 客户联系记录区块 (2026-12-28 品聘借鉴 · 客户模块)
//   · 列表: 联系时间 / 类型 / 内容 / 关联联系人 / 记录人 / 操作 (按 contactedAt desc)
//   · 新增: 类型 (电话/拜访/微信/邮件/备注) + 内容 + 联系时间 + 可选关联联系人
//   · 删除: 记录创建人 / 客户维护人 / admin 可删
//   · 走 /api/advisor/clients/[id]/contact-logs
// 样式: 现有 adv-* 与 ds-field__control; 不新增 CSS, 不写内联 style.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, CardHeader, DataTable, EmptyState, Tag } from "@/components/ds";
import { CONTACT_LOG_TYPES, CONTACT_LOG_TYPE_LABEL } from "../client-activity";
import type { ContactRow } from "./ContactsSection";

export type ContactLogRow = {
  id: string;
  contactId?: string | null;
  type: string;
  content: string;
  contactedAt: string;
  createdById: string;
  createdByName?: string | null;
};

type FormState = {
  type: string;
  content: string;
  contactedAt: string;
  contactId: string;
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function nowLocalInput(): string {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fmtDateTime(v?: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ContactLogsSection({
  clientId,
  logs,
  contacts,
  currentUserId,
  maintainerId,
  role,
}: {
  clientId: string;
  logs: ContactLogRow[];
  contacts: ContactRow[];
  currentUserId: string;
  maintainerId?: string | null;
  role: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormState>({
    type: "call",
    content: "",
    contactedAt: "",
    contactId: "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const contactNameById: Record<string, string> = {};
  for (const c of contacts) contactNameById[c.id] = c.name;

  function startNew() {
    setForm({ type: "call", content: "", contactedAt: nowLocalInput(), contactId: "" });
    setError(null);
    setOpen(true);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        type: form.type,
        content: form.content,
        contactedAt: form.contactedAt ? new Date(form.contactedAt).toISOString() : undefined,
        contactId: form.contactId || null,
      };
      const r = await fetch(`/api/advisor/clients/${encodeURIComponent(clientId)}/contact-logs`, {
        method: "POST",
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

  async function remove(log: ContactLogRow) {
    if (!confirm("确认删除这条联系记录?")) return;
    try {
      const r = await fetch(
        `/api/advisor/clients/${encodeURIComponent(clientId)}/contact-logs/${encodeURIComponent(log.id)}`,
        { method: "DELETE", credentials: "same-origin" },
      );
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) throw new Error(j.message || `删除失败 (HTTP ${r.status})`);
      router.refresh();
    } catch (e: any) {
      alert(e?.message || "删除失败");
    }
  }

  return (
    <Card padded={false} className="adv-mb-5">
      <CardHeader
        title="联系记录"
        description="记录与客户的电话、拜访、微信、邮件往来，用于判断多久未联系"
        extra={
          <Button variant="primary" size="sm" onClick={startNew}>
            新增联系记录
          </Button>
        }
      />
      <CardBody>
        {logs.length === 0 ? (
          <EmptyState
            title="暂无联系记录"
            description="点击右上角「新增联系记录」记录一次沟通；没有记录的客户在列表中会显示「从未联系」"
          />
        ) : (
          <DataTable
            flush
            minWidth={860}
            head={
              <>
                <th>联系时间</th>
                <th>类型</th>
                <th>内容</th>
                <th>联系人</th>
                <th>记录人</th>
                <th className="adv-client-list-col-op">操作</th>
              </>
            }
            footer={`共 ${logs.length} 条联系记录`}
          >
            {logs.map((log) => {
              const canDelete =
                role === "admin" ||
                log.createdById === currentUserId ||
                (Boolean(maintainerId) && maintainerId === currentUserId);
              return (
                <tr key={log.id}>
                  <td data-label="联系时间">
                    <span className="adv-sub">{fmtDateTime(log.contactedAt)}</span>
                  </td>
                  <td data-label="类型">
                    <Tag tone="accent" size="sm">
                      {CONTACT_LOG_TYPE_LABEL[log.type] || log.type}
                    </Tag>
                  </td>
                  <td data-label="内容">{log.content}</td>
                  <td data-label="联系人">
                    {log.contactId ? contactNameById[log.contactId] || "-" : "-"}
                  </td>
                  <td data-label="记录人">{log.createdByName || log.createdById}</td>
                  <td data-label="操作">
                    {canDelete ? (
                      <div className="adv-cell-actions">
                        <Button variant="ghost" size="sm" onClick={() => remove(log)}>
                          删除
                        </Button>
                      </div>
                    ) : (
                      <span className="adv-sub">-</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </DataTable>
        )}
      </CardBody>

      {open ? (
        <div className="adv-modal-mask" onClick={() => setOpen(false)}>
          <div className="adv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="adv-modal__hd">
              <span className="adv-modal__title">新增联系记录</span>
            </div>
            <div className="adv-modal__bd">
              <div className="adv-field">
                <span className="adv-field__label">类型</span>
                <select
                  className="ds-field__control"
                  value={form.type}
                  onChange={(e) => setForm({ ...form, type: e.target.value })}
                >
                  {CONTACT_LOG_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {CONTACT_LOG_TYPE_LABEL[t] || t}
                    </option>
                  ))}
                </select>
              </div>
              <div className="adv-field">
                <span className="adv-field__label">
                  内容<span className="adv-required">*</span>
                </span>
                <textarea
                  className="ds-field__control"
                  rows={3}
                  value={form.content}
                  onChange={(e) => setForm({ ...form, content: e.target.value })}
                  maxLength={2000}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">联系时间</span>
                <input
                  className="ds-field__control"
                  type="datetime-local"
                  value={form.contactedAt}
                  onChange={(e) => setForm({ ...form, contactedAt: e.target.value })}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">关联联系人</span>
                <select
                  className="ds-field__control"
                  value={form.contactId}
                  onChange={(e) => setForm({ ...form, contactId: e.target.value })}
                >
                  <option value="">不关联联系人</option>
                  {contacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                      {c.position ? `（${c.position}）` : ""}
                    </option>
                  ))}
                </select>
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

export default ContactLogsSection;
