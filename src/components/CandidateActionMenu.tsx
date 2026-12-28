"use client";

// AI Hunter · 候选人流程动作菜单 (2026-12-27, 品聘 Pipeline 卡片 12 动作借鉴)
//
// 用途: 项目 Pipeline 看板卡片 / 我的 Pipeline 列表行 / 项目详情候选人表 共用同一套「动作」。
// 对齐品聘「Pipeline流程看板」卡片菜单里适用的动作:
//   流程备注 (Communication 挂项目+阶段) / 推荐给客户 (stage=recommended, 后端自动补推荐记录) /
//   安排客户面试 (跳 /interview/new 带 candidateId+projectId+round) / 签订 Offer (POST /api/advisor/offers) /
//   淘汰 (必须选结局+原因) / 回退上一步 (stage-undo) / 从项目中移除 (DELETE candidate projects)
//
// 规范: 0 emoji; 复用现有 pg-modal / ds-field / ds-btn 样式; 不硬编码色值。

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { Button } from "@/components/ds";
import { OUTCOME_KEYS, OUTCOME_LABELS } from "@/lib/outcome";
import { normalizePipelineStage } from "@/lib/pipeline-stages";

export interface CandidateActionMenuProps {
  pcId: string;
  candidateId: string;
  projectId: string;
  candidateName: string;
  projectTitle?: string;
  stage: string;
  /** 下一轮面试轮次 (默认 1) */
  nextRound?: number;
  /** 动作完成后回调 (重新拉数据 / router.refresh) */
  onChanged?: () => void | Promise<void>;
  /** 触发按钮文案 (默认「操作」) */
  label?: string;
}

type ModalKind = "note" | "reject" | "offer";

const COMM_TYPES: { value: string; label: string }[] = [
  { value: "call", label: "电话" },
  { value: "message", label: "短信" },
  { value: "wechat", label: "微信" },
  { value: "meeting", label: "面谈" },
  { value: "email", label: "邮件" },
  { value: "other", label: "其他" },
];

