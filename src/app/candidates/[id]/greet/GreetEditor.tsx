"use client";

// AI Hunter · M4-2 候选人打招呼编辑客户端 (方案 C Phase 1)
//
// 功能:
//   1. AI 生成按钮 → POST /api/agent/greet (无 editorId) → 展示
//   2. 4 个 textarea 可编辑 (邀约话术 / 招呼话术 / 岗位关键字 / 画像条件)
//   3. 保存编辑按钮 → POST /api/agent/greet (带 editorId + edited*) → 重新展示
//   4. 复制按钮 (模板设置 / 预览 / 发送 命令)
//   5. 复制成功提示
//   6. 展示历史打招呼记录 (侧边栏)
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
  description: string | null;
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

interface GreetAiResult {
  ok: boolean;
  candidateId: string;
  projectId: string | null;
  tier: "P0" | "P1" | "P2";
  inviteText: string | null;
  bossText: string | null;
  bossCliCommand: string | null;
  edited: {
    jobKeyword: string;
    bossText: string;
    inviteText: string;
    criteria: { age?: string; degree?: string; city?: string; salary?: string; keywords?: string };
    editedBy: string;
    editedAt: string;
  } | null;
  model: string;
  durationMs: number;
  persistId?: string | null;
  error?: string;
  message?: string;
}

// 项目阶段展示名 (未知值原样显示)
const STAGE_LABEL: Record<string, string> = {
  sourcing: "寻源中",
  contacted: "已沟通",
  interviewing: "面试中",
  offered: "已 Offer",
  placed: "已入职",
};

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

