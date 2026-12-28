"use client";

// AI Hunter · Admin 项目管理客户端组件
// 顶部"添加项目"按钮 → 弹 modal → POST /api/admin/projects
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, CardHeader, DataTable, EmptyState, Field, Input, Select, Tag } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ROLE_LABEL, CLIENT_TAG_LABEL, labelOf } from "@/lib/labels";

interface ProjectRow {
  id: string;
  title: string;
  stage: string;
  status: string;
  stalledDays: number;
  ownerId: string;
  clientId: string | null;
  createdAt: Date;
  client: { id: string; name: string; tag: string } | null;
}

interface TeamMemberLite {
  id: string;
  name: string;
  role: string;
}

interface ClientLite {
  id: string;
  name: string;
  tag: string;
}

const STAGE_LABELS: Record<string, string> = {
  sourced: "已寻访",
  screened: "已沟通",
  interviewed: "面试中",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  left: "离职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
};

const STATUS_TAGS: Record<string, { label: string; tone: "ok" | "warn" | "danger" | "neutral" | "info" }> = {
  active: { label: "进行中", tone: "ok" },
  on_hold: { label: "暂停", tone: "warn" },
  cancelled: { label: "取消", tone: "danger" },
  completed: { label: "完成", tone: "info" },
  failed: { label: "失败", tone: "danger" },
};

export function ProjectsPanel({ projects: initial, teamMembers, clients }: {
  projects: ProjectRow[];
  teamMembers: TeamMemberLite[];
  clients: ClientLite[];
}) {
  const router = useRouter();
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [_, startTransition] = useTransition();

  const handleAdd = async (payload: { name: string; clientId: string; ownerId: string }) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/projects", {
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
          title={`项目列表 · ${initial.length} 个`}
          extra={
            <Button
              variant="primary"
              size="sm"
              icon={<Icon name="plus" size={16} />}
              onClick={() => { setShowAdd(true); setError(null); }}
            >
              添加项目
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
              title="暂无项目"
              description="点击右上角「添加项目」开始录入"
              icon={<Icon name="folder" size={24} />}
              action={
                <Button variant="primary" size="sm" onClick={() => { setShowAdd(true); setError(null); }}>
                  添加项目
                </Button>
              }
            />
          ) : (
            <DataTable
              flush
              minWidth={900}
              head={
                <>
                  <th>项目标题</th>
                  <th>客户</th>
                  <th>Owner</th>
                  <th>阶段</th>
                  <th>状态</th>
                  <th>停滞天数</th>
                  <th>创建时间</th>
                </>
              }
              footer={`共 ${initial.length} 个项目`}
            >
              {initial.map((p) => {
                const owner = teamMembers.find((m) => m.id === p.ownerId);
                return (
                  <tr key={p.id}>
                    <td data-label="项目标题">
                      <span className="adm-cell-stack">
                        <span className="adm-cell-name">{p.title}</span>
                        <span className="adm-sub">{p.id}</span>
                      </span>
                    </td>
                    <td data-label="客户">{p.client?.name || "-"}</td>
                    <td data-label="Owner">
                      {owner ? `${owner.name} (${labelOf(ROLE_LABEL, owner.role)})` : <span className="adm-sub">{p.ownerId}</span>}
                    </td>
                    <td data-label="阶段">{STAGE_LABELS[p.stage] || p.stage}</td>
                    <td data-label="状态">
                      <Tag tone={STATUS_TAGS[p.status]?.tone || "neutral"} size="sm">
                        {STATUS_TAGS[p.status]?.label || p.status}
                      </Tag>
                    </td>
                    <td data-label="停滞天数">{p.stalledDays}</td>
                    <td data-label="创建时间">
                      <span className="adm-sub">
                        {new Date(p.createdAt).toLocaleString("zh-CN", { hour12: false })}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          )}
        </CardBody>
      </Card>

      {showAdd && (
        <AddProjectModal
          teamMembers={teamMembers}
          clients={clients}
          saving={saving}
          error={error}
          onCancel={() => { setShowAdd(false); setError(null); }}
          onSubmit={handleAdd}
        />
      )}
    </>
  );
}

function AddProjectModal({
  teamMembers, clients, saving, error, onCancel, onSubmit,
}: {
  teamMembers: TeamMemberLite[];
  clients: ClientLite[];
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (payload: { name: string; clientId: string; ownerId: string }) => void;
}) {
  const [form, setForm] = useState({
    name: "",
    clientId: clients[0]?.id || "",
    ownerId: "u-1",
  });
  const update = (k: keyof typeof form, v: string) => setForm((p) => ({ ...p, [k]: v }));

  return (
    <div className="adm-modal-mask" onClick={onCancel}>
      <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="adm-modal__hd">
          <h3>添加项目</h3>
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
          <Field label="项目标题 (必填)">
            <Input value={form.name} onChange={(e) => update("name", e.target.value)} placeholder="蚂蚁集团 · 高级架构师" />
          </Field>
          <Field label="关联客户 (可选)">
            <Select
              value={form.clientId}
              onChange={(e) => update("clientId", e.target.value)}
              options={[
                { value: "", label: "不关联" },
                ...clients.map((c) => ({ value: c.id, label: `${c.name} (${labelOf(CLIENT_TAG_LABEL, c.tag)})` })),
              ]}
            />
          </Field>
          <Field label="Owner (项目负责人)">
            <Select
              value={form.ownerId}
              onChange={(e) => update("ownerId", e.target.value)}
              options={teamMembers.map((m) => ({ value: m.id, label: `${m.id} · ${m.name} (${labelOf(ROLE_LABEL, m.role)})` }))}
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
