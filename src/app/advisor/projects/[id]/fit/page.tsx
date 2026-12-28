// AI Hunter · 项目内候选人「岗位适配排序」(2026-11-29)
//
// 为什么要单独一页: 顾问的真实动作是"这个岗位现在有几个人、先看谁", 不是逐个点进候选人详情。
// 原来项目里只有按综合分/时间排的列表, 但综合分高 ≠ 这个岗位对口 (批次 3 实测: 综合分最高的
// 余炜是安全 Java 架构, 对 AI 架构岗适配只有 55)。这一页把适配分放到排序第一位。
//
// 口径与候选人详情页的「岗位适配」卡完全一致 —— 同一个 jobRequirementFromProject + fitJob,
// 不会出现"列表说 80、点进去说 62"的分裂。
//
// 视觉: 设计系统 (PageHeader + Card + DataTable + Tag), 颜色全走 var(--ds-*)。

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getProjectAccess } from "@/lib/project-visibility";
import { buildTalentProfile } from "@/lib/talent-profile";
import { jobRequirementFromProject, fitJobWithProfile, type JobRequirement } from "@/lib/job-fit";
import { PageHeader, Card, CardBody, CardHeader, DataTable, Tag, EmptyState } from "@/components/ds";
import { AddToThisProjectButton } from "./AddToThisProjectButton";
import { ProjectEditButton } from "@/components/ProjectEditButton";

export const dynamic = "force-dynamic";

// 设计系统的 Tag 只有 6 个语义色, 直接映射到语义而不是色名 —— 换主题不会失效
const VERDICT_TONE: Record<string, "ok" | "accent" | "warn" | "danger" | "neutral"> = {
  高度匹配: "ok",
  基本匹配: "accent",
  勉强可行: "warn",
  不匹配: "danger",
  数据不足: "neutral",
};

// 长文本会把表格按内容撑宽、把最右列挤出首屏; 截断 + title 悬浮看全文 (同 offers 页做法)
function clampCell(s: string, max = 12): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

