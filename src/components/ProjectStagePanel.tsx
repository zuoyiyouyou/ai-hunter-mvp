"use client";

// AI Hunter · 项目阶段切换 客户端组件 (项目详情页/看板共用)
// 点击阶段按钮 → PATCH /api/admin/projects/[id] { stage }
// 成功 → 触发 onChanged 回调 (调用方重新拉数据); 未传则 router.refresh()
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

const STAGES = [
  { value: "sourced", label: "已寻访" },
  { value: "screened", label: "已沟通" },
  { value: "interviewed", label: "面试中" },
  { value: "offered", label: "Offer" },
  { value: "hired", label: "已入职" },
  { value: "closed", label: "已关闭" },
];

interface Props {
  projectId: string;
  currentStage: string;
  /** 升级成功后回调 (客户端自取数据的页面用, 例如 advisor 项目详情页) */
  onChanged?: () => void;
}

export function ProjectStagePanel({ projectId, currentStage, onChanged }: Props) {
  const router = useRouter();
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  // currentStage 可能存的是别名 (sourcing / interview / interviewing / offer), 统一到按钮 value
  const normalizedStage =
    currentStage === "sourcing"
      ? "sourced"
      : currentStage === "interview" || currentStage === "interviewing"
        ? "interviewed"
        : currentStage === "offer"
          ? "offered"
          : currentStage;

  const handleChange = async (newStage: string) => {
    if (newStage === normalizedStage || saving) return;
    if (!window.confirm(`确定把项目阶段从「${currentStage}」改为「${newStage}」?\n\n会追加一条 stageHistory 时间线。`)) return;
    setSaving(newStage);
    setError(null);
    try {
      const res = await fetch(`/api/admin/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: newStage }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `切换失败 (${res.status})`);
        return;
      }
      if (onChanged) {
        onChanged();
      } else {
        startTransition(() => router.refresh());
      }
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="adm-stage-panel">
      <div className="adm-stage-panel__label">切换阶段</div>
      <div className="adm-row">
        {STAGES.map((s) => {
          const active = s.value === normalizedStage;
          return (
            <Button
              key={s.value}
              variant={active ? "primary" : "default"}
              size="sm"
              onClick={() => handleChange(s.value)}
              disabled={saving !== null}
              className={active ? "adm-stage-btn adm-stage-btn--active" : "adm-stage-btn"}
              title={`当前: ${s.label} · 点切换到 ${s.label}`}
            >
              {saving === s.value ? "切换中..." : s.label}
            </Button>
          );
        })}
      </div>
      {error && (
        <div className="adm-banner-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
