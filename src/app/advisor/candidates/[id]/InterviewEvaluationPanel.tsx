"use client";

// AI Hunter · 面试纪要 AI 评估面板 (2026-12-17)
//
// 顾问面完把纪要贴进来 → 系统按职位 jobBrief 逐条对:
//   硬性条件 pass/fail/unknown、红线是否命中、岗位维度分 + 证据原话、下轮必问、四项软技能建议分。
// 四项软技能分不自动进画像: 必须顾问点「确认写入」才落 InterviewScore (source="ai"),
// 同轮已有评分时 409 → 二次确认覆盖。
//
// 风格约定: 只用设计系统变量与 ds 组件, 不硬编码颜色; 0 emoji。

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Banner, Button, Card, CardBody, CardHeader, Field, Tag, type TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import {
  RECOMMENDATION_LABELS,
  type EvaluationHardCheck,
  type InterviewEvaluationResult,
} from "@/lib/interview-evaluation";
import { SCORE_FIELDS, SCORE_FIELD_LABELS } from "@/lib/interview-score";

export interface EvaluationView {
  id: string;
  round: number;
  projectId: string | null;
  notes: string;
  result: InterviewEvaluationResult | null;
  overallScore: number | null;
  recommendation: string | null;
  appliedScoreId: string | null;
  createdAt: string;
}

export interface InterviewEvaluationPanelProps {
  candidateId: string;
  projects: { id: string; title: string }[];
  initialEvaluations: EvaluationView[];
}

const REC_TONE: Record<string, TagTone> = {
  "strong-yes": "ok",
  yes: "ok",
  maybe: "warn",
  no: "danger",
  "strong-no": "danger",
};

const HARD_TONE: Record<EvaluationHardCheck["status"], { tone: TagTone; label: string }> = {
  pass: { tone: "ok", label: "满足" },
  fail: { tone: "danger", label: "不满足" },
  unknown: { tone: "neutral", label: "纪要未提及" },
};

function fmtDateTime(v: string): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function scoreTone(score: number | null): string {
  if (score == null) return "var(--ds-text-3)";
  if (score >= 80) return "var(--ds-ok-ink)";
  if (score >= 60) return "var(--ds-accent)";
  return "var(--ds-warn-ink)";
}

