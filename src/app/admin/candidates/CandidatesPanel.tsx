"use client";

// AI Hunter · Admin 候选人管理客户端组件
// 功能:
//   - 候选人列表 (从候选人库真实读)
//   - 每行 owner 下拉框 → 改 POST /api/admin/candidates/[id]/owner
//   - 顶部"添加候选人"按钮 → 弹 modal → POST /api/admin/candidates
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardBody, CardHeader, DataTable, EmptyState, Field, Input, Select } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface CandidateRow {
  id: string;
  name: string;
  currentCompany: string | null;
  currentPosition: string | null;
  ownerId: string;
  createdAt: Date;
}

interface TeamMemberLite {
  id: string;
  name: string;
  role: string;
  initials: string;
  avatar: string;
}

interface CandidatesPanelProps {
  candidates: CandidateRow[];
  teamMembers: TeamMemberLite[];
}

export function CandidatesPanel({ candidates: initial, teamMembers }: CandidatesPanelProps) {
  const router = useRouter();
  const [candidates, setCandidates] = useState(initial);
  const [showAdd, setShowAdd] = useState(false);
  const [saving, setSaving] = useState<string | null>(null); // 正在保存的 candidateId
  const [error, setError] = useState<string | null>(null);
  const [_, startTransition] = useTransition();

  const handleChangeOwner = async (candidateId: string, newOwnerId: string) => {
    if (!newOwnerId) return;
    setSaving(candidateId);
    setError(null);
    try {
      const res = await fetch(`/api/admin/candidates/${candidateId}/owner`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerId: newOwnerId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `保存失败 (${res.status})`);
        return;
      }
      setCandidates((prev) =>
        prev.map((c) => (c.id === candidateId ? { ...c, ownerId: newOwnerId } : c))
      );
      startTransition(() => router.refresh());
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(null);
    }
  };

  const handleAdd = async (payload: { name: string; currentCompany: string; currentPosition: string; phone: string; email: string; totalWorkYears: string; ownerId: string }) => {
    setSaving("__add__");
    setError(null);
    try {
      const res = await fetch("/api/admin/candidates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: payload.name,
          currentCompany: payload.currentCompany || undefined,
          currentPosition: payload.currentPosition || undefined,
          phone: payload.phone || undefined,
          email: payload.email || undefined,
          totalWorkYears: payload.totalWorkYears ? Number(payload.totalWorkYears) : undefined,
          ownerId: payload.ownerId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `添加失败 (${res.status})`);
        return;
      }
      setShowAdd(false);
      // 添加完直接刷新
      startTransition(() => router.refresh());
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(null);
    }
  };

  const ownerOptions = teamMembers.map((m) => ({
    value: m.id,
    label: `${m.id} · ${m.name} (${m.role})`,
  }));

  return (
    <>
      <Card padded={false}>
        <CardHeader
          title={`候选人列表 · ${candidates.length} 人`}
          extra={
            <Button
              variant="primary"
              size="sm"
              icon={<Icon name="plus" size={16} />}
              onClick={() => { setShowAdd(true); setError(null); }}
            >
              添加候选人
            </Button>
          }
        />
        <CardBody>
          {error && (
            <div className="adm-banner-error adm-mb-3" role="alert">
              {error}
            </div>
          )}
          {candidates.length === 0 ? (
            <EmptyState
              title="暂无候选人"
              description="点击右上角「添加候选人」开始录入"
              icon={<Icon name="user" size={24} />}
              action={
                <Button variant="primary" size="sm" onClick={() => { setShowAdd(true); setError(null); }}>
                  添加候选人
                </Button>
              }
            />
          ) : (
            <DataTable
              flush
              minWidth={880}
              head={
                <>
                  <th>姓名</th>
                  <th>当前公司</th>
                  <th>当前职位</th>
                  <th>Owner (跟进顾问)</th>
                  <th>创建时间</th>
                </>
              }
              footer={`共 ${candidates.length} 人`}
            >
              {candidates.map((c) => {
                const owner = teamMembers.find((m) => m.id === c.ownerId);
                return (
                  <tr key={c.id}>
                    <td data-label="姓名">
                      <div className="adm-row adm-row--gap-10">
                        <span className="adm-avatar" style={{ background: owner?.avatar || "var(--ds-text-3)" }}>
                          {c.name.slice(0, 1)}
                        </span>
                        <span className="adm-cell-stack">
                          <span className="adm-cell-name">{c.name}</span>
                          <span className="adm-sub">{c.id}</span>
                        </span>
                      </div>
                    </td>
                    <td data-label="当前公司">{c.currentCompany || "-"}</td>
                    <td data-label="当前职位">{c.currentPosition || "-"}</td>
                    <td data-label="Owner (跟进顾问)">
                      <div className="adm-row adm-row--gap-6">
                        <Select
                          className="adm-select-inline"
                          value={c.ownerId}
                          onChange={(e) => handleChangeOwner(c.id, e.target.value)}
                          disabled={saving === c.id}
                          options={ownerOptions}
                        />
                        {saving === c.id && <span className="adm-hint">保存中...</span>}
                      </div>
                    </td>
                    <td data-label="创建时间">
                      <span className="adm-sub">
                        {new Date(c.createdAt).toLocaleString("zh-CN", { hour12: false })}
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
        <AddCandidateModal
          teamMembers={teamMembers}
          saving={saving === "__add__"}
          error={error}
          onCancel={() => { setShowAdd(false); setError(null); }}
          onSubmit={handleAdd}
        />
      )}
    </>
  );
}

function AddCandidateModal({
  teamMembers, saving, error, onCancel, onSubmit,
}: {
  teamMembers: TeamMemberLite[];
  saving: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (payload: { name: string; currentCompany: string; currentPosition: string; phone: string; email: string; totalWorkYears: string; ownerId: string }) => void;
}) {
  const [form, setForm] = useState({
    name: "",
    currentCompany: "",
    currentPosition: "",
    phone: "",
    email: "",
    totalWorkYears: "",
    ownerId: "u-1",
  });

  const update = (k: keyof typeof form, v: string) => setForm((p) => ({ ...p, [k]: v }));

  return (
    <div className="adm-modal-mask" onClick={onCancel}>
      <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="adm-modal__hd">
          <h3>添加候选人</h3>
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
          <Field label="姓名 (必填)">
            <Input value={form.name} onChange={(e) => update("name", e.target.value)} placeholder="王晓明" />
          </Field>
          <div className="adm-form-grid">
            <Field label="当前公司">
              <Input value={form.currentCompany} onChange={(e) => update("currentCompany", e.target.value)} />
            </Field>
            <Field label="当前职位">
              <Input value={form.currentPosition} onChange={(e) => update("currentPosition", e.target.value)} />
            </Field>
          </div>
          <div className="adm-form-grid adm-form-grid--3">
            <Field label="手机">
              <Input value={form.phone} onChange={(e) => update("phone", e.target.value)} />
            </Field>
            <Field label="邮箱">
              <Input type="email" value={form.email} onChange={(e) => update("email", e.target.value)} />
            </Field>
            <Field label="工作年限">
              <Input type="number" step="0.5" value={form.totalWorkYears} onChange={(e) => update("totalWorkYears", e.target.value)} />
            </Field>
          </div>
          <Field label="Owner (跟进顾问)">
            <Select
              value={form.ownerId}
              onChange={(e) => update("ownerId", e.target.value)}
              options={teamMembers.map((m) => ({ value: m.id, label: `${m.id} · ${m.name} (${m.role})` }))}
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
