// AI Hunter · 候选人简历子表 API (v0.7.34 新增, v0.7.36 修双存)
// GET  /api/admin/candidates/[id]/resume-sections  - 一次拿全 3 子表 (work/project/education)
// POST /api/admin/candidates/[id]/resume-sections  - 批量替换: { workExperiences: [...], projectExperiences: [...], educations: [...] }
//
// 之前 design (v0.7.34 阶段 2 路线 A 快速版替代 - 您之前提的"PDF 纯文字" 不喜欢, 现在恢复路线 A):
//   - 老 JSON 字段 Candidate.workExperiences/projectExperiences/education 保留 (双存)
//   - 新 3 子表 (WorkExperience/ProjectExperience/Education) 接住所有 CRUD
//   - 编辑 modal 拆 5 段: 基本信息(已有modal) + 工作经历(子表) + 项目经验(子表) + 教育经历(子表) + 自我评价(textarea)
//   - save 时合并回 3 子表 + 同步 JSON 字段 (一致性)
//
// v0.7.36 修 (维护者拍板优先迁移验证):
//   - 数据迁移 100% 完成 (8/8 老候选人 work+edu, 1/1 示例候选人 work+edu+proj, lighthouse 端确认)
//   - POST 不再写老 JSON 字段 (workExperiences / projectExperiences / education)  - 双存废弃
//   - 老 JSON 字段保留在 prisma schema 不动 (向后兼容: 老 API/老 client 仍能读)
//   - 任何新写只走 3 子表
//   - 标记 deprecated: 这些 JSON 字段 后续 v1.0 删
//
// 阶段: v0.7.34 = Interview + UI 卡片 + 子表 GET 接入 (本 API)
// 后续 v0.7.35 = data migration + 字段废弃 (老 JSON 字段双存, 不破坏)
//
// 权限:
//   - GET  : requireUser (任何登录用户能看)
//   - POST : requireBusinessUser (advisor/leader/boss, admin/finance 排除)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams { params: Promise<{ id: string }>; }  // candidateId

const VALID_TYPES = {
  workExperiences: "WorkExperience",
  projectExperiences: "ProjectExperience",
  educations: "Education",
} as const;

export async function GET(_req: NextRequest, props: RouteParams) {
  const params = await props.params;
  try { requireUser(_req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: { id: true, name: true },
  });
  if (!candidate) {
    return NextResponse.json({ ok: false, error: "candidate_not_found" }, { status: 404 });
  }

  const [works, projects, edus] = await Promise.all([
    (prisma as any).workExperience.findMany({ where: { candidateId: params.id }, orderBy: { order: "asc" } }),
    (prisma as any).projectExperience.findMany({ where: { candidateId: params.id }, orderBy: { order: "asc" } }),
    (prisma as any).education.findMany({ where: { candidateId: params.id }, orderBy: { order: "asc" } }),
  ]);

  return NextResponse.json({
    ok: true,
    candidateId: candidate.id,
    candidateName: candidate.name,
    workExperiences: works.map((w: any) => ({
      id: w.id, order: w.order,
      startDate: w.startDate, endDate: w.endDate, isCurrent: !!w.isCurrent,
      company: w.company, position: w.position, department: w.department, location: w.location,
      description: w.description, achievements: w.achievements,
      salary: w.salary, reasonForLeaving: w.reasonForLeaving,
      source: w.source, aiExtracted: !!w.aiExtracted, aiConfidence: w.aiConfidence,
    })),
    projectExperiences: projects.map((p: any) => ({
      id: p.id, order: p.order,
      startDate: p.startDate, endDate: p.endDate, isCurrent: !!p.isCurrent,
      name: p.name, role: p.role, company: p.company, industry: p.industry,
      description: p.description, achievements: p.achievements,
      techStack: p.techStack, teamSize: p.teamSize,
      source: p.source, aiExtracted: !!p.aiExtracted, aiConfidence: p.aiConfidence,
    })),
    educations: edus.map((e: any) => ({
      id: e.id, order: e.order,
      startDate: e.startDate, endDate: e.endDate, isCurrent: !!e.isCurrent,
      school: e.school, degree: e.degree, major: e.major, schoolTier: e.schoolTier,
      location: e.location, gpa: e.gpa, honors: e.honors, courses: e.courses,
      source: e.source, aiExtracted: !!e.aiExtracted, aiConfidence: e.aiConfidence,
    })),
    counts: {
      workExperiences: works.length,
      projectExperiences: projects.length,
      educations: edus.length,
    },
  });
}

