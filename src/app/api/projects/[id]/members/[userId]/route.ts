// AI Hunter · ProjectMember 移除 API (v0.7.10.2 新增)
// DELETE /api/projects/[id]/members/[userId]
//   鉴权: 项目 owner/mainConsultant/上级链 + admin; finance 排除
//
// 维护者 17:42 决策 #2: 移除成员跟加成员用同一鉴权

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  requireBusinessUser,
  authErrorResponse,
  checkProjectEditor,
} from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  req: NextRequest,
  props: { params: Promise<{ id: string; userId: string }> }
) {
  const params = await props.params;
  try {
    await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const guard = await checkProjectEditor(req, params.id);
  if (!guard.allowed) {
    return NextResponse.json(
      { error: "forbidden", message: guard.reason || "无权管理项目成员" },
      { status: 403 }
    );
  }

  // 防止移除项目主 owner (从 Project.ownerId 字段, 不是 ProjectMember 表)
  const project = guard.project;
  if (project.ownerId === params.userId) {
    return NextResponse.json(
      { error: "cannot_remove_owner", message: "不能移除项目创建者 owner" },
      { status: 400 }
    );
  }
  if (project.mainConsultantId === params.userId) {
    return NextResponse.json(
      { error: "cannot_remove_main_consultant", message: "不能移除主项目顾问" },
      { status: 400 }
    );
  }

  // 验证成员存在 (在 ProjectMember 表)
  const member = await (prisma as any).projectMember.findUnique({
    where: { projectId_userId: { projectId: params.id, userId: params.userId } },
  });
  if (!member) {
    return NextResponse.json({ error: "not_member", message: "该用户不是项目成员" }, { status: 404 });
  }

  try {
    await (prisma as any).projectMember.delete({
      where: { projectId_userId: { projectId: params.id, userId: params.userId } },
    });

    return NextResponse.json({
      ok: true,
      message: `成员 ${params.userId} 已移除`,
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "db_error", message: e?.message || "数据库错误" },
      { status: 500 }
    );
  }
}
