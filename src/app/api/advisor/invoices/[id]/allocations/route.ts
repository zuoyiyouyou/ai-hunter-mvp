// AI Hunter · 发票业绩分配 API (2026-12-22 品聘借鉴)
// POST /api/advisor/invoices/[id]/allocations
//   body: { userName, userId?, percent?, amount?, payStep?(1|2|3, 默认 1), paidAt? }
//   · userName 必填; percent(0-100)/amount(>=0) 至少传一个; amount 缺省按 percent 算
//   · payStep 对应品聘 PayStep 1/2/3 分步发放; paidAt 为空 = 未发放

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, getSession, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOC_ROLES = new Set(["finance", "admin", "boss"]);

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  if (!ALLOC_ROLES.has(me.role)) {
    return NextResponse.json({ error: "forbidden", message: "仅财务/管理员/老板可分配业绩" }, { status: 403 });
  }

  const { id } = await props.params;
  const inv = await (prisma as any).invoice.findUnique({ where: { id } });
  if (!inv) return NextResponse.json({ error: "not_found", message: "发票不存在" }, { status: 404 });

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const userName = typeof body?.userName === "string" ? body.userName.trim().slice(0, 60) : "";
  if (!userName) {
    return NextResponse.json({ error: "missing_user_name", message: "分配人不能为空" }, { status: 400 });
  }
  const userId = typeof body?.userId === "string" && body.userId.trim() ? body.userId.trim() : null;

  let percent: number | null = null;
  if (body?.percent !== undefined && body?.percent !== null && body?.percent !== "") {
    const p = Number(body.percent);
    if (!Number.isFinite(p) || p < 0 || p > 100) {
      return NextResponse.json({ error: "invalid_percent", message: "比例必须在 0-100 之间" }, { status: 400 });
    }
    percent = p;
  }
  let amount: number | null = null;
  if (body?.amount !== undefined && body?.amount !== null && body?.amount !== "") {
    const a = Number(body.amount);
    if (!Number.isFinite(a) || a < 0) {
      return NextResponse.json({ error: "invalid_amount", message: "分配金额必须不小于 0" }, { status: 400 });
    }
    amount = a;
  }
  if (percent == null && amount == null) {
    return NextResponse.json({ error: "missing_percent_or_amount", message: "比例或金额至少填一个" }, { status: 400 });
  }
  if (amount == null && percent != null) {
    amount = Math.round((Number(inv.amount) || 0) * percent) / 100;
  }

  let payStep = 1;
  if (body?.payStep !== undefined && body?.payStep !== null && body?.payStep !== "") {
    const s = Number(body.payStep);
    if (!Number.isInteger(s) || s < 1 || s > 3) {
      return NextResponse.json({ error: "invalid_pay_step", message: "分期只能是 1/2/3" }, { status: 400 });
    }
    payStep = s;
  }

  let paidAt: Date | null = null;
  if (body?.paidAt !== undefined && body?.paidAt !== null && body?.paidAt !== "") {
    const pd = new Date(body.paidAt);
    if (Number.isNaN(pd.getTime())) {
      return NextResponse.json({ error: "invalid_date", message: "发放日期格式不正确" }, { status: 400 });
    }
    paidAt = pd;
  }

  const note = typeof body?.note === "string" && body.note.trim() ? body.note.trim().slice(0, 200) : null;

  const allocation = await (prisma as any).invoiceAllocation.create({
    data: { invoiceId: id, userId, userName, percent, amount, payStep, paidAt, note },
  });
  return NextResponse.json({ ok: true, allocation }, { status: 201 });
}