export function CandidateActionMenu({
  pcId,
  candidateId,
  projectId,
  candidateName,
  projectTitle,
  stage,
  nextRound,
  onChanged,
  label = "操作",
}: CandidateActionMenuProps) {
  const menuRef = useRef<HTMLDetailsElement | null>(null);
  const [mounted, setMounted] = useState(false);
  const [modal, setModal] = useState<ModalKind | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 流程备注
  const [noteContent, setNoteContent] = useState("");
  const [noteType, setNoteType] = useState("call");
  // 淘汰
  const [outcome, setOutcome] = useState("");
  const [outcomeReason, setOutcomeReason] = useState("");
  // Offer
  const [offerPosition, setOfferPosition] = useState("");
  const [offerSalaryWan, setOfferSalaryWan] = useState("");
  const [offerStartDate, setOfferStartDate] = useState("");

  useEffect(() => setMounted(true), []);

  const closeMenu = useCallback(() => {
    if (menuRef.current) menuRef.current.removeAttribute("open");
  }, []);

  const closeModal = useCallback(() => {
    if (submitting) return;
    setModal(null);
    setError(null);
  }, [submitting]);

  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) closeModal();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modal, submitting, closeModal]);

  const done = useCallback(async () => {
    setModal(null);
    setError(null);
    await onChanged?.();
  }, [onChanged]);

  const patchStage = useCallback(
    async (body: Record<string, unknown>) => {
      const r = await fetch(`/api/admin/project-candidate/${encodeURIComponent(pcId)}/stage`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j?.ok === false) {
        throw new Error(j?.message || j?.error || `操作失败 (HTTP ${r.status})`);
      }
      return j;
    },
    [pcId],
  );

  const handleRecommend = useCallback(async () => {
    closeMenu();
    setError(null);
    try {
      setSubmitting(true);
      await patchStage({ stage: "recommended", note: "推荐给客户" });
      await done();
    } catch (e: any) {
      setError(e?.message || "推荐失败");
    } finally {
      setSubmitting(false);
    }
  }, [closeMenu, patchStage, done]);

  const handleUndo = useCallback(async () => {
    closeMenu();
    if (!window.confirm(`确定把「${candidateName}」回退到上一阶段吗？`)) return;
    setError(null);
    try {
      setSubmitting(true);
      const r = await fetch(`/api/admin/project-candidate/${encodeURIComponent(pcId)}/stage-undo`, {
        method: "POST",
        credentials: "same-origin",
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j?.ok === false) {
        throw new Error(j?.message || j?.error || `回退失败 (HTTP ${r.status})`);
      }
      await done();
    } catch (e: any) {
      setError(e?.message || "回退失败");
    } finally {
      setSubmitting(false);
    }
  }, [closeMenu, candidateName, pcId, done]);

  const handleRemove = useCallback(async () => {
    closeMenu();
    if (!window.confirm(`确定把「${candidateName}」从项目中移除吗？移除后该候选人的阶段记录会一并删除。`)) return;
    setError(null);
    try {
      setSubmitting(true);
      const r = await fetch(`/api/admin/candidates/${encodeURIComponent(candidateId)}/projects`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j?.ok === false) {
        throw new Error(j?.message || j?.error || `移除失败 (HTTP ${r.status})`);
      }
      await done();
    } catch (e: any) {
      setError(e?.message || "移除失败");
    } finally {
      setSubmitting(false);
    }
  }, [closeMenu, candidateName, candidateId, projectId, done]);

  const openNote = useCallback(() => {
    closeMenu();
    setNoteContent("");
    setNoteType("call");
    setError(null);
    setModal("note");
  }, [closeMenu]);

  const openReject = useCallback(() => {
    closeMenu();
    setOutcome("");
    setOutcomeReason("");
    setError(null);
    setModal("reject");
  }, [closeMenu]);

  const openOffer = useCallback(() => {
    closeMenu();
    setOfferPosition(projectTitle || "");
    setOfferSalaryWan("");
    setOfferStartDate("");
    setError(null);
    setModal("offer");
  }, [closeMenu, projectTitle]);

  const submitNote = useCallback(async () => {
    if (submitting) return;
    if (!noteContent.trim()) {
      setError("备注内容不能为空");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/candidates/${encodeURIComponent(candidateId)}/communications`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: noteContent.trim(),
          type: noteType,
          projectId,
          stage: normalizePipelineStage(stage),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j?.ok === false) {
        throw new Error(j?.message || j?.error || `保存失败 (HTTP ${r.status})`);
      }
      await done();
    } catch (e: any) {
      setError(e?.message || "保存失败");
    } finally {
      setSubmitting(false);
    }
  }, [submitting, noteContent, noteType, candidateId, projectId, stage, done]);

  const rejectFormError = (() => {
    if (!outcome) return "设为「已淘汰」时必须选择结局";
    if (!outcomeReason.trim()) return "设为「已淘汰」时必须填写结局原因";
    return null;
  })();

  const submitReject = useCallback(async () => {
    if (submitting) return;
    const err = !outcome
      ? "设为「已淘汰」时必须选择结局"
      : !outcomeReason.trim()
        ? "设为「已淘汰」时必须填写结局原因"
        : null;
    if (err) {
      setError(err);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await patchStage({
        stage: "rejected",
        outcome,
        outcomeReason: outcomeReason.trim(),
        note: `淘汰: ${OUTCOME_LABELS[outcome] || outcome}`,
      });
      await done();
    } catch (e: any) {
      setError(e?.message || "淘汰失败");
    } finally {
      setSubmitting(false);
    }
  }, [submitting, outcome, outcomeReason, patchStage, done]);

  const submitOffer = useCallback(async () => {
    if (submitting) return;
    const pos = offerPosition.trim();
    const wan = Number(offerSalaryWan);
    if (!pos) {
      setError("请填写职位名称");
      return;
    }
    if (!offerSalaryWan.trim() || !Number.isFinite(wan) || wan <= 0) {
      setError("年薪必须为大于 0 的数字（单位：万）");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const r = await fetch("/api/advisor/offers", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId,
          projectId,
          position: pos,
          salary: Math.round(wan * 10000),
          ...(offerStartDate ? { startDate: offerStartDate } : {}),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j?.ok === false) {
        throw new Error(j?.message || j?.error || `创建 Offer 失败 (HTTP ${r.status})`);
      }
      await done();
    } catch (e: any) {
      setError(e?.message || "创建 Offer 失败");
    } finally {
      setSubmitting(false);
    }
  }, [submitting, offerPosition, offerSalaryWan, offerStartDate, candidateId, projectId, done]);

  const st = normalizePipelineStage(stage);
  const earlyStages = ["sourced", "recommended", "screened", "interview", "negotiating", "offered"];
  const canRecommend = st === "sourced";
  const canInterview = earlyStages.includes(st);
  const canOffer = earlyStages.includes(st);
  const canReject = earlyStages.includes(st);
  const interviewHref = `/interview/new?candidateId=${encodeURIComponent(candidateId)}&projectId=${encodeURIComponent(projectId)}&round=${nextRound && nextRound > 0 ? nextRound : 1}`;

  return (
    <>
      <details className="pm-menu" ref={menuRef}>
        <summary className="pm-menu__trigger" aria-label={`${candidateName} 的操作`}>
          {label}
        </summary>
        <div className="pm-menu__list" role="menu">
          <button type="button" className="pm-menu__item" role="menuitem" onClick={openNote}>
            流程备注
          </button>
          {canRecommend && (
            <button type="button" className="pm-menu__item" role="menuitem" onClick={handleRecommend} disabled={submitting}>
              推荐给客户
            </button>
          )}
          {canInterview && (
            <Link className="pm-menu__item" role="menuitem" href={interviewHref} onClick={closeMenu}>
              安排客户面试
            </Link>
          )}
          {canOffer && (
            <button type="button" className="pm-menu__item" role="menuitem" onClick={openOffer}>
              签订 Offer
            </button>
          )}
          {canReject && (
            <button type="button" className="pm-menu__item" role="menuitem" onClick={openReject}>
              淘汰
            </button>
          )}
          <button type="button" className="pm-menu__item" role="menuitem" onClick={handleUndo} disabled={submitting}>
            回退上一步
          </button>
          <button type="button" className="pm-menu__item pm-menu__item--danger" role="menuitem" onClick={handleRemove} disabled={submitting}>
            从项目中移除
          </button>
        </div>
      </details>

      {error && !modal && <div className="pm-menu__error">{error}</div>}

      {modal === "note" && mounted && createPortal(
        <div className="pg-modal" onClick={closeModal}>
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">流程备注 · {candidateName}</h3>
              <Button variant="ghost" size="sm" onClick={closeModal} disabled={submitting}>关闭</Button>
            </div>
            <div className="pg-modal__bd">
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pm-note-type">方式</label>
                <select
                  id="pm-note-type"
                  className="ds-field__control"
                  value={noteType}
                  onChange={(e) => setNoteType(e.target.value)}
                  disabled={submitting}
                >
                  {COMM_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pm-note-content">备注内容</label>
                <textarea
                  id="pm-note-content"
                  className="ds-field__control"
                  rows={4}
                  maxLength={2000}
                  placeholder="例: 已电话沟通，候选人考虑中"
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  disabled={submitting}
                />
              </div>
              {error && (
                <div className="pg-notice pg-notice--danger">
                  <span>{error}</span>
                </div>
              )}
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={closeModal} disabled={submitting}>取消</Button>
              <Button variant="primary" onClick={submitNote} disabled={submitting} loading={submitting}>保存备注</Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {modal === "reject" && mounted && createPortal(
        <div className="pg-modal" onClick={closeModal}>
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">淘汰 · {candidateName}</h3>
              <Button variant="ghost" size="sm" onClick={closeModal} disabled={submitting}>关闭</Button>
            </div>
            <div className="pg-modal__bd">
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pm-reject-outcome">结局</label>
                <select
                  id="pm-reject-outcome"
                  className="ds-field__control"
                  value={outcome}
                  onChange={(e) => setOutcome(e.target.value)}
                  disabled={submitting}
                >
                  <option value="">请选择结局</option>
                  {OUTCOME_KEYS.map((k) => (
                    <option key={k} value={k}>{OUTCOME_LABELS[k]}</option>
                  ))}
                </select>
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pm-reject-reason">结局原因 (必填)</label>
                <input
                  id="pm-reject-reason"
                  className="ds-field__control"
                  maxLength={500}
                  placeholder="例: 客户觉得经验不匹配"
                  value={outcomeReason}
                  onChange={(e) => setOutcomeReason(e.target.value)}
                  disabled={submitting}
                />
              </div>
              {(error || rejectFormError) && (
                <div className="pg-notice pg-notice--danger">
                  <span>{error || rejectFormError}</span>
                </div>
              )}
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={closeModal} disabled={submitting}>取消</Button>
              <Button variant="danger" onClick={submitReject} disabled={submitting || !!rejectFormError || !outcome} loading={submitting}>
                确认淘汰
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {modal === "offer" && mounted && createPortal(
        <div className="pg-modal" onClick={closeModal}>
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">签订 Offer · {candidateName}</h3>
              <Button variant="ghost" size="sm" onClick={closeModal} disabled={submitting}>关闭</Button>
            </div>
            <div className="pg-modal__bd">
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pm-offer-position">职位名称</label>
                <input
                  id="pm-offer-position"
                  className="ds-field__control"
                  value={offerPosition}
                  onChange={(e) => setOfferPosition(e.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pm-offer-salary">年薪 (万)</label>
                <input
                  id="pm-offer-salary"
                  className="ds-field__control"
                  type="number"
                  min="0"
                  step="0.1"
                  placeholder="例: 50"
                  value={offerSalaryWan}
                  onChange={(e) => setOfferSalaryWan(e.target.value)}
                  disabled={submitting}
                />
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pm-offer-start">预计入职日期 (可选)</label>
                <input
                  id="pm-offer-start"
                  className="ds-field__control"
                  type="date"
                  value={offerStartDate}
                  onChange={(e) => setOfferStartDate(e.target.value)}
                  disabled={submitting}
                />
              </div>
              {error && (
                <div className="pg-notice pg-notice--danger">
                  <span>{error}</span>
                </div>
              )}
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={closeModal} disabled={submitting}>取消</Button>
              <Button variant="primary" onClick={submitOffer} disabled={submitting} loading={submitting}>创建 Offer</Button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
