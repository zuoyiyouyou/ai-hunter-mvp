// AI Hunter · 客户联系记录 API (2026-12-28 品聘借鉴 · 客户模块)
// GET  /api/advisor/clients/[id]/contact-logs  列出联系记录 (按 contactedAt desc)
// POST /api/advisor/clients/[id]/contact-logs  新增联系记录
// 鉴权: session + workspace 隔离 + 对该客户有权限 (checkClientMaintainer)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkClientMaintainer, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { CONTACT_LOG_TYPES } from "@/app/advisor/clients/client-activity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function guardClient(req: NextRequest, rawId: string) {
  const clientId = decodeURIComponent(rawId);
  const guard = await checkClientMaintainer(req, clientId);
  if (!guard.allowed) {
    return {
      ok: false,
      status: 403,
      body: { ok: false, error: "forbidden", message: guard.reason || "无权访问该客户" },
    } as const;
  }
  const workspaceId = await resolveDefaultWorkspaceId();
  if (!guard.client || guard.client.workspaceId !== workspaceId) {
    return {
      ok: false,
      status: 404,
      body: { ok: false, error: "client_not_found", message: "客户不存在" },
    } as const;
  }
  return { ok: true, clientId, workspaceId, guard } as const;
}

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const g = await guardClient(req, params.id);
    if (!g.ok) return NextResponse.json(g.body, { status: g.status });

    const logs = await (prisma as any).clientContactLog.findMany({
      where: { clientId: g.clientId, workspaceId: g.workspaceId },
      orderBy: [{ contactedAt: "desc" }],
      take: 100,
    });

    const creatorIds: string[] = Array.from(new Set(logs.map((l: any) => l.createdById).filter(Boolean)));
    const creators = creatorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: creatorIds } },
          select: { id: true, name: true },
        })
      : [];
    const nameById: Record<string, string> = {};
    for (const u of creators) nameById[u.id] = u.name;

    const withNames = logs.map((l: any) => ({
      ...l,
      createdByName: nameById[l.createdById] || l.createdById,
    }));
    return NextResponse.json({ ok: true, logs: withNames, count: withNames.length });
  } catch (e: any) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json({ ok: false, ...r.body }, { status: r.status });
    return NextResponse.json(
      { ok: false, error: "list_failed", message: e?.message || String(e) },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const g = await guardClient(req, params.id);
    if (!g.ok) return NextResponse.json(g.body, { status: g.status });

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
    }

    const type = body.type === undefined || body.type === null ? "note" : String(body.type).trim();
    if (!CONTACT_LOG_TYPES.includes(type)) {
      return NextResponse.json(
        { ok: false, error: "invalid_type", message: `类型必须是 ${CONTACT_LOG_TYPES.join(",")} 之一` },
        { status: 400 },
      );
    }
    const content = String(body.content || "").trim();
    if (!content) {
      return NextResponse.json(
        { ok: false, error: "missing_content", message: "联系内容必填" },
        { status: 400 },
      );
    }

    let contactedAt = new Date();
    if (body.contactedAt !== undefined && body.contactedAt !== null && body.contactedAt !== "") {
      const d = new Date(body.contactedAt);
      if (Number.isNaN(d.getTime())) {
        return NextResponse.json(
          { ok: false, error: "invalid_contacted_at", message: "联系时间格式非法" },
          { status: 400 },
        );
      }
      contactedAt = d;
    }

    let contactId: string | null = null;
    if (body.contactId !== undefined && body.contactId !== null && String(body.contactId).trim() !== "") {
      contactId = String(body.contactId).trim();
      const contact = await (prisma as any).clientContact.findUnique({ where: { id: contactId } });
      if (!contact || contact.clientId !== g.clientId) {
        return NextResponse.json(
          { ok: false, error: "contact_not_found", message: "关联联系人不存在" },
          { status: 404 },
        );
      }
    }

    const created = await (prisma as any).clientContactLog.create({
      data: {
        workspaceId: g.workspaceId,
        clientId: g.clientId,
        contactId,
        type,
        content,
        contactedAt,
        createdById: g.guard.user.id,
      },
    });
    return NextResponse.json(
      { ok: true, log: { ...created, createdByName: g.guard.user.name } },
      { status: 201 },
    );
  } catch (e: any) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json({ ok: false, ...r.body }, { status: r.status });
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message || String(e) },
      { status: 500 },
    );
  }
}
