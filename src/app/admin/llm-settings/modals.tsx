"use client";

// llm-settings Modal 区

import { useState } from "react";
import { Button } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import {
  ApiFormat, Key, Model, Provider,
  Field, FieldCheckbox, FieldSelect, Label, Modal,
} from "./shared";

export function AddProviderModal({ onClose, onSuccess, setErr }: { onClose: () => void; onSuccess: () => void; setErr: (s: string | null) => void }) {
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [apiFormat, setApiFormat] = useState<ApiFormat>("openai_compatible");
  const [baseURL, setBaseURL] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setSubmitting(true);
    setErr(null);
    try {
      const res = await fetch("/api/admin/llm/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, displayName, apiFormat, baseURL: baseURL || null, description: description || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      onSuccess();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title="添加 Provider" onClose={onClose} footer={
      <>
        <Button variant="default" onClick={onClose}>取消</Button>
        <Button variant="primary" onClick={submit} disabled={submitting || !name || !displayName}>
          {submitting ? "创建中..." : "创建"}
        </Button>
      </>
    }>
      <div className="adm-form">
        <Field label="Name (英文 ID) *" value={name} onChange={setName} placeholder="openai / deepseek / qwen" />
        <Field label="显示名 *" value={displayName} onChange={setDisplayName} placeholder="OpenAI (海外)" />
        <FieldSelect label="API 协议" value={apiFormat} onChange={(v) => setApiFormat(v as ApiFormat)} options={[
          { value: "openai_compatible", label: "OpenAI 兼容 (推荐)" },
          { value: "anthropic_native", label: "Anthropic 原生" },
          { value: "custom", label: "自定义" },
        ]} />
        <Field label="Base URL" value={baseURL} onChange={setBaseURL} placeholder="https://api.openai.com/v1" />
        <Field label="说明" value={description} onChange={setDescription} placeholder="可选" />
      </div>
    </Modal>
  );
}

