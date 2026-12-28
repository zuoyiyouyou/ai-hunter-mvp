// 批量岗位适配计算 (2026-11-29)
//
// 用在"列表里给每个人标适配分"的场景 (候选人列表按项目筛选、项目适配排序页)。
// 与详情页的单个计算共用同一套引擎, 口径必须一致 —— 否则会出现"列表 80, 点进去 62"。
//
// 取数按批做: 三段经历/评估一律用 candidateId in [...] 一次捞回, 再在内存里分组,
// 避免 N 个候选人 N 次查询 (200 人时那是 200 次往返)。

import { prisma } from "@/lib/prisma";
import {
  jobRequirementFromProject,
  fitJobWithProfile,
  type JobFitResult,
  type JobRequirement,
  type JobFitCandidate,
} from "@/lib/job-fit";
import { buildTalentProfile } from "@/lib/talent-profile";

export interface ProjectForFit {
  id: string;
  title: string;
  jdText?: string | null;
  jobFunction?: string | null;
  industry?: string | null;
  city?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  /** 2026-12-14: 项目画像 JSON, 参与赛道判定与必备项抽取 */
  profile?: string | null;
}

export interface BatchFitRow {
  candidateId: string;
  fit: JobFitResult;
  overallScore: number | null;
}

/** 从岗位记录派生要求 (供调用方复用, 避免重复派生) */
export function deriveRequirement(project: ProjectForFit): JobRequirement {
  return jobRequirementFromProject({
    title: project.title,
    jdText: project.jdText,
    jobFunction: project.jobFunction,
    industry: project.industry,
    city: project.city,
    salaryMin: project.salaryMin,
    salaryMax: project.salaryMax,
    // 2026-12-14: 项目画像参与赛道判定与必备项抽取 (见 job-fit.ts 注释)
    profile: project.profile,
  });
}

/**
 * 批量算适配分。
 * @returns Map<candidateId, BatchFitRow>  —— 算不出的人不在 Map 里, 调用方按"无分"处理
 */
export async function computeBatchFit(
  candidateIds: string[],
  req: JobRequirement
): Promise<Map<string, BatchFitRow>> {
  const out = new Map<string, BatchFitRow>();
  if (candidateIds.length === 0) return out;

  // 统一按 any[] 收口: prisma 返回的行带 candidateId 等额外字段, 与 Profile*Input 不完全一致,
  // 下游只读业务字段, 逐个映射反而增加维护面
  // 2026-11-30 第二十七轮: 加面试评分, 与详情页/fit 页保持同一口径
  const [cands, works, projects, edus, assessments, interviews]: [any[], any[], any[], any[], any[], any[]] = await Promise.all([
    prisma.candidate.findMany({ where: { id: { in: candidateIds } } }),
    prisma.workExperience.findMany({
      where: { candidateId: { in: candidateIds } },
      orderBy: [{ isCurrent: "desc" }, { startDate: "desc" }],
    }),
    prisma.projectExperience.findMany({ where: { candidateId: { in: candidateIds } }, orderBy: { order: "asc" } }),
    prisma.education.findMany({ where: { candidateId: { in: candidateIds } }, orderBy: { order: "asc" } }),
    prisma.assessment.findMany({ where: { candidateId: { in: candidateIds } }, orderBy: { createdAt: "desc" } }),
    prisma.interviewScore.findMany({ where: { candidateId: { in: candidateIds } }, orderBy: { interviewedAt: "desc" } }),
  ]);

  const byCand = <T extends { candidateId: string }>(list: T[], id: string): T[] =>
    list.filter((x) => x.candidateId === id);

  for (const c of cands) {
    const eduRows = byCand(edus, c.id);
    const workRows = byCand(works, c.id);
    const projRows = byCand(projects, c.id);
    const profile = buildTalentProfile({
      candidate: c,
      educations: eduRows,
      workExperiences: workRows,
      projectExperiences: projRows,
      assessment: assessments.find((a) => a.candidateId === c.id) || null,
      interviewScores: byCand(interviews, c.id),
    });
    const cand: JobFitCandidate = {
      name: c.name,
      currentCompany: c.currentCompany,
      currentPosition: c.currentPosition,
      totalWorkYears: c.totalWorkYears,
      skills: c.skills,
      certifications: c.certifications,
      managementExp: c.managementExp,
      location: c.location,
      expectedSalary: c.expectedSalary,
      educations: eduRows,
      workExperiences: workRows,
      projectExperiences: projRows,
      // 2026-12-14: 结构化经历为空时用原文兜底 (见 JobFitCandidate.rawResumeText 注释)
      rawResumeText: c.rawResumeText,
    };
    out.set(c.id, {
      candidateId: c.id,
      fit: fitJobWithProfile(cand, req, profile.overall),
      overallScore: profile.overall,
    });
  }
  return out;
}
