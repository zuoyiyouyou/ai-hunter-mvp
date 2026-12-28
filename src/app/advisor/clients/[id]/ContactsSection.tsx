"use client";

// AI Hunter · 客户联系人区块 (2026-12-28 品聘借鉴 · 客户模块)
//   · 列表: 姓名 / 职位 / 电话 / 邮箱 / 备注
//   · 新增 / 编辑 (adv-modal 弹窗) / 删除
//   · 走 /api/advisor/clients/[id]/contacts 与 .../contacts/[contactId]
// 样式: 现有 adv-* 与 ds-field__control; 不新增 CSS, 不写内联 style.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, CardHeader, DataTable, EmptyState } from "@/components/ds";

export type ContactRow = {
  id: string;
  name: string;
  position?: string | null;
  phone?: string | null;
  email?: string | null;
  notes?: string | null;
};

type FormState = {
  id?: string;
  name: string;
  position: string;
  phone: string;
  email: string;
  notes: string;
};

const EMPTY_FORM: FormState = {
  name: "",
  position: "",
  phone: "",
  email: "",
  notes: "",
};

export function ContactsSection({
  clientId,
  contacts,
}: {
  clientId: string;
  contacts: ContactRow[];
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

  function startEdit(c: ContactRow) {
    setForm({
      id: c.id,
      name: c.name || "",
      position: c.position || "",
      phone: c.phone || "",
      email: c.email || "",
      notes: c.notes || "",
    });
    setError(null);
    setOpen(true);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const payload = {
        name: form.name,
        position: form.position || null,
        phone: form.phone || null,
        email: form.email || null,
        notes: form.notes || null,
      };
      const base = `/api/advisor/clients/${encodeURIComponent(clientId)}/contacts`;
      const url = form.id ? `${base}/${encodeURIComponent(form.id)}` : base;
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

  async function remove(c: ContactRow) {
    if (!confirm(`确认删除联系人「${c.name}」?`)) return;
    try {
      const r = await fetch(
        `/api/advisor/clients/${encodeURIComponent(clientId)}/contacts/${encodeURIComponent(c.id)}`,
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
        title="联系人"
        extra={
          <Button variant="primary" size="sm" onClick={startNew}>
            新增联系人
          </Button>
        }
      />
      <CardBody>
        {contacts.length === 0 ? (
          <EmptyState title="暂无联系人" description="点击右上角「新增联系人」录入姓名、职位与联系方式" />
        ) : (
          <DataTable
            flush
            minWidth={760}
            head={
              <>
                <th>姓名</th>
                <th>职位</th>
                <th>电话</th>
                <th>邮箱</th>
                <th>备注</th>
                <th className="adv-client-list-col-op">操作</th>
              </>
            }
            footer={`共 ${contacts.length} 位联系人`}
          >
            {contacts.map((c) => (
              <tr key={c.id}>
                <td data-label="姓名">
                  <span className="adv-cell-name">{c.name}</span>
                </td>
                <td data-label="职位">{c.position || "-"}</td>
                <td data-label="电话">{c.phone || "-"}</td>
                <td data-label="邮箱">{c.email || "-"}</td>
                <td data-label="备注">{c.notes || "-"}</td>
                <td data-label="操作">
                  <div className="adv-cell-actions">
                    <Button variant="ghost" size="sm" onClick={() => startEdit(c)}>
                      编辑
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => remove(c)}>
                      删除
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </DataTable>
        )}
      </CardBody>

      {open ? (
        <div className="adv-modal-mask" onClick={() => setOpen(false)}>
          <div className="adv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="adv-modal__hd">
              <span className="adv-modal__title">{form.id ? "编辑联系人" : "新增联系人"}</span>
            </div>
            <div className="adv-modal__bd">
              <div className="adv-field">
                <span className="adv-field__label">
                  姓名<span className="adv-required">*</span>
                </span>
                <input
                  className="ds-field__control"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  maxLength={100}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">职位</span>
                <input
                  className="ds-field__control"
                  value={form.position}
                  onChange={(e) => setForm({ ...form, position: e.target.value })}
                  maxLength={100}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">电话</span>
                <input
                  className="ds-field__control"
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  maxLength={50}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">邮箱</span>
                <input
                  className="ds-field__control"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  maxLength={120}
                />
              </div>
              <div className="adv-field">
                <span className="adv-field__label">备注</span>
                <input
                  className="ds-field__control"
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                  maxLength={500}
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

export default ContactsSection;
