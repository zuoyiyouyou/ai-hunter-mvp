// AI Hunter · 推荐报告审核客户端组件 (2026-12-15)
//
// 端点: POST /api/recommendations/[id]/review
//   Body { action: "approve" | "reject" | "resubmit", note?: string }
//   行为: pending → approved/rejected; rejected → pending (重新提交)
//
// 显示规则:
//   - pending 且当前用户可审 (canReview): 通过 / 驳回
//   - rejected 且当前用户是推荐人 (canResubmit): 重新提交审核
//   - 其他情况不渲染
//
// 弹窗沿用 RecommendationFeedback 的写法: createPortal 挂 document.body +
// adv-modal* 既有 class, 不引入新的 CSS 文件或弹窗库。

"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

export interface RecommendationReviewProps {
  recommendationId: string;
  candidateName: string;
  projectTitle: string;
  reviewStatus: "pending" | "approved" | "rejected";
  canReview: boolean;
  canResubmit?: boolean;
  reviewNote?: string | null;
}

type ReviewAction = "approve" | "reject" | "resubmit";

export function RecommendationReview({
  recommendationId,
  candidateName,
  projectTitle,
  reviewStatus,
  canReview,
  canResubmit,
}: RecommendationReviewProps) {
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setMounted(true), []);

  const openRejectModal = useCallback(() => {
    setOpen(true);
    setError(null);
    setNote("");
  }, []);

  const close = useCallback(() => {
    if (submitting) return;
    setOpen(false);
    setError(null);
  }, [submitting]);

  // Esc 关闭 (提交中不关)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (submitting) return;
      setOpen(false);
      setError(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting]);

  const submit = useCallback(
    async (action: ReviewAction, rawNote?: string) => {
      if (submitting) return;
      setSubmitting(true);
      setError(null);
      try {
        const payload: { action: ReviewAction; note?: string } = { action };
        const trimmed = (rawNote ?? "").trim();
        if (action === "reject" && trimmed) payload.note = trimmed;

        const r = await fetch(
          `/api/recommendations/${encodeURIComponent(recommendationId)}/review`,
          {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          },
        );
        const j: any = await r.json().catch(() => null);

        if (!r.ok || j?.ok !== true) {
          setError(
            j?.message ||
              (j?.error ? `提交失败: ${j.error}` : `提交失败 (HTTP ${r.status}), 请稍后重试`),
          );
          return;
        }

        setOpen(false);
        setNote("");
        // 本页是 server component: refresh 才会把新审核状态/指标拉回来
        router.refresh();
      } catch (e: any) {
        setError(e?.message || "提交失败, 请检查网络后重试");
      } finally {
        setSubmitting(false);
      }
    },
    [recommendationId, router, submitting],
  );

  const showReviewButtons = reviewStatus === "pending" && canReview;
  const showResubmit = reviewStatus === "rejected" && !!canResubmit;

  if (!showReviewButtons && !showResubmit) return null;

  return (
    <>
      <div className="recrv-row"
      >
        {showReviewButtons && (
          <>
            <Button
              size="sm"
              variant="primary"
              onClick={() => submit("approve")}
              disabled={submitting}
              title={`通过「${candidateName}」的推荐报告`}
              aria-label={`通过「${candidateName}」的推荐报告`}
            >
              {submitting && !open ? "提交中..." : "通过"}
            </Button>
            <Button
              size="sm"
              variant="default"
              onClick={openRejectModal}
              disabled={submitting}
              title={`驳回「${candidateName}」的推荐报告`}
              aria-label={`驳回「${candidateName}」的推荐报告`}
            >
              驳回
            </Button>
          </>
        )}

        {showResubmit && (
          <Button
            size="sm"
            variant="primary"
            onClick={() => submit("resubmit")}
            disabled={submitting}
            title={`重新提交「${candidateName}」的推荐报告审核`}
            aria-label={`重新提交「${candidateName}」的推荐报告审核`}
          >
            {submitting ? "提交中..." : "重新提交审核"}
          </Button>
        )}

        {error && !open && (
          <span role="alert" className="recrv-error">
            {error}
          </span>
        )}
      </div>

      {open && mounted && createPortal(
        <div className="adv-modal-mask" role="presentation" onClick={close}>
          <div
            className="adv-modal"
            role="dialog"
            aria-modal="true"
            aria-label="驳回推荐报告"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="adv-modal__hd">
              <span className="adv-modal__title">驳回推荐报告</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={close}
                disabled={submitting}
                aria-label="关闭驳回推荐报告弹窗"
              >
                取消
              </Button>
            </div>

            <div className="adv-modal__bd">
              <div className="adv-note">
                {candidateName} · {projectTitle}
              </div>

              <div className="adv-field">
                <span className="adv-field__label" id="rec-review-note-label">
                  驳回原因（选填）
                </span>
                <textarea
                  className="ds-field__control rec-notes-textarea"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                  rows={3}
                  placeholder="说明驳回原因，便于推荐人修改后重新提交（可选）"
                  aria-labelledby="rec-review-note-label"
                  
                />
              </div>

              {error && (
                <div role="alert" className="recrv-error">
                  {error}
                </div>
              )}

              <div className="adv-row adv-row--end">
                <Button variant="default" size="sm" onClick={close} disabled={submitting}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => submit("reject", note)}
                  disabled={submitting}
                >
                  {submitting ? "提交中..." : "确认驳回"}
                </Button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
