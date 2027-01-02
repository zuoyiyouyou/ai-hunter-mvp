// AI Hunter · Advisor 候选人简历子表查询 (2026-12-10)
//
// GET /api/advisor/candidates/[id]/resume-sections
//   → 一次拿全 3 子表 (工作 / 项目 / 教育)
//
// ============== 为什么要有这个端点 ==============
//
// 顾问端候选人详情页的「简历子表」卡片 (ResumeSubSections.tsx) 原来调的是
//   /api/admin/candidates/[id]/resume-sections
// 而该路径是 **admin 端点** ⇒ 顾问角色 (advisor/leader/boss) 访问必然 403
// ⇒ 组件把错误吞掉后显示 "工作 0 · 项目 0 · 教育 0"
// ⇒ **顾问在人选页上永远看不到已入库的简历子表**, 哪怕数据确实在库里。
// (实测 2026-12-10: 库里有工作经历 2 条 / 教育 1 条, 顾问端页面显示 0 条)
//
// 本端点是顾问端自己的读入口:
//   - 鉴权: requireNonAdmin (advisor/leader/boss) —— 与顾问端其它业务接口一致
//   - 隔离: 候选人必须属于调用方所在的 workspace
//
// 只读, 不写。

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  requireNonAdmin,
  authErrorResponse,
  getSessionFromCookiesAsync,
} from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const candidateId = params.id;

  // 2026-12-31: 与详情页一致 —— 候选人按 workspace 隔离, 不再按 owner 上下级过滤
  const me = await getSessionFromCookiesAsync();
  if (!me) {
    return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  }
  const sectionsWorkspaceId = await resolveDefaultWorkspaceId();
  const where = { id: candidateId, workspaceId: sectionsWorkspaceId };

  const candidate = await (prisma as any).candidate.findFirst({
    where,
    select: { id: true, name: true },
  });
  if (!candidate) {
    return NextResponse.json({ error: "not_found", message: "候选人不存在" }, { status: 404 });
  }

  const [works, projects, edus] = await Promise.all([
    (prisma as any).workExperience.findMany({
      where: { candidateId },
      orderBy: { order: "asc" },
    }),
    (prisma as any).projectExperience.findMany({
      where: { candidateId },
      orderBy: { order: "asc" },
    }),
    (prisma as any).education.findMany({
      where: { candidateId },
      orderBy: { order: "asc" },
    }),
  ]);

  return NextResponse.json({
    ok: true,
    candidateId,
    candidateName: candidate.name,
    workExperiences: works,
    projectExperiences: projects,
    educations: edus,
    counts: {
      workExperiences: works.length,
      projectExperiences: projects.length,
      educations: edus.length,
    },
  });
}
