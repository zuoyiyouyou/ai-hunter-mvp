"use client";

// AI Hunter · 项目详情页候选人表 (2026-12-27 品聘借鉴)
//
// 替代原来只读的 5 列表格:
//   - 阶段列用 Tag 语义色 + 结局列 (Tag + 原因 title)
//   - 表头计数筛选 (所有 / 未推荐 / 已推荐未面试 / 客户面试 / Offer / 入职 / 淘汰)
//   - 行内操作: CandidateActionMenu (备注/推荐/约面/签Offer/淘汰/回退/移除) + 推进阶段弹窗
//
// 规范: 0 emoji; 不硬编码色值; 复用 pg-modal / ds-field / DataTable 样式。

import { useState } from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { Button, DataTable, Tag, type TagTone } from "@/components/ds";
import { OUTCOME_KEYS, OUTCOME_LABELS, OUTCOME_TONES, outcomeLabel } from "@/lib/outcome";
import {
  PIPELINE_STAGE_KEYS,
  PIPELINE_STAGE_LABEL,
  PIPELINE_STAGE_TONE,
  normalizePipelineStage,
} from "@/lib/pipeline-stages";
import { CandidateActionMenu } from "@/components/CandidateActionMenu";
// 2026-12-29 品聘借鉴: 鼠标悬浮姓名 → 右侧滑出候选人详情面板
import { CandidatePreviewPanel } from "@/components/CandidatePreviewPanel";

export interface ProjectCandidateItem {
  id: string;
  candidateId: string;
  stage: string;
  outcome?: string | null;
  outcomeReason?: string | null;
  outcomeAt?: string | null;
  onboardDate?: string | null;
  probationEndDate?: string | null;
  createdAt: string;
  candidate?: {
    id: string;
    name?: string | null;
    currentCompany?: string | null;
    currentPosition?: string | null;
    currentLevel?: string | null;
    location?: string | null;
    status?: string | null;
  } | null;
}

interface Props {
  projectId: string;
  projectTitle: string;
  items: ProjectCandidateItem[];
  onChanged: () => void | Promise<void>;
}

const CANDIDATE_STATUS_LABEL: Record<string, { label: string; tone: TagTone }> = {
  active: { label: "在库", tone: "ok" },
  passive: { label: "看机会", tone: "info" },
  interviewing: { label: "面试中", tone: "accent" },
  offered: { label: "已 Offer", tone: "warn" },
  placed: { label: "已入职", tone: "ok" },
  archived: { label: "归档", tone: "neutral" },
};

type ChipKey = "all" | "unrecommended" | "recommended" | "interview" | "offered" | "hired" | "rejected";

const CHIPS: { key: ChipKey; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "unrecommended", label: "未推荐" },
  { key: "recommended", label: "已推荐未面试" },
  { key: "interview", label: "客户面试" },
  { key: "offered", label: "Offer" },
  { key: "hired", label: "入职" },
  { key: "rejected", label: "淘汰" },
];

function chipOf(stageRaw: string): ChipKey | "other" {
  const s = normalizePipelineStage(stageRaw);
  if (s === "sourced") return "unrecommended";
  if (s === "recommended" || s === "screened") return "recommended";
  if (s === "interview" || s === "negotiating") return "interview";
  if (s === "offered") return "offered";
  if (s === "hired" || s === "onJob") return "hired";
  if (s === "rejected") return "rejected";
  return "other";
}

interface PushForm {
  pcId: string;
  candidateName: string;
  newStage: string;
  outcome: string;
  outcomeReason: string;
  onboardDate: string;
  probationEndDate: string;
  note: string;
}

function stageFormError(e: { newStage: string; outcome: string; outcomeReason: string }): string | null {
  if (e.newStage === "rejected") {
    if (!e.outcome) return "设为「已淘汰」时必须选择结局";
    if (!e.outcomeReason.trim()) return "设为「已淘汰」时必须填写结局原因";
  }
  if (e.outcome === "failed_probation" && !e.outcomeReason.trim()) {
    return "未通过保证期必须填写原因";
  }
  if ((e.outcome === "client_rejected" || e.outcome === "candidate_declined") && !e.outcomeReason.trim()) {
    return "该结局必须填写结局原因";
  }
  return null;
}

