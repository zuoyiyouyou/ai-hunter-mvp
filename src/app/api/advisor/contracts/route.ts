// AI Hunter · 合同 API (2026-12-22 品聘借鉴)
// GET  /api/advisor/contracts?clientId=xxx  列客户合同
// POST /api/advisor/contracts               新增合同 (顾问/leader/boss/admin)
//
// Contract 模型: title, amount, startDate?, endDate?, status(draft/signed/expired/cancelled), note?, projectId?, fileUrl?

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, getSession, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const WRITE_ROLES = new Set(["advisor", "leader", "boss", "admin"]);
const VALID_STATUS = new Set(["draft", "signed", "expired", "cancelled"]);

function parseOptDate(v: unknown): { ok: true; date: Date | null } | { ok: false } {
  if (v === undefined || v === null || v === "") return { ok: true, date: null };
  const d = new Date(v as any);
  if (Number.isNaN(d.getTime())) return { ok: false };
  return { ok: true, date: d };
}

export async function GET(req: NextRequest) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  const clientId = new URL(req.url).searchParams.get("clientId")?.trim() || "";
  if (!clientId) {
    return NextResponse.json({ error: "missing_client_id", message: "clientId 必填" }, { status: 400 });
  }
  const contracts = await (prisma as any).contract.findMany({
    where: { clientId },
    orderBy: { createdAt: "desc" },
    include: { createdBy: { select: { id: true, name: true } } },
  });
  // Contract 模型未声明 project 关系 → 单独查项目名补上
  const pjIds = Array.from(new Set(contracts.map((c: any) => c.projectId).filter(Boolean)));
  const pjs = pjIds.length
    ? await (prisma as any).project.findMany({ where: { id: { in: pjIds } }, select: { id: true, title: true } })
    : [];
  const titleById = new Map(pjs.map((x: any) => [x.id, x.title]));
  const withProject = contracts.map((c: any) => ({
    ...c,
    project: c.projectId ? { id: c.projectId, title: titleById.get(c.projectId) || "" } : null,
  }));
  return NextResponse.json({ ok: true, contracts: withProject });
}

export async function POST(req: NextRequest) {
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  const me = getSession(req);
  if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  if (!WRITE_ROLES.has(me.role)) {
    return NextResponse.json({ error: "forbidden", message: "当前角色无权新增合同" }, { status: 403 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const clientId = typeof body?.clientId === "string" ? body.clientId.trim() : "";
  if (!clientId) return NextResponse.json({ error: "missing_client_id", message: "clientId 必填" }, { status: 400 });
  const client = await (prisma as any).client.findUnique({ where: { id: clientId }, select: { id: true } });
  if (!client) return NextResponse.json({ error: "client_not_found", message: "客户不存在" }, { status: 404 });

  const title = typeof body?.title === "string" ? body.title.trim().slice(0, 200) : "";
  if (!title) return NextResponse.json({ error: "missing_title", message: "合同标题必填" }, { status: 400 });

  const amount = Number(body?.amount);
  if (body?.amount === undefined || body?.amount === null || body?.amount === "" || !Number.isFinite(amount) || amount < 0) {
    return NextResponse.json({ error: "invalid_amount", message: "合同金额必须是不小于 0 的数字" }, { status: 400 });
  }

  const sd = parseOptDate(body.startDate);
  if (!sd.ok) return NextResponse.json({ error: "invalid_date", message: "开始日期格式不正确" }, { status: 400 });
  const ed = parseOptDate(body.endDate);
  if (!ed.ok) return NextResponse.json({ error: "invalid_date", message: "结束日期格式不正确" }, { status: 400 });
  if (sd.date && ed.date && sd.date.getTime() > ed.date.getTime()) {
    return NextResponse.json({ error: "invalid_range", message: "结束日期不能早于开始日期" }, { status: 400 });
  }

  const status = body?.status === undefined || body?.status === "" ? "draft" : String(body.status);
  if (!VALID_STATUS.has(status)) {
    return NextResponse.json({ error: "invalid_status", message: "status 必须是 draft/signed/expired/cancelled" }, { status: 400 });
  }

  let projectId: string | null = null;
  let projectTitle = "";
  if (body?.projectId) {
    const pid = String(body.projectId).trim();
    const pj = await (prisma as any).project.findFirst({ where: { id: pid, clientId }, select: { id: true, title: true } });
    if (!pj) return NextResponse.json({ error: "invalid_project", message: "项目不属于该客户" }, { status: 400 });
    projectId = pid;
    projectTitle = pj.title || "";
  }

  const note = typeof body?.note === "string" && body.note.trim() ? body.note.trim().slice(0, 1000) : null;
  const fileUrl = typeof body?.fileUrl === "string" && body.fileUrl.trim() ? body.fileUrl.trim().slice(0, 500) : null;

  const contract = await (prisma as any).contract.create({
    data: {
      workspaceId: await resolveDefaultWorkspaceId(),
      clientId,
      projectId,
      title,
      amount,
      startDate: sd.date,
      endDate: ed.date,
      status,
      createdById: me.id,
      note,
      fileUrl,
    },
    include: { createdBy: { select: { id: true, name: true } } },
  });
  return NextResponse.json(
    { ok: true, contract: { ...contract, project: contract.projectId ? { id: contract.projectId, title: projectTitle } : null } },
    { status: 201 }
  );
}
