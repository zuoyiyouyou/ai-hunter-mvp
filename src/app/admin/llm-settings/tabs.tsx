"use client";

// llm-settings Tab 区 (Providers / Models / Keys)

import { useMemo, useState } from "react";
import { Button, Card, CardBody, CardHeader, DataTable, EmptyState, Tag } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { LLM_KEY_ROLE_LABEL, labelOf } from "@/lib/labels";
import {
  AlertLevel, Key, Model, Provider, UsageSnapshotRow, UsageSummary,
  alertLabel, alertTone, fmt, QuotaBar,
} from "./shared";

// ============== Providers Tab ==============

export function ProvidersTab({ providers, onAdd, onReload, setErr }: { providers: Provider[]; onAdd: () => void; onReload: () => void; setErr: (s: string | null) => void }) {
  async function toggleActive(p: Provider) {
    // 调 PATCH /api/admin/llm/providers/[id] 启停切换
    //   关时级联关 models + keys, 避免空 provider 但 key 还活
    //   开时 models/keys 不自动开, 防止 "开一个 provider 突然冒一堆 key"
    const newActive = !p.isActive;
    const action = newActive ? "启用" : "停用";
    if (!confirm(`确认${action} provider "${p.displayName || p.name}"?${!newActive ? "\n\n注意: 会级联停用该 provider 下所有 model + key" : ""}`)) return;
    try {
      const r = await fetch(`/api/admin/llm/providers/${p.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: newActive }),
      });
      const data = await r.json();
      if (data.ok) {
        setErr(null);
        onReload();
      } else {
        setErr(`${action}失败: ${data.message || data.error || "未知错误"}`);
      }
    } catch (e: any) {
      setErr(`${action}失败: ${e?.message || String(e)}`);
    }
  }

  if (providers.length === 0) {
    return (
      <Card>
        <CardBody>
          <EmptyState
            icon={<Icon name="robot" size={24} />}
            title="暂无 LLM Provider"
            description="点击右上角「一键导入 minimax 默认」可自动导入 .env 里的 minimax 配置,或手动添加新 provider"
            action={
              <Button variant="primary" onClick={onAdd}>
                手动添加 Provider
              </Button>
            }
          />
        </CardBody>
      </Card>
    );
  }

  return (
    <div className="adm-stack">
      <div className="adm-row adm-row--end">
        <Button variant="primary" onClick={onAdd}>
          添加 Provider
        </Button>
      </div>
      <div className="adm-stack">
        {providers.map((p) => (
          <ProviderCard key={p.id} provider={p} onToggle={toggleActive} />
        ))}
      </div>
    </div>
  );
}

export function ProviderCard({ provider, onToggle }: { provider: Provider; onToggle: (p: Provider) => void }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Card>
      <CardHeader
        title={
          <span className="adm-row">
            <span>{provider.displayName}</span>
            <Tag tone="info" size="sm">{provider.apiFormat}</Tag>
            {provider.isActive ? <Tag tone="ok" size="sm">活跃</Tag> : <Tag tone="neutral" size="sm">停用</Tag>}
          </span>
        }
        extra={
          <span className="adm-row">
            <span className="adm-sub">{provider.models?.length ?? 0} models</span>
            <Button variant="ghost" size="sm" onClick={() => setExpanded(!expanded)}>
              {expanded ? "收起" : "展开"}
            </Button>
          </span>
        }
      />
      <CardBody>
        <div className="adm-kv">
          <span className="adm-kv__k">Name</span>
          <span className="adm-kv__v adm-mono">{provider.name}</span>
          <span className="adm-kv__k">Base URL</span>
          <span className="adm-kv__v adm-mono">{provider.baseURL || "-"}</span>
          {provider.description ? (
            <>
              <span className="adm-kv__k">说明</span>
              <span className="adm-kv__v">{provider.description}</span>
            </>
          ) : null}
        </div>
        {expanded && provider.models && provider.models.length > 0 && (
          <div className="adm-mt-4">
            <div className="adm-sub adm-mb-2">Models</div>
            <div className="adm-stack adm-stack--tight">
              {provider.models.map((m) => (
                <div key={m.id} className="adm-row">
                  <b>{m.displayName}</b>
                  <Tag tone="neutral" size="sm">{m.name}</Tag>
                  {m.hasThinking ? <Tag tone="accent" size="sm">thinking</Tag> : null}
                  {m.isDefault ? <Tag tone="accent" size="sm">default</Tag> : null}
                  <span className="adm-sub adm-ml-auto">
                    {m.keys?.length ?? 0} keys · {m.contextWindow.toLocaleString()} ctx
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </CardBody>
    </Card>
  );
}

// ============== Models Tab ==============

export function ModelsTab({ models, providers, onAdd, onReload, setErr }: { models: Model[]; providers: Provider[]; onAdd: () => void; onReload: () => void; setErr: (s: string | null) => void }) {
  if (models.length === 0) {
    return (
      <Card>
        <CardBody>
          <EmptyState
            icon={<Icon name="robot" size={24} />}
            title="暂无 Model"
            description="先添加 Provider,然后在 Provider 下添加 Model"
          />
        </CardBody>
      </Card>
    );
  }
  return (
    <div className="adm-stack">
      <div className="adm-row adm-row--end">
        <Button variant="primary" onClick={onAdd}>
          添加 Model
        </Button>
      </div>
      <DataTable
        minWidth={880}
        head={
          <>
            <th>Name</th>
            <th>Provider</th>
            <th>Context</th>
            <th>能力</th>
            <th>默认</th>
            <th>Keys</th>
            <th>状态</th>
          </>
        }
        footer={`共 ${models.length} 个 Model`}
      >
        {models.map((m) => (
          <tr key={m.id}>
            <td data-label="Name">
              <div className="adm-cell-stack">
                <span className="adm-cell-name">{m.displayName}</span>
                <span className="adm-sub adm-mono">{m.name}</span>
              </div>
            </td>
            <td data-label="Provider">{m.provider?.displayName || "-"}</td>
            <td data-label="Context">{(m.contextWindow / 1000).toFixed(0)}K</td>
            <td data-label="能力">
              <div className="adm-cell-actions">
                {m.supportsJson ? <Tag tone="info" size="sm">JSON</Tag> : null}
                {m.supportsStream ? <Tag tone="info" size="sm">stream</Tag> : null}
                {m.supportsTools ? <Tag tone="info" size="sm">tools</Tag> : null}
                {m.hasThinking ? <Tag tone="accent" size="sm">think</Tag> : null}
              </div>
            </td>
            <td data-label="默认">
              {m.isDefault ? <Tag tone="accent" size="sm">默认</Tag> : <span className="adm-sub">-</span>}
            </td>
            <td data-label="Keys">{m.keys?.length ?? 0}</td>
            <td data-label="状态">
              {m.isActive ? <Tag tone="ok" size="sm">活跃</Tag> : <Tag tone="neutral" size="sm">停用</Tag>}
            </td>
          </tr>
        ))}
      </DataTable>
    </div>
  );
}

// ============== Keys Tab ==============

export interface KeysTabProps {
  keys: Key[];
  usage: { summary: UsageSummary; snapshot: UsageSnapshotRow[] } | null;
  onAdd: () => void;
  onEdit: (k: Key) => void;
  onRotate: (k: Key) => void;
  onToggleActive: (k: Key) => void;
  onDelete: (k: Key) => void;
  onDragStart: (e: React.DragEvent, id: string) => void;
  onDragOver: (e: React.DragEvent, id: string) => void;
  onDragLeave: () => void;
  onDrop: (e: React.DragEvent, id: string) => void;
  draggingKeyId: string | null;
  dragOverKeyId: string | null;
}

export function KeysTab(p: KeysTabProps) {
  // 按 modelId 分组
  const grouped = useMemo(() => {
    const m = new Map<string, Key[]>();
    for (const k of p.keys) {
      if (!m.has(k.modelId)) m.set(k.modelId, []);
      m.get(k.modelId)!.push(k);
    }
    return Array.from(m.entries());
  }, [p.keys]);

  if (p.keys.length === 0) {
    return (
      <Card>
        <CardBody>
          <EmptyState
            icon={<Icon name="key" size={24} />}
            title="暂无 API Key"
            description="添加 Model 后,再添加 API Key,Key 会被 AES-256-GCM 加密存储"
            action={
              <Button variant="primary" onClick={p.onAdd}>
                添加 Key
              </Button>
            }
          />
        </CardBody>
      </Card>
    );
  }

  return (
    <div className="adm-stack">
      <div className="adm-row adm-row--between">
        <span className="adm-hint">拖拽行改优先级 (同 Model 内) · 数字越小越优先</span>
        <Button variant="primary" onClick={p.onAdd}>
          添加 Key
        </Button>
      </div>

      {grouped.map(([modelId, modelKeys]) => {
        const firstKey = modelKeys[0];
        const modelName = firstKey.model?.displayName || firstKey.model?.name || modelId;
        const providerName = firstKey.model?.provider?.displayName || "";
        return (
          <Card key={modelId}>
            <CardHeader
              title={modelName}
              description={`${providerName} · ${modelKeys.length} keys`}
            />
            <CardBody>
              <DataTable
                minWidth={960}
                head={
                  <>
                    <th aria-label="拖拽" />
                    <th>#</th>
                    <th>Hint</th>
                    <th>Role</th>
                    <th>用量</th>
                    <th>状态</th>
                    <th>备注</th>
                    <th>操作</th>
                  </>
                }
                footer={`共 ${modelKeys.length} 个 Key`}
              >
                {modelKeys.map((k) => {
                  const usageRow = p.usage?.snapshot.find((s) => s.keyId === k.id);
                  const percent = usageRow?.percent ?? 0;
                  const level: AlertLevel = usageRow?.alertLevel ?? "normal";
                  const isDragOver = p.dragOverKeyId === k.id && p.draggingKeyId !== k.id;
                  const isDragging = p.draggingKeyId === k.id;
                  return (
                    <tr
                      key={k.id}
                      draggable
                      onDragStart={(e) => p.onDragStart(e, k.id)}
                      onDragOver={(e) => p.onDragOver(e, k.id)}
                      onDragLeave={p.onDragLeave}
                      onDrop={(e) => p.onDrop(e, k.id)}
                      className={`${isDragging ? "adm-row--dragging" : ""} ${isDragOver ? "adm-row--drop" : ""}`.trim()}
                    >
                      <td data-label="拖拽"><span className="adm-drag">⋮⋮</span></td>
                      <td data-label="#"><span className="adm-mono">#{k.priority}</span></td>
                      <td data-label="Hint"><span className="adm-mono">{k.keyHint}</span></td>
                      <td data-label="Role">
                        <Tag tone={k.role === "primary" ? "accent" : "neutral"} size="sm">{labelOf(LLM_KEY_ROLE_LABEL, k.role)}</Tag>
                      </td>
                      <td data-label="用量">
                        <QuotaBar percent={percent} level={level} used={k.usedTokens} quota={k.quotaMonthlyTokens} />
                      </td>
                      <td data-label="状态">
                        <div className="adm-cell-actions">
                          {!k.isActive ? <Tag tone="neutral" size="sm">停用</Tag> : null}
                          {k.isDead ? <Tag tone="danger" size="sm" title={k.deadReason || ""}>Dead</Tag> : null}
                          {k.isActive && !k.isDead ? <Tag tone={alertTone(level)} size="sm">{alertLabel(level)}</Tag> : null}
                        </div>
                      </td>
                      <td data-label="备注"><span className="adm-sub">{k.note || "-"}</span></td>
                      <td data-label="操作">
                        <div className="adm-cell-actions">
                          <Button variant="ghost" size="sm" onClick={() => p.onRotate(k)}>轮换</Button>
                          <Button variant="ghost" size="sm" onClick={() => p.onEdit(k)}>编辑</Button>
                          <Button variant="ghost" size="sm" onClick={() => p.onToggleActive(k)}>
                            {k.isActive ? "停用" : "启用"}
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => p.onDelete(k)}>删</Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}
