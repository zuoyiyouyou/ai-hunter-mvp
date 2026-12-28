// AI Hunter · 候选人岗位适配 (服务端装载, 2026-11-29)
//
// 为什么放在服务端而不是客户端算: 岗位适配需要读候选人三段经历的完整描述
// (工作/项目/教育) + 岗位 JD, 这些数据本来就在同一个请求里能拿到, 没必要再走一次 API,
// 也不用把这些长文本塞进客户端 bundle。
//
// 取哪个岗位: 候选人可能同时投多个项目。这里取"最近加入的那个有 JD 的项目" ——
// 没有 JD 的岗位派生不出要求, 算出来的适配分没有解释力, 不如不显示。

import { prisma } from "@/lib/prisma";
import {
  jobRequirementFromProject,
  fitJobWithProfile,
  type JobFitCandidate,
  type JobFitWithProfile,
  type JobRequirement,
} from "@/lib/job-fit";

export interface CandidateJobFit {
  fit: JobFitWithProfile;
  req: JobRequirement;
  projectId: string;
  projectTitle: string;
  /** 该候选人一共加入了几个项目 (UI 上提示"还有 N 个岗位可评估") */
  projectCount: number;
}

export async function getJobFitForCandidate(
  dbCandidate: any,
  overallScore: number | null,
  preferredProjectId?: string
): Promise<CandidateJobFit | null> {
  try {
    const links = await prisma.projectCandidate.findMany({
      where: { candidateId: dbCandidate.id },
      orderBy: { createdAt: "desc" },
      // 2026-12-18: 原来是 6 —— 页面项目列表是全量的, 超过 6 个项目时选第 7 个会被忽略
      take: 50,
      include: {
        project: {
          select: {
            id: true,
            title: true,
            jdText: true,
            jobFunction: true,
            industry: true,
            city: true,
            salaryMin: true,
            salaryMax: true,
            // v0.8.50.5: 补齐 profile / jobBrief —— 原来 select 里没有 profile,
            //   传的是 undefined, 画像其实从未参与候选人详情的适配计算
            profile: true,
            jobBrief: true,
          },
        },
      },
    });
    if (links.length === 0) return null;

    // 2026-12-18: 顾问在页面上选过项目 (?projectId=) 就按他选的算 —— 原来只算"最近加入的有 JD 项目",
    //   与页面顶部项目卡显示的不是同一个项目, 多个项目时两边对不上。
    const preferred = preferredProjectId
      ? links.find((l) => l.projectId === preferredProjectId)
      : undefined;
    // 优先有 JD 的项目: 没 JD 的岗位派生出的要求太单薄, 结论没有解释力
    const picked =
      preferred ||
      links.find((l) => String(l.project?.jdText || "").trim().length > 0) ||
      links[0];
    const project = picked.project;
    if (!project) return null;

    const [educations, workExperiences, projectExperiences] = await Promise.all([
      prisma.education.findMany({ where: { candidateId: dbCandidate.id }, orderBy: { order: "asc" } }).catch(() => [] as any[]),
      prisma.workExperience
        .findMany({ where: { candidateId: dbCandidate.id }, orderBy: [{ isCurrent: "desc" }, { startDate: "desc" }] })
        .catch(() => [] as any[]),
      prisma.projectExperience.findMany({ where: { candidateId: dbCandidate.id }, orderBy: { order: "asc" } }).catch(() => [] as any[]),
    ]);

    const cand: JobFitCandidate = {
      name: dbCandidate.name,
      currentCompany: dbCandidate.currentCompany,
      currentPosition: dbCandidate.currentPosition,
      totalWorkYears: dbCandidate.totalWorkYears,
      skills: dbCandidate.skills,
      certifications: dbCandidate.certifications,
      managementExp: dbCandidate.managementExp,
      location: dbCandidate.location,
      expectedSalary: dbCandidate.expectedSalary,
      educations,
      workExperiences,
      projectExperiences,
      // 2026-12-14: 结构化经历为空时用原文兜底 (见 JobFitCandidate.rawResumeText 注释)
      rawResumeText: (dbCandidate as any).rawResumeText,
    };

    const req = jobRequirementFromProject({
      title: project.title,
      jdText: project.jdText,
      jobFunction: project.jobFunction,
      industry: project.industry,
      city: project.city,
      salaryMin: project.salaryMin,
      salaryMax: project.salaryMax,
      // 2026-12-14: 项目画像参与赛道判定与必备项抽取 (见 job-fit.ts 注释)
      profile: (project as any).profile,
      // v0.8.50.5: SOP 职位分析
      jobBrief: (project as any).jobBrief,
    });

    return {
      fit: fitJobWithProfile(cand, req, overallScore),
      req,
      projectId: project.id,
      projectTitle: project.title,
      projectCount: links.length,
    };
  } catch (e: any) {
    // 适配算不出来不该让整页 500 —— 画像卡照常展示
    console.warn("[job-fit] 候选人岗位适配装载失败:", e?.message);
    return null;
  }
}
