"use client";

// AI Hunter · M4-3 候选人自动跟进编辑客户端 (复用 chatlist + llm + boss send)
//
// 功能:
//   1. AI 生成按钮 → POST /api/agent/followup (无 editorId) → 展示
//   2. 跟进策略 select (7 选 1, 可编辑)
//   3. 跟进时机 select (5 档, 可编辑)
//   4. 跟进话术 textarea (≤ 200 字, 可编辑)
//   5. 保存编辑按钮 → POST /api/agent/followup (带 editorId + edited*) → 重新展示
//   6. 复制按钮 (发送命令一键复制)
//   7. 展示历史跟进记录 (侧边栏)
//
// 0 emoji (维护者反复要求), 纯文字按钮 + 简洁边框

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Banner, Button, Card, CardBody, CardHeader, Field, Tag } from "@/components/ds";
import type { TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface CandidateSummary {
  name: string | null;
  currentCompany: string | null;
  currentPosition: string | null;
  education: string | null;
  totalWorkYears: number | null;
  skills: string | null;
  age: number | null;
  location: string | null;
  expectedSalary: string | null;
}

interface ProjectSummary {
  id: string;
  title: string;
  jdText: string | null;
}

interface ProjectCandidateSummary {
  id: string;
  projectId: string;
  stage: string;
  projectTitle: string;
}

interface AuditSummary {
  id: string;
  subject: string;
  content: string;
  occurredAt: string;
}

interface FollowupAiResult {
  ok: boolean;
  candidateId: string;
  projectId: string | null;
  tier: "P0" | "P1" | "P2";
  strategy: string;
  timing: string;
  followupText: string | null;
  reason: string | null;
  bossSendCommand: string | null;
  edited: {
    followupText: string;
    editedBy: string;
    editedAt: string;
  } | null;
  model: string;
  durationMs: number;
  persistId?: string | null;
  error?: string;
  message?: string;
}

const STRATEGY_OPTIONS = [
  { value: "answer_question", label: "直接回答问题" },
  { value: "push_resume", label: "推简历请求" },
  { value: "schedule_interview", label: "约面试" },
  { value: "share_jd", label: "发 JD 详情" },
  { value: "soft_followup", label: "软跟进 (节日/近况)" },
  { value: "address_concern", label: "处理疑虑 (薪资/地点/职级)" },
  { value: "stop_followup", label: "停止跟进" },
];

const TIMING_OPTIONS = [
  { value: "immediate", label: "立即" },
  { value: "3days", label: "3 天内" },
  { value: "7days", label: "1 周内" },
  { value: "14days", label: "2 周内" },
  { value: "stop", label: "停止" },
];

// 项目阶段展示名 (未知值原样显示)
const STAGE_LABEL: Record<string, string> = {
  sourcing: "寻源中",
  contacted: "已沟通",
  interviewing: "面试中",
  offered: "已 Offer",
  placed: "已入职",
};

function labelOf(options: { value: string; label: string }[], value: string): string {
  return options.find((o) => o.value === value)?.label || value;
}

const TIER_TONE: Record<string, TagTone> = {
  P0: "danger",
  P1: "warn",
  P2: "neutral",
};

interface EditorProps {
  candidateId: string;
  candidate: CandidateSummary;
  project: ProjectSummary | null;
  projectCandidates: ProjectCandidateSummary[];
  recentAudits: AuditSummary[];
}

export function FollowupEditor({ candidateId, candidate, project, projectCandidates, recentAudits }: EditorProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<FollowupAiResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  // 编辑字段 (受控)
  const [followupText, setFollowupText] = useState<string>(result?.followupText || "");
  const [strategy, setStrategy] = useState<string>(result?.strategy || "soft_followup");
  const [timing, setTiming] = useState<string>(result?.timing || "3days");

  // 项目切换
  const [selectedProjectId, setSelectedProjectId] = useState<string>(project?.id || projectCandidates[0]?.projectId || "");

  // 1. AI 生成 (不带 editorId)
  async function handleGenerate() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/followup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId,
          projectId: selectedProjectId || undefined,
          source: "candidate_detail",
        }),
      });
      const data: FollowupAiResult = await res.json();
      if (!data.ok) {
        setError(data.message || data.error || "AI 生成失败");
        return;
      }
      setResult(data);
      setFollowupText(data.followupText || "");
      setStrategy(data.strategy || "soft_followup");
      setTiming(data.timing || "3days");
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setLoading(false);
    }
  }

  // 2. 保存编辑 (带 editorId)
  async function handleSaveEdit() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/followup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId,
          projectId: selectedProjectId || undefined,
          // editorId 由服务端从 cookie 会话注入 (with-agent 1.5 步), 客户端不传
          editedFollowupText: followupText,
          editedStrategy: strategy,
          editedTiming: timing,
          source: "candidate_detail_edit",
        }),
      });
      const data: FollowupAiResult = await res.json();
      if (!data.ok) {
        setError(data.message || data.error || "保存失败");
        return;
      }
      setResult(data);
      setCopyStatus("已保存");
      setTimeout(() => setCopyStatus(null), 3000);
      router.refresh();
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSaving(false);
    }
  }

  // 3. 复制到剪贴板
  async function copyToClipboard(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus(`已复制 ${label}`);
      setTimeout(() => setCopyStatus(null), 3000);
    } catch (e: any) {
      setError(`复制失败: ${e?.message || "浏览器拒绝"}`);
    }
  }

  return (
    <div className="pg-editor">
      {/* 左侧: 操作区 */}
      <div className="pg-editor__main">
        {/* 1. 项目切换 */}
        {projectCandidates.length > 0 && (
          <Card>
            <CardHeader title="关联项目" />
            <CardBody>
              <Field label="关联项目">
                <select
                  className="ds-field__control"
                  value={selectedProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                >
                  <option value="">不关联项目</option>
                  {projectCandidates.map((pc) => (
                    <option key={pc.id} value={pc.projectId}>
                      {pc.projectTitle} (阶段 {STAGE_LABEL[pc.stage] || pc.stage})
                    </option>
                  ))}
                </select>
              </Field>
            </CardBody>
          </Card>
        )}

        {/* 2. AI 生成按钮 + 结果标签 */}
        <Card>
          <CardBody>
            <div className="pg-row">
              <Button
                variant="primary"
                onClick={handleGenerate}
                disabled={loading}
                loading={loading}
                icon={loading ? undefined : <Icon name="sparkles" size={16} />}
              >
                {loading ? "AI 生成中..." : "AI 生成跟进方案"}
              </Button>
              {result?.tier && (
                <Tag tone={TIER_TONE[result.tier] || "neutral"}>
                  分级 {result.tier}
                </Tag>
              )}
              {result?.strategy && (
                <Tag tone="accent">
                  策略 {labelOf(STRATEGY_OPTIONS, result.strategy)}
                </Tag>
              )}
              {result?.timing && (
                <Tag tone="info">
                  时机 {labelOf(TIMING_OPTIONS, result.timing)}
                </Tag>
              )}
              {result?.durationMs && (
                <span className="pg-muted">耗时 {(result.durationMs / 1000).toFixed(1)} 秒</span>
              )}
            </div>
          </CardBody>
        </Card>

        {error && (
          <Banner tone="danger" icon={<Icon name="x-circle" size={16} />}>
            {error}
          </Banner>
        )}

        {/* 3. 跟进策略 select (可编辑) */}
        <Card>
          <CardHeader title="跟进策略" description="7 选 1" />
          <CardBody>
            <Field label="跟进策略">
              <select
                className="ds-field__control"
                value={strategy}
                onChange={(e) => setStrategy(e.target.value)}
              >
                {STRATEGY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </Field>
          </CardBody>
        </Card>

        {/* 4. 跟进时机 select (可编辑) */}
        <Card>
          <CardHeader title="跟进时机" description="5 档" />
          <CardBody>
            <Field label="跟进时机">
              <select
                className="ds-field__control"
                value={timing}
                onChange={(e) => setTiming(e.target.value)}
              >
                {TIMING_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </Field>
          </CardBody>
        </Card>

        {/* 5. 跟进话术 textarea (≤ 200 字, 可编辑) */}
        <Card>
          <CardHeader title="跟进话术" description="≤ 200 字, 不使用表情符号" />
          <CardBody>
            <Field label="跟进话术" aside={`${followupText.length} / 200`}>
              <textarea
                className="ds-field__control"
                value={followupText}
                onChange={(e) => setFollowupText(e.target.value.slice(0, 200))}
                rows={6}
                placeholder="AI 生成后会显示在这里, 可编辑"
              />
            </Field>
          </CardBody>
        </Card>

        {/* 6. 跟进理由 (不可编辑) */}
        {result?.reason && (
          <Card>
            <CardHeader title="综合理由" />
            <CardBody>
              <p className="pg-sub">{result.reason}</p>
            </CardBody>
          </Card>
        )}

        {/* 7. 保存编辑 + 复制命令 */}
        <Card>
          <CardHeader title="操作" />
          <CardBody>
            <div className="pg-row">
              <Button
                variant="primary"
                onClick={handleSaveEdit}
                disabled={saving || !followupText}
                loading={saving}
                icon={saving ? undefined : <Icon name="check-circle" size={16} />}
              >
                {saving ? "保存中..." : "保存编辑"}
              </Button>
              <Button
                variant="default"
                onClick={() => result?.bossSendCommand && copyToClipboard(result.bossSendCommand, "发送命令")}
                disabled={!result?.bossSendCommand}
                icon={<Icon name="clipboard" size={16} />}
              >
                复制发送命令
              </Button>
            </div>
            {copyStatus && (
              <div className="pg-notice pg-notice--ok pg-mt-3">
                <Icon name="check-circle" size={14} />
                <span>{copyStatus}</span>
              </div>
            )}
          </CardBody>
        </Card>

        {/* 8. 发送命令详情 (展开) */}
        <details className="pg-editor__details">
          <summary>发送命令详情</summary>
          {result?.bossSendCommand ? (
            <pre className="pg-code pg-mt-2">{result.bossSendCommand}</pre>
          ) : (
            <p className="pg-muted pg-mt-2">AI 生成后显示</p>
          )}
        </details>
      </div>

      {/* 右侧: 历史跟进记录 */}
      <aside className="pg-editor__side">
        <h3 className="pg-sec-title">历史跟进记录</h3>
        {recentAudits.length === 0 ? (
          <p className="pg-muted">暂无</p>
        ) : (
          <div className="pg-stack--tight pg-stack">
            {recentAudits.map((a) => {
              let parsed: any = {};
              try { parsed = JSON.parse(a.content); } catch {}
              return (
                <div key={a.id} className="pg-editor__audit">
                  <div className="pg-muted">{new Date(a.occurredAt).toLocaleString("zh-CN")}</div>
                  <div className="pg-strong">{a.subject}</div>
                  {parsed.llmStrategy && (
                    <div className="pg-sub">
                      策略: {labelOf(STRATEGY_OPTIONS, parsed.llmStrategy)} · 时机: {labelOf(TIMING_OPTIONS, parsed.llmTiming)}
                    </div>
                  )}
                  {parsed.editedBy && (
                    <div className="pg-accent-ink">已编辑</div>
                  )}
                  {parsed.llmFollowupText && (
                    <div className="pg-muted pg-editor__audit-text">话术: {parsed.llmFollowupText}</div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </aside>
    </div>
  );
}