export function AddModelModal({ providers, onClose, onSuccess, setErr }: { providers: Provider[]; onClose: () => void; onSuccess: () => void; setErr: (s: string | null) => void }) {
  const [providerId, setProviderId] = useState(providers[0]?.id || "");
  const [name, setName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [contextWindow, setContextWindow] = useState(8192);
  const [hasThinking, setHasThinking] = useState(false);
  const [isDefault, setIsDefault] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setSubmitting(true);
    setErr(null);
    try {
      const res = await fetch("/api/admin/llm/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ providerId, name, displayName, contextWindow, hasThinking, isDefault }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      onSuccess();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  if (providers.length === 0) {
    return (
      <Modal title="添加 Model" onClose={onClose}>
        <div className="adm-empty">
          <div className="adm-empty__title">请先添加 Provider</div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="添加 Model" onClose={onClose} footer={
      <>
        <Button variant="default" onClick={onClose}>取消</Button>
        <Button variant="primary" onClick={submit} disabled={submitting || !providerId || !name || !displayName}>
          {submitting ? "创建中..." : "创建"}
        </Button>
      </>
    }>
      <div className="adm-form">
        <FieldSelect label="Provider *" value={providerId} onChange={setProviderId} options={providers.map((p) => ({ value: p.id, label: `${p.displayName} (${p.name})` }))} />
        <Field label="Model ID *" value={name} onChange={setName} placeholder="gpt-4o / claude-3-5-sonnet" />
        <Field label="显示名 *" value={displayName} onChange={setDisplayName} placeholder="GPT-4o (海外旗舰)" />
        <Field label="Context Window" value={String(contextWindow)} onChange={(v) => setContextWindow(Number(v) || 0)} placeholder="8192" />
        <FieldCheckbox label="支持 thinking (推理模型)" value={hasThinking} onChange={setHasThinking} />
        <FieldCheckbox label="设为 Provider 默认 Model" value={isDefault} onChange={setIsDefault} />
      </div>
    </Modal>
  );
}

export function AddKeyModal({ models, onClose, onSuccess, setErr }: { models: Model[]; onClose: () => void; onSuccess: () => void; setErr: (s: string | null) => void }) {
  const [modelId, setModelId] = useState(models[0]?.id || "");
  const [plaintext, setPlaintext] = useState("");
  const [role, setRole] = useState("primary");
  const [priority, setPriority] = useState(100);
  const [quota, setQuota] = useState<string>("");
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setSubmitting(true);
    setErr(null);
    try {
      const res = await fetch("/api/admin/llm/keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          modelId,
          plaintext,
          role,
          priority,
          quotaMonthlyTokens: quota ? Number(quota) : null,
          note: note || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      onSuccess();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  if (models.length === 0) {
    return (
      <Modal title="添加 Key" onClose={onClose}>
        <div className="adm-empty">
          <div className="adm-empty__title">请先添加 Model</div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="添加 Key (AES-256-GCM 加密入库)" onClose={onClose} footer={
      <>
        <Button variant="default" onClick={onClose}>取消</Button>
        <Button variant="primary" onClick={submit} disabled={submitting || !modelId || !plaintext}>
          {submitting ? "加密中..." : "创建并加密"}
        </Button>
      </>
    }>
      <div className="adm-form">
        <FieldSelect label="Model *" value={modelId} onChange={setModelId} options={models.map((m) => ({ value: m.id, label: `${m.displayName} (${m.provider?.displayName || ""})` }))} />
        <div className="ds-field">
          <Label>API Key 明文 *</Label>
          <textarea
            className="ds-field__control adm-secret-input"
            value={plaintext}
            onChange={(e) => setPlaintext(e.target.value)}
            placeholder="sk-cp-..."
          />
          <div className="ds-field__hint">提示: 提交后会被 AES-256-GCM 加密存储,界面只显示后 4 位</div>
        </div>
        <FieldSelect label="Role" value={role} onChange={setRole} options={[
          { value: "primary", label: "primary (主)" },
          { value: "secondary", label: "secondary (备)" },
          { value: "tertiary", label: "tertiary (兜底)" },
        ]} />
        <Field label="Priority (数字越小越优先)" value={String(priority)} onChange={(v) => setPriority(Number(v) || 100)} />
        <Field label="月配额 (tokens,可选)" value={quota} onChange={setQuota} placeholder="1000000 = 1M" />
        <Field label="备注" value={note} onChange={setNote} placeholder="公司主 key / 备用..." />
      </div>
    </Modal>
  );
}

export function RotateKeyModal({ keyObj, onClose, onSuccess, setErr }: { keyObj: Key; onClose: () => void; onSuccess: () => void; setErr: (s: string | null) => void }) {
  const [newKey, setNewKey] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setSubmitting(true);
    setErr(null);
    try {
      const res = await fetch("/api/admin/llm/rotate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keyId: keyObj.id, newKey }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      onSuccess();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title={`轮换 Key ${keyObj.keyHint}`} onClose={onClose} footer={
      <>
        <Button variant="default" onClick={onClose}>取消</Button>
        <Button variant="primary" onClick={submit} disabled={submitting || !newKey}>
          {submitting ? "轮换中..." : "轮换"}
        </Button>
      </>
    }>
      <div className="adm-form">
        <div className="adm-banner-warn adm-banner-warn--block">
          <span className="adm-banner-icon">
            <Icon name="alert" size={16} />
          </span>
          <span>轮换会立即用新 Key 替换旧 Key,旧 Key 立即失效。若新 Key 校验不通过会中止轮换。</span>
        </div>
        <div className="ds-field">
          <Label>新 API Key 明文 *</Label>
          <textarea
            className="ds-field__control adm-secret-input"
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            placeholder="sk-cp-..."
          />
        </div>
      </div>
    </Modal>
  );
}

export function EditKeyModal({ keyObj, onClose, onSuccess, setErr }: { keyObj: Key; onClose: () => void; onSuccess: () => void; setErr: (s: string | null) => void }) {
  const [role, setRole] = useState(keyObj.role);
  const [priority, setPriority] = useState(keyObj.priority);
  const [quota, setQuota] = useState<string>(keyObj.quotaMonthlyTokens?.toString() || "");
  const [note, setNote] = useState(keyObj.note || "");
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    setSubmitting(true);
    setErr(null);
    try {
      const res = await fetch(`/api/admin/llm/keys/${keyObj.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role,
          priority,
          quotaMonthlyTokens: quota ? Number(quota) : null,
          note: note || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.message || data.error);
      onSuccess();
    } catch (e: any) {
      setErr(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal title={`编辑 Key ${keyObj.keyHint}`} onClose={onClose} footer={
      <>
        <Button variant="default" onClick={onClose}>取消</Button>
        <Button variant="primary" onClick={submit} disabled={submitting}>
          {submitting ? "保存中..." : "保存"}
        </Button>
      </>
    }>
      <div className="adm-form">
        <FieldSelect label="Role" value={role} onChange={setRole} options={[
          { value: "primary", label: "primary" },
          { value: "secondary", label: "secondary" },
          { value: "tertiary", label: "tertiary" },
        ]} />
        <Field label="Priority" value={String(priority)} onChange={(v) => setPriority(Number(v) || 100)} />
        <Field label="月配额 (tokens)" value={quota} onChange={setQuota} placeholder="留空 = 未知" />
        <Field label="备注" value={note} onChange={setNote} />
        <div className="ds-field__hint">提示: 编辑 priority 也会改顺序,建议用拖拽(同 Model 内)</div>
      </div>
    </Modal>
  );
}
