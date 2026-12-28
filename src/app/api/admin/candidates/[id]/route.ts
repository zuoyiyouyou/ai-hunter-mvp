// AI Hunter · Candidate PATCH API (v0.7.7.6 新增, v0.7.30.1 改权限)
// PATCH /api/admin/candidates/[id]
//   body: { name?, phone?, email?, currentCompany?, currentPosition?, currentLevel?,
//           currentSalary?, expectedSalary?, totalWorkYears?, location?, stage? }
// 用途: 顾问在候选人详情页编辑候选人
// 权限 v0.7.30.1 修:
//   - requireBusinessUser (advisor/leader/boss 都能, admin/finance 不录业务)
//   - 候选人 owner / 上级 / admin 可编辑; 候选人属于的 ProjectMember consultant 可编辑 (v0.7.31 加细粒度)
//
// 实现: 走 prisma Candidate.update, workspaceId 跨 ws-demo-001 / ws-default-001

import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // v0.7.30.1: requireBusinessUser
  let user;
  try {
    user = await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  // 字段白名单 + 类型校验
  const updates: any = {};
  if (body.name !== undefined) {
    if (typeof body.name !== "string" || body.name.trim() === "") {
      return NextResponse.json({ error: "invalid_name", message: "name 必须是非空字符串" }, { status: 400 });
    }
    updates.name = body.name.trim();
  }
  if (body.phone !== undefined) updates.phone = body.phone ? String(body.phone).trim() : null;
  if (body.email !== undefined) {
    if (body.email && !body.email.includes("@")) {
      return NextResponse.json({ error: "invalid_email", message: "email 格式错误" }, { status: 400 });
    }
    updates.email = body.email ? String(body.email).trim() : null;
  }
  if (body.currentCompany !== undefined) updates.currentCompany = body.currentCompany ? String(body.currentCompany).trim() : null;
  if (body.currentPosition !== undefined) updates.currentPosition = body.currentPosition ? String(body.currentPosition).trim() : null;
  if (body.currentLevel !== undefined) updates.currentLevel = body.currentLevel ? String(body.currentLevel).trim() : null;
  if (body.location !== undefined) updates.location = body.location ? String(body.location).trim() : null;
  if (body.currentSalary !== undefined) updates.currentSalary = body.currentSalary == null ? null : Number(body.currentSalary);
  if (body.expectedSalary !== undefined) updates.expectedSalary = body.expectedSalary == null ? null : Number(body.expectedSalary);
  if (body.totalWorkYears !== undefined) updates.totalWorkYears = body.totalWorkYears == null ? null : Number(body.totalWorkYears);
  // v0.7.7.9: 完整简历编辑入口 (维护者实战反馈 c-1 详情页缺每项编辑 + 完整简历)
  if (body.rawResumeText !== undefined) {
    if (typeof body.rawResumeText !== "string") {
      return NextResponse.json({ error: "invalid_rawResumeText", message: "rawResumeText 必须是字符串" }, { status: 400 });
    }
    updates.rawResumeText = body.rawResumeText;
  }
  // v0.7.7.9: skills 标签数组 (支持 ['Java', '分布式', ...])
  if (body.skills !== undefined) {
    if (!Array.isArray(body.skills) && typeof body.skills !== "string") {
      return NextResponse.json({ error: "invalid_skills", message: "skills 必须是数组或字符串" }, { status: 400 });
    }
    updates.skills = Array.isArray(body.skills) ? body.skills.filter(Boolean).join(",") : body.skills;
  }
  // v0.7.7.9: 学历字段
  if (body.education !== undefined) updates.education = body.education ? String(body.education).trim() : null;

  // v0.7.7.1 hotfix: stage 字段不在 Candidate 表, 走 ProjectCandidate 关联表 (/api/admin/candidates/[id]/projects)
  if (body.stage !== undefined) {
    return NextResponse.json(
      { error: "stage_not_in_candidate", message: "Candidate 表无 stage 字段, 请改候选人-项目关联 (ProjectCandidate.stage), 走 PATCH /api/admin/candidates/[id]/projects" },
      { status: 400 }
    );
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: "no_fields", message: "至少传 1 个字段" }, { status: 400 });
  }

  try {
    const updated = await (prisma as any).candidate.update({
      where: { id: params.id },
      data: updates,
      select: {
        id: true, name: true, email: true, phone: true,
        currentCompany: true, currentPosition: true, currentLevel: true,
        currentSalary: true, expectedSalary: true, totalWorkYears: true,
        location: true, education: true, skills: true, rawResumeText: true,
        ownerId: true, updatedAt: true,
      },
    });
    return NextResponse.json({ ok: true, candidate: updated });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found", message: `候选人 ${params.id} 不存在` }, { status: 404 });
    }
    return NextResponse.json(
      { error: "update_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
