// AI Hunter · 客户联系人 API (2026-12-28 品聘借鉴 · 客户模块)
// GET  /api/advisor/clients/[id]/contacts  列出该客户联系人
// POST /api/advisor/clients/[id]/contacts  新增联系人
// 鉴权: session (checkClientMaintainer: 维护人/上级链/admin) + workspace 隔离

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkClientMaintainer, authErrorResponse } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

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
  // workspace 隔离: 非当前 workspace 的客户一律按不存在处理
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

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    const g = await guardClient(req, params.id);
    if (!g.ok) return NextResponse.json(g.body, { status: g.status });

    const contacts = await (prisma as any).clientContact.findMany({
      where: { clientId: g.clientId },
      orderBy: [{ createdAt: "desc" }],
    });
    return NextResponse.json({ ok: true, contacts, count: contacts.length });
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
    const name = cleanOptional(body.name);
    if (!name) {
      return NextResponse.json(
        { ok: false, error: "missing_name", message: "联系人姓名必填" },
        { status: 400 },
      );
    }
    if (name.length > 100) {
      return NextResponse.json(
        { ok: false, error: "name_too_long", message: "姓名不能超过 100 字" },
        { status: 400 },
      );
    }

    const created = await (prisma as any).clientContact.create({
      data: {
        clientId: g.clientId,
        name,
        position: cleanOptional(body.position),
        phone: cleanOptional(body.phone),
        email: cleanOptional(body.email),
        notes: cleanOptional(body.notes),
        ownerId: g.guard.user.id,
      },
    });
    return NextResponse.json({ ok: true, contact: created }, { status: 201 });
  } catch (e: any) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json({ ok: false, ...r.body }, { status: r.status });
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message || String(e) },
      { status: 500 },
    );
  }
}
