// AI Hunter · R1 Mapping 目标人选 API (2026-09-02 M5 P4 R1)
// POST /api/mapping/companies/[id]/targets
// Body: { name, currentRole?, contact?, source?, note? }
// 返: { target }
// 权限: 任意登录用户
// 行为: 默认 status="untouched", 同一公司下姓名+currentRole 重复返 409

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, requireMappingWrite } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  const companyId = params.id;
  let body: { name?: string; currentRole?: string; contact?: string; source?: string; note?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const name = (body.name ?? "").trim();
  if (!name) return NextResponse.json({ error: "name_required" }, { status: 400 });

  // 校验公司存在 + 拿 projectId
  const company = await prisma.mappingCompany.findUnique({
    where: { id: companyId },
    select: { id: true, name: true, projectId: true },
  });
  if (!company) return NextResponse.json({ error: "company_not_found" }, { status: 404 });

  // M5 P4 #3 角色权限 (2026-09-02): 写权限校验
  try {
    await requireMappingWrite(user, company.projectId);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 同公司下 (name, currentRole) 查重
  const existing = await prisma.mappingTarget.findFirst({
    where: {
      companyId,
      name,
      currentRole: body.currentRole?.trim() || null,
    },
  });
  if (existing) {
    return NextResponse.json(
      { error: "target_exists", message: `同公司下已存在该人选: ${name}`, target: existing },
      { status: 409 }
    );
  }

  const target = await prisma.mappingTarget.create({
    data: {
      companyId,
      name,
      currentRole: body.currentRole?.trim() || null,
      contact: body.contact?.trim() || null,
      source: body.source?.trim() || "manual",
      note: body.note?.trim() || null,
    },
  });

  return NextResponse.json({ target }, { status: 201 });
}