/**
 * 批量同步: 用传入列表替换全部 (传空数组 = 清空该 section)
 * Body: { workExperiences?: [], projectExperiences?: [], educations?: [] }
 * 行为:
 *   - 删掉候选人该 section 全部老行
 *   - 按传入数组顺序重新写 (order 字段自动按 index 排)
 *   - 同步更新 Candidate.workExperiences JSON 字段 (双存过渡)
 */
export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  let user;
  try { user = await requireBusinessUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  let body: any;
  try { body = await req.json(); } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: { id: true, name: true },
  });
  if (!candidate) {
    return NextResponse.json({ ok: false, error: "candidate_not_found" }, { status: 404 });
  }

  // 同步更新: 删老行 + 写新行 (单事务, prisma 4 SQLite 不支持 createMany, 用循环 create)
  try {
    await prisma.$transaction(async (tx) => {
      if (Array.isArray(body.workExperiences)) {
        await tx.workExperience.deleteMany({ where: { candidateId: params.id } });
        for (let i = 0; i < body.workExperiences.length; i++) {
          const w = body.workExperiences[i];
          await tx.workExperience.create({
            data: {
              candidateId: params.id,
              order: i,
              startDate: w.startDate || null,
              endDate: w.endDate || null,
              isCurrent: !!w.isCurrent,
              company: w.company,
              position: w.position || null,
              department: w.department || null,
              location: w.location || null,
              description: w.description || null,
              achievements: w.achievements || null,
              salary: w.salary || null,
              reasonForLeaving: w.reasonForLeaving || null,
              source: w.source || "manual",
              aiExtracted: !!w.aiExtracted,
              aiConfidence: w.aiConfidence || null,
            },
          });
        }
        // v0.7.36: 移除 workExperiences JSON 双存 (迁移已完成 100%, 只写子表)
      }

      if (Array.isArray(body.projectExperiences)) {
        await tx.projectExperience.deleteMany({ where: { candidateId: params.id } });
        for (let i = 0; i < body.projectExperiences.length; i++) {
          const p = body.projectExperiences[i];
          await tx.projectExperience.create({
            data: {
              candidateId: params.id,
              order: i,
              startDate: p.startDate || null,
              endDate: p.endDate || null,
              isCurrent: !!p.isCurrent,
              name: p.name,
              role: p.role || null,
              company: p.company || null,
              industry: p.industry || null,
              description: p.description || null,
              achievements: p.achievements || null,
              techStack: p.techStack || null,
              teamSize: Number.isFinite(Number(p.teamSize)) ? Number(p.teamSize) : null,
              source: p.source || "manual",
              aiExtracted: !!p.aiExtracted,
              aiConfidence: p.aiConfidence || null,
            },
          });
        }
        // v0.7.36: 移除 projectExperiences JSON 双存
      }

      if (Array.isArray(body.educations)) {
        await tx.education.deleteMany({ where: { candidateId: params.id } });
        for (let i = 0; i < body.educations.length; i++) {
          const e = body.educations[i];
          await tx.education.create({
            data: {
              candidateId: params.id,
              order: i,
              startDate: e.startDate || null,
              endDate: e.endDate || null,
              isCurrent: !!e.isCurrent,
              school: e.school,
              degree: e.degree || null,
              major: e.major || null,
              schoolTier: e.schoolTier || null,
              location: e.location || null,
              gpa: e.gpa || null,
              honors: e.honors || null,
              courses: e.courses || null,
              source: e.source || "manual",
              aiExtracted: !!e.aiExtracted,
              aiConfidence: e.aiConfidence || null,
            },
          });
        }
        // v0.7.36: 移除 education JSON 双存
      }
    });
  } catch (e: any) {
    console.error("[resume-sections POST] tx error:", e?.message);
    return NextResponse.json(
      { ok: false, error: "sync_failed", message: e?.message || "同步失败" },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    candidateId: candidate.id,
    syncedAt: new Date().toISOString(),
  });
}
