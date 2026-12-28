"use client";
// AI Hunter · Pipeline 看板客户端组件
// 用途: 阶段横向卡片 + 拖拽改 stage + 行内动作菜单
// 调 PATCH /api/admin/project-candidate/[pcId]/stage, 乐观更新 + 失败回滚
//
// 2026-12-27 优化 (对照品聘 Pipeline):
//   - 拖到「已淘汰」弹窗必选结局+原因; 拖到「已入职」填入职日期/保证期; 拖到「面试中」提示去安排面试
//   - 卡片右上角挂共享动作菜单 (流程备注/推荐/约面/签 Offer/淘汰/回退/移除)
//   - 服务端 props 刷新 (router.refresh) 后同步本地分组

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { Banner, Button, Tag } from "@/components/ds";
import { OUTCOME_KEYS, OUTCOME_LABELS, OUTCOME_TONES, outcomeLabel } from "@/lib/outcome";
import { CandidateActionMenu } from "@/components/CandidateActionMenu";

interface CandidateCard {
  pcId: string;
  candidateId: string;
  name: string;
  currentCompany: string;
  currentPosition: string;
  currentLevel: string;
  location: string;
  outcome?: string | null;
  outcomeReason?: string | null;
  onboardDate?: string | null;
  probationEndDate?: string | null;
  nextRound?: number;
  updatedAt: string;
}

interface PipelineBoardProps {
  projectId: string;
  projectTitle?: string;
  guaranteeMonths?: number;
  initialGrouped: Record<string, CandidateCard[]>;
  stageLabel: Record<string, string>;
  stageColor: Record<string, string>;
  stages: string[];
}

// 阶段标签语义色: Offer 阶段用强调蓝, 其余用语义色
const STAGE_TONE: Record<string, "neutral" | "accent" | "info" | "warn" | "ok" | "danger"> = {
  sourced: "neutral",
  recommended: "info",
  screened: "info",
  interview: "warn",
  negotiating: "accent",
  offered: "accent",
  hired: "ok",
  onJob: "ok",
  left: "neutral",
  paused: "warn",
  rejected: "danger",
  closed: "neutral",
};

type DropModal =
  | { kind: "rejected"; pcId: string; fromStage: string; card: CandidateCard; outcome: string; outcomeReason: string }
  | { kind: "hired"; pcId: string; fromStage: string; card: CandidateCard; onboardDate: string; probationEndDate: string };

interface InterviewPrompt {
  pcId: string;
  candidateId: string;
  name: string;
  nextRound: number;
}

