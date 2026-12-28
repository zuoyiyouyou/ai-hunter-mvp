// AI Hunter · R1 Mapping 全景 API (2026-09-02 M5 P4 R1)
// GET /api/projects/[id]/mapping
// 返: 项目下所有目标公司 + 目标人选 + 状态分布
// 权限: 任意登录用户 (项目查看权限)
//
// 关联: R1 设计稿 (设计: ai-hunter-r1-r2-设计.md)
//   - MappingCompany: 目标公司清单
//   - MappingTarget:  目标人选 + 5 态状态机
//   - 状态机: untouched → contacted → interested → recommended/rejected
//
// 响应: { project, companies: [{...company, targets: [...]}], stats: { total, untouched, contacted, interested, recommended, rejected } }

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, getMappingAccess } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  const projectId = params.id;

  // 1. 查项目 (确认存在)
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, title: true, stage: true },
  });
  if (!project) {
    return NextResponse.json({ error: "project_not_found" }, { status: 404 });
  }

  // 2. M5 P4 #3 角色权限校验 (2026-09-02): 读权限
  //   admin/leader(组员)/advisor(成员) 可读; boss 读 + finance 拒
  const access = await getMappingAccess(user, projectId);
  if (!access.canRead) {
    return NextResponse.json(
      { error: "mapping_forbidden", message: access.reason || "无 Mapping 读权限" },
      { status: 403 }
    );
  }

  // 3. 查所有公司 + 关联 target
  const companies = await prisma.mappingCompany.findMany({
    where: { projectId },
    orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
    include: {
      targets: {
        orderBy: { createdAt: "desc" },
      },
    },
  });

  // 4. 状态统计
  const stats = { total: 0, untouched: 0, contacted: 0, interested: 0, recommended: 0, rejected: 0 };
  for (const c of companies) {
    for (const t of c.targets) {
      stats.total++;
      if (t.status in stats) (stats as any)[t.status]++;
    }
  }

  return NextResponse.json({
    project,
    companies,
    stats,
    access: { canRead: access.canRead, canWrite: access.canWrite, role: access.role },
  });
}
