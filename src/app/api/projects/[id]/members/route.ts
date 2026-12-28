// AI Hunter · ProjectMember API (v0.7.10.2 新增)
// /api/projects/[id]/members
//   GET  - 列表 (任意登录用户)
//   POST - 加成员 (鉴权: 项目 owner/mainConsultant/上级链 + admin; finance 排除)
//
// 维护者 17:42 决策 #2: 项目组成员 - owner/mainConsultant/上级链 可加; finance/admin/finance 不录业务
// 注: GET 暂不鉴权 (跟现有 GET /api/advisor/projects/[id] 一致, 项目信息本就可见)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  requireUser,
  requireBusinessUser,
  authErrorResponse,
  checkProjectEditor,
} from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 2026-12-22 品聘借鉴: 项目成员增加 bd (商务) 角色
const VALID_ROLES = new Set(["owner", "consultant", "contributor", "bd"]);

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 验证项目存在
  const project = await (prisma as any).project.findUnique({
    where: { id: params.id },
    select: { id: true, title: true, ownerId: true, mainConsultantId: true },
  });
  if (!project) {
    return NextResponse.json({ error: "not_found", message: "项目不存在" }, { status: 404 });
  }

  // 2026-12-24: 项目成员列表也只对项目成员可见
  const { getProjectAccess } = await import("@/lib/project-visibility");
  const access = await getProjectAccess(me.id, params.id);
  if (!access.canView) {
    return NextResponse.json(
      { error: "forbidden", message: "无权查看该项目（仅项目成员可见）" },
      { status: 403 }
    );
  }

  const members = await (prisma as any).projectMember.findMany({
    where: { projectId: params.id },
    include: {
      user: { select: { id: true, name: true, role: true, title: true, avatar: true } },
    },
    orderBy: { joinedAt: "asc" },
  });

  return NextResponse.json({
    ok: true,
    project,
    members: members.map((m: any) => ({
      id: m.id,
      userId: m.userId,
      role: m.role,
      joinedById: m.joinedById,
      joinedAt: m.joinedAt,
      user: m.user,
    })),
  });
}

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  // v0.7.10.2: 排除 admin/finance (跟 requireBusinessUser 一致)
  try {
    await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 项目编辑权限 (owner/mainConsultant/上级链)
  const guard = await checkProjectEditor(req, params.id);
  if (!guard.allowed) {
    return NextResponse.json(
      { error: "forbidden", message: guard.reason || "无权管理项目成员" },
      { status: 403 }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const { userId, role } = body;
  if (!userId) {
    return NextResponse.json({ error: "missing_userId", message: "userId 必填" }, { status: 400 });
  }
  if (role && !VALID_ROLES.has(role)) {
    return NextResponse.json(
      { error: "invalid_role", message: `role 必须是 ${Array.from(VALID_ROLES).join("/")} 之一` },
      { status: 400 }
    );
  }

  // 验证 user 存在
  const user = await (prisma as any).user.findUnique({ where: { id: userId } });
  if (!user) {
    return NextResponse.json({ error: "user_not_found", message: `用户 ${userId} 不存在` }, { status: 404 });
  }

  // upsert (用 unique [projectId, userId])
  try {
    // 先查是否已存在 (upsert 后不知道是 insert 还是 update)
    const existing = await (prisma as any).projectMember.findUnique({
      where: { projectId_userId: { projectId: params.id, userId } },
    });

    const member = await (prisma as any).projectMember.upsert({
      where: { projectId_userId: { projectId: params.id, userId } },
      update: { role: role || "consultant" },
      create: {
        projectId: params.id,
        userId,
        role: role || "consultant",
        joinedById: guard.user.id,
      },
      include: {
        user: { select: { id: true, name: true, role: true, title: true, avatar: true } },
      },
    });

    return NextResponse.json({
      ok: true,
      member: {
        id: member.id,
        userId: member.userId,
        role: member.role,
        joinedById: member.joinedById,
        joinedAt: member.joinedAt,
        user: member.user,
      },
      message: existing ? "成员已存在, 已更新 role" : "成员已加入",
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "db_error", message: e?.message || "数据库错误" },
      { status: 500 }
    );
  }
}
