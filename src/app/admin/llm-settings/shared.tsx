"use client";

// llm-settings 共享层: 类型 + 工具 + 表单控件

import type { ReactNode } from "react";
import { Button, Input, Select } from "@/components/ds";

// ============== 类型 ==============

export type ApiFormat = "openai_compatible" | "anthropic_native" | "custom";
export type AlertLevel = "normal" | "warning" | "critical";
export type Tab = "providers" | "models" | "keys";

export interface Provider {
  id: string;
  name: string;
  displayName: string;
  apiFormat: string;
  baseURL: string | null;
  description: string | null;
  isActive: boolean;
  models?: Model[];
}

export interface Model {
  id: string;
  providerId: string;
  name: string;
  displayName: string;
  description: string | null;
  contextWindow: number;
  supportsJson: boolean;
  supportsStream: boolean;
  supportsTools: boolean;
  hasThinking: boolean;
  defaultTemperature: number | null;
  defaultMaxTokens: number | null;
  isDefault: boolean;
  isActive: boolean;
  provider?: { id: string; name: string; displayName: string; apiFormat: string; baseURL: string | null };
  keys?: Key[];
}

export interface Key {
  id: string;
  modelId: string;
  role: string;
  priority: number;
  keyHint: string;
  quotaMonthlyTokens: number | null;
  usedTokens: number;
  isActive: boolean;
  isDead: boolean;
  deadReason: string | null;
  lastUsedAt: string | null;
  lastErrorAt: string | null;
  lastErrorMsg: string | null;
  note: string | null;
  model?: { id: string; name: string; displayName: string; provider: { id: string; name: string; displayName: string; apiFormat: string } };
}

export interface UsageSnapshotRow {
  keyId: string;
  keyHint: string;
  role: string;
  modelId: string;
  modelName: string;
  providerName: string;
  usedTokens: number;
  quota: number | null;
  percent: number;
  alertLevel: AlertLevel;
  isActive: boolean;
  isDead: boolean;
  note: string | null;
}

export interface UsageSummary {
  totalKeys: number;
  activeKeys: number;
  deadKeys: number;
  warningKeys: number;
  criticalKeys: number;
  totalUsedTokens: number;
  totalQuota: number;
}

// ============== 工具 ==============

export function fmt(n: number | null | undefined): string {
  if (n == null) return "-";
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (n >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return String(n);
}

/** 告警等级 → 语义色 (深字 + 浅底) */
export function alertTone(level: AlertLevel): "ok" | "warn" | "danger" {
  if (level === "critical") return "danger";
  if (level === "warning") return "warn";
  return "ok";
}

export function alertLabel(level: AlertLevel): string {
  if (level === "critical") return "紧急";
  if (level === "warning") return "预警";
  return "正常";
}

// ============== 配额进度条 ==============

export function QuotaBar({ percent, level, used, quota }: { percent: number; level: AlertLevel; used: number; quota: number | null }) {
  const width = Math.min(100, Math.max(0, percent));
  const tone = alertTone(level);
  return (
    <div className="adm-meter">
      <div className="adm-meter__track">
        <div className={`adm-meter__bar adm-meter__bar--${tone}`} style={{ width: `${width}%` }} />
      </div>
      <span className="adm-meter__text">
        {fmt(used)}{quota ? ` / ${fmt(quota)}` : ""} ({percent.toFixed(1)}%)
      </span>
    </div>
  );
}

// ============== 弹窗 ==============

export function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  return (
    <div className="adm-modal-mask" onClick={onClose}>
      <div className="adm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="adm-modal__hd">
          <h3>{title}</h3>
          <Button variant="ghost" size="sm" onClick={onClose}>
            关闭
          </Button>
        </div>
        <div className="adm-modal__bd">{children}</div>
        {footer ? <div className="adm-modal__ft">{footer}</div> : null}
      </div>
    </div>
  );
}

// ============== 通用 Form 字段 ==============

export function Label({ children }: { children: ReactNode }) {
  return <div className="ds-field__label">{children}</div>;
}

export function Field({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <Input
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
    />
  );
}

export function FieldSelect({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <Select
      label={label}
      options={options}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function FieldCheckbox({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="adm-check">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}