function todayInput(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function shortDate(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function PipelineBoard({
  projectId,
  projectTitle,
  guaranteeMonths = 3,
  initialGrouped,
  stageLabel,
  stageColor,
  stages,
}: PipelineBoardProps) {
  const router = useRouter();
  const [grouped, setGrouped] = useState(initialGrouped);
  const [draggingPcId, setDraggingPcId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dropModal, setDropModal] = useState<DropModal | null>(null);
  const [interviewPrompt, setInterviewPrompt] = useState<InterviewPrompt | null>(null);
  const [busy, setBusy] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);
  // 动作菜单 / 弹窗提交后 router.refresh() → 服务端提交新 props → 同步本地分组
  useEffect(() => {
    setGrouped(initialGrouped);
  }, [initialGrouped]);

  const reload = () => router.refresh();

  const findStageOf = (pcId: string): string | null => {
    for (const s of stages) {
      if (grouped[s]?.some((c) => c.pcId === pcId)) return s;
    }
    return null;
  };

  const onDragStart = (e: React.DragEvent, pcId: string) => {
    setDraggingPcId(pcId);
    setError(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", pcId);
  };

  const onDragOver = (e: React.DragEvent, stage: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDragOverStage(stage);
  };

  const onDragLeave = (stage: string) => {
    if (dragOverStage === stage) setDragOverStage(null);
  };

  // 真正发 PATCH: 乐观移动 + 失败回滚
  const doMove = async (
    pcId: string,
    fromStage: string,
    toStage: string,
    extra: Record<string, unknown>,
    optimistic?: Partial<CandidateCard>,
  ): Promise<boolean> => {
    const card = grouped[fromStage]?.find((c) => c.pcId === pcId);
    if (!card) return false;
    const prev = grouped;
    const moved: CandidateCard = { ...card, ...(optimistic || {}) };
    setGrouped({
      ...grouped,
      [fromStage]: grouped[fromStage].filter((c) => c.pcId !== pcId),
      [toStage]: [moved, ...(grouped[toStage] || [])],
    });
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/project-candidate/${encodeURIComponent(pcId)}/stage`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: toStage,
          note: `从 ${stageLabel[fromStage] || fromStage} 拖拽到 ${stageLabel[toStage] || toStage}`,
          ...extra,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j?.ok === false) {
        throw new Error(j?.message || j?.error || `HTTP ${res.status}`);
      }
      return true;
    } catch (e: any) {
      setGrouped(prev);
      setError(e?.message || String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  // 放下
  const onDrop = async (e: React.DragEvent, targetStage: string) => {
    e.preventDefault();
    const pcId = e.dataTransfer.getData("text/plain");
    setDraggingPcId(null);
    setDragOverStage(null);
    if (!pcId) return;

    const fromStage = findStageOf(pcId);
    if (!fromStage || fromStage === targetStage) return;
    const card = grouped[fromStage]?.find((c) => c.pcId === pcId);
    if (!card) return;

    // 淘汰: 必须选结局 + 原因 → 弹窗
    if (targetStage === "rejected") {
      setDropModal({ kind: "rejected", pcId, fromStage, card, outcome: "", outcomeReason: "" });
      return;
    }
    // 入职: 填入职日期 / 保证期结束日 → 弹窗
    if (targetStage === "hired") {
      setDropModal({ kind: "hired", pcId, fromStage, card, onboardDate: todayInput(), probationEndDate: "" });
      return;
    }
    // 面试中: 先推进, 再问要不要去安排面试
    if (targetStage === "interview") {
      const ok = await doMove(pcId, fromStage, "interview", { note: "拖拽到 面试中" });
      if (ok) {
        setInterviewPrompt({
          pcId,
          candidateId: card.candidateId,
          name: card.name,
          nextRound: card.nextRound && card.nextRound > 0 ? card.nextRound : 1,
        });
      }
      return;
    }
    await doMove(pcId, fromStage, targetStage, {});
  };

  const submitReject = async () => {
    if (!dropModal || dropModal.kind !== "rejected" || busy) return;
    if (!dropModal.outcome) {
      setError("设为「已淘汰」时必须选择结局");
      return;
    }
    if (!dropModal.outcomeReason.trim()) {
      setError("设为「已淘汰」时必须填写结局原因");
      return;
    }
    setError(null);
    const ok = await doMove(
      dropModal.pcId,
      dropModal.fromStage,
      "rejected",
      {
        outcome: dropModal.outcome,
        outcomeReason: dropModal.outcomeReason.trim(),
        note: `淘汰: ${OUTCOME_LABELS[dropModal.outcome] || dropModal.outcome}`,
      },
      { outcome: dropModal.outcome, outcomeReason: dropModal.outcomeReason.trim() },
    );
    if (ok) setDropModal(null);
  };

  const submitHired = async () => {
    if (!dropModal || dropModal.kind !== "hired" || busy) return;
    setError(null);
    const extra: Record<string, unknown> = { note: "办理入职" };
    if (dropModal.onboardDate) extra.onboardDate = dropModal.onboardDate;
    if (dropModal.probationEndDate) extra.probationEndDate = dropModal.probationEndDate;
    const ok = await doMove(dropModal.pcId, dropModal.fromStage, "hired", extra, {
      onboardDate: dropModal.onboardDate || null,
      probationEndDate: dropModal.probationEndDate || null,
    });
    if (ok) {
      setDropModal(null);
      router.refresh();
    }
  };

  const rejectErr =
    dropModal?.kind === "rejected"
      ? !dropModal.outcome
        ? "设为「已淘汰」时必须选择结局"
        : !dropModal.outcomeReason.trim()
          ? "设为「已淘汰」时必须填写结局原因"
          : null
      : null;

  return (
    <div>
      {error && (
        <div className="adv-mb-4">
          <Banner tone="danger">操作失败: {error} (已回滚)</Banner>
        </div>
      )}

      <div className="adv-pipeline">
        {stages.map((stage) => {
          const cards = grouped[stage] || [];
          const isOver = dragOverStage === stage;
          return (
            <div
              key={stage}
              className={`adv-pipeline__col ${isOver ? "adv-pipeline__col--over" : ""}`}
              onDragOver={(e) => onDragOver(e, stage)}
              onDragLeave={() => onDragLeave(stage)}
              onDrop={(e) => onDrop(e, stage)}
            >
              <div
                className="adv-pipeline__head"
                style={{ borderBottomColor: stageColor[stage] || "var(--ds-border-strong)" }}
              >
                <Tag tone={STAGE_TONE[stage] || "neutral"} size="sm">
                  {stageLabel[stage] || stage}
                </Tag>
                <span className="adv-pipeline__count">{cards.length}</span>
              </div>

              {cards.length === 0 ? (
                <div className="adv-pipeline__empty">拖候选人到这里</div>
              ) : (
                cards.map((card) => (
                  <div
                    key={card.pcId}
                    draggable
                    onDragStart={(e) => onDragStart(e, card.pcId)}
                    className={`adv-pipeline__card ${
                      draggingPcId === card.pcId ? "adv-pipeline__card--dragging" : ""
                    }`}
                  >
                    <div className="adv-pipeline__cardtop">
                      <Link
                        href={`/advisor/candidates/${card.candidateId}`}
                        className="adv-pipeline__name"
                      >
                        {card.name}
                      </Link>
                      <CandidateActionMenu
                        pcId={card.pcId}
                        candidateId={card.candidateId}
                        projectId={projectId}
                        candidateName={card.name}
                        projectTitle={projectTitle}
                        stage={stage}
                        nextRound={card.nextRound}
                        onChanged={reload}
                      />
                    </div>
                    {card.currentCompany && (
                      <div className="adv-pipeline__meta">
                        {card.currentCompany}
                        {card.currentPosition && ` · ${card.currentPosition}`}
                      </div>
                    )}
                    {card.outcome && (
                      <div className="adv-pipeline__meta">
                        <Tag tone={OUTCOME_TONES[card.outcome] || "neutral"} size="sm" title={card.outcomeReason || undefined}>
                          {outcomeLabel(card.outcome)}
                        </Tag>
                      </div>
                    )}
                    <div className="adv-pipeline__meta">
                      更新于 {shortDate(card.updatedAt)}
                      {stage === "interview" && card.nextRound ? ` · 下一轮：第${card.nextRound}轮` : ""}
                    </div>
                  </div>
                ))
              )}
            </div>
          );
        })}
      </div>

      <div className="adv-hint adv-mt-3">
        提示: 拖拽候选人卡片到其他阶段列会更新阶段并记录流转时间线（失败自动回滚）；卡片的「操作」菜单可做流程备注 / 推荐 / 约面 / 签 Offer / 淘汰 / 回退 / 移除。
      </div>

      {/* 淘汰弹窗 */}
      {dropModal?.kind === "rejected" && mounted && createPortal(
        <div className="pg-modal" onClick={() => !busy && setDropModal(null)}>
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">淘汰 · {dropModal.card.name}</h3>
              <Button variant="ghost" size="sm" onClick={() => !busy && setDropModal(null)} disabled={busy}>关闭</Button>
            </div>
            <div className="pg-modal__bd">
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pb-reject-outcome">结局</label>
                <select
                  id="pb-reject-outcome"
                  className="ds-field__control"
                  value={dropModal.outcome}
                  onChange={(e) => setDropModal({ ...dropModal, outcome: e.target.value })}
                  disabled={busy}
                >
                  <option value="">请选择结局</option>
                  {OUTCOME_KEYS.map((k) => (
                    <option key={k} value={k}>{OUTCOME_LABELS[k]}</option>
                  ))}
                </select>
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pb-reject-reason">结局原因 (必填)</label>
                <input
                  id="pb-reject-reason"
                  className="ds-field__control"
                  maxLength={500}
                  placeholder="例: 客户觉得经验不匹配"
                  value={dropModal.outcomeReason}
                  onChange={(e) => setDropModal({ ...dropModal, outcomeReason: e.target.value })}
                  disabled={busy}
                />
              </div>
              {rejectErr && (
                <div className="pg-notice pg-notice--danger">
                  <span>{rejectErr}</span>
                </div>
              )}
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={() => setDropModal(null)} disabled={busy}>取消</Button>
              <Button variant="danger" onClick={submitReject} disabled={busy || !!rejectErr} loading={busy}>确认淘汰</Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 入职弹窗 */}
      {dropModal?.kind === "hired" && mounted && createPortal(
        <div className="pg-modal" onClick={() => !busy && setDropModal(null)}>
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">办理入职 · {dropModal.card.name}</h3>
              <Button variant="ghost" size="sm" onClick={() => !busy && setDropModal(null)} disabled={busy}>关闭</Button>
            </div>
            <div className="pg-modal__bd">
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pb-onboard-date">入职日期</label>
                <input
                  id="pb-onboard-date"
                  className="ds-field__control"
                  type="date"
                  value={dropModal.onboardDate}
                  onChange={(e) => setDropModal({ ...dropModal, onboardDate: e.target.value })}
                  disabled={busy}
                />
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pb-probation-date">保证期结束日（留空按项目保证期 {guaranteeMonths} 个月自动算）</label>
                <input
                  id="pb-probation-date"
                  className="ds-field__control"
                  type="date"
                  value={dropModal.probationEndDate}
                  onChange={(e) => setDropModal({ ...dropModal, probationEndDate: e.target.value })}
                  disabled={busy}
                />
              </div>
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={() => setDropModal(null)} disabled={busy}>取消</Button>
              <Button variant="primary" onClick={submitHired} disabled={busy} loading={busy}>确认入职</Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 拖到面试中 → 是否去安排面试 */}
      {interviewPrompt && mounted && createPortal(
        <div className="pg-modal" onClick={() => setInterviewPrompt(null)}>
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">已推进到「面试中」· {interviewPrompt.name}</h3>
              <Button variant="ghost" size="sm" onClick={() => setInterviewPrompt(null)}>关闭</Button>
            </div>
            <div className="pg-modal__bd">
              <div className="pg-sub">要去安排客户面试吗？会带出候选人、项目与下一轮轮次（第 {interviewPrompt.nextRound} 轮）。</div>
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={() => setInterviewPrompt(null)}>暂不安排</Button>
              <Link
                href={`/interview/new?candidateId=${encodeURIComponent(interviewPrompt.candidateId)}&projectId=${encodeURIComponent(projectId)}&round=${interviewPrompt.nextRound}`}
                className="ds-btn ds-btn--primary ds-btn--md"
                onClick={() => setInterviewPrompt(null)}
              >
                去安排面试
              </Link>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
