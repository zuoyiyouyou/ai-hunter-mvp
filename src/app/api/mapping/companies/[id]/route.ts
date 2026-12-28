// AI Hunter · R1 Mapping 目标公司 PATCH/DELETE API (2026-09-02 M5 P4 R1 Phase 2)
// PATCH  /api/mapping/companies/[id]  改 name/priority/note
// DELETE /api/mapping/companies/[id]  删公司 (cascade 删 targets, 不可逆)
// Body (PATCH): { name?, priority?, note? }
// 权限: 任意登录用户

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, requireMappingWrite } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  const companyId = params.id;
  let body: { name?: string; priority?: number; note?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const current = await prisma.mappingCompany.findUnique({ where: { id: companyId } });
  if (!current) return NextResponse.json({ error: "company_not_found" }, { status: 404 });

  // M5 P4 #3 角色权限 (2026-09-02): 写权限校验
  try {
    await requireMappingWrite(user, current.projectId);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 改 name 触发唯一约束检查
  if (body.name !== undefined) {
    const newName = body.name.trim();
    if (!newName) return NextResponse.json({ error: "name_required" }, { status: 400 });
    if (newName !== current.name) {
      const dup = await prisma.mappingCompany.findUnique({
        where: { projectId_name: { projectId: current.projectId, name: newName } },
      });
      if (dup) {
        return NextResponse.json(
          { error: "company_exists", message: `目标公司已存在: ${newName}` },
          { status: 409 }
        );
      }
    }
  }

  const company = await prisma.mappingCompany.update({
    where: { id: companyId },
    data: {
      ...(body.name !== undefined && { name: body.name.trim() }),
      ...(body.priority !== undefined && { priority: body.priority }),
      ...(body.note !== undefined && { note: body.note?.trim() || null }),
    },
  });

  return NextResponse.json({ company });
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr2 = authErrorResponse(e); if (authErr2) return NextResponse.json(authErr2.body, { status: authErr2.status }); throw e; }

  const companyId = params.id;
  const company = await prisma.mappingCompany.findUnique({
    where: { id: companyId },
    include: { _count: { select: { targets: true } } },
  });
  if (!company) return NextResponse.json({ error: "company_not_found" }, { status: 404 });

  // M5 P4 #3 角色权限 (2026-09-02): 写权限校验 (DELETE 关键, 防误删 cascade)
  try {
    await requireMappingWrite(user, company.projectId);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // cascade 删 targets (schema 已配 onDelete: Cascade)
  await prisma.mappingCompany.delete({ where: { id: companyId } });

  return NextResponse.json({
    ok: true,
    deleted: { companyId, companyName: company.name, targetsDeleted: company._count.targets },
  });
}
