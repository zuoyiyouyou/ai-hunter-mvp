// AI Hunter · Advisor Client API (v0.7.7.14 新增, v0.7.7.16 改鉴权, v0.7.27 加 GET)
// POST /api/advisor/clients   录入新客户
// GET  /api/advisor/clients   拉客户列表 (供 /projects/new 等下拉用, v0.7.27 维护者反馈录好的客户搜索不到)
// 用途: /advisor/clients/new 表单提交 + /projects/new 客户下拉
// 权限 (v0.7.7.16): 排除 admin, advisor/leader/boss 都能录 (维护者 13:24 反馈)
//   业务操作 (录客户/录项目) 是顾问核心工作, admin 是后台管理不应该录业务数据
//
// 实现: 走 prisma Client.create / findMany

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, requireUser, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_TAGS = ["KA", "PS", "PRO", "MPC"];

// v0.7.27: GET 拉客户列表 (供 /projects/new 等下拉用, 之前只 POST 不能拉导致下拉里看不到真实客户)
export async function GET(req: NextRequest) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  try {
    const { searchParams } = new URL(req.url);
    const q = (searchParams.get("q") || "").trim();
    const tag = (searchParams.get("tag") || "").trim();
    const where: any = {};
    if (q) where.name = { contains: q };
    if (tag && VALID_TAGS.includes(tag)) where.tag = tag;

    const clients = await (prisma as any).client.findMany({
      where,
      orderBy: [{ name: "asc" }],
      select: {
        id: true, name: true, tag: true, industry: true, size: true,
        health: true, keyContact: true, source: true,
      },
      take: 500,
    });
    return NextResponse.json({ ok: true, clients, count: clients.length });
  } catch (e: any) {
    return NextResponse.json(
      { error: "list_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const name = String(body.name || "").trim();
  if (!name) {
    return NextResponse.json({ error: "missing_name", message: "公司名必填" }, { status: 400 });
  }
  const tag = String(body.tag || "PS").trim();
  if (!VALID_TAGS.includes(tag)) {
    return NextResponse.json({ error: "invalid_tag", message: `tag 必须是 ${VALID_TAGS.join(",")} 之一` }, { status: 400 });
  }

  try {
    const created = await (prisma as any).client.create({
      data: {
        workspaceId: await resolveDefaultWorkspaceId(),
        name,
        industry: body.industry ? String(body.industry).trim() : null,
        size: body.size ? String(body.size).trim() : null,
        funding: body.funding ? String(body.funding).trim() : null,
        tag,
        health: "GOOD",
        keyContact: body.keyContact ? String(body.keyContact).trim() : null,
        revenue: body.revenue ? String(body.revenue).trim() : null,
        // v0.7.30: 6 财务字段 (开户行/账号/税号/财务电话/公司网址/财务邮箱)
        bankName: body.bankName ? String(body.bankName).trim() : null,
        bankAccount: body.bankAccount ? String(body.bankAccount).trim() : null,
        taxId: body.taxId ? String(body.taxId).trim() : null,
        financePhone: body.financePhone ? String(body.financePhone).trim() : null,
        website: body.website ? String(body.website).trim() : null,
        financeEmail: body.financeEmail ? String(body.financeEmail).trim() : null,
        // v0.7.30: 补 maintainerId 字段 (POST 时设, 让创建者立刻成为维护人, 详情页 4 标签可用)
        maintainerId: body.maintainerId ? String(body.maintainerId).trim() : null,
      },
      select: {
        id: true, name: true, industry: true, size: true, tag: true,
        keyContact: true, health: true, createdAt: true,
        // v0.7.30: 6 财务字段
        bankName: true, bankAccount: true, taxId: true,
        financePhone: true, website: true, financeEmail: true,
        maintainerId: true,
      },
    });
    return NextResponse.json({ ok: true, client: created });
  } catch (e: any) {
    return NextResponse.json(
      { error: "create_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