export default async function ProjectFitPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams?: Promise<{ scope?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  // 2026-12-24: 项目只对项目成员可见, 非成员直接 404
  const session = await getSessionFromCookiesAsync().catch(() => null);
  if (!session) redirect("/login");
  const access = await getProjectAccess(session.id, params.id);
  if (!access.exists || !access.canView) notFound();
  const project = await prisma.project.findUnique({ where: { id: params.id } });
  if (!project) notFound();

  // scope=pool: 把 workspace 内全部候选人也拉进来排序。
  // 理由: 招聘的真实动作是"这个岗位, 库里谁最合适", 而不是"只看已经加进项目的那几个人"。
  // 默认仍只看已加入的 (快), 需要时一键切全库。
  const scope = searchParams?.scope === "pool" ? "pool" : "project";
  const POOL_LIMIT = 200;

  const links = await prisma.projectCandidate.findMany({
    where: { projectId: params.id },
    include: { candidate: true },
  });

  const poolCandidates =
    scope === "pool"
      ? await prisma.candidate.findMany({
          where: { workspaceId: project.workspaceId },
          orderBy: { updatedAt: "desc" },
          take: POOL_LIMIT,
        })
      : [];

  const req: JobRequirement = jobRequirementFromProject({
    title: project.title,
    jdText: project.jdText,
    jobFunction: project.jobFunction,
    industry: project.industry,
    city: project.city,
    salaryMin: project.salaryMin,
    salaryMax: project.salaryMax,
    // 2026-12-14: 项目画像参与赛道判定与必备项抽取 (见 job-fit.ts 注释)
    profile: project.profile,
    // v0.8.50.5: 猎头 SOP 职位分析优先于词表猜测
    jobBrief: project.jobBrief,
  });

  const memberIds = new Set(links.map((l) => l.candidateId));
  const ids = Array.from(new Set([...links.map((l) => l.candidateId), ...poolCandidates.map((c) => c.id)]));
  // 统一按 any[] 收口: 空数组分支与 prisma 结果类型不一致, 写死太啰嗦, 下游只读字段
  // 2026-11-30 第二十七轮: 一并取面试评分 —— 详情页与本页必须同一口径,
  // 否则同一个人在两个页面上软技能分数不一致。
  const [works, projects, edus, assessments, interviews]: [any[], any[], any[], any[], any[]] = ids.length
    ? await Promise.all([
        prisma.workExperience.findMany({ where: { candidateId: { in: ids } }, orderBy: [{ isCurrent: "desc" }, { startDate: "desc" }] }),
        prisma.projectExperience.findMany({ where: { candidateId: { in: ids } }, orderBy: { order: "asc" } }),
        prisma.education.findMany({ where: { candidateId: { in: ids } }, orderBy: { order: "asc" } }),
        prisma.assessment.findMany({ where: { candidateId: { in: ids } }, orderBy: { createdAt: "desc" } }),
        prisma.interviewScore.findMany({ where: { candidateId: { in: ids } }, orderBy: { interviewedAt: "desc" } }),
      ])
    : [[], [], [], [], []];

  const byCand = <T extends { candidateId: string }>(list: T[], id: string): T[] =>
    list.filter((x) => x.candidateId === id);
  const latestAssessment = (id: string) => assessments.find((a) => a.candidateId === id) || null;

  // 一行 = 一个人。stage 只有已加入项目的人才有, 未加入的显示为 null (UI 标"未加入")。
  const buildRow = (c: any, stage: string | null, linkId: string | null) => {
    const profile = buildTalentProfile({
      candidate: c,
      educations: byCand(edus, c.id),
      workExperiences: byCand(works, c.id),
      projectExperiences: byCand(projects, c.id),
      assessment: latestAssessment(c.id),
      interviewScores: byCand(interviews, c.id),
    });
    const fit = fitJobWithProfile(
      {
        name: c.name,
        currentCompany: c.currentCompany,
        currentPosition: c.currentPosition,
        totalWorkYears: c.totalWorkYears,
        skills: c.skills,
        certifications: c.certifications,
        managementExp: c.managementExp,
        location: c.location,
        expectedSalary: c.expectedSalary,
        educations: byCand(edus, c.id),
        workExperiences: byCand(works, c.id),
        projectExperiences: byCand(projects, c.id),
        // 2026-12-14: 结构化经历为空时用原文兜底 (见 JobFitCandidate.rawResumeText 注释)
        rawResumeText: c.rawResumeText,
      },
      req,
      profile.overall
    );
    return { key: linkId || `pool-${c.id}`, candidate: c, stage, linked: !!linkId, fit };
  };

  const rows = [
    ...links.map((l) => buildRow(l.candidate, l.stage, l.id)),
    ...poolCandidates.filter((c) => !memberIds.has(c.id)).map((c) => buildRow(c, null, null)),
  ];

  // 适配分降序, 无分的排最后 (null 不参与比较), 同分按综合分降序
  rows.sort((a, b) => {
    const fa = a.fit.fit ?? -1;
    const fb = b.fit.fit ?? -1;
    if (fb !== fa) return fb - fa;
    return (b.fit.overallScore ?? -1) - (a.fit.overallScore ?? -1);
  });

  const scored = rows.filter((r) => r.fit.fit !== null);
  const avg = scored.length ? Math.round(scored.reduce((n, r) => n + (r.fit.fit ?? 0), 0) / scored.length) : null;
  const highCount = rows.filter((r) => r.fit.verdict === "高度匹配").length;

  const metaBits = [
    req.tracks?.length ? `赛道 ${req.tracks.join("/")}` : null,
    req.minYears ? `≥${req.minYears} 年` : null,
    req.minTeamSize ? `带过 ≥${req.minTeamSize} 人` : null,
    req.educationMin ? req.educationMin : null,
    req.locations?.length ? req.locations.join("/") : null,
    req.salaryMaxWan ? `薪资 ≤${req.salaryMaxWan}W` : null,
    req.hardRequirements?.length ? `硬性条件 ${req.hardRequirements.length} 项` : null,
  ].filter(Boolean) as string[];

  return (
    <div className="adv-fit-page">
      <PageHeader
        title="岗位适配排序"
        description={`${project.title} · 按「跟这个岗位有多合」排序，与四维综合分并列展示`}
        breadcrumb={
          <Link href={`/advisor/projects/${project.id}`} className="adv-fit-back">
            ← 返回项目
          </Link>
        }
        actions={
          <div className="adv-fit-scope-row">
            <span className="adv-fit-scope-label">范围</span>
            <Link
              href={`/advisor/projects/${project.id}/fit`}
              className={`ds-btn ds-btn--sm ${scope === "project" ? "ds-btn--primary" : "ds-btn--ghost"}`}
            >
              已加入 ({links.length})
            </Link>
            <Link
              href={`/advisor/projects/${project.id}/fit?scope=pool`}
              className={`ds-btn ds-btn--sm ${scope === "pool" ? "ds-btn--primary" : "ds-btn--ghost"}`}
            >
              {scope === "pool" ? `全库 (${rows.length})` : "看全库"}
            </Link>
            {/* 2026-12-14 (维护者): 这一页也是"职位详情", 原来只有返回, 没有编辑入口 */}
            <ProjectEditButton projectId={project.id} size="sm" />
          </div>
        }
      />

      {/* 口径说明: 让顾问知道这个分是拿什么标准算出来的 */}
      <Card>
        <CardHeader
          title="匹配口径"
          description={req.notes && req.notes.length ? req.notes.join("；") : undefined}
        />
        <CardBody>
          <div className="adv-fit-meta-row">
            {metaBits.length === 0 ? (
              <span className="adv-fit-meta-empty">岗位未填 JD/城市/薪资，按要求无法派生，适配结论仅供参考</span>
            ) : (
              metaBits.map((m) => (
                <Tag key={m} tone="neutral">
                  {m}
                </Tag>
              ))
            )}
          </div>
          <div className="adv-fit-criteria">
            <div>
              <strong>必备项</strong>（缺一项就扣分，覆盖率不足 50% 直接判定不匹配）：
              {req.mustSkills.length ? req.mustSkills.join("、") : "—"}
            </div>
            {req.niceSkills?.length ? (
              <div>
                <strong>加分项</strong>：{req.niceSkills.join("、")}
              </div>
            ) : null}
            {req.hardRequirements?.length ? (
              <div>
                <strong>硬性条件（需人工核对）</strong>：{req.hardRequirements.join("；")}
              </div>
            ) : null}
          </div>
        </CardBody>
      </Card>

      <div className="adv-fit-stats">
        <span>候选人 {rows.length} 人</span>
        {scope === "pool" && <span>· 含库内未加入 {rows.length - links.length} 人</span>}
        <span>·</span>
        <span>已评 {scored.length} 人</span>
        <span>·</span>
        <span>人均适配 {avg ?? "—"} 分</span>
        <span>·</span>
        <span>高度匹配 {highCount} 人</span>
      </div>

      {rows.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState title="这个项目还没有候选人" description="先从候选人池添加，或到 Pipeline 看板推进已有候选人" />
          </CardBody>
        </Card>
      ) : (
        <DataTable
          minWidth={900}
          head={
            <>
              <th>候选人</th>
              <th>适配</th>
              <th>结论</th>
              <th>四维综合</th>
              <th>必备项</th>
              <th>主要缺口</th>
              <th>来源</th>
            </>
          }
          footer={`共 ${rows.length} 人 · 适配分为确定性计算，同一岗位同一人每次结果一致`}
        >
          {rows.map((r) => {
            const meta = [r.candidate.currentPosition, r.candidate.currentCompany, r.candidate.totalWorkYears ? `${r.candidate.totalWorkYears} 年` : null]
              .filter(Boolean)
              .join(" · ") || "—";
            const gapsText = r.fit.gaps.length ? r.fit.gaps.slice(0, 2).join("；") : "—";
            return (
              <tr key={r.key}>
                <td data-label="候选人">
                  <Link
                    href={`/advisor/candidates/${r.candidate.id}`}
                    className="adv-fit-cand-link"
                    title={r.candidate.name || "未命名"}
                  >
                    {clampCell(r.candidate.name || "未命名")}
                  </Link>
                  <div className="adv-fit-cand-meta" title={meta}>
                    {clampCell(meta)}
                  </div>
                </td>
                <td data-label="适配">
                  <span className="adv-fit-score">{r.fit.fit ?? "—"}</span>
                </td>
                <td data-label="结论">
                  <Tag tone={VERDICT_TONE[r.fit.verdict] || "neutral"}>{r.fit.verdict}</Tag>
                  {r.fit.capped ? (
                    <div className="adv-fit-capped">已封顶</div>
                  ) : null}
                </td>
                <td data-label="四维综合">{r.fit.overallScore ?? "—"}</td>
                <td data-label="必备项">
                  {r.fit.mustHit.length}/{r.fit.mustHit.length + r.fit.mustMiss.length}
                </td>
                <td data-label="主要缺口" className="adv-fit-gaps" title={gapsText}>
                  {clampCell(gapsText)}
                </td>
                <td data-label="来源">
                  {r.linked ? (
                    <Tag tone="neutral" size="sm">{r.stage || "已加入"}</Tag>
                  ) : (
                    // 2026-12-14 (外部 Agent 反馈): 原来这里只有一个「库内未加入」标签,
                    // 没有任何可点的入口 ⇒ 「这一步卡住, 加不进去」。补一个直接加入本项目的按钮。
                    <span className="pg-row adv-fit-source-row">
                      <Tag tone="info" size="sm">库内未加入</Tag>
                      <AddToThisProjectButton
                        candidateId={r.candidate.id}
                        candidateName={r.candidate.name || undefined}
                        projectId={project.id}
                        projectTitle={project.title}
                      />
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </DataTable>
      )}
    </div>
  );
}
