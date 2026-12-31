// AI Hunter · Offer 行内操作客户端组件
// 「改状态」: PATCH { status }; 「编辑」: PATCH { salary?, note? }
// 后端 403 (如已开票后非财务/admin 修改) 的 message 原样展示, 不吞成 HTTP 403。

"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

export interface OfferRow {
  id: string;
  status: string;
  salary: number;
  note: string | null;
  // 2026-12-27 优化项 3: accepted 后的离职办理子状态
  resignStatus?: string | null;
}

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "draft", label: "草稿" },
  { value: "issued", label: "已发出" },
  { value: "accepted", label: "已接受" },
  { value: "invoiced", label: "已开票" },
  { value: "closed", label: "已关闭" },
];

function salaryToWanInput(salary: number): string {
  if (!Number.isFinite(salary) || salary <= 0) return "";
  return (salary / 10000).toFixed(1).replace(/\.0$/, "");
}

export function OfferRowActions({ offer }: { offer: OfferRow }) {
  const router = useRouter();
  const [mounted, setMounted] = useState(false);
  const [modal, setModal] = useState<null | "status" | "edit">(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 2026-12-31: 关闭 Offer (后端 DELETE 实现的是软删 = status -> closed, 不物理删除)
  const [closing, setClosing] = useState(false);

  // 改状态表单
  const [nextStatus, setNextStatus] = useState(offer.status);
  // 编辑表单
  const [salaryWan, setSalaryWan] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => setMounted(true), []);

  const openStatus = useCallback(() => {
    setNextStatus(offer.status);
    setError(null);
    setModal("status");
  }, [offer.status]);

  const openEdit = useCallback(() => {
    setSalaryWan(salaryToWanInput(offer.salary));
    setNote(offer.note ?? "");
    setError(null);
    setModal("edit");
  }, [offer.salary, offer.note]);

  const close = useCallback(() => {
    if (submitting) return;
    setModal(null);
    setError(null);
  }, [submitting]);

  useEffect(() => {
    if (!modal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modal, submitting, close]);

  const submitStatus = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/offers/${encodeURIComponent(offer.id)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError(j?.message || `修改失败 (HTTP ${r.status})`);
        return;
      }
      setModal(null);
      setError(null);
      router.refresh();
    } catch {
      setError("网络异常, 请检查网络后重试");
    } finally {
      setSubmitting(false);
    }
  }, [submitting, offer.id, nextStatus, router]);

  // 2026-12-27 优化项 3: 标记离职办理中 / 已离职 (仅 accepted 的 Offer 展示入口)
  const submitResign = useCallback(async (nextResign: "resigning" | "done") => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/offers/${encodeURIComponent(offer.id)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resignStatus: nextResign }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError(j?.message || `修改失败 (HTTP ${r.status})`);
        return;
      }
      setError(null);
      router.refresh();
    } catch {
      setError("网络异常, 请检查网络后重试");
    } finally {
      setSubmitting(false);
    }
  }, [submitting, offer.id, router]);

  // 2026-12-31: 关闭 Offer — DELETE /api/advisor/offers/[id] 是软删 (status -> closed)
  //   已关联的发票 / 入职 / 业绩分配记录全部保留, 只是这条 Offer 不再参与进行中流程
  const submitClose = useCallback(async () => {
    if (submitting) return;
    if (
      typeof window !== "undefined" &&
      !window.confirm("确定关闭这条 Offer？状态会变为「已关闭」，关联的发票与业绩记录保留、不会删除。")
    ) {
      return;
    }
    setSubmitting(true);
    setClosing(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/offers/${encodeURIComponent(offer.id)}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError(j?.message || `关闭失败 (HTTP ${r.status})`);
        return;
      }
      router.refresh();
    } catch {
      setError("网络异常, 请检查网络后重试");
    } finally {
      setSubmitting(false);
      setClosing(false);
    }
  }, [submitting, offer.id, router]);

  const submitEdit = useCallback(async () => {
    if (submitting) return;
    const payload: Record<string, any> = {};

    const trimmedSalary = salaryWan.trim();
    if (trimmedSalary !== "") {
      const wan = Number(trimmedSalary);
      if (!Number.isFinite(wan) || wan <= 0) {
        setError("年薪必须为大于 0 的数字");
        return;
      }
      const yuan = Math.round(wan * 10000);
      if (yuan !== Math.round(offer.salary)) payload.salary = yuan;
    }

    const nextNote = note.trim();
    const prevNote = (offer.note ?? "").trim();
    if (nextNote !== prevNote) {
      payload.note = nextNote ? nextNote.slice(0, 500) : null;
    }

    if (Object.keys(payload).length === 0) {
      setError("请至少修改一个字段");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/offers/${encodeURIComponent(offer.id)}`, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError(j?.message || `修改失败 (HTTP ${r.status})`);
        return;
      }
      setModal(null);
      setError(null);
      router.refresh();
    } catch {
      setError("网络异常, 请检查网络后重试");
    } finally {
      setSubmitting(false);
    }
  }, [submitting, salaryWan, note, offer.salary, offer.note, offer.id, router]);

  return (
    <>
      <span className="adv-offer-row-actions">
        <Button variant="default" size="sm" onClick={openStatus}>
          改状态
        </Button>
        <Button variant="ghost" size="sm" onClick={openEdit}>
          编辑
        </Button>
        {offer.status !== "closed" && (
          <Button
            variant="ghost"
            size="sm"
            onClick={submitClose}
            disabled={submitting || closing}
            title="关闭后状态变为「已关闭」，发票与业绩记录保留"
          >
            {closing ? "关闭中..." : "关闭"}
          </Button>
        )}
        {offer.status === "accepted" && (
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => submitResign("resigning")}
              disabled={submitting || offer.resignStatus === "resigning"}
            >
              标记离职办理中
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => submitResign("done")}
              disabled={submitting || offer.resignStatus === "done"}
            >
              标记已离职
            </Button>
          </>
        )}
        {error && !modal && (
          <span role="alert" className="adv-offer-row-err">
            {error}
          </span>
        )}
      </span>

      {modal && mounted && createPortal(
        <div className="adv-modal-mask" onClick={close}>
          <div className="adv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="adv-modal__hd">
              <span className="adv-modal__title">
                {modal === "status" ? "修改 Offer 状态" : "编辑 Offer"}
              </span>
              <Button variant="ghost" size="sm" onClick={close} disabled={submitting}>
                取消
              </Button>
            </div>
            <div className="adv-modal__bd">
              {modal === "status" ? (
                <>
                  <div className="adv-note">
                    状态流转: 草稿 → 已发出 → 已接受 → 已开票 → 已关闭。
                  </div>
                  <div
                    role="radiogroup"
                    aria-label="Offer 状态"
                    className="adv-offer-status-options"
                  >
                    {STATUS_OPTIONS.map((opt) => (
                      <label
                        key={opt.value}
                        className="adv-offer-status-option"
                      >
                        <input
                          type="radio"
                          name={`offer-status-${offer.id}`}
                          value={opt.value}
                          checked={nextStatus === opt.value}
                          onChange={(e) => setNextStatus(e.target.value)}
                        />
                        {opt.label}
                      </label>
                    ))}
                  </div>
                  {error && (
                    <div role="alert" className="adv-offer-row-err">
                      {error}
                    </div>
                  )}
                  <div className="adv-row adv-row--end">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={submitStatus}
                      disabled={submitting || nextStatus === offer.status}
                      title={nextStatus === offer.status ? "当前状态未变化" : undefined}
                    >
                      {submitting ? "保存中..." : "保存状态"}
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <div className="adv-field">
                    <span className="adv-field__label">年薪（万元）</span>
                    <input
                      className="ds-field__control"
                      type="number"
                      min="0"
                      step="0.1"
                      value={salaryWan}
                      onChange={(e) => setSalaryWan(e.target.value)}
                    />
                  </div>
                  <div className="adv-field">
                    <span className="adv-field__label">备注</span>
                    <textarea
                      className="ds-field__control"
                      rows={3}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={500}
                      placeholder="可选, 最多 500 字"
                    />
                  </div>
                  {error && (
                    <div role="alert" className="adv-offer-row-err">
                      {error}
                    </div>
                  )}
                  <div className="adv-row adv-row--end">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={submitEdit}
                      disabled={submitting}
                    >
                      {submitting ? "保存中..." : "保存修改"}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
