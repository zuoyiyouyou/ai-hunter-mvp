"use client";

// AI Hunter · 发票流转/业绩分配 客户端操作 (2026-12-22 品聘借鉴)
//   · 审批 / 开票 (录发票号) / 登记收款 (金额+日期) / 取消 / 登记退款 (2026-12-27 保证期未通过)
//   · 业绩分步发放: 新增分配 (姓名/比例/第几期) + 标记已发
// 文案与样式沿用设计系统; 成功/失败都刷新服务端数据.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

const FINANCE_ROLES = ["finance", "admin"];
const COLLECT_ROLES = ["finance", "admin", "boss"];

export type InvoiceActionAlloc = {
  id: string;
  userName?: string | null;
  percent?: number | null;
  amount?: number | null;
  payStep?: number | null;
  paidAt?: string | null;
};

export type InvoiceActionItem = {
  id: string;
  status: string;
  amount: number;
  invoiceNumber?: string | null;
  requestedById: string;
  financeApprovedAt?: string | null;
  paidAt?: string | null;
  paidAmount?: number | null;
  // 2026-12-27 保证期未通过退款/红冲
  refundAmount?: number | null;
  refundedAt?: string | null;
  refundNote?: string | null;
};

type Panel = null | "issue" | "collect" | "alloc" | "refund";

