import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
// AI Hunter 扩展 API · 搜已发布项目
// GET /api/projects/search?q=xxx&status=active
// Response: { ok, projects: [{id, title, stage, status, client, candidateCount}] }

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";


export async function GET(req: NextRequest) {
  // 2026-12-04 安全收口: 原实现无任何身份校验。
  //   src/middleware.ts:88-96 在生产只检查 ai-hunter-session cookie 是否存在、不验签,
  //   ⇒ 任意伪造 cookie 即可调用本端点。补路由级守卫 (requireUser)。
  //   GET 仍公开: 返回的是纯静态工具元数据, 无 DB 访问、无数据。
  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q") || "";
  const status = (searchParams.get("status") || "active") as any;

  try {
    // 2026-12-24: 只搜当前用户可见的项目 (项目成员 / owner / 主顾问; admin 全部)
    const { visibleProjectWhere } = await import("@/lib/project-visibility");
    const visible = await visibleProjectWhere(me.id);
    const filters: any[] = [];
    if (visible.OR) filters.push({ OR: visible.OR });
    if (q) filters.push({ OR: [{ title: { contains: q } }] });
    const projects = await prisma.project.findMany({
      where: {
        workspaceId: (await resolveDefaultWorkspaceId()),
        status,
        ...(filters.length ? { AND: filters } : {}),
      },
      select: {
        id: true,
        title: true,
        stage: true,
        status: true,
        client: { select: { name: true } },
        _count: { select: { candidates: true } },
        updatedAt: true,
      },
      orderBy: { updatedAt: "desc" },
      take: 20,
    });

    return NextResponse.json({
      ok: true,
      projects: projects.map((p) => ({
        id: p.id,
        title: p.title,
        stage: p.stage,
        status: p.status,
        clientName: p.client?.name,
        candidateCount: p._count.candidates,
        updatedAt: p.updatedAt,
      })),
    });
  } catch (e: any) {
    console.error("[projects/search] error:", e);
    return NextResponse.json(
      { error: "internal_error", message: e?.message || "未知错误" },
      { status: 500 }
    );
  }
}
