// AI Hunter · 单个客户联系人 API (2026-12-28 品聘借鉴 · 客户模块)
// PATCH  /api/advisor/clients/[id]/contacts/[contactId]  编辑联系人
// DELETE /api/advisor/clients/[id]/contacts/[contactId]  删除联系人
// 鉴权: session + workspace 隔离 + 对该客户有权限 (checkClientMaintainer)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkClientMaintainer, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = Promise<{ id: string; contactId: string }>;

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

function cleanOptional(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length > 0 ? s : null;
}

export async function PATCH(req: NextRequest, props: { params: Params }) {
  const params = await props.params;
  try {
    const g = await guardClient(req, params.id);
    if (!g.ok) return NextResponse.json(g.body, { status: g.status });

    const contactId = decodeURIComponent(params.contactId);
    const existing = await (prisma as any).clientContact.findUnique({ where: { id: contactId } });
    if (!existing || existing.clientId !== g.clientId) {
      return NextResponse.json(
        { ok: false, error: "contact_not_found", message: "联系人不存在" },
        { status: 404 },
      );
    }

    let body: any;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
    }

    const data: any = {};
    if (body.name !== undefined) {
      const name = cleanOptional(body.name);
      if (!name) {
        return NextResponse.json(
          { ok: false, error: "missing_name", message: "联系人姓名不能为空" },
          { status: 400 },
        );
      }
      data.name = name;
    }
    if (body.position !== undefined) data.position = cleanOptional(body.position);
    if (body.phone !== undefined) data.phone = cleanOptional(body.phone);
    if (body.email !== undefined) data.email = cleanOptional(body.email);
    if (body.notes !== undefined) data.notes = cleanOptional(body.notes);

    if (Object.keys(data).length === 0) {
      return NextResponse.json(
        { ok: false, error: "no_fields", message: "至少传一个可修改字段" },
        { status: 400 },
      );
    }

    const updated = await (prisma as any).clientContact.update({
      where: { id: contactId },
      data,
    });
    return NextResponse.json({ ok: true, contact: updated });
  } catch (e: any) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json({ ok: false, ...r.body }, { status: r.status });
    return NextResponse.json(
      { ok: false, error: "update_failed", message: e?.message || String(e) },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest, props: { params: Params }) {
  const params = await props.params;
  try {
    const g = await guardClient(req, params.id);
    if (!g.ok) return NextResponse.json(g.body, { status: g.status });

    const contactId = decodeURIComponent(params.contactId);
    const existing = await (prisma as any).clientContact.findUnique({ where: { id: contactId } });
    if (!existing || existing.clientId !== g.clientId) {
      return NextResponse.json(
        { ok: false, error: "contact_not_found", message: "联系人不存在" },
        { status: 404 },
      );
    }
    await (prisma as any).clientContact.delete({ where: { id: contactId } });
    return NextResponse.json({ ok: true, deletedId: contactId });
  } catch (e: any) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json({ ok: false, ...r.body }, { status: r.status });
    return NextResponse.json(
      { ok: false, error: "delete_failed", message: e?.message || String(e) },
      { status: 500 },
    );
  }
}