export function InvoiceActions({
  invoice,
  allocations,
  role,
  userId,
}: {
  invoice: InvoiceActionItem;
  allocations: InvoiceActionAlloc[];
  role: string;
  userId: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [paidAmount, setPaidAmount] = useState(String(invoice.amount ?? ""));
  const [paidAt, setPaidAt] = useState("");
  const [allocName, setAllocName] = useState("");
  const [allocPercent, setAllocPercent] = useState("");
  const [allocStep, setAllocStep] = useState("1");
  // 2026-12-27 退款: 默认填全额
  const [refundAmount, setRefundAmount] = useState(String(invoice.amount ?? ""));
  const [refundNote, setRefundNote] = useState("");

  const isFinance = FINANCE_ROLES.includes(role);
  const isCollect = COLLECT_ROLES.includes(role);
  const canCancel = (invoice.status === "requested" || invoice.status === "issued") && (isFinance || invoice.requestedById === userId);
  const hasRefund = Number(invoice.refundAmount || 0) > 0;
  const canRefund = invoice.status === "paid" && isCollect && !hasRefund;

  async function call(url: string, method: string, body: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.ok === false) throw new Error(j.message || `操作失败 (HTTP ${r.status})`);
      setPanel(null);
      router.refresh();
    } catch (e: any) {
      setError(e?.message || "操作失败");
    } finally {
      setBusy(false);
    }
  }

  async function markAllocPaid(aid: string) {
    await call(`/api/advisor/invoices/${encodeURIComponent(invoice.id)}/allocations/${encodeURIComponent(aid)}`, "PATCH", { markPaid: true });
  }

  return (
    <div className="adv-stack adv-stack--tight">
      <div className="adv-row adv-row--wrap">
        {invoice.status === "requested" && isFinance && !invoice.financeApprovedAt ? (
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() => call(`/api/advisor/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", { action: "approve" })}
          >
            审批
          </Button>
        ) : null}
        {invoice.status === "requested" && isFinance && invoice.financeApprovedAt ? (
          <Button variant="primary" size="sm" disabled={busy} onClick={() => setPanel(panel === "issue" ? null : "issue")}>
            开票
          </Button>
        ) : null}
        {invoice.status === "issued" && isCollect ? (
          <Button variant="default" size="sm" disabled={busy} onClick={() => setPanel(panel === "collect" ? null : "collect")}>
            登记收款
          </Button>
        ) : null}
        {canRefund ? (
          <Button variant="default" size="sm" disabled={busy} onClick={() => setPanel(panel === "refund" ? null : "refund")}>
            登记退款
          </Button>
        ) : null}
        {isCollect ? (
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPanel(panel === "alloc" ? null : "alloc")}>
            分配业绩
          </Button>
        ) : null}
        {canCancel ? (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => call(`/api/advisor/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", { action: "cancel" })}
          >
            取消
          </Button>
        ) : null}
      </div>

      {panel === "issue" ? (
        <div className="adv-row adv-row--wrap">
          <input
            className="ds-field__control"
            value={invoiceNumber}
            onChange={(e) => setInvoiceNumber(e.target.value)}
            placeholder="发票号（选填）"
            aria-label="发票号"
            maxLength={60}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() =>
              call(`/api/advisor/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", { action: "issue", invoiceNumber })
            }
          >
            确认开票
          </Button>
        </div>
      ) : null}

      {panel === "collect" ? (
        <div className="adv-row adv-row--wrap">
          <input
            className="ds-field__control"
            type="number"
            min="0"
            step="0.01"
            value={paidAmount}
            onChange={(e) => setPaidAmount(e.target.value)}
            placeholder="实收金额"
            aria-label="实收金额"
          />
          <input
            className="ds-field__control"
            type="date"
            value={paidAt}
            onChange={(e) => setPaidAt(e.target.value)}
            aria-label="收款日期"
          />
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() =>
              call(`/api/advisor/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", {
                action: "mark-paid",
                paidAmount,
                ...(paidAt ? { paidAt } : {}),
              })
            }
          >
            确认收款
          </Button>
        </div>
      ) : null}

      {panel === "refund" ? (
        <div className="adv-row adv-row--wrap">
          <input
            className="ds-field__control"
            type="number"
            min="0"
            step="0.01"
            max={String(invoice.amount ?? "")}
            value={refundAmount}
            onChange={(e) => setRefundAmount(e.target.value)}
            placeholder={`退款金额（默认全额 ¥${Number(invoice.amount || 0).toLocaleString()}）`}
            aria-label="退款金额"
          />
          <input
            className="ds-field__control"
            value={refundNote}
            onChange={(e) => setRefundNote(e.target.value)}
            placeholder="备注（如：保证期未通过退款）"
            aria-label="退款备注"
            maxLength={200}
          />
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() =>
              call(`/api/advisor/invoices/${encodeURIComponent(invoice.id)}`, "PATCH", {
                action: "refund",
                refundAmount,
                note: refundNote,
              })
            }
          >
            确认退款
          </Button>
        </div>
      ) : null}

      {panel === "alloc" ? (
        <div className="adv-row adv-row--wrap">
          <input
            className="ds-field__control"
            value={allocName}
            onChange={(e) => setAllocName(e.target.value)}
            placeholder="分配人姓名"
            aria-label="分配人姓名"
            maxLength={60}
          />
          <input
            className="ds-field__control"
            type="number"
            min="0"
            max="100"
            step="0.1"
            value={allocPercent}
            onChange={(e) => setAllocPercent(e.target.value)}
            placeholder="比例 %"
            aria-label="分配比例"
          />
          <select
            className="ds-field__control"
            value={allocStep}
            onChange={(e) => setAllocStep(e.target.value)}
            aria-label="分期"
          >
            <option value="1">第 1 期</option>
            <option value="2">第 2 期</option>
            <option value="3">第 3 期</option>
          </select>
          <Button
            variant="primary"
            size="sm"
            disabled={busy}
            onClick={() =>
              call(`/api/advisor/invoices/${encodeURIComponent(invoice.id)}/allocations`, "POST", {
                userName: allocName,
                percent: allocPercent,
                payStep: Number(allocStep),
              })
            }
          >
            保存分配
          </Button>
        </div>
      ) : null}

      {hasRefund ? (
        <div className="adv-sub">
          {`已退款 ¥${Number(invoice.refundAmount).toLocaleString()}`}
          {invoice.refundedAt ? `（${new Date(invoice.refundedAt).toLocaleDateString("zh-CN")}）` : ""}
          {invoice.refundNote ? ` · ${invoice.refundNote}` : ""}
        </div>
      ) : null}

      {allocations.length > 0 ? (
        <div className="adv-row adv-row--wrap">
          {allocations.map((a) => (
            <span key={a.id} className="adv-sub">
              {(a.userName || "未指派") + (a.percent != null ? ` ${a.percent}%` : "") + ` · 第${a.payStep ?? 1}期`}
              {a.paidAt ? " · 已发" : " · 未发"}
              {!a.paidAt && isCollect ? (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => markAllocPaid(a.id)}>
                  标记已发
                </Button>
              ) : null}
            </span>
          ))}
        </div>
      ) : null}

      {error ? (
        <div role="alert" className="ds-field__error">
          {error}
        </div>
      ) : null}
    </div>
  );
}
