// AI Hunter · OKR 编辑页 (顾问端)
// /advisor/okr/[id]/edit
// 鉴权: 顾问自己 + 上级可编辑 (PATCH /api/advisor/okr/[id] 鉴权, 后端 verify)
//
// 3 段: 1) Objective 文本编辑 2) KR 列表 (改目标值 + 推进当前值) 3) 软删按钮
// 视觉: 设计系统 (PageHeader + Field + DataTable + Banner)

"use client";

import { useState, useEffect } from "react";
import { useRouter, useParams, useSearchParams } from "next/navigation";
import {
  Banner,
  Button,
  Card,
  CardBody,
  DataTable,
  Field,
  PageHeader,
} from "@/components/ds";

interface OkrData {
  id: string;
  userId: string;
  user: { id: string; name: string; role: string; title: string };
  objective: string;
  status: string;
  periodStart: string;
  periodEnd: string;
  keyResults: Array<{
    id: string;
    title: string;
    unit: string;
    target: number;
    current: number;
    direction: "up" | "down";
    category?: string;
  }>;
}

export default function EditOkrPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const searchParams = useSearchParams();
  if (!searchParams) return null; // CSR boundary 等待 hydration
  const highlightKr = searchParams.get("kr"); // 从列表"推进"按钮跳过来时高亮某个 KR

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pushing, setPushing] = useState<string | null>(null); // krId being pushed
  const [error, setError] = useState<string | null>(null);
  const [okr, setOkr] = useState<OkrData | null>(null);
  const [objective, setObjective] = useState("");
  const [status, setStatus] = useState<"draft" | "active" | "archived">("active");

  useEffect(() => {
    if (!id) return;
    (async () => {
      try {
        const r = await fetch(`/api/advisor/okr/${id}`);
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.message || `HTTP ${r.status}`);
        }
        const j = await r.json();
        setOkr(j.okr);
        setObjective(j.okr.objective);
        setStatus(j.okr.status);
      } catch (e: any) {
        setError(e?.message || "加载失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [id]);

  // 保存 objective + status
  const handleSave = async () => {
    if (!okr) return;
    setSaving(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/okr/${okr.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ objective, status }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      router.push("/advisor/okr");
    } catch (e: any) {
      setError(e?.message || "保存失败");
      setSaving(false);
    }
  };

  // 推进单个 KR
  const handlePush = async (krId: string, newCurrent: number) => {
    if (!okr) return;
    setPushing(krId);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/okr/${okr.id}/progress`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ krId, current: newCurrent }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      // 局部更新 KR
      const j = await r.json();
      setOkr((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          keyResults: prev.keyResults.map((k) => (k.id === krId ? { ...k, current: newCurrent } : k)),
          progress: j.objectiveProgress,
          health: j.okr.health,
        };
      });
    } catch (e: any) {
      setError(e?.message || "推进失败");
    } finally {
      setPushing(null);
    }
  };

  // 软删
  const handleDelete = async () => {
    if (!okr) return;
    if (!confirm("确定归档此 OKR 吗? 归档后不再出现在列表。")) return;
    try {
      const r = await fetch(`/api/advisor/okr/${okr.id}`, { method: "DELETE" });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      router.push("/advisor/okr");
    } catch (e: any) {
      setError(e?.message || "归档失败");
    }
  };

  if (loading) {
    return <div className="adv-page adv-note adv-mt-4">加载中...</div>;
  }

  if (!okr) {
    return (
      <div className="adv-page adv-page--tight adv-mt-4">
        <Card>
          <CardBody>
            <div className="adv-note adv-mb-3">OKR 不存在或无权访问</div>
            <a href="/advisor/okr" className="ds-btn ds-btn--default ds-btn--md">
              返回 OKR 列表
            </a>
          </CardBody>
        </Card>
      </div>
    );
  }

  return (
    <div className="adv-page adv-page--narrow">
      <PageHeader
        title="编辑 OKR"
        description={`${okr.user.name} · ${okr.user.title} · ${okr.periodStart?.slice(0, 10)} ~ ${okr.periodEnd?.slice(0, 10)}`}
        breadcrumb={
          <a href="/advisor/okr" className="adv-link">
            ← 返回 OKR 列表
          </a>
        }
      />

      {error && (
        <div className="adv-mb-4">
          <Banner tone="danger">{error}</Banner>
        </div>
      )}

      {/* 1. Objective + Status */}
      <Card className="adv-mb-4">
        <CardBody>
          <div className="adv-form-grid">
            <Field label={<>目标 (Objective)<span className="adv-required">*</span></>} full>
              <textarea
                className="ds-field__control"
                value={objective}
                onChange={(e) => setObjective(e.target.value)}
                rows={2}
              />
            </Field>
            <Field label="状态" full>
              <select className="ds-field__control" value={status} onChange={(e) => setStatus(e.target.value as any)}>
                <option value="active">生效中</option>
                <option value="draft">草稿</option>
                <option value="archived">已归档</option>
              </select>
            </Field>
          </div>
          <div className="adv-row adv-row--end adv-mt-3">
            <Button variant="primary" onClick={handleSave} loading={saving}>
              保存
            </Button>
          </div>
        </CardBody>
      </Card>

      {/* 2. KR 列表 (推进) */}
      <Card padded={false}>
        <div className="adv-okr-head">
          <div className="adv-strong">KR 关键结果 · 推进单个 KR</div>
          <div className="adv-sub">每行输入新值, 点 推进 自动重算 OKR 整体进度</div>
        </div>
        <CardBody>
          <DataTable
            flush
            minWidth={720}
            head={
              <>
                <th>KR</th>
                <th className="adv-okr-edit-col-90">当前</th>
                <th className="adv-okr-edit-col-90">目标</th>
                <th className="adv-okr-edit-col-140">新值 (推进)</th>
                <th className="adv-okr-edit-col-90">操作</th>
              </>
            }
            footer={`${okr.keyResults.length} 个关键结果`}
          >
            {okr.keyResults.map((kr) => (
              <KrRow
                key={kr.id}
                kr={kr}
                pushing={pushing === kr.id}
                onPush={(v) => handlePush(kr.id, v)}
                highlight={highlightKr === kr.id}
              />
            ))}
          </DataTable>
        </CardBody>
      </Card>

      {/* 3. 软删 */}
      <div className="adv-row adv-row--end adv-mt-4">
        <Button variant="danger" onClick={handleDelete}>
          归档此 OKR
        </Button>
      </div>
    </div>
  );
}

function KrRow({ kr, pushing, onPush, highlight }: { kr: OkrData["keyResults"][0]; pushing: boolean; onPush: (v: number) => void; highlight: boolean }) {
  const [val, setVal] = useState(kr.current);
  useEffect(() => { setVal(kr.current); }, [kr.current]);

  return (
    <tr className={highlight ? "adv-row--highlight" : undefined}>
      <td data-label="KR">
        <div className="adv-cell-stack">
          <span className="adv-cell-name">{kr.title}</span>
          <span className="adv-sub">{kr.category} · {kr.unit}</span>
        </div>
      </td>
      <td data-label="当前" className="adv-cell-name">{kr.current}</td>
      <td data-label="目标" className="adv-muted">{kr.target}</td>
      <td data-label="新值 (推进)">
        <input
          type="number"
          className="ds-field__control"
          value={val}
          onChange={(e) => setVal(Number(e.target.value) || 0)}
          min={0}
          aria-label={`${kr.title} 新值`}
        />
      </td>
      <td data-label="操作">
        <Button
          size="sm"
          variant="primary"
          disabled={pushing || val === kr.current}
          onClick={() => onPush(val)}
        >
          {pushing ? "推进中" : "推进"}
        </Button>
      </td>
    </tr>
  );
}
