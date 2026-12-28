// AI Hunter · 业绩分配发放登记 API (2026-12-22 品聘借鉴)
// PATCH /api/advisor/invoices/[id]/allocations/[aid]
//   body: { markPaid?: true, paidAt?: ISO日期 | null }
//   · markPaid=true → paidAt = 现在
//   · paidAt 传日期 → 写入; 传 null → 清空 (回到未发放)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, getSession, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOC_ROLES = new Set(["finance", "admin", "boss"]);

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string; aid: string }> }) {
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
    return NextResponse.json({ error: "forbidden", message: "仅财务/管理员/老板可登记发放" }, { status: 403 });
  }

  const { id, aid } = await props.params;
  const alloc = await (prisma as any).invoiceAllocation.findUnique({ where: { id: aid } });
  if (!alloc || alloc.invoiceId !== id) {
    return NextResponse.json({ error: "not_found", message: "分配记录不存在" }, { status: 404 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  let data: Record<string, any> | null = null;
  if (body?.markPaid === true) {
    data = { paidAt: new Date() };
  } else if (body?.paidAt !== undefined) {
    if (body.paidAt === null || body.paidAt === "") data = { paidAt: null };
    else {
      const d = new Date(body.paidAt);
      if (Number.isNaN(d.getTime())) {
        return NextResponse.json({ error: "invalid_date", message: "发放日期格式不正确" }, { status: 400 });
      }
      data = { paidAt: d };
    }
  }
  if (!data) {
    return NextResponse.json({ error: "no_fields", message: "需要 markPaid 或 paidAt" }, { status: 400 });
  }

  const allocation = await (prisma as any).invoiceAllocation.update({ where: { id: aid }, data });
  return NextResponse.json({ ok: true, allocation });
}
