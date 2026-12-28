"use client";

// AI Hunter · 候选人详情页右栏「沟通记录」卡 (2026-12-21)
//
// 原来右栏只读展示最近一条沟通记录, 顾问没有地方录入。本组件补上闭环:
//   - 展示最近 5 条沟通 (服务端预取最近 20 条, 超过 5 条给提示);
//   - 「记录沟通」按钮在卡内内联展开紧凑表单 (类型 / 主题 / 内容 / 时间);
//   - 提交 POST /api/advisor/candidates/[id]/communications, 成功后把新条目
//     插入本地列表、清空并收起表单、router.refresh() 让页面其它位置 (banner / 最近沟通) 同步。
//
// 样式只用现有 ds 组件与既有 class, 不新增 CSS, 不写内联 style。

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select } from "@/components/ds";
import { PROJECT_STAGE_LABEL } from "@/lib/labels";

export type CommItem = {
  id: string;
  type: string;
  subject: string | null;
  content: string;
  occurredAt: string;
  // 2026-12-22 品聘借鉴: 沟通/备注 挂流程节点 (项目 + 阶段)
  projectId?: string | null;
  projectTitle?: string | null;
  stage?: string | null;
};

export type CommProjectOption = {
  id: string;
  title: string;
  stage?: string;
  stageLabel?: string;
};

const TYPE_OPTIONS = [
  { value: "call", label: "电话" },
  { value: "message", label: "消息" },
  { value: "email", label: "邮件" },
  { value: "meeting", label: "面谈" },
  { value: "wechat", label: "微信" },
  { value: "other", label: "其他" },
];

const TYPE_LABEL: Record<string, string> = {
  call: "电话",
  message: "消息",
  email: "邮件",
  meeting: "面谈",
  wechat: "微信",
  other: "其他",
};

const MAX_VISIBLE = 5;

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN");
}

export function CommunicationPanel({
  candidateId,
  initialComms,
  projects = [],
}: {
  candidateId: string;
  initialComms: CommItem[];
  /** 候选人所在项目 (可选: 记录沟通时挂到某个项目 + 阶段) */
  projects?: CommProjectOption[];
}) {
  const router = useRouter();
  const [comms, setComms] = useState<CommItem[]>(initialComms);

  // router.refresh() 后服务端会传入最新列表, 以服务端为准
  useEffect(() => {
    setComms(initialComms);
  }, [initialComms]);

  const [open, setOpen] = useState(false);
  const [type, setType] = useState("call");
  const [projectId, setProjectId] = useState("");
  const [subject, setSubject] = useState("");
  const [content, setContent] = useState("");
  const [occurredAtLocal, setOccurredAtLocal] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const visible = comms.slice(0, MAX_VISIBLE);
  const hiddenCount = comms.length - visible.length;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    const trimmedContent = content.trim();
    if (!trimmedContent) {
      setError("请填写沟通内容");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = { type, content: trimmedContent };
      if (projectId) {
        payload.projectId = projectId;
        const pd = projects.find((p) => p.id === projectId);
        if (pd?.stage) payload.stage = pd.stage;
      }
      const trimmedSubject = subject.trim();
      if (trimmedSubject) payload.subject = trimmedSubject;
      if (occurredAtLocal) {
        const d = new Date(occurredAtLocal);
        if (Number.isNaN(d.getTime())) {
          setError("沟通时间格式不正确");
          return;
        }
        payload.occurredAt = d.toISOString();
      }
      const res = await fetch(
        `/api/advisor/candidates/${encodeURIComponent(candidateId)}/communications`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify(payload),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        const msg = typeof data?.message === "string" && data.message ? data.message : "保存失败，请稍后重试";
        throw new Error(msg);
      }
      const created: CommItem | null = data?.communication
        ? {
            id: String(data.communication.id),
            type: String(data.communication.type || type),
            subject: data.communication.subject ?? null,
            content: String(data.communication.content || trimmedContent),
            occurredAt: String(data.communication.occurredAt || new Date().toISOString()),
            projectId: data.communication.projectId ?? null,
            projectTitle: data.communication.projectTitle ?? null,
            stage: data.communication.stage ?? null,
          }
        : null;
      if (created) {
        setComms((prev) => [created, ...prev.filter((c) => c.id !== created.id)]);
      }
      setType("call");
      setProjectId("");
      setSubject("");
      setContent("");
      setOccurredAtLocal("");
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "保存失败，请稍后重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="adv-stack adv-stack--tight">
      <div className="adv-row">
        <Button
          variant="default"
          size="sm"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-controls="comm-record-form"
        >
          {open ? "收起" : "记录沟通"}
        </Button>
      </div>

      {open && (
        <form
          id="comm-record-form"
          className="adv-stack adv-stack--tight"
          onSubmit={handleSubmit}
          noValidate
        >
          <Field label="类型">
            <Select options={TYPE_OPTIONS} value={type} onChange={(e) => setType(e.target.value)} />
          </Field>
          <Field label="关联项目" aside="选填">
            <Select
              id="comm-project"
              options={[
                { value: "", label: "不关联项目" },
                ...projects.map((p) => ({ value: p.id, label: p.title })),
              ]}
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            />
          </Field>
          <Field label="主题" aside="选填">
            <Input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="电话沟通 / 微信沟通"
              maxLength={120}
            />
          </Field>
          <Field label="内容" required>
            <textarea
              className="ds-field__control"
              rows={3}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="沟通要点，如候选人的意向和下一步安排"
              maxLength={2000}
            />
          </Field>
          <Field label="沟通时间" aside="选填">
            <Input
              type="datetime-local"
              value={occurredAtLocal}
              onChange={(e) => setOccurredAtLocal(e.target.value)}
            />
          </Field>

          {error && (
            <div role="alert" className="ds-field__error">
              {error}
            </div>
          )}

          <div className="adv-row adv-row--end">
            <Button type="submit" variant="primary" size="sm" loading={submitting} disabled={submitting}>
              保存沟通
            </Button>
          </div>
        </form>
      )}

      {visible.length === 0 ? (
        <div className="adv-note">暂无沟通记录</div>
      ) : (
        <div>
          {visible.map((c) => (
            <div key={c.id} className="item">
              <div className="title">{c.subject || "沟通记录"}</div>
              <div className="meta">
                {TYPE_LABEL[c.type] || "其他"}
                <span className="dot">·</span>
                {formatDateTime(c.occurredAt)}
                {c.projectTitle && (
                  <>
                    <span className="dot">·</span>
                    {c.projectTitle}
                  </>
                )}
                {c.stage && (
                  <>
                    <span className="dot">·</span>
                    {PROJECT_STAGE_LABEL[c.stage] || c.stage}
                  </>
                )}
              </div>
              <div className="ds-desc__value">{c.content}</div>
            </div>
          ))}
          {hiddenCount > 0 && (
            <div className="adv-note">
              共 {comms.length} 条，展示最近 {MAX_VISIBLE} 条
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default CommunicationPanel;
