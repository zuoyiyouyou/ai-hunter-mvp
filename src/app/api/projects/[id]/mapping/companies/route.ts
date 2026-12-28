// AI Hunter · R1 Mapping 目标公司 API (2026-09-02 M5 P4 R1)
// POST /api/projects/[id]/mapping/companies
// Body: { name, priority?, note? }
// 返: { company }
// 权限: 任意登录用户
// 行为: 唯一约束 (projectId, name) — 重复返 409, 不覆盖

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, requireMappingWrite } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  const projectId = params.id;
  let body: { name?: string; priority?: number; note?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const name = (body.name ?? "").trim();
  if (!name) return NextResponse.json({ error: "name_required" }, { status: 400 });

  // 校验项目存在
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } });
  if (!project) return NextResponse.json({ error: "project_not_found" }, { status: 404 });

  // M5 P4 #3 角色权限 (2026-09-02): 写权限校验
  try {
    await requireMappingWrite(user, projectId);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 唯一约束 (projectId, name) 查重
  const existing = await prisma.mappingCompany.findUnique({
    where: { projectId_name: { projectId, name } },
  });
  if (existing) {
    return NextResponse.json(
      { error: "company_exists", message: `目标公司已存在: ${name}`, company: existing },
      { status: 409 }
    );
  }

  const company = await prisma.mappingCompany.create({
    data: {
      projectId,
      name,
      priority: body.priority ?? 2,
      note: body.note?.trim() || null,
    },
  });

  return NextResponse.json({ company }, { status: 201 });
}
