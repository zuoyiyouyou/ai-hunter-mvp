// AI Hunter · Invoice 发票 API (v0.7.9.3 新增)
// /api/advisor/invoices
//   POST - 申请发票 (顾问/advisor/leader/boss, 走 requireBusinessUser)
//   GET  - 列表 (财务/管理员看全部, 顾问看自己申请的, 客户维护人看自己客户的)
//
// 鉴权 (维护者 14:46 决策 #3 申请发票后锁定 Offer, 只有财务/admin 改):
//   - 顾问/leader/boss 申请发票 (status: requested)
//   - 财务 (finance) 审批 (status: issued)
//   - 财务 标记已收款 (status: paid)
//   - 申请人可以 cancel 自己的 (status: cancelled)
//   - admin 全部权限

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, requireBusinessUser, getSession, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  const where: any = { workspaceId: await resolveDefaultWorkspaceId() };

  if (me.role === "advisor" || me.role === "leader" || me.role === "boss") {
    // 顾问看自己申请的 OR 客户维护人能看 (简化: 顾问看自己申请)
    where.requestedById = me.id;
  } else if (me.role === "finance") {
    // 财务看全部
  } else if (me.role === "admin") {
    // admin 看全部
  }

  const invoices = await (prisma as any).invoice.findMany({
    where,
    include: {
      client: { select: { id: true, name: true, maintainerId: true } },
      requestedBy: { select: { id: true, name: true } },
      financeApprovedBy: { select: { id: true, name: true } },
      // 2026-12-22 品聘借鉴: 多对多 invoice-offer 关联 + 业绩分配
      offerLinks: {
        include: {
          offer: {
            select: {
              id: true,
              candidate: { select: { id: true, name: true } },
              project: { select: { id: true, title: true } },
            },
          },
        },
      },
      allocations: true,
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return NextResponse.json({ ok: true, invoices });
}

export async function POST(req: NextRequest) {
  try {
    await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const clientId = String(body.clientId || "").trim();
  const amount = Number(body.amount);
  if (!clientId) return NextResponse.json({ error: "missing_client_id", message: "客户必选" }, { status: 400 });
  if (isNaN(amount) || amount <= 0) return NextResponse.json({ error: "invalid_amount", message: "金额必须 > 0" }, { status: 400 });

  const taxRate = Number(body.taxRate) || 0.06;
  const taxAmount = Math.round(amount * taxRate * 100) / 100;
  const note = body.note ? String(body.note) : null;
  const offerIds: string[] = Array.isArray(body.offerIds) ? body.offerIds : [];

  // 2026-12-22 品聘借鉴: 付款方式 (全款/首款/尾款) + 预计收款日期 (可选)
  const kind = typeof body.kind === "string" ? body.kind.trim().slice(0, 20) || null : null;
  let dueDate: Date | null = null;
  if (body.dueDate !== undefined && body.dueDate !== null && String(body.dueDate).trim() !== "") {
    const d = new Date(body.dueDate);
    if (Number.isNaN(d.getTime())) {
      return NextResponse.json({ error: "invalid_due_date", message: "预计收款日期格式不正确" }, { status: 400 });
    }
    dueDate = d;
  }

  // 校验客户存在
  const client = await (prisma as any).client.findUnique({ where: { id: clientId } });
  if (!client) return NextResponse.json({ error: "client_not_found", message: "客户不存在" }, { status: 404 });

  try {
    const invoice = await (prisma as any).invoice.create({
      data: {
        workspaceId: await resolveDefaultWorkspaceId(),
        clientId,
        amount,
        taxRate,
        taxAmount,
        status: "requested",
        requestedById: me.id,
        note,
        kind,
        dueDate,
      },
    });

    // 关联 offer (2026-12-22 品聘借鉴: 多对多走 InvoiceOffer; Offer.invoiceId 保留为主关联, 只在为空时补, 不覆盖已有主关联)
    const uniqueOfferIds = Array.from(new Set(offerIds.map((v) => String(v || "").trim()).filter(Boolean)));
    if (uniqueOfferIds.length > 0) {
      // 主动补主关联: 仅当 Offer.invoiceId 为空时写入, 不覆盖已有主关联
      await (prisma as any).offer.updateMany({
        where: { id: { in: uniqueOfferIds }, invoiceId: null },
        data: { invoiceId: invoice.id },
      });
      // 状态仍更新为 invoiced (保留原逻辑)
      await (prisma as any).offer.updateMany({
        where: { id: { in: uniqueOfferIds }, status: { in: ["draft", "issued", "accepted"] } },
        data: { status: "invoiced" },
      });
      // 逐一创建 InvoiceOffer 关联, 单个失败不影响其余 (唯一约束冲突时跳过)
      for (const offerId of uniqueOfferIds) {
        try {
          await (prisma as any).invoiceOffer.create({
            data: { invoiceId: invoice.id, offerId },
          });
        } catch (linkErr: any) {
          console.warn("[invoice POST] InvoiceOffer 关联跳过:", offerId, linkErr?.message);
        }
      }
    }

    return NextResponse.json({ ok: true, invoice, message: "发票申请已提交, 财务审批中" });
  } catch (e: any) {
    return NextResponse.json({ error: "save_failed", message: e?.message || String(e) }, { status: 500 });
  }
}
