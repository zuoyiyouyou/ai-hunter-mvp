"use client";

// AI Hunter · Admin 客户管理客户端组件
// 顶部"添加客户"按钮 → 弹 modal → POST /api/admin/clients
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, CardHeader, DataTable, EmptyState, Field, Input, Select, Tag } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { CLIENT_TAG_LABEL, labelOf } from "@/lib/labels";

interface ClientRow {
  id: string;
  name: string;
  industry: string | null;
  size: string | null;
  funding: string | null;
  tag: string;
  health: string;
  keyContact: string | null;
  createdAt: Date;
}

const TAG_OPTIONS = [
  { value: "KA", label: "KA · 重点" },
  { value: "PS", label: "PS · 标准" },
  { value: "PRO", label: "PRO · 主动" },
  { value: "MPC", label: "MPC · 自营" },
];

const TAG_CLASS: Record<string, string> = {
  KA: "ka",
  PS: "ps",
  PRO: "pro",
  MPC: "mpc",
};

export function ClientsPanel({ clients: initial }: { clients: ClientRow[] }) {
  const router = useRouter();
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [_, startTransition] = useTransition();

  const handleAdd = async (payload: { name: string; industry: string; size: string; funding: string; contact: string; tag: string }) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/clients", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `添加失败 (${res.status})`);
        return;
      }
      setShowAdd(false);
      startTransition(() => router.refresh());
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Card padded={false}>
        <CardHeader
          title={`客户列表 · ${initial.length} 家`}
          extra={
            <Button
              variant="primary"
              size="sm"
              icon={<Icon name="plus" size={16} />}
              onClick={() => { setShowAdd(true); setError(null); }}
            >
              添加客户
            </Button>
          }
        />
        <CardBody>
          {error && (
            <div className="adm-banner-error adm-mb-3" role="alert">
              {error}
            </div>
          )}
          {initial.length === 0 ? (
            <EmptyState
              title="暂无客户"
              description="点击右上角「添加客户」开始录入"
              icon={<Icon name="building" size={24} />}
              action={
                <Button variant="primary" size="sm" onClick={() => { setShowAdd(true); setError(null); }}>
                  添加客户
                </Button>
              }
            />
          ) : (
            <DataTable
              flush
              minWidth={960}
              head={
                <>
                  <th>客户名</th>
                  <th>行业</th>
                  <th>规模</th>
                  <th>融资</th>
                  <th>标签</th>
                  <th>健康度</th>
                  <th>关键人</th>
                  <th>创建时间</th>
                </>
              }
              footer={`共 ${initial.length} 家`}
            >
              {initial.map((c) => (
                <tr key={c.id}>
                  <td data-label="客户名">
                    <span className="adm-cell-stack">
                      <span className="adm-cell-name">{c.name}</span>
                      <span className="adm-sub">{c.id}</span>
                    </span>
                  </td>
                  <td data-label="行业">{c.industry || "-"}</td>
                  <td data-label="规模">{c.size || "-"}</td>
                  <td data-label="融资">{c.funding || "-"}</td>
                  <td data-label="标签">
                    <span className={`adm-client-tag adm-client-tag--${TAG_CLASS[c.tag] || "pro"}`}>
                      {labelOf(CLIENT_TAG_LABEL, c.tag)}
                    </span>
                  </td>
                  <td data-label="健康度">
                    <Tag
                      tone={c.health === "GOOD" ? "ok" : c.health === "FAIR" ? "warn" : "danger"}
                      size="sm"
                    >
                      {c.health === "GOOD" ? "良好" : c.health === "FAIR" ? "一般" : "差"}
                    </Tag>
                  </td>
                  <td data-label="关键人">{c.keyContact || "-"}</td>
                  <td data-label="创建时间">
                    <span className="adm-sub">
                      {new Date(c.createdAt).toLocaleString("zh-CN", { hour12: false })}
                    </span>
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </CardBody>
      </Card>

      {showAdd && (
        <AddClientModal
          saving={saving}
          error={error}
          onCancel={() => { setShowAdd(false); setError(null); }}
          onSubmit={handleAdd}
        />
      )}
    </>
  );
}

function AddClientModal({
  saving, error, onCancel, onSubmit,
}: {
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (payload: { name: string; industry: string; size: string; funding: string; contact: string; tag: string }) => void;
}) {
  const [form, setForm] = useState({
    name: "",
    industry: "",
    size: "",
    funding: "",
    contact: "",
    tag: "PS",
  });
  const update = (k: keyof typeof form, v: string) => setForm((p) => ({ ...p, [k]: v }));

  return (
    <div className="adm-modal-mask" onClick={onCancel}>
      <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="adm-modal__hd">
          <h3>添加客户</h3>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            关闭
          </Button>
        </div>
        <div className="adm-modal__bd">
          {error && (
            <div className="adm-banner-error" role="alert">
              {error}
            </div>
          )}
          <Field label="客户名 (必填)">
            <Input value={form.name} onChange={(e) => update("name", e.target.value)} placeholder="蚂蚁集团" />
          </Field>
          <div className="adm-form-grid">
            <Field label="行业">
              <Input value={form.industry} onChange={(e) => update("industry", e.target.value)} placeholder="互联网/金融" />
            </Field>
            <Field label="规模">
              <Input value={form.size} onChange={(e) => update("size", e.target.value)} placeholder="100-500" />
            </Field>
          </div>
          <div className="adm-form-grid">
            <Field label="融资">
              <Input value={form.funding} onChange={(e) => update("funding", e.target.value)} placeholder="D 轮" />
            </Field>
            <Field label="关键人">
              <Input value={form.contact} onChange={(e) => update("contact", e.target.value)} placeholder="陈总监" />
            </Field>
          </div>
          <Field label="标签">
            <Select
              value={form.tag}
              onChange={(e) => update("tag", e.target.value)}
              options={TAG_OPTIONS}
            />
          </Field>
          <div className="adm-row adm-row--end adm-mt-3">
            <Button variant="default" onClick={onCancel} disabled={saving}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={saving || !form.name.trim()}
              loading={saving}
              onClick={() => onSubmit(form)}
            >
              添加
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
