"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button, Card, CardBody, PageHeader, StatTile } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import PrivacyBadges from "./PrivacyBadges";
import { NavTabs, AI_CONFIG_TABS } from "@/components/NavTabs";
import { ProvidersTab, ModelsTab, KeysTab } from "./tabs";
import { AddProviderModal, AddModelModal, AddKeyModal, RotateKeyModal, EditKeyModal } from "./modals";
import {
  Key, Model, Provider, Tab, UsageSnapshotRow, UsageSummary, fmt,
} from "./shared";

export default function LLMSettingsPage() {
  const [tab, setTab] = useState<Tab>("providers");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [models, setModels] = useState<Model[]>([]);
  const [keys, setKeys] = useState<Key[]>([]);
  const [usage, setUsage] = useState<{ summary: UsageSummary; snapshot: UsageSnapshotRow[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  // 模态
  const [modal, setModal] = useState<null | "addProvider" | "addModel" | "addKey" | "rotateKey" | "editKey">(null);
  const [editingKey, setEditingKey] = useState<Key | null>(null);

  // 拖拽
  const [draggingKeyId, setDraggingKeyId] = useState<string | null>(null);
  const [dragOverKeyId, setDragOverKeyId] = useState<string | null>(null);

  // ============== 数据加载 ==============

  async function loadAll() {
    setLoading(true);
    setErr(null);
    try {
      const [pRes, mRes, kRes, uRes] = await Promise.all([
        fetch("/api/admin/llm/providers"),
        fetch("/api/admin/llm/models"),
        fetch("/api/admin/llm/keys"),
        fetch("/api/admin/llm/usage"),
      ]);
      // 最小客户端鉴权: 任何一个 admin API 返回 403 → 整页挡掉
      if (pRes.status === 403 || mRes.status === 403 || kRes.status === 403 || uRes.status === 403) {
        setForbidden(true);
        setLoading(false);
        return;
      }
      if (!pRes.ok) throw new Error(`providers: ${pRes.status} ${await pRes.text()}`);
      if (!mRes.ok) throw new Error(`models: ${mRes.status} ${await mRes.text()}`);
      if (!kRes.ok) throw new Error(`keys: ${kRes.status} ${await kRes.text()}`);
      if (!uRes.ok) throw new Error(`usage: ${uRes.status} ${await uRes.text()}`);
      const [p, m, k, u] = await Promise.all([pRes.json(), mRes.json(), kRes.json(), uRes.json()]);
      setProviders(p.providers);
      setModels(m.models);
      setKeys(k.keys);
      setUsage({ summary: u.summary, snapshot: u.snapshot });
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  // ============== Seed Defaults ==============

  async function seedDefaults() {
    setErr(null);
    setInfo(null);
    try {
      const res = await fetch("/api/admin/llm/seed-defaults", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      setInfo(data.skipped ? `已存在: ${data.provider.name}` : data.message);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }

  // ============== 拖拽改顺序 ==============

  function handleDragStart(e: React.DragEvent, keyId: string) {
    setDraggingKeyId(keyId);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", keyId);
  }
  function handleDragOver(e: React.DragEvent, keyId: string) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverKeyId(keyId);
  }
  function handleDragLeave() {
    setDragOverKeyId(null);
  }
  async function handleDrop(e: React.DragEvent, targetKeyId: string) {
    e.preventDefault();
    setDragOverKeyId(null);
    const sourceKeyId = e.dataTransfer.getData("text/plain");
    setDraggingKeyId(null);
    if (!sourceKeyId || sourceKeyId === targetKeyId) return;

    // 同 modelId 内重排
    const sourceKey = keys.find((k) => k.id === sourceKeyId);
    const targetKey = keys.find((k) => k.id === targetKeyId);
    if (!sourceKey || !targetKey) return;
    if (sourceKey.modelId !== targetKey.modelId) {
      setErr("只能在同一个 Model 下拖拽改顺序");
      return;
    }

    // 局部重排
    const sameModel = keys.filter((k) => k.modelId === sourceKey.modelId);
    const fromIdx = sameModel.findIndex((k) => k.id === sourceKeyId);
    const toIdx = sameModel.findIndex((k) => k.id === targetKeyId);
    if (fromIdx === -1 || toIdx === -1) return;
    const reordered = [...sameModel];
    const [moved] = reordered.splice(fromIdx, 1);
    reordered.splice(toIdx, 0, moved);

    // 计算新 priority (1-based,unique)
    const orders = reordered.map((k, i) => ({ keyId: k.id, priority: i + 1 }));
    try {
      const res = await fetch("/api/admin/llm/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orders }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      setInfo(`排序已更新 (${data.updated} 个 key)`);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }

  // ============== Keys 操作 ==============

  async function toggleKeyActive(k: Key) {
    try {
      const res = await fetch(`/api/admin/llm/keys/${k.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !k.isActive }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }

  async function deleteKey(k: Key) {
    if (!confirm(`确认删除 Key ${k.keyHint}?此操作不可恢复。`)) return;
    try {
      const res = await fetch(`/api/admin/llm/keys/${k.id}?confirm=true`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      setInfo(`Key ${k.keyHint} 已删除`);
      await loadAll();
    } catch (e: any) {
      setErr(e?.message || String(e));
    }
  }

  // ============== 渲染 ==============

  // 非 admin: 客户端鉴权被 API 403 拦截, 整页隐藏 (PrivacyBadges 也不展示)
  if (forbidden) {
    return (
      <Card className="adm-forbidden">
        <CardBody>
          <div className="adm-forbidden__code">403</div>
          <h2 className="adm-forbidden__title">需要 admin 权限</h2>
          <p className="adm-forbidden__desc">
            LLM 面板包含 API Key 等敏感信息,仅系统管理员可访问。请联系系统管理员申请权限,或返回首页。
          </p>
        </CardBody>
      </Card>
    );
  }

  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: "providers", label: "Providers", count: providers.length },
    { key: "models", label: "Models", count: models.length },
    { key: "keys", label: "Keys", count: keys.length },
  ];

  return (
    <div className="adm-stack">
      {/* 隐私营销标签 — 5 大数据安全承诺 */}
      <PrivacyBadges />

      <PageHeader
        title="AI 配置"
        description="多 provider × 多 model × 多 key · 拖拽改优先级 · 80%/95% 用量告警"
        actions={
          <div className="adm-row">
            <Button variant="default" onClick={loadAll} disabled={loading}>
              {loading ? "刷新中..." : "刷新"}
            </Button>
            <Button variant="primary" onClick={seedDefaults}>
              一键导入 minimax 默认
            </Button>
          </div>
        }
      />

      {/* 2026-12-19: LLM 管理 + AI 配置向导 + Skills 管理 合并为「AI 配置」, 页内 tab 互切 */}
      <NavTabs items={AI_CONFIG_TABS} active="llm" />

      {/* 错误 / 信息提示 */}
      {err && (
        <div className="adm-banner-error" role="alert">
          <span className="adm-banner-icon">
            <Icon name="x-circle" size={16} />
          </span>
          <span className="adm-grow">{err}</span>
          <Button variant="ghost" size="sm" onClick={() => setErr(null)}>关闭</Button>
        </div>
      )}
      {info && (
        <div className="adm-banner-ok" role="status">
          <span className="adm-banner-icon">
            <Icon name="check-circle" size={16} />
          </span>
          <span className="adm-grow">{info}</span>
          <Button variant="ghost" size="sm" onClick={() => setInfo(null)}>关闭</Button>
        </div>
      )}

      {/* 用量总览 */}
      {usage && (
        <div className="adm-grid-5">
          <StatLink label="总 Key 数" value={String(usage.summary.totalKeys)} hint={`活跃 ${usage.summary.activeKeys}`} href="/admin/llm-settings?tab=keys" accent />
          <StatLink label="本月已用" value={fmt(usage.summary.totalUsedTokens)} hint="tokens" href="/admin/llm-settings?tab=usage" />
          <StatLink label="配额上限" value={fmt(usage.summary.totalQuota)} hint="tokens" href="/admin/llm-settings?tab=usage" />
          <StatLink label="预警" value={String(usage.summary.warningKeys)} hint="≥ 80%" tone={usage.summary.warningKeys > 0 ? "warn" : "neutral"} href="/admin/llm-settings?tab=keys&filter=warning" />
          <StatLink label="紧急" value={String(usage.summary.criticalKeys)} hint="≥ 95%" tone={usage.summary.criticalKeys > 0 ? "danger" : "neutral"} href="/admin/llm-settings?tab=keys&filter=critical" />
        </div>
      )}

      {/* Tab 切换 */}
      <div className="adm-tabbar" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            role="tab"
            aria-selected={tab === t.key}
            onClick={() => setTab(t.key)}
            className={`adm-tab${tab === t.key ? " adm-tab--active" : ""}`}
          >
            <span>{t.label}</span>
            <span className="adm-tab__count">{t.count}</span>
          </button>
        ))}
      </div>

      {/* Tab 内容 */}
      {tab === "providers" && <ProvidersTab providers={providers} onAdd={() => setModal("addProvider")} onReload={loadAll} setErr={setErr} />}
      {tab === "models" && <ModelsTab models={models} providers={providers} onAdd={() => setModal("addModel")} setErr={setErr} onReload={loadAll} />}
      {tab === "keys" && (
        <KeysTab
          keys={keys}
          usage={usage}
          onAdd={() => setModal("addKey")}
          onEdit={(k) => { setEditingKey(k); setModal("editKey"); }}
          onRotate={(k) => { setEditingKey(k); setModal("rotateKey"); }}
          onToggleActive={toggleKeyActive}
          onDelete={deleteKey}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
          draggingKeyId={draggingKeyId}
          dragOverKeyId={dragOverKeyId}
        />
      )}

      {/* Modals */}
      {modal === "addProvider" && (
        <AddProviderModal onClose={() => setModal(null)} onSuccess={async () => { setModal(null); setInfo("Provider 已创建"); await loadAll(); }} setErr={setErr} />
      )}
      {modal === "addModel" && (
        <AddModelModal providers={providers} onClose={() => setModal(null)} onSuccess={async () => { setModal(null); setInfo("Model 已创建"); await loadAll(); }} setErr={setErr} />
      )}
      {modal === "addKey" && (
        <AddKeyModal models={models} onClose={() => setModal(null)} onSuccess={async () => { setModal(null); setInfo("Key 已创建 (加密入库)"); await loadAll(); }} setErr={setErr} />
      )}
      {modal === "rotateKey" && editingKey && (
        <RotateKeyModal keyObj={editingKey} onClose={() => { setModal(null); setEditingKey(null); }} onSuccess={async () => { setModal(null); setEditingKey(null); setInfo(`Key ${editingKey.keyHint} 已轮换`); await loadAll(); }} setErr={setErr} />
      )}
      {modal === "editKey" && editingKey && (
        <EditKeyModal keyObj={editingKey} onClose={() => { setModal(null); setEditingKey(null); }} onSuccess={async () => { setModal(null); setEditingKey(null); setInfo(`Key ${editingKey.keyHint} 已更新`); await loadAll(); }} setErr={setErr} />
      )}
    </div>
  );
}

// ============== 统计块 (可跳转) ==============

function StatLink({
  label,
  value,
  hint,
  tone = "neutral",
  accent = false,
  href,
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: "neutral" | "ok" | "warn" | "danger" | "info";
  accent?: boolean;
  href?: string;
}) {
  const tile = <StatTile label={label} value={value} hint={hint} tone={tone} accent={accent} />;
  if (href) {
    return (
      <Link href={href} className="adm-stat-link" aria-label={`${label} · 跳转到详情`}>
        {tile}
      </Link>
    );
  }
  return tile;
}