export function ProjectCandidateTable({ projectId, projectTitle, items, onChanged }: Props) {
  const [chip, setChip] = useState<ChipKey>("all");
  const [pushing, setPushing] = useState<PushForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const counts: Record<string, number> = { all: items.length };
  for (const it of items) {
    const c = chipOf(it.stage);
    counts[c] = (counts[c] || 0) + 1;
  }
  const filtered = chip === "all" ? items : items.filter((it) => chipOf(it.stage) === chip);

  const openPush = (it: ProjectCandidateItem) => {
    setError(null);
    setPushing({
      pcId: it.id,
      candidateName: it.candidate?.name || "候选人",
      newStage: normalizePipelineStage(it.stage),
      outcome: it.outcome || "",
      outcomeReason: it.outcomeReason || "",
      onboardDate: it.onboardDate ? String(it.onboardDate).slice(0, 10) : "",
      probationEndDate: it.probationEndDate ? String(it.probationEndDate).slice(0, 10) : "",
      note: "",
    });
  };

  const submitPush = async () => {
    if (!pushing || saving) return;
    const formErr = stageFormError(pushing);
    if (formErr) {
      setError(formErr);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        stage: pushing.newStage,
        note: pushing.note || undefined,
        outcome: pushing.outcome,
        outcomeReason: pushing.outcome === "" ? "" : pushing.outcomeReason,
      };
      if (pushing.newStage === "hired") {
        if (pushing.onboardDate) body.onboardDate = pushing.onboardDate;
        if (pushing.probationEndDate) body.probationEndDate = pushing.probationEndDate;
      }
      const res = await fetch(`/api/admin/project-candidate/${encodeURIComponent(pushing.pcId)}/stage`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j?.ok === false) {
        throw new Error(j?.message || j?.error || `操作失败 (HTTP ${res.status})`);
      }
      setPushing(null);
      await onChanged();
    } catch (e: any) {
      setError(e?.message || "操作失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="pl-panel-actions">
        {CHIPS.map((c) => (
          <button
            key={c.key}
            type="button"
            onClick={() => setChip(c.key)}
            className={`pl-cat pl-cat--chip ${chip === c.key ? "pl-cat--on" : ""}`}
          >
            <span>{c.label}</span>
            <span className="pl-cat__count">{counts[c.key] || 0}</span>
          </button>
        ))}
      </div>

      <DataTable
        flush
        minWidth={860}
        head={
          <>
            <th>姓名</th>
            <th>公司 / 职位</th>
            <th>阶段</th>
            <th>结局</th>
            <th>加入时间</th>
            <th>操作</th>
          </>
        }
        footer={`共 ${filtered.length} 位候选人${chip === "all" ? "" : `（筛选: ${CHIPS.find((c) => c.key === chip)?.label || chip}）`}`}
      >
        {filtered.map((pc) => {
          const statusInfo = CANDIDATE_STATUS_LABEL[pc.candidate?.status || ""];
          const s = normalizePipelineStage(pc.stage);
          return (
          <tr key={pc.id}>
            <td data-label="姓名">
              <CandidatePreviewPanel candidateId={pc.candidateId} name={pc.candidate?.name || undefined}>
                <Link
                  href={`/advisor/candidates/${encodeURIComponent(pc.candidateId)}`}
                  className="adv-link"
                >
                  {pc.candidate?.name || pc.candidateId}
                </Link>
              </CandidatePreviewPanel>
              {pc.candidate?.status && (
                <div className="adv-sub">
                  <Tag tone={statusInfo?.tone || "neutral"} size="sm">
                    {statusInfo?.label || pc.candidate.status}
                  </Tag>
                </div>
              )}
            </td>
            <td data-label="公司 / 职位">
              <div className="adv-cell-stack">
                <span>{pc.candidate?.currentCompany || "-"}</span>
                <span className="adv-sub">{pc.candidate?.currentPosition || "-"}</span>
              </div>
            </td>
            <td data-label="阶段">
              <Tag tone={PIPELINE_STAGE_TONE[s] || "neutral"} size="sm">
                {PIPELINE_STAGE_LABEL[s] || s}
              </Tag>
            </td>
            <td data-label="结局">
              {pc.outcome ? (
                <Tag
                  tone={OUTCOME_TONES[pc.outcome] || "neutral"}
                  size="sm"
                  title={pc.outcomeReason || undefined}
                >
                  {outcomeLabel(pc.outcome)}
                </Tag>
              ) : (
                <span className="adv-sub">—</span>
              )}
            </td>
            <td data-label="加入时间">
              <span className="adv-sub">
                {new Date(pc.createdAt).toLocaleString("zh-CN", {
                  year: "numeric",
                  month: "2-digit",
                  day: "2-digit",
                })}
              </span>
            </td>
            <td data-label="操作">
              <div className="pc-row-actions">
                <Button variant="default" size="sm" onClick={() => openPush(pc)}>
                  推进
                </Button>
                <CandidateActionMenu
                  pcId={pc.id}
                  candidateId={pc.candidateId}
                  projectId={projectId}
                  candidateName={pc.candidate?.name || "候选人"}
                  projectTitle={projectTitle}
                  stage={s}
                  onChanged={onChanged}
                />
              </div>
            </td>
          </tr>
          );
        })}
      </DataTable>

      {pushing && typeof document !== "undefined" && createPortal(
        <div className="pg-modal" onClick={() => !saving && setPushing(null)}>
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">推进阶段 · {pushing.candidateName}</h3>
              <Button variant="ghost" size="sm" onClick={() => !saving && setPushing(null)} disabled={saving}>
                关闭
              </Button>
            </div>
            <div className="pg-modal__bd">
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pct-stage">新阶段</label>
                <select
                  id="pct-stage"
                  className="ds-field__control"
                  value={pushing.newStage}
                  onChange={(e) => setPushing({ ...pushing, newStage: e.target.value })}
                  disabled={saving}
                >
                  {PIPELINE_STAGE_KEYS.map((k) => (
                    <option key={k} value={k}>{PIPELINE_STAGE_LABEL[k]}</option>
                  ))}
                </select>
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pct-outcome">结局 (可选)</label>
                <select
                  id="pct-outcome"
                  className="ds-field__control"
                  value={pushing.outcome}
                  onChange={(e) => setPushing({ ...pushing, outcome: e.target.value })}
                  disabled={saving}
                >
                  <option value="">无结局</option>
                  {OUTCOME_KEYS.map((k) => (
                    <option key={k} value={k}>{OUTCOME_LABELS[k]}</option>
                  ))}
                </select>
              </div>
              {pushing.outcome !== "" && (
                <div className="ds-field">
                  <label className="ds-field__label" htmlFor="pct-reason">
                    结局原因
                    {(pushing.newStage === "rejected" || pushing.outcome === "client_rejected" || pushing.outcome === "candidate_declined" || pushing.outcome === "failed_probation") ? " (必填)" : " (可选)"}
                  </label>
                  <input
                    id="pct-reason"
                    className="ds-field__control"
                    maxLength={500}
                    placeholder="例: 客户面试不通过 / 候选人放弃"
                    value={pushing.outcomeReason}
                    onChange={(e) => setPushing({ ...pushing, outcomeReason: e.target.value })}
                    disabled={saving}
                  />
                </div>
              )}
              {pushing.newStage === "hired" && (
                <>
                  <div className="ds-field">
                    <label className="ds-field__label" htmlFor="pct-onboard">入职日期 (可选)</label>
                    <input
                      id="pct-onboard"
                      className="ds-field__control"
                      type="date"
                      value={pushing.onboardDate}
                      onChange={(e) => setPushing({ ...pushing, onboardDate: e.target.value })}
                      disabled={saving}
                    />
                  </div>
                  <div className="ds-field">
                    <label className="ds-field__label" htmlFor="pct-probation">保证期结束日 (可选，留空按项目保证期自动算)</label>
                    <input
                      id="pct-probation"
                      className="ds-field__control"
                      type="date"
                      value={pushing.probationEndDate}
                      onChange={(e) => setPushing({ ...pushing, probationEndDate: e.target.value })}
                      disabled={saving}
                    />
                  </div>
                </>
              )}
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pct-note">备注 (可选)</label>
                <input
                  id="pct-note"
                  className="ds-field__control"
                  maxLength={500}
                  placeholder="例: 客户面试通过 / 谈薪中"
                  value={pushing.note}
                  onChange={(e) => setPushing({ ...pushing, note: e.target.value })}
                  disabled={saving}
                />
              </div>
              {(error || stageFormError(pushing)) && (
                <div className="pg-notice pg-notice--danger">
                  <span>{error || stageFormError(pushing)}</span>
                </div>
              )}
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={() => setPushing(null)} disabled={saving}>取消</Button>
              <Button variant="primary" onClick={submitPush} disabled={saving || !!stageFormError(pushing)} loading={saving}>
                确认推进
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
