// AI Hunter · 简历子表迁移状态端点 (v0.7.36 新增)
// GET /api/admin/migration-status
//   返: { total, full, partial, none, jsonFieldsSummary, byCandidate[] }
// 用途: 老板/维护者看 "老 JSON 字段迁到 3 子表" 的进度
// 权限: requireAdmin (admin 才能看)
//
// v0.7.36 决策:
//   - "完整迁移" 定义: workExperiencesV2 + educations 子表都非空
//   - "部分迁移": work 或 edu 之一有数据
//   - "未迁移": 3 子表全空 (但 rawResumeText 有内容, 没解过)
//   - 老 JSON 字段 (workExperiences / projectExperiences / education) 还在 prisma schema (向后兼容)
//   - v0.7.36 起新写只走 3 子表 (resume-sections POST 不再双存)

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let admin;
  try {
    admin = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 总览
  const totalCandidates = await (prisma as any).candidate.count();
  const totalWorkExp = await (prisma as any).workExperience.count();
  const totalProjectExp = await (prisma as any).projectExperience.count();
  const totalEducation = await (prisma as any).education.count();

  // 老 JSON 字段长度统计
  const jsonSummary = await (prisma as any).$queryRawUnsafe(`
    SELECT
      SUM(LENGTH(workExperiences)) as workLen,
      SUM(LENGTH(projectExperiences)) as projectLen,
      SUM(LENGTH(education)) as eduLen,
      SUM(CASE WHEN workExperiences IS NOT NULL AND LENGTH(workExperiences) > 2 THEN 1 ELSE 0 END) as workCands,
      SUM(CASE WHEN projectExperiences IS NOT NULL AND LENGTH(projectExperiences) > 2 THEN 1 ELSE 0 END) as projectCands,
      SUM(CASE WHEN education IS NOT NULL AND LENGTH(education) > 2 THEN 1 ELSE 0 END) as eduCands
    FROM Candidate
  `);

  // 每个候选人迁移状态
  const cands = await (prisma as any).candidate.findMany({
    include: {
      workExperiencesV2: { select: { id: true } },
      educations: { select: { id: true } },
      projectExperiencesV2: { select: { id: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  let full = 0;
  let partial = 0;
  let none = 0;
  const byCandidate = cands.map((c: any) => {
    const w = c.workExperiencesV2.length;
    const e = c.educations.length;
    const pr = c.projectExperiencesV2.length;
    let status: "full" | "partial" | "none";
    if (w > 0 && e > 0) {
      full++;
      status = "full";
    } else if (w > 0 || e > 0) {
      partial++;
      status = "partial";
    } else {
      none++;
      status = "none";
    }
    return {
      id: c.id,
      name: c.name,
      status,
      work: w,
      education: e,
      project: pr,
      createdAt: c.createdAt,
    };
  });

  // 摘要建议
  const recommendations: string[] = [];
  if (none > 0) {
    recommendations.push(`${none} 个候选人 3 子表全空, 可手动跑 scripts/migrate-candidate-resume.mjs --force 重迁`);
  }
  if (full + partial === totalCandidates) {
    recommendations.push("✅ 100% 候选人已迁移 (work+edu 至少有一个), 简历子表路线完成");
  }
  if ((jsonSummary as any).projectCands > 0) {
    recommendations.push(`老 JSON projectExperiences 还有 ${(jsonSummary as any).projectCands} 个候选人有数据, 但子表只 ${totalProjectExp} 行 - 视情况是否补迁`);
  }

  return NextResponse.json({
    ok: true,
    summary: {
      totalCandidates,
      totalWorkExp,
      totalProjectExp,
      totalEducation,
      full,
      partial,
      none,
    },
    jsonFields: {
      workCands: Number((jsonSummary as any).workCands) || 0,
      projectCands: Number((jsonSummary as any).projectCands) || 0,
      eduCands: Number((jsonSummary as any).eduCands) || 0,
      workLenTotal: Number((jsonSummary as any).workLen) || 0,
      projectLenTotal: Number((jsonSummary as any).projectLen) || 0,
      eduLenTotal: Number((jsonSummary as any).eduLen) || 0,
    },
    byCandidate,
    recommendations,
    version: "v0.7.36",
    note: "老 JSON 字段保留 (向后兼容), 但 v0.7.36 起新写只走 3 子表",
  });
}