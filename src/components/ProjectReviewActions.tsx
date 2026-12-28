// AI Hunter · 项目职位审核客户端组件 (2026-12-15)
//
// 端点:
//   - 通过/驳回: POST /api/advisor/projects/[id]/review
//       Body { action: "approve" | "reject", note?: string }
//   - 驳回后重新提交: PATCH /api/advisor/projects/[id]
//       Body { resubmit: true }
//
// 显示规则:
//   - pending 且当前用户可审 (canReview): 通过 / 驳回
//   - rejected 且当前用户可重新提交 (canResubmit): 重新提交审核
//   - 其他情况不渲染
//
// 弹窗沿用 RecommendationFeedback 的写法: createPortal 挂 document.body +
// adv-modal* 既有 class, 不引入新的 CSS 文件或弹窗库。

"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

export interface ProjectReviewActionsProps {
  projectId: string;
  projectTitle?: string;
  reviewStatus: "pending" | "approved" | "rejected";
  canReview: boolean;
  canResubmit?: boolean;
  reviewNote?: string | null;
}

type ProjectReviewAction = "approve" | "reject" | "resubmit";

export function ProjectReviewActions({
  projectId,
  projectTitle,
  reviewStatus,
  canReview,
  canResubmit,
}: ProjectReviewActionsProps) {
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
    async (action: ProjectReviewAction, rawNote?: string) => {
      if (submitting) return;
      setSubmitting(true);
      setError(null);
      try {
        const isResubmit = action === "resubmit";
        const url = isResubmit
          ? `/api/advisor/projects/${encodeURIComponent(projectId)}`
          : `/api/advisor/projects/${encodeURIComponent(projectId)}/review`;

        const payload: { action?: "approve" | "reject"; note?: string; resubmit?: boolean } = {};
        if (isResubmit) {
          payload.resubmit = true;
        } else {
          payload.action = action === "approve" ? "approve" : "reject";
          const trimmed = (rawNote ?? "").trim();
          if (action === "reject" && trimmed) payload.note = trimmed;
        }

        const r = await fetch(url, {
          method: isResubmit ? "PATCH" : "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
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
        router.refresh();
      } catch (e: any) {
        setError(e?.message || "提交失败, 请检查网络后重试");
      } finally {
        setSubmitting(false);
      }
    },
    [projectId, router, submitting],
  );

  const showReviewButtons = reviewStatus === "pending" && canReview;
  const showResubmit = reviewStatus === "rejected" && !!canResubmit;

  if (!showReviewButtons && !showResubmit) return null;

  const titleLabel = projectTitle?.trim() || "项目职位";

  return (
    <>
      <div className="uim-pra-row">
        {showReviewButtons && (
          <>
            <Button
              size="sm"
              variant="primary"
              onClick={() => submit("approve")}
              disabled={submitting}
              title={`通过「${titleLabel}」的审核`}
              aria-label={`通过「${titleLabel}」的审核`}
            >
              {submitting && !open ? "提交中..." : "通过"}
            </Button>
            <Button
              size="sm"
              variant="default"
              onClick={openRejectModal}
              disabled={submitting}
              title={`驳回「${titleLabel}」`}
              aria-label={`驳回「${titleLabel}」`}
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
            title={`重新提交「${titleLabel}」审核`}
            aria-label={`重新提交「${titleLabel}」审核`}
          >
            {submitting ? "提交中..." : "重新提交审核"}
          </Button>
        )}

        {error && !open && (
          <span role="alert" className="uim-pra-err">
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
            aria-label={`驳回「${titleLabel}」`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="adv-modal__hd">
              <span className="adv-modal__title">驳回项目职位</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={close}
                disabled={submitting}
                aria-label="关闭驳回项目职位弹窗"
              >
                取消
              </Button>
            </div>

            <div className="adv-modal__bd">
              {projectTitle?.trim() && (
                <div className="adv-note">{projectTitle}</div>
              )}

              <div className="adv-field">
                <span className="adv-field__label" id="prj-review-note-label">
                  驳回原因（选填）
                </span>
                <textarea
                  className="ds-field__control uim-pra-textarea"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={500}
                  rows={3}
                  placeholder="说明驳回原因，便于项目创建者修改后重新提交（可选）"
                  aria-labelledby="prj-review-note-label"
                />
              </div>

              {error && (
                <div role="alert" className="uim-pra-err">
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
