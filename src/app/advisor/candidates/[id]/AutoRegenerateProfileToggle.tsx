"use client";

// AI Hunter · 画像匹配卡 Toggle 开关
// 位置: 候选人详情页"画像匹配卡"右上角
// 状态: 存 Candidate.autoRegenerateOnJoin (默认 false)
//
// 含义: 开关 ON 后, 顾问"加入项目"时, AI 会结合具体项目 JD + 候选人简历重新生成画像
//       开关 OFF (默认), 加入项目时直接用候选人现有画像评分

import { useState } from "react";
import { Icon } from "@/components/ui/Icon";

export function AutoRegenerateProfileToggle({
  candidateId,
  initialState,
  disabled = false,
}: {
  candidateId: string;
  initialState: boolean;
  disabled?: boolean;
}) {
  const [on, setOn] = useState(initialState);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async () => {
    if (disabled || saving) return;
    const next = !on;
    setOn(next);
    setError(null);
    setSaving(true);
    try {
      const r = await fetch(`/api/admin/candidates/${candidateId}/auto-regenerate-toggle`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
        credentials: "same-origin",
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.message || `HTTP ${r.status}`);
    } catch (e: any) {
      setError(e?.message || "保存失败");
      setOn(!next); // 回滚
    } finally {
      setSaving(false);
    }
  };

  return (
    <label
      className="pg-icon-text art-toggle-label"
      style={{
        color: on ? "var(--ds-accent-ink)" : "var(--ds-text-3)",
        cursor: disabled || saving ? "not-allowed" : "pointer",
        opacity: disabled ? 0.5 : 1,
      }}
      title={on ? "已开 · 下次加入项目时, AI 会结合具体项目 JD 重新生成画像" : "已关 · 加入项目时, 用候选人现有画像评分"}
    >
      <span className={`pg-switch ${on ? "pg-switch--on" : ""}`}>
        <input
          className="pg-switch__input"
          type="checkbox"
          checked={on}
          onChange={toggle}
          disabled={disabled || saving}
          aria-label="加入项目时重新生成画像"
        />
        <span className="pg-switch__track" />
        <span className="pg-switch__thumb" />
      </span>
      <span>{on ? "AI 重画像 (开)" : "AI 重画像 (关)"}</span>
      {saving && <span className="pg-muted">· 保存中</span>}
      {error && (
        <span className="pg-icon-text art-error" title={error}>
          <Icon name="x-circle" size={12} />
        </span>
      )}
    </label>
  );
}
