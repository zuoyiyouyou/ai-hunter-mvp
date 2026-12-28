// AI Hunter · 发票流转 API (2026-12-22 品聘借鉴)
// PATCH /api/advisor/invoices/[id]
//   body: { action: "approve" | "issue" | "mark-paid" | "cancel" | "refund", invoiceNumber?, paidAt?, paidAmount?, note?, refundAmount? }
//   流转: requested -approve-> (财务审批) -issue-> issued -mark-paid-> paid
//   权限: 审批/开票 仅 finance/admin; 收款/退款 finance/admin/boss; 取消 finance/admin 或申请人本人
//   2026-12-27 品聘借鉴: 保证期未通过 → paid 发票可登记退款 (refundAmount/refundedAt/refundNote)
//
// 参考品聘发票流程「申请 → 审批 → 开票（发票号/日期）→ 收款（到账日期/金额）」

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, getSession, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FINANCE_ROLES = new Set(["finance", "admin"]);
const COLLECT_ROLES = new Set(["finance", "admin", "boss"]);

function parseDateValue(v: unknown): { ok: true; date: Date | null } | { ok: false } {
  if (v === undefined || v === null || v === "") return { ok: true, date: null };
  const d = new Date(v as any);
  if (Number.isNaN(d.getTime())) return { ok: false };
  return { ok: true, date: d };
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const action = String(body?.action || "").trim();
  const inv = await (prisma as any).invoice.findUnique({ where: { id: props.params ? (await props.params).id : "" } });
  if (!inv) return NextResponse.json({ error: "not_found", message: "发票不存在" }, { status: 404 });

  // 2026-12-22: 接口权限按动作区分 (不沿用 requireBusinessUser, 因为 admin/finance 要被排除)
  if (action === "approve") {
    if (!FINANCE_ROLES.has(me.role)) {
      return NextResponse.json({ error: "forbidden", message: "仅财务/管理员可审批发票" }, { status: 403 });
    }
    if (inv.status !== "requested") {
      return NextResponse.json({ error: "invalid_state", message: `当前状态 ${inv.status} 不能审批` }, { status: 409 });
    }
    const updated = await (prisma as any).invoice.update({
      where: { id: inv.id },
      data: { financeApprovedById: me.id, financeApprovedAt: new Date() },
    });
    return NextResponse.json({ ok: true, invoice: updated });
  }

  if (action === "issue") {
    if (!FINANCE_ROLES.has(me.role)) {
      return NextResponse.json({ error: "forbidden", message: "仅财务/管理员可开票" }, { status: 403 });
    }
    if (inv.status !== "requested") {
      return NextResponse.json({ error: "invalid_state", message: `当前状态 ${inv.status} 不能开票` }, { status: 409 });
    }
    if (!inv.financeApprovedAt) {
      return NextResponse.json({ error: "not_approved", message: "发票尚未审批通过，不能开票" }, { status: 409 });
    }
    const data: Record<string, any> = { status: "issued", issuedAt: new Date() };
    const invoiceNumber = typeof body?.invoiceNumber === "string" ? body.invoiceNumber.trim().slice(0, 60) : "";
    if (invoiceNumber) data.invoiceNumber = invoiceNumber;
    if (typeof body?.note === "string" && body.note.trim()) data.note = body.note.trim().slice(0, 500);
    const updated = await (prisma as any).invoice.update({ where: { id: inv.id }, data });
    return NextResponse.json({ ok: true, invoice: updated });
  }

  if (action === "mark-paid") {
    if (!COLLECT_ROLES.has(me.role)) {
      return NextResponse.json({ error: "forbidden", message: "仅财务/管理员/老板可登记收款" }, { status: 403 });
    }
    if (inv.status !== "issued") {
      return NextResponse.json({ error: "invalid_state", message: `当前状态 ${inv.status} 不能登记收款` }, { status: 409 });
    }
    const paidAtParsed = parseDateValue(body?.paidAt);
    if (!paidAtParsed.ok) {
      return NextResponse.json({ error: "invalid_date", message: "收款日期格式不正确" }, { status: 400 });
    }
    let paidAmount = Number(inv.amount) || 0;
    if (body?.paidAmount !== undefined && body?.paidAmount !== null && body?.paidAmount !== "") {
      const n = Number(body.paidAmount);
      if (!Number.isFinite(n) || n < 0) {
        return NextResponse.json({ error: "invalid_amount", message: "收款金额必须是不小于 0 的数字" }, { status: 400 });
      }
      paidAmount = n;
    }
    // 收款金额 >= 发票金额 → 结清 (paid); 否则保持 issued (部分收款)
    const fullyPaid = paidAmount >= (Number(inv.amount) || 0) - 0.01;
    const updated = await (prisma as any).invoice.update({
      where: { id: inv.id },
      data: {
        paidAmount,
        paidAt: paidAtParsed.date || new Date(),
        status: fullyPaid ? "paid" : "issued",
      },
    });
    return NextResponse.json({ ok: true, invoice: updated });
  }

  if (action === "refund") {
    // 2026-12-27 品聘借鉴: 保证期未通过退款/红冲 (仅已收款发票可登记, 与收款同等权限)
    if (!COLLECT_ROLES.has(me.role)) {
      return NextResponse.json({ error: "forbidden", message: "仅财务/管理员/老板可登记退款" }, { status: 403 });
    }
    if (inv.status !== "paid") {
      return NextResponse.json({ error: "invalid_state", message: `当前状态 ${inv.status} 不能登记退款 (仅已收款发票可退款)` }, { status: 400 });
    }
    const invoiceAmount = Number(inv.amount) || 0;
    let refundAmount = invoiceAmount;
    if (body?.refundAmount !== undefined && body?.refundAmount !== null && body?.refundAmount !== "") {
      const n = Number(body.refundAmount);
      if (!Number.isFinite(n) || n <= 0 || n > invoiceAmount) {
        return NextResponse.json({ error: "invalid_refund_amount", message: `退款金额必须大于 0 且不超过发票金额 ¥${invoiceAmount}` }, { status: 400 });
      }
      refundAmount = n;
    } else if (!(invoiceAmount > 0)) {
      return NextResponse.json({ error: "invalid_refund_amount", message: "发票金额异常，无法登记退款" }, { status: 400 });
    }
    const refundNote = typeof body?.note === "string" && body.note.trim() ? body.note.trim().slice(0, 500) : null;
    const updated = await (prisma as any).invoice.update({
      where: { id: inv.id },
      data: { refundAmount, refundedAt: new Date(), refundNote },
    });
    return NextResponse.json({ ok: true, invoice: updated });
  }

  if (action === "cancel") {
    const canCancel = FINANCE_ROLES.has(me.role) || inv.requestedById === me.id;
    if (!canCancel) {
      return NextResponse.json({ error: "forbidden", message: "仅申请人本人或财务/管理员可取消" }, { status: 403 });
    }
    if (!["requested", "issued"].includes(inv.status)) {
      return NextResponse.json({ error: "invalid_state", message: `当前状态 ${inv.status} 不能取消` }, { status: 409 });
    }
    const updated = await (prisma as any).invoice.update({
      where: { id: inv.id },
      data: { status: "cancelled" },
    });
    return NextResponse.json({ ok: true, invoice: updated });
  }

  return NextResponse.json({ error: "invalid_action", message: "action 必须是 approve/issue/mark-paid/cancel/refund 之一" }, { status: 400 });
}