export default function InterviewEvaluationPanel({
  candidateId,
  projects,
  initialEvaluations,
}: InterviewEvaluationPanelProps) {
  const router = useRouter();
  const [evaluations, setEvaluations] = useState<EvaluationView[]>(initialEvaluations);

  const nextRound = evaluations.reduce((m, e) => Math.max(m, e.round || 1), 0) + 1;
  const [projectId, setProjectId] = useState(projects[0]?.id || "");
  const [round, setRound] = useState(String(nextRound));
  const [notes, setNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ eid: string; message: string } | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setConflict(null);
    if (notes.trim().length < 10) {
      setError("请粘贴面试纪要（至少 10 字），信息太少没法评估");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/candidates/${candidateId}/interview-evaluations`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          notes: notes.trim(),
          projectId: projectId || undefined,
          round: Number(round) || 1,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        throw new Error(j?.message || `评估失败 (HTTP ${res.status})`);
      }
      const ev = j.evaluation;
      setEvaluations((prev) => [
        {
          id: ev.id,
          round: ev.round,
          projectId: ev.projectId,
          notes: ev.notes,
          result: ev.result,
          overallScore: ev.overallScore,
          recommendation: ev.recommendation,
          appliedScoreId: ev.appliedScoreId,
          createdAt: ev.createdAt,
        },
        ...prev,
      ]);
      setNotes("");
      setRound(String((Number(round) || 1) + 1));
      router.refresh();
    } catch (err: any) {
      setError(err?.message || "评估失败");
    } finally {
      setSubmitting(false);
    }
  };

  const applyScore = async (eid: string, overwrite = false) => {
    if (applyingId) return;
    setApplyError(null);
    if (!overwrite) setConflict(null);
    setApplyingId(eid);
    try {
      const res = await fetch(`/api/candidates/${candidateId}/interview-evaluations/${eid}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ overwrite }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 409 && j?.error === "duplicate_round") {
        setConflict({ eid, message: j.message || "该轮已有面试评分" });
        return;
      }
      if (!res.ok || !j?.ok) {
        throw new Error(j?.message || `写入失败 (HTTP ${res.status})`);
      }
      setEvaluations((prev) =>
        prev.map((ev) => (ev.id === eid ? { ...ev, appliedScoreId: j.score?.id || "applied" } : ev))
      );
      setConflict(null);
      router.refresh();
    } catch (err: any) {
      setApplyError(err?.message || "写入失败");
    } finally {
      setApplyingId(null);
    }
  };

  const projectTitle = (pid: string | null) =>
    pid ? projects.find((p) => p.id === pid)?.title || "" : "";

  const [latest, ...history] = evaluations;

  return (
    <Card>
      <CardHeader title="面试纪要 AI 评估" titleLevel="h2" />
      <CardBody>
        <div className="grid gap-4">
          <p className="text-xs text-[color:var(--ds-text-3)]">
            把面试官反馈 / 顾问记录贴进来，系统按职位要求逐条对硬性条件、红线、能力维度，给出证据原话和下轮必问。
            只依据纪要判断，纪要没提到的不猜。四项软技能分需你确认后才写入画像。
          </p>

          <form onSubmit={submit} className="grid gap-4">
            <div className="pg-form-grid">
              <Field label="关联项目（取职位分析）">
                <select
                  className="ds-field__control"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                >
                  <option value="">不关联项目</option>
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="轮次">
                <input
                  className="ds-field__control pg-field-narrow"
                  type="number"
                  min={1}
                  step={1}
                  value={round}
                  onChange={(e) => setRound(e.target.value)}
                />
              </Field>
            </div>

            <Field label="面试纪要" required>
              <textarea
                className="ds-field__control"
                rows={6}
                placeholder="粘贴面试记录：问了什么、候选人怎么答、硬性条件是否确认、你观察到的疑点…"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </Field>

            {error && (
              <Banner tone="danger" icon={<Icon name="x-circle" size={16} />}>
                {error}
              </Banner>
            )}

            <div className="flex items-center justify-end gap-3">
              <span className="text-xs text-[color:var(--ds-text-3)]">
                {projects.length === 0 ? "该候选人暂无关联项目，将只按纪要本身评估" : `将对照「${projectTitle(projectId) || "不关联项目"}」评估`}
              </span>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? "评估中（约 1-3 分钟）..." : "AI 评估"}
              </Button>
            </div>
          </form>

          {applyError && (
            <Banner tone="danger" icon={<Icon name="x-circle" size={16} />}>
              {applyError}
            </Banner>
          )}

          {latest && (
            <div>
              <div className="text-xs text-[color:var(--ds-text-3)] iep-label">
                最近一次评估
              </div>
              <EvaluationResultView
                ev={latest}
                projectLabel={projectTitle(latest.projectId)}
                onApply={(overwrite) => applyScore(latest.id, overwrite)}
                applying={applyingId === latest.id}
                conflictMessage={conflict?.eid === latest.id ? conflict.message : null}
                onCancelConflict={() => setConflict(null)}
              />
            </div>
          )}

          {history.length > 0 && (
            <div>
              <div className="text-xs text-[color:var(--ds-text-3)] iep-label">
                历史评估（{history.length}）
              </div>
              <div className="grid gap-2">
                {history.map((ev) => (
                  <details key={ev.id} className="ds-card iep-hist-item">
                    <summary className="iep-summary">
                      第 {ev.round} 轮 · {fmtDateTime(ev.createdAt)} ·{" "}
                      {ev.overallScore != null ? `${ev.overallScore} 分` : "无综合分"}
                      {ev.recommendation ? ` · ${RECOMMENDATION_LABELS[ev.recommendation as keyof typeof RECOMMENDATION_LABELS] || ev.recommendation}` : ""}
                      {ev.appliedScoreId ? " · 已写入画像" : ""}
                    </summary>
                    <div className="iep-mt10">
                      <EvaluationResultView
                        ev={ev}
                        projectLabel={projectTitle(ev.projectId)}
                        onApply={undefined}
                        applying={false}
                        conflictMessage={null}
                        onCancelConflict={() => {}}
                      />
                    </div>
                  </details>
                ))}
              </div>
            </div>
          )}
        </div>
      </CardBody>
    </Card>
  );
}