export function GreetEditor({ candidateId, candidate, project, projectCandidates, recentAudits }: EditorProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<GreetAiResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);

  // 编辑字段 (受控)
  const [inviteText, setInviteText] = useState<string>(result?.inviteText || "");
  const [bossText, setBossText] = useState<string>(result?.bossText || "");
  const [jobKeyword, setJobKeyword] = useState<string>(
    result?.edited?.jobKeyword || project?.title?.split(/[\s·]/)[0] || ""
  );
  const [ageRange, setAgeRange] = useState<string>(result?.edited?.criteria?.age || "");
  const [degree, setDegree] = useState<string>(result?.edited?.criteria?.degree || "");
  const [city, setCity] = useState<string>(result?.edited?.criteria?.city || "");
  const [salary, setSalary] = useState<string>(result?.edited?.criteria?.salary || "");
  const [keywords, setKeywords] = useState<string>(result?.edited?.criteria?.keywords || "");

  // 项目切换 (用 projectCandidates 第一个作为默认)
  const [selectedProjectId, setSelectedProjectId] = useState<string>(project?.id || projectCandidates[0]?.projectId || "");

  // 1. AI 生成 (不带 editorId)
  async function handleGenerate() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/agent/greet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId,
          projectId: selectedProjectId || undefined,
          source: "candidate_detail",
        }),
      });
      const data: GreetAiResult = await res.json();
      if (!data.ok) {
        setError(data.message || data.error || "AI 生成失败");
        return;
      }
      setResult(data);
      // 同步填到编辑字段
      setInviteText(data.inviteText || "");
      setBossText(data.bossText || "");
      // jobKeyword 从命令里提取 (前 4.5 字符)
      const m = data.bossCliCommand?.match(/greet-templates set\s+(\S+)/);
      if (m) setJobKeyword(m[1]);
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
      const res = await fetch("/api/agent/greet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId,
          projectId: selectedProjectId || undefined,
          editorId: "u-9",  // TODO: 改成当前登录 userId
          editedInviteText: inviteText,
          editedBossText: bossText,
          editedJobKeyword: jobKeyword,
          editedCriteria: {
            age: ageRange || undefined,
            degree: degree || undefined,
            city: city || undefined,
            salary: salary || undefined,
            keywords: keywords || undefined,
          },
          source: "candidate_detail_edit",
        }),
      });
      const data: GreetAiResult = await res.json();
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

  // 4. 拼 3 条命令 (跟 greet-agent.buildBossCliCommands 一致)
  const safeJob = jobKeyword.replace(/\s+/g, "").toLowerCase().slice(0, 10) || "default";
  const escapedBossText = bossText.replace(/[\\"$`]/g, "\\$&").replace(/\n/g, " ");
  const setCommand = [
    "boss",
    "greet-templates",
    "set",
    safeJob,
    `--text "${escapedBossText}"`,
    ageRange ? `--age ${ageRange}` : "",
    degree ? `--degree ${degree}` : "",
    city ? `--city ${city}` : "",
    salary ? `--salary ${salary}` : "",
    keywords ? `--keywords ${keywords}` : "",
  ].filter(Boolean).join(" ");
  const dryRunCommand = `boss greet ${candidate.name || "<姓名>"} --job ${safeJob} --dry-run`;
  const sendCommand = `boss greet ${candidate.name || "<姓名>"} --job ${safeJob}`;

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

        {/* 2. AI 生成按钮 */}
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
                {loading ? "AI 生成中..." : "AI 生成话术"}
              </Button>
              {result?.tier && (
                <Tag tone={TIER_TONE[result.tier] || "neutral"}>
                  分级 {result.tier}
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

        {/* 3. 邀约话术 (微信端, 可编辑) */}
        <Card>
          <CardHeader title="邀约话术" description="微信端发送, ≤ 200 字" />
          <CardBody>
            <Field label="邀约话术" aside={`${inviteText.length} / 200`}>
              <textarea
                className="ds-field__control"
                value={inviteText}
                onChange={(e) => setInviteText(e.target.value.slice(0, 200))}
                rows={6}
                placeholder="AI 生成后会显示在这里, 可编辑"
              />
            </Field>
          </CardBody>
        </Card>

        {/* 4. 招呼话术 (BOSS 端, 可编辑) */}
        <Card>
          <CardHeader title="招呼话术" description="BOSS 端发送, ≤ 100 字" />
          <CardBody>
            <Field label="招呼话术" aside={`${bossText.length} / 100`}>
              <textarea
                className="ds-field__control"
                value={bossText}
                onChange={(e) => setBossText(e.target.value.slice(0, 100))}
                rows={3}
                placeholder="AI 生成后会显示在这里, 可编辑"
              />
            </Field>
          </CardBody>
        </Card>

        {/* 5. 候选人画像 + 岗位关键字 */}
        <Card>
          <CardHeader title="候选人画像" description="按岗位关键字保存为可复用模板" />
          <CardBody>
            <div className="pg-form-grid">
              <Field label="岗位关键字">
                <input
                  className="ds-field__control"
                  value={jobKeyword}
                  onChange={(e) => setJobKeyword(e.target.value)}
                  placeholder="例: 后端架构"
                />
              </Field>
              <Field label="年龄段">
                <input
                  className="ds-field__control"
                  value={ageRange}
                  onChange={(e) => setAgeRange(e.target.value)}
                  placeholder="例: 30-40"
                />
              </Field>
              <Field label="学历">
                <input
                  className="ds-field__control"
                  value={degree}
                  onChange={(e) => setDegree(e.target.value)}
                  placeholder="例: 本科"
                />
              </Field>
              <Field label="城市">
                <input
                  className="ds-field__control"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="例: 北京,上海 (逗号分隔)"
                />
              </Field>
              <Field label="薪资">
                <input
                  className="ds-field__control"
                  value={salary}
                  onChange={(e) => setSalary(e.target.value)}
                  placeholder="例: 30-50K"
                />
              </Field>
              <Field label="技能关键字">
                <input
                  className="ds-field__control"
                  value={keywords}
                  onChange={(e) => setKeywords(e.target.value)}
                  placeholder="例: Go,K8s,Docker (逗号分隔)"
                />
              </Field>
            </div>
          </CardBody>
        </Card>

        {/* 6. 保存编辑 + 复制命令 */}
        <Card>
          <CardHeader title="操作" />
          <CardBody>
            <div className="pg-row">
              <Button
                variant="primary"
                onClick={handleSaveEdit}
                disabled={saving || !inviteText || !bossText}
                loading={saving}
                icon={saving ? undefined : <Icon name="check-circle" size={16} />}
              >
                {saving ? "保存中..." : "保存编辑"}
              </Button>
              <Button
                variant="default"
                onClick={() => copyToClipboard(setCommand, "模板设置命令")}
                icon={<Icon name="clipboard" size={16} />}
              >
                复制模板设置命令
              </Button>
              <Button
                variant="default"
                onClick={() => copyToClipboard(dryRunCommand, "预览命令")}
                icon={<Icon name="eye" size={16} />}
              >
                复制预览命令
              </Button>
              <Button
                variant="danger"
                onClick={() => copyToClipboard(sendCommand, "发送命令")}
                icon={<Icon name="send" size={16} />}
              >
                复制发送命令 (会真的发出)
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

        {/* 7. 命令详情 (展开) */}
        <details className="pg-editor__details">
          <summary>命令详情</summary>
          <div className="pg-stack--tight pg-stack pg-mt-2">
            <div>
              <div className="pg-muted">1. 保存话术与画像模板 (在终端执行)</div>
              <pre className="pg-code pg-mt-2">{setCommand}</pre>
            </div>
            <div>
              <div className="pg-muted">2. 预览效果 (不真发, 不消耗打招呼次数)</div>
              <pre className="pg-code pg-mt-2">{dryRunCommand}</pre>
            </div>
            <div>
              <div className="pg-muted">3. 真的发出 (会消耗打招呼次数, 单次成本较高)</div>
              <pre className="pg-code pg-mt-2">{sendCommand}</pre>
            </div>
          </div>
        </details>
      </div>

      {/* 右侧: 历史打招呼记录 */}
      <aside className="pg-editor__side">
        <h3 className="pg-sec-title">历史打招呼记录</h3>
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
                  {parsed.llmTier && (
                    <div className="pg-sub">分级: {parsed.llmTier}</div>
                  )}
                  {parsed.editedBy && (
                    <div className="pg-accent-ink">已编辑</div>
                  )}
                  {parsed.llmBossText && (
                    <div className="pg-muted pg-editor__audit-text">招呼话术: {parsed.llmBossText}</div>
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
