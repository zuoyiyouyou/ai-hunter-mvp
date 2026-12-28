// AI Hunter · 合同单条 API (2026-12-22 品聘借鉴)
// PATCH /api/advisor/contracts/[id]  改 title/amount/startDate/endDate/status/note/projectId/fileUrl
//   权限: admin 或 createdById === me.id (合同创建人)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, getSession, authErrorResponse } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_STATUS = new Set(["draft", "signed", "expired", "cancelled"]);

function parseOptDate(v: unknown): { ok: true; date: Date | null } | { ok: false } {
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

  const { id } = await props.params;
  const contract = await (prisma as any).contract.findUnique({ where: { id } });
  if (!contract) return NextResponse.json({ error: "not_found", message: "合同不存在" }, { status: 404 });

  const canEdit = me.role === "admin" || contract.createdById === me.id;
  if (!canEdit) {
    return NextResponse.json({ error: "forbidden", message: "仅合同创建人或管理员可修改" }, { status: 403 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const data: Record<string, any> = {};
  if (body?.title !== undefined) {
    const t = String(body.title).trim().slice(0, 200);
    if (!t) return NextResponse.json({ error: "missing_title", message: "合同标题必填" }, { status: 400 });
    data.title = t;
  }
  if (body?.amount !== undefined) {
    const a = Number(body.amount);
    if (body.amount === null || body.amount === "" || !Number.isFinite(a) || a < 0) {
      return NextResponse.json({ error: "invalid_amount", message: "合同金额必须是不小于 0 的数字" }, { status: 400 });
    }
    data.amount = a;
  }
  if (body?.startDate !== undefined) {
    const sd = parseOptDate(body.startDate);
    if (!sd.ok) return NextResponse.json({ error: "invalid_date", message: "开始日期格式不正确" }, { status: 400 });
    data.startDate = sd.date;
  }
  if (body?.endDate !== undefined) {
    const ed = parseOptDate(body.endDate);
    if (!ed.ok) return NextResponse.json({ error: "invalid_date", message: "结束日期格式不正确" }, { status: 400 });
    data.endDate = ed.date;
  }
  if (body?.status !== undefined) {
    const st = String(body.status);
    if (!VALID_STATUS.has(st)) {
      return NextResponse.json({ error: "invalid_status", message: "status 必须是 draft/signed/expired/cancelled" }, { status: 400 });
    }
    data.status = st;
  }
  if (body?.note !== undefined) {
    data.note = body.note ? String(body.note).trim().slice(0, 1000) : null;
  }
  if (body?.fileUrl !== undefined) {
    data.fileUrl = body.fileUrl ? String(body.fileUrl).trim().slice(0, 500) : null;
  }
  if (body?.projectId !== undefined) {
    if (!body.projectId) data.projectId = null;
    else {
      const pid = String(body.projectId);
      const pj = await (prisma as any).project.findFirst({ where: { id: pid, clientId: contract.clientId }, select: { id: true } });
      if (!pj) return NextResponse.json({ error: "invalid_project", message: "项目不属于该客户" }, { status: 400 });
      data.projectId = pid;
    }
  }

  // 起止日期区间校验 (合并现有值)
  const startV = data.startDate !== undefined ? data.startDate : contract.startDate;
  const endV = data.endDate !== undefined ? data.endDate : contract.endDate;
  if (startV && endV && new Date(startV).getTime() > new Date(endV).getTime()) {
    return NextResponse.json({ error: "invalid_range", message: "结束日期不能早于开始日期" }, { status: 400 });
  }

  const updated = await (prisma as any).contract.update({
    where: { id },
    data,
    include: { createdBy: { select: { id: true, name: true } } },
  });
  // Contract 无 project 关系 → 单独查项目名
  const pj = updated.projectId
    ? await (prisma as any).project.findUnique({ where: { id: updated.projectId }, select: { id: true, title: true } })
    : null;
  return NextResponse.json({ ok: true, contract: { ...updated, project: pj } });
}