function EvaluationResultView({
  ev,
  projectLabel,
  onApply,
  applying,
  conflictMessage,
  onCancelConflict,
}: {
  ev: EvaluationView;
  projectLabel: string;
  onApply?: (overwrite: boolean) => void;
  applying: boolean;
  conflictMessage: string | null;
  onCancelConflict: () => void;
}) {
  const r = ev.result;
  if (!r) {
    return (
      <Banner tone="warn" icon={<Icon name="alert" size={16} />}>
        这条评估结果无法解析，可重新提交一次。
      </Banner>
    );
  }

  const recKey = ev.recommendation || r.recommendation || "";
  const recLabel = recKey ? RECOMMENDATION_LABELS[recKey as keyof typeof RECOMMENDATION_LABELS] || recKey : "";
  const hasSoft = SCORE_FIELDS.some((f) => r.softScores[f] != null);
  const applied = !!ev.appliedScoreId;

  return (
    <div className="iep-result">
      <div className="iep-head-row">
        <span className="iep-meta">
          第 {ev.round} 轮{projectLabel ? ` · ${projectLabel}` : ""} · {fmtDateTime(ev.createdAt)}
        </span>
        <span className="iep-overall" style={{ color: scoreTone(ev.overallScore) }}>
          {ev.overallScore != null ? ev.overallScore : "—"}
        </span>
        <span className="iep-muted-fs2">综合分</span>
        {recLabel && <Tag tone={REC_TONE[recKey] || "neutral"}>{recLabel}</Tag>}
        {applied && <Tag tone="ok">已写入画像</Tag>}
      </div>

      {r.summary && <div className="iep-summary-text">{r.summary}</div>}

      {r.hardChecks.length > 0 && (
        <div>
          <div className="iep-block-title">
            硬性条件
          </div>
          <div className="iep-grid-6">
            {r.hardChecks.map((h, i) => (
              <div key={i} className="iep-row-text">
                <Tag tone={HARD_TONE[h.status].tone}>{HARD_TONE[h.status].label}</Tag>{" "}
                <span className="iep-text-1">{h.requirement}</span>
                {h.evidence && (
                  <div className="iep-evidence">纪要：{h.evidence}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {r.redLines.length > 0 && (
        <div>
          <div className="iep-block-title">
            不录用红线
          </div>
          <div className="iep-grid-6">
            {r.redLines.map((x, i) => (
              <div key={i} className="iep-row-text">
                <Tag tone={x.hit ? "danger" : "neutral"}>{x.hit ? "命中" : "未命中"}</Tag>{" "}
                <span className="iep-text-1">{x.line}</span>
                {x.evidence && (
                  <div className="iep-evidence">纪要：{x.evidence}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {r.dimensions.length > 0 && (
        <div>
          <div className="iep-block-title">
            能力维度
          </div>
          <div className="iep-grid-8">
            {r.dimensions.map((d, i) => (
              <div key={i} className="iep-row-text">
                <span className="iep-dim-label">{d.label}</span>
                <span className="iep-dim-score" style={{ color: scoreTone(d.score) }}>
                  {d.score != null ? d.score : "—"}
                </span>
                {d.evidence && (
                  <div className="iep-evidence">纪要：{d.evidence}</div>
                )}
                {d.concern && (
                  <div className="iep-concern">疑点：{d.concern}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div>
        <div className="iep-block-title">
          软技能四项（确认后进人才画像）
        </div>
        <div className="iep-soft-row">
          {SCORE_FIELDS.map((f) => (
            <div
              key={f}
              className="iep-soft-box"
            >
              <div className="iep-muted">{SCORE_FIELD_LABELS[f]}</div>
              <div className="iep-soft-score" style={{ color: scoreTone(r.softScores[f]) }}>
                {r.softScores[f] != null ? r.softScores[f] : "—"}
              </div>
            </div>
          ))}
        </div>

        {conflictMessage && (
          <div className="iep-mt10">
            <Banner tone="warn" icon={<Icon name="alert" size={16} />}>
              <div className="grid gap-2">
                <span>{conflictMessage}</span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="primary"
                    disabled={applying}
                    onClick={() => onApply?.(true)}
                  >
                    覆盖这一轮
                  </Button>
                  <Button type="button" variant="ghost" onClick={onCancelConflict}>
                    取消
                  </Button>
                </div>
              </div>
            </Banner>
          </div>
        )}

        {!applied && hasSoft && onApply && !conflictMessage && (
          <div className="iep-mt10">
            <Button
              type="button"
              variant="default"
              disabled={applying}
              onClick={() => onApply(false)}
            >
              {applying ? "写入中..." : "确认写入面试分项评分"}
            </Button>
          </div>
        )}
        {!hasSoft && (
          <div className="iep-soft-empty">
            纪要没有支撑这四项的证据，未给建议分。
          </div>
        )}
      </div>

      {(r.strengths.length > 0 || r.concerns.length > 0) && (
        <div className="pg-form-grid">
          {r.strengths.length > 0 && (
            <div>
              <div className="iep-mini-title">
                优势
              </div>
              <ul className="iep-list">
                {r.strengths.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}
          {r.concerns.length > 0 && (
            <div>
              <div className="iep-mini-title">
                关注 / 疑点
              </div>
              <ul className="iep-list">
                {r.concerns.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {r.nextRoundQuestions.length > 0 && (
        <div>
          <div className="iep-mini-title">
            下一轮必问
          </div>
          <ol className="iep-list">
            {r.nextRoundQuestions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
