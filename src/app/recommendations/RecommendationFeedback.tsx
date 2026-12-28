// AI Hunter · 推荐页「录入客户反馈」客户端组件 (2026-12-14)
//
// 起因: /recommendations 是纯 server component, 只能看不能录 ——
// 所有推荐永远停在 status="sent", 反馈闭环断在这里。
//
// 端点: POST /api/recommendations/[id]/feedback
//   Body { result, rejectReason?, rejectNote? }
//   行为: 写 RecommendationFeedback + 同步 Recommendation.status
//
// ⚠️ 终态守门 (UI 侧必须自己守):
//   interview / rejected 是终态 (见 api/recommendations/[id]/route.ts),
//   但 feedback 端点**不做状态机校验** —— 终态行再提交会把状态改回去。
//   所以 status 为终态时本组件不渲染按钮, 只显示「流程已结束」。
//
// 弹窗沿用 AddToProjectButton 的写法: createPortal 挂 document.body +
// adv-modal* 既有 class, 不引入新的 CSS 文件或弹窗库。

"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

type FeedbackResult = "read" | "interview" | "rejected";

const RESULT_OPTIONS: { value: FeedbackResult; label: string }[] = [
  { value: "read", label: "已读" },
  { value: "interview", label: "约面" },
  { value: "rejected", label: "已拒绝" },
];

const REJECT_REASON_OPTIONS: { value: string; label: string }[] = [
  { value: "salary", label: "薪资不符" },
  { value: "experience", label: "经验不足" },
  { value: "stability", label: "稳定性差" },
  { value: "culture", label: "文化匹配" },
  { value: "other", label: "其他" },
];

export function RecommendationFeedback({
  recommendationId,
  candidateName,
  projectTitle,
  status,
}: {
  recommendationId: string;
  candidateName: string;
  projectTitle: string;
  status: string;
}) {
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<FeedbackResult | "">("");
  const [rejectReason, setRejectReason] = useState("");
  const [rejectNote, setRejectNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setMounted(true), []);

  // 终态: 再提交会破坏状态机, 不提供入口
  const isTerminal = status === "interview" || status === "rejected";

  const openModal = useCallback(() => {
    setOpen(true);
    setError(null);
    setResult("");
    setRejectReason("");
    setRejectNote("");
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

  // 保存成功后按钮短暂显示「已记录」, 随后恢复可录入。
  // 原因: 「已读」不是终态 —— 同一行后面还要补录「约面」或「已拒绝」。
  // 若把按钮永久 disable, 顾问在同一页面里就录不了第二次, 只能刷新整页。
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 2500);
    return () => clearTimeout(t);
  }, [saved]);

  const submit = useCallback(async () => {
    if (!result || submitting) return;
    if (result === "rejected" && !rejectReason) return;

    setSubmitting(true);
    setError(null);
    try {
      const payload: { result: FeedbackResult; rejectReason?: string; rejectNote?: string } = {
        result,
      };
      if (result === "rejected") payload.rejectReason = rejectReason;
      const note = rejectNote.trim();
      if (note) payload.rejectNote = note;

      const r = await fetch(`/api/recommendations/${encodeURIComponent(recommendationId)}/feedback`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j: any = await r.json().catch(() => null);

      if (!r.ok || j?.ok !== true) {
        // 后端 400/500 都带中文 message, 原样展示; 只有拿不到 message 时才退到带解释的兜底
        setError(
          j?.message ||
            (j?.error ? `保存失败: ${j.error}` : `保存失败 (HTTP ${r.status}), 请稍后重试`),
        );
        return;
      }

      setOpen(false);
      setSaved(true);
      // 本页是 server component: refresh 才会把新状态/漏斗数字拉回来
      router.refresh();
    } catch (e: any) {
      setError(e?.message || "保存失败, 请检查网络后重试");
    } finally {
      setSubmitting(false);
    }
  }, [recommendationId, rejectNote, rejectReason, result, router, submitting]);

  if (isTerminal) {
    return <span className="recfb-ended">流程已结束</span>;
  }

  const submitDisabled = !result || submitting || (result === "rejected" && !rejectReason);

  return (
    <>
      <Button
        size="sm"
        variant={saved ? "default" : "primary"}
        onClick={openModal}
        disabled={saved || submitting}
        title={`录入「${candidateName}」的客户反馈`}
        aria-label={`录入「${candidateName}」的客户反馈`}
      >
        {saved ? "已记录" : "录反馈"}
      </Button>

      {open && mounted && createPortal(
        <div className="adv-modal-mask" role="presentation" onClick={close}>
          <div
            className="adv-modal"
            role="dialog"
            aria-modal="true"
            aria-label="录入客户反馈"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="adv-modal__hd">
              <span className="adv-modal__title">录入客户反馈</span>
              <Button
                variant="ghost"
                size="sm"
                onClick={close}
                disabled={submitting}
                aria-label="关闭录入客户反馈弹窗"
              >
                取消
              </Button>
            </div>

            <div className="adv-modal__bd">
              <div className="adv-note">
                {candidateName} · {projectTitle}
              </div>

              <div className="adv-field">
                <span className="adv-field__label" id="rec-fb-result-label">
                  反馈结果<span className="adv-required">*</span>
                </span>
                <div
                  role="radiogroup"
                  aria-labelledby="rec-fb-result-label" className="recfb-result-row"
                >
                  {RESULT_OPTIONS.map((opt) => (
                    <Button
                      key={opt.value}
                      size="sm"
                      role="radio"
                      aria-checked={result === opt.value}
                      variant={result === opt.value ? "primary" : "default"}
                      onClick={() => {
                        setResult(opt.value);
                        if (opt.value !== "rejected") setRejectReason("");
                      }}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </div>
              </div>

              {result === "rejected" && (
                <div className="adv-field">
                  <span className="adv-field__label" id="rec-fb-reason-label">
                    拒绝原因<span className="adv-required">*</span>
                  </span>
                  <select
                    className="ds-field__control"
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    aria-labelledby="rec-fb-reason-label"
                    aria-required="true"
                  >
                    <option value="">-- 请选择拒绝原因 --</option>
                    {REJECT_REASON_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  {!rejectReason && (
                    <span className="recfb-hint">
                      选择「已拒绝」时必须填写拒绝原因, 否则无法保存。
                    </span>
                  )}
                </div>
              )}

              <div className="adv-field">
                <span className="adv-field__label" id="rec-fb-note-label">
                  备注
                </span>
                <textarea
                  className="ds-field__control rec-notes-textarea"
                  value={rejectNote}
                  onChange={(e) => setRejectNote(e.target.value)}
                  maxLength={500}
                  rows={3}
                  placeholder="客户原话或补充说明（可选）"
                  aria-labelledby="rec-fb-note-label"
                  
                />
              </div>

              {error && (
                <div role="alert" className="recfb-error">
                  {error}
                </div>
              )}

              <div className="adv-row adv-row--end">
                <Button variant="primary" size="sm" onClick={submit} disabled={submitDisabled}>
                  {submitting ? "保存中..." : "保存反馈"}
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
