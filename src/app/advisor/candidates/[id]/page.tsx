import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { Button } from "@/components/ds";
import { buildTalentProfile } from "@/lib/talent-profile";
// skills 列有 JSON 串/逗号串/斜杠串多种写法; 原来直接 split(",") 会把 JSON 串
// 显示成 ["Java" 这种带引号方括号的假标签
import { parseStringList } from "@/lib/ingest-fields";
import { getJobFitForCandidate } from "@/lib/server/job-fit-for-candidate";
import TalentProfileCard from "./TalentProfileCard";
import JobFitCard from "./JobFitCard";
// 2026-12-10: 重复检查卡 (查重放在人选页上, 由顾问主动发起)
import DuplicateCheckCard from "./DuplicateCheckCard";
import type { Candidate, CandidateStage } from "@/lib/data";
import { ResumeRedactorTrigger } from "@/components/ResumeRedactor";
import { ResumeOcrTrigger } from "@/components/ResumeOcr";
import { ProjectProgressSection, CandidatePreferencesSection } from "./DetailSections";
import { AttachmentSection } from "./AttachmentSection";
import { AutoRegenerateProfileToggle } from "./AutoRegenerateProfileToggle";
import { InterviewSection, type Interview } from "./InterviewSection";
import InterviewScorePanel from "./InterviewScorePanel";
import InterviewEvaluationPanel, { type EvaluationView } from "./InterviewEvaluationPanel";
import { ResumeSubSections } from "./ResumeSubSections";
// 2026-12-21: 右栏「沟通记录」卡改为可录入 (client 面板) + 最近 20 条沟通
import { CommunicationPanel, type CommItem } from "./CommunicationPanel";
// 2026-12-14: 详情页原有两处「加入项目」—— banner 旁 (AddToProjectInline) 与
// 「跟进顾问」旁的旧 ClaimButton。同一页两个一模一样的按钮会让人以为功能不同,
// 只保留 banner 旁那处 (正是维护者指着说"没有按钮"的位置)。
import { AddToProjectInline } from "./AddToProjectInline";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { getScopedUserIds } from "@/lib/admin-auth";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getProjectProgressServer, type ProjectProgress } from "@/lib/server/project-progress";
import { Tag, STAGE_TAG_COLOR } from "@/components/ui/Tag";
import { PREFERENCE_DIMENSION_LABELS, type PreferenceDimension } from "@/lib/preference-schema";
import { OUTCOME_LABELS } from "@/lib/outcome";

export const dynamic = "force-dynamic";

// v0.7.9: 查询候选人当前 active offer (锁定提示)
async function getActiveOffer(candidateId: string) {
  try {
    const offer = await prisma.offer.findFirst({
      where: {
        candidateId,
        status: { in: ["draft", "issued", "accepted"] },
      },
      include: { project: { select: { id: true, title: true } } },
      orderBy: { createdAt: "desc" },
    });
    return offer;
  } catch {
    return null;
  }
}

// 2026-11-27: 四维人才画像数据装载 — 教育 / 工作 / 项目经历 + 最近一次评估
// 2026-11-30 第二十七轮: 加入面试评分。四个软技能指标 (协作/抗压/创新/文化契合)
//   有了面试分就从 inferred 升级为 measured, 这是职业特质维度唯一能摆脱简历关键词的办法。
//   没有面试记录时 interviewerScores 为空数组, 画像行为与旧版完全一致。
// 说明: 任一类数据缺失都不影响其它维度, 全链路 try 兜底 (失败降级为空数组)
async function getTalentProfile(dbCandidate: any) {
  const candidateId = dbCandidate.id;
  const [educations, workExperiences, projectExperiences, assessment, interviewScores] = await Promise.all([
    prisma.education
      .findMany({ where: { candidateId }, orderBy: { order: "asc" } })
      .catch(() => [] as any[]),
    prisma.workExperience
      .findMany({ where: { candidateId }, orderBy: [{ isCurrent: "desc" }, { startDate: "desc" }] })
      .catch(() => [] as any[]),
    prisma.projectExperience
      .findMany({ where: { candidateId }, orderBy: { order: "asc" } })
      .catch(() => [] as any[]),
    prisma.assessment
      .findFirst({ where: { candidateId }, orderBy: { createdAt: "desc" } })
      .catch(() => null),
    prisma.interviewScore
      .findMany({ where: { candidateId }, orderBy: { interviewedAt: "desc" } })
      .catch(() => [] as any[]),
  ]);
  const profile = buildTalentProfile({
    candidate: dbCandidate,
    educations,
    workExperiences,
    projectExperiences,
    assessment,
    interviewScores,
  });
  // 2026-11-30 第三十轮: 一并返回面试评分, 供页面渲染历史列表。
  // 复用同一次查询 —— 页面不需要为了显示列表再查一遍库。
  // 2026-12-19: 同时返回三张简历子表, 供详情页 SSR 直接渲染「简历经历」(不再先显示 0 条)。
  return { profile, interviewScores, educations, workExperiences, projectExperiences };
}

// 2026-12-19: 面试表 JSON 字段反序列化 (与 /api/admin/candidates/[id]/interviews 返回口径一致)
function parseJsonSafe(v: any, fallback: any) {
  if (!v) return fallback;
  try {
    return JSON.parse(v);
  } catch {
    return fallback;
  }
}

const STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  recommended: "已推荐",
  screened: "已沟通",
  interview: "面试中",
  negotiating: "谈薪",
  offer: "Offer",
  hired: "已入职",
};

// v0.7.53: STAGE_COLOR 已被 Tag 组件 STAGE_TAG_COLOR 预设取代 (5 色系统: blue/orange/red/green/gray)

// 2026-12-21: Candidate.status (active/passive/interviewing/offered/placed/archived) → 顶部阶段标签
// 不再写死 stage: "sourced" / active: true, 否则顶部永远显示「已寻访 + 活跃」。
const STATUS_TO_STAGE: Record<string, CandidateStage> = {
  active: "sourced",
  passive: "sourced",
  interviewing: "interview",
  offered: "offer",
  placed: "hired",
  archived: "sourced",
};

/** v0.7.23: 把 prisma Candidate 转成 mock Candidate 形状, 让 computeMatch / UI 字段都能复用 */
function dbCandidateToMock(c: any): Candidate {
  const status = typeof c.status === "string" ? c.status : "";
  const knownStatus = Object.prototype.hasOwnProperty.call(STATUS_TO_STAGE, status);
  const stage: CandidateStage = knownStatus ? STATUS_TO_STAGE[status] : "sourced";
  return {
    id: c.id,
    name: c.name,
    title: c.currentPosition || "—",
    years: c.totalWorkYears ?? 0,
    level: c.currentLevel || "—",
    location: c.location || "",
    currentCompany: c.currentCompany || "",
    currentLevel: c.currentLevel || "",
    expectedSalary: c.expectedSalary ? `${c.expectedSalary}W` : "面议",
    aiScore: 75,
    matchScore: 75,
    stage,
    tags: parseStringList(c.skills).slice(0, 10),
    // v2 (2026-11-26): 头像兜底色统一为全局唯一强调色(登录页原生蓝)
    avatar: "var(--ds-accent)",
    initials: (c.name || "?").slice(0, 1),
    ownerId: c.ownerId,
    clientTag: "PS" as const,
    clientName: "未分配",
    position: c.currentPosition || "—",
    lastContact: c.updatedAt ? new Date(c.updatedAt).toLocaleDateString("zh-CN") : "—",
    // 活跃 = 非归档 / 非看机会 / 非未知状态
    active: knownStatus && status !== "archived" && status !== "passive",
    rawResumeText: c.rawResumeText ?? undefined,
    phone: c.phone ?? undefined,
    email: c.email ?? undefined,
  };
}

export default async function CandidateDetailPage(props: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ projectId?: string }>;
}) {
  const params = await props.params;
  const sp = (await props.searchParams) ?? {};
  const me = await getSessionFromCookiesAsync();
  // 2026-11-26 strict: 生产环境无有效 HMAC session ⇒ 跳登录
  if (!me) redirect("/login?from=/advisor/candidates");
  const scopedIds = await getScopedUserIds(me.id);
  const where = scopedIds
    ? { id: params.id, ownerId: { in: scopedIds } }
    : { id: params.id };

  const dbCandidate = await prisma.candidate.findFirst({ where });
  if (!dbCandidate) notFound();

  // 2026-12-28 品聘借鉴 第 1 项: 记录「我的最近浏览」(按 userId + candidateId upsert, 失败不阻塞详情页)
  try {
    const viewerRow = await prisma.user.findUnique({ where: { id: me.id }, select: { workspaceId: true } });
    const viewWorkspaceId = viewerRow?.workspaceId ?? (await resolveDefaultWorkspaceId());
    await prisma.candidateView.upsert({
      where: { userId_candidateId: { userId: me.id, candidateId: dbCandidate.id } },
      update: { viewedAt: new Date() },
      create: { workspaceId: viewWorkspaceId, userId: me.id, candidateId: dbCandidate.id },
    });
  } catch {
    // 浏览记录失败不影响详情页渲染
  }

  // 2026-11-30 第十七轮: keep-both 去重时写的 mergedFromCandidateId / dedupedAt 原先只写不读,
  // 详情页看不出"这条是重复导入产生的", 顾问会以为候选人凭空多了一条 (第十七轮审计发现)。
  let mergedFrom: { id: string; name: string } | null = null;
  if (dbCandidate.mergedFromCandidateId) {
    try {
      const src = await prisma.candidate.findUnique({
        where: { id: dbCandidate.mergedFromCandidateId },
        select: { id: true, name: true },
      });
      if (src) mergedFrom = src;
    } catch {
      // 原记录可能已被彻底删除 —— 提示仍然要给, 只是不带名字
    }
  }

  const candidate = dbCandidateToMock(dbCandidate);
  const c = candidate as any;
  const { profile: talentProfile, interviewScores, educations, workExperiences, projectExperiences } = await getTalentProfile(dbCandidate);
  // 2026-11-29: 岗位适配 (与四维画像并列的两个问题: 人有多强 / 有多合)
  // 2026-12-18: 支持 ?projectId= 指定看哪个项目的适配 (多项目时卡内切换)
  const jobFit = await getJobFitForCandidate(dbCandidate, talentProfile.overall, sp.projectId);
  const activeOffer = await getActiveOffer(dbCandidate.id);
  // v0.7.40: server 端预加载 (修"加载中" bug)
  const initialProjectProgress: ProjectProgress[] = await getProjectProgressServer(dbCandidate.id);

  // 2026-12-22: 候选人所有项目都已终结(无进行中阶段)且有结局时, banner 用结局标签(客户淘汰/候选人拒绝)替代阶段标签
  const terminalOutcome = (() => {
    const ACTIVE_STAGES = new Set(["sourced", "recommended", "screened", "interview", "negotiating", "offered", "hired", "onJob"]);
    if (!initialProjectProgress.length) return null;
    if (initialProjectProgress.some((p) => ACTIVE_STAGES.has(p.currentStage))) return null;
    return initialProjectProgress.find((p) => p.outcome)?.outcome || null;
  })();
  const OUTCOME_BANNER_COLOR: Record<string, "red" | "orange" | "green" | "gray"> = {
    client_rejected: "red",
    candidate_declined: "orange",
    passed_waiting_interview: "green",
    other: "gray",
  };
  // 2026-12-17: 面试纪要 AI 评估历史 (最近 10 条)。表刚加, 老环境未迁移时降级为空数组, 不影响页面。
  let initialEvaluations: EvaluationView[] = [];
  try {
    const rows = await (prisma as any).interviewEvaluation.findMany({
      where: { candidateId: dbCandidate.id },
      orderBy: { createdAt: "desc" },
      take: 10,
    });
    initialEvaluations = rows.map((row: any) => {
      let result: any = null;
      try {
        result = JSON.parse(row.result);
      } catch {
        result = null;
      }
      return {
        id: row.id,
        round: row.round ?? 1,
        projectId: row.projectId ?? null,
        notes: row.notes || "",
        result,
        overallScore: row.overallScore ?? null,
        recommendation: row.recommendation ?? null,
        appliedScoreId: row.appliedScoreId ?? null,
        createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt || ""),
      };
    });
  } catch {
    initialEvaluations = [];
  }

  // 2026-12-17: 评估面板的「关联项目」选项 = 候选人在跟的项目在前 + 本 workspace 在招项目。
  //   只列候选人已加入的 ProjectCandidate 不够: 被推荐到某职位但还没加进项目的人,
  //   下拉会是空的, 拿不到职位分析 (jobBrief) 就没法逐条对硬性条件。
  const projectOptions: { id: string; title: string }[] = initialProjectProgress.map((p) => ({
    id: p.projectId,
    title: p.projectTitle,
  }));
  try {
    // 2026-12-24: 关联项目下拉只列当前用户可见的项目
    const { visibleProjectWhere } = await import("@/lib/project-visibility");
    const activeProjects = await prisma.project.findMany({
      where: {
        workspaceId: dbCandidate.workspaceId,
        status: "active",
        ...(await visibleProjectWhere(me.id)),
      },
      select: { id: true, title: true },
      orderBy: { updatedAt: "desc" },
      take: 100,
    });
    for (const p of activeProjects) {
      if (!projectOptions.some((x) => x.id === p.id)) projectOptions.push({ id: p.id, title: p.title });
    }
  } catch {
    // 查不到就只用候选人已关联项目
  }
  // 2026-12-19 (详情页改版): 所有「原先要点开才加载」的块都改成服务端预取
  //   1) 简历 3 子表 (简历经历)
  const initialWorks = workExperiences.map((w: any) => ({
    id: w.id,
    order: w.order ?? 0,
    startDate: w.startDate ?? undefined,
    endDate: w.endDate ?? undefined,
    isCurrent: Boolean(w.isCurrent),
    company: w.company,
    position: w.position ?? undefined,
    department: w.department ?? undefined,
    location: w.location ?? undefined,
    description: w.description ?? undefined,
    achievements: w.achievements ?? undefined,
  }));
  const initialProjects = projectExperiences.map((p: any) => ({
    id: p.id,
    order: p.order ?? 0,
    startDate: p.startDate ?? undefined,
    endDate: p.endDate ?? undefined,
    isCurrent: Boolean(p.isCurrent),
    name: p.name,
    role: p.role ?? undefined,
    company: p.company ?? undefined,
    industry: p.industry ?? undefined,
    description: p.description ?? undefined,
    achievements: p.achievements ?? undefined,
    techStack: p.techStack ?? undefined,
    teamSize: p.teamSize ?? undefined,
  }));
  const initialEdus = educations.map((e: any) => ({
    id: e.id,
    order: e.order ?? 0,
    startDate: e.startDate ?? undefined,
    endDate: e.endDate ?? undefined,
    isCurrent: Boolean(e.isCurrent),
    school: e.school,
    degree: e.degree ?? undefined,
    major: e.major ?? undefined,
    schoolTier: e.schoolTier ?? undefined,
    location: e.location ?? undefined,
    gpa: e.gpa ?? undefined,
    honors: e.honors ?? undefined,
  }));

  //   2) 面试记录 (默认展开, 不再先点「展开面试」)
  let initialInterviews: Interview[] = [];
  try {
    const rows = await (prisma as any).interview.findMany({
      where: { projectCandidate: { candidateId: dbCandidate.id } },
      orderBy: [{ scheduledAt: "desc" }],
      include: {
        projectCandidate: {
          select: {
            id: true,
            projectId: true,
            stage: true,
            project: { select: { id: true, title: true } },
          },
        },
      },
    });
    initialInterviews = rows.map((iv: any) => ({
      id: iv.id,
      projectCandidateId: iv.projectCandidateId,
      projectId: iv.projectCandidate?.projectId,
      projectTitle: iv.projectCandidate?.project?.title,
      candidateStage: iv.projectCandidate?.stage,
      round: iv.round,
      type: iv.type,
      scheduledAt: iv.scheduledAt instanceof Date ? iv.scheduledAt.toISOString() : String(iv.scheduledAt),
      durationMin: iv.durationMin,
      location: iv.location ?? undefined,
      interviewerIds: parseJsonSafe(iv.interviewerIds, []),
      feedback: iv.feedback ?? undefined,
      score: iv.score ?? undefined,
      recommendation: iv.recommendation ?? undefined,
      dimensions: parseJsonSafe(iv.dimensions, {}),
      status: iv.status,
    }));
  } catch {
    initialInterviews = [];
  }

  //   3) 候选人偏好 (求职意向与偏好卡内, 不再显示「加载中...」)
  let initialPreferences: {
    id: string;
    dimension: string;
    value: string;
    confidence: number;
    evidence: string | null;
    sourceCommunicationId: string | null;
    source: string;
    label?: string;
  }[] = [];
  try {
    const rows = await (prisma as any).candidatePreference.findMany({
      where: { candidateId: dbCandidate.id },
      orderBy: { dimension: "asc" },
    });
    initialPreferences = rows.map((r: any) => ({
      id: r.id,
      dimension: r.dimension,
      value: r.value,
      confidence: r.confidence,
      evidence: r.evidence ?? null,
      sourceCommunicationId: r.sourceCommunicationId ?? null,
      source: r.source,
      label: PREFERENCE_DIMENSION_LABELS[r.dimension as PreferenceDimension] ?? r.dimension,
    }));
  } catch {
    initialPreferences = [];
  }

  //   4) 附件总数 (右栏附件折叠时标题也显示总件数)
  let attachmentCount = 0;
  try {
    attachmentCount = await prisma.candidateAttachment.count({ where: { candidateId: dbCandidate.id } });
  } catch {
    attachmentCount = 0;
  }

  //   5) 跟进顾问姓名 (右栏跟进信息卡显示人名, 不直接抛 u-9 这种内部 id)
  let ownerName: string | null = null;
  try {
    if (dbCandidate.ownerId) {
      const owner = await prisma.user.findUnique({
        where: { id: dbCandidate.ownerId },
        select: { id: true, name: true },
      });
      ownerName = owner?.name || null;
    }
  } catch {
    ownerName = null;
  }
  let originalOwnerName: string | null = null;
  if (dbCandidate.originalOwnerId && dbCandidate.originalOwnerId !== dbCandidate.ownerId) {
    try {
      const o = await prisma.user.findUnique({
        where: { id: dbCandidate.originalOwnerId },
        select: { id: true, name: true },
      });
      originalOwnerName = o?.name || null;
    } catch {
      originalOwnerName = null;
    }
  }

  // v0.7.40 P1-3 sidebar: server 端查沟通记录 (取最近 20 条给右栏面板, lastComm 取最新一条给顶部 banner 与跟进信息)
  let lastComm: { content: string; occurredAt: Date; subject: string | null } | null = null;
  let comms: CommItem[] = [];
  try {
    const rows = await (prisma as any).communication.findMany({
      where: { candidateId: dbCandidate.id },
      orderBy: [{ occurredAt: "desc" }, { createdAt: "desc" }],
      take: 20,
      select: {
        id: true, type: true, subject: true, content: true, occurredAt: true,
        projectId: true, stage: true, project: { select: { title: true } },
      },
    });
    comms = rows.map((r: any) => ({
      id: r.id,
      type: r.type || "call",
      subject: r.subject ?? null,
      content: r.content || "",
      occurredAt: r.occurredAt instanceof Date ? r.occurredAt.toISOString() : String(r.occurredAt || ""),
      projectId: r.projectId ?? null,
      projectTitle: r.project?.title ?? null,
      stage: r.stage ?? null,
    }));
    if (rows[0]) {
      lastComm = {
        content: rows[0].content || "—",
        occurredAt: rows[0].occurredAt,
        subject: rows[0].subject,
      };
    }
  } catch {
    // 静默失败, sidebar 显示"暂无沟通记录"
  }

  // v0.7.40 P1-3 sidebar: server 端查推荐职位 (从 Project 拿, 按 priority 排序, 取前 3)
  let recommendedProjects: { id: string; title: string; client: string; salary: string }[] = [];
  try {
    const { visibleProjectWhere } = await import("@/lib/project-visibility");
    const projects = await prisma.project.findMany({
      where: { status: "active", ...(await visibleProjectWhere(me.id)) },
      orderBy: [{ createdAt: "desc" }],
      take: 3,
      include: { client: { select: { name: true } } },
    });
    recommendedProjects = projects.map((p) => {
      const min = p.salaryMin ? `${p.salaryMin}W` : "";
      const max = p.salaryMax ? `${p.salaryMax}W` : "";
      const salary = min && max ? `${min}-${max}` : min || max || "面议";
      return {
        id: p.id,
        title: p.title,
        client: p.client?.name || "—",
        salary,
      };
    });
  } catch {
    // 静默
  }

  return (
    <div className="v740-page-grid">
      {/* ============ 左侧 main ============ */}
      <div className="v740-main">
        {/* 顶部导航 */}
        <div className="cand-detail-nav">
          <Link href="/advisor/candidates" className="cand-detail-back">
            ← 返回候选人列表
          </Link>
          <span className="cand-detail-dot">·</span>
          <span className="cand-detail-sub">候选人详情</span>
        </div>

        {/* 1. 顶部 banner: 姓名 / 阶段 / 已加入项目 / 加入项目 / 主操作 */}
        <section aria-label="候选人概览">
          <div className="ds-card cand-detail-card">
            <div className="v740-banner">
              <div className="v740-banner-avatar">{c.initials}</div>
              <div className="v740-banner-info">
                <div className="v740-banner-name-row">
                  <h1>{c.name}</h1>
                  {terminalOutcome ? (
                    <Tag color={OUTCOME_BANNER_COLOR[terminalOutcome] || "gray"}>
                      {OUTCOME_LABELS[terminalOutcome] || terminalOutcome}
                    </Tag>
                  ) : (
                    <Tag color={STAGE_TAG_COLOR[c.stage] || "gray"}>{STAGE_LABEL[c.stage]}</Tag>
                  )}
                  {c.active && <Tag color="green">活跃</Tag>}
                  {dbCandidate.candidateType === "cc" ? <Tag color="blue">CC 候选人</Tag> : null}
                  {dbCandidate.candidateType === "talent" ? <Tag color="orange">优质人才</Tag> : null}
                </div>
                <div className="v740-banner-role">
                  {c.title} · {c.years} 年 · {c.level}
                </div>
                <div className="v740-banner-meta">
                  {c.currentCompany} · {c.currentLevel} · 期望 {c.expectedSalary} · {c.location}
                </div>
                {/* v0.7.40 v2.3: 已加入 N 个项目提示 (画像匹配前提) */}
                <div className="v740-banner-meta cand-detail-banner-meta">
                  <span
                    className="cand-detail-badge"
                  >
                    已加入 {initialProjectProgress.length} 个项目
                  </span>
                  {/* 2026-12-14 (维护者): 「以这位为例, 两个页面都没有 加入项目 的按钮」
                      —— 数字旁边直接给按钮, 看到"0 个项目"就能立刻加, 不用往页面底下翻。 */}
                  <AddToProjectInline
                    candidateId={dbCandidate.id}
                    candidateName={dbCandidate.name}
                    variant="primary"
                    size="sm"
                    label="加入项目"
                  />
                  <span className="dot">·</span>
                  <span className="cand-detail-fs3">画像匹配按项目视角动态计算</span>
                </div>
              </div>
            </div>

            {/* 主操作按钮 (原「加为好友/收藏/下载简历」一直是灰色「即将开放」占位, 已删除) */}
            <div className="v740-actions">
              {c.phone ? (
                <a href={`tel:${c.phone}`} className="ds-btn ds-btn--primary ds-btn--md">
                  拨打电话
                </a>
              ) : (
                <Button variant="primary" disabled>
                  拨打电话
                </Button>
              )}
              <Link
                href={`/interview/new?candidateId=${encodeURIComponent(dbCandidate.id)}`}
                className="ds-btn ds-btn--default ds-btn--md"
              >
                安排面试
              </Link>
              <Link
                href={`/fcg-recommend/new?candidateId=${encodeURIComponent(dbCandidate.id)}${
                  (jobFit?.projectId || initialProjectProgress[0]?.projectId)
                    ? `&projectId=${encodeURIComponent(jobFit?.projectId || initialProjectProgress[0]!.projectId)}`
                    : ""
                }`}
                className="ds-btn ds-btn--default ds-btn--md"
              >
                推荐报告
              </Link>
            </div>

            {/* 沟通记录 banner */}
            <div className="v740-comm-banner v740-comm-banner--flat">
              <span className="cand-detail-comm-dot" />
              <span>
                <strong>沟通记录</strong>: {lastComm ? (
                  <>
                    {c.name} {Math.floor((Date.now() - new Date(lastComm.occurredAt).getTime()) / 86400000)} 天前
                    回复 <em>"{lastComm.content}"</em>
                  </>
                ) : (
                  <>暂无沟通记录</>
                )}
              </span>
            </div>
          </div>

          {/* Offer 锁定提示：琥珀浅底 + 深琥珀字, 走语义色 token */}
          {activeOffer && (
            <div className="v740-comm-banner cand-detail-mb">
              <div className="cand-detail-lock-row">
                <div className="cand-detail-lock-title">候选人已被锁定</div>
                <Tag color={activeOffer.status === "draft" ? "gray" : activeOffer.status === "issued" ? "orange" : "green"}>
                  {activeOffer.status === "draft"
                    ? "Offer 草稿"
                    : activeOffer.status === "issued"
                      ? "已发 Offer"
                      : "已接受 Offer"}
                </Tag>
                <div className="cand-detail-lock-msg">
                  该候选人当前在项目「{activeOffer.project?.title || activeOffer.projectId}」处于{" "}
                  {activeOffer.status} 状态, 无法加入其他项目。需要先关闭该 Offer。
                </div>
                <div className="cand-detail-lock-code">
                  Offer 编号 <code>{activeOffer.id.slice(0, 12)}</code>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* 2. 联系方式 (左侧第一块) */}
        <section id="section-contact" aria-label="联系方式" className="ds-card h-fade-up cand-detail-section">
          <div className="ds-card__bd">
            <div className="v740-section-tag">
              <h2>联系方式</h2>
              <span className="sub">{c.phone ? "已填写" : "未填写"}</span>
            </div>
            <dl className="v740-info-grid">
              <dt>手机</dt>
              <dd>{c.phone || "—"}</dd>
              <dt>邮箱</dt>
              <dd>{c.email || "—"}</dd>
              <dt>微信</dt>
              <dd>{(dbCandidate as any).wechat || "—"}</dd>
              <dt>LinkedIn</dt>
              <dd>{(dbCandidate as any).linkedin || "—"}</dd>
            </dl>
          </div>
        </section>

        {/* 3. 岗位适配 (独立成卡, 不再嵌套在四维人才画像卡内) */}
        <section id="section-fit" aria-label="岗位适配">
          {jobFit ? (
            <JobFitCard
              fit={jobFit.fit}
              req={jobFit.req}
              projectTitle={jobFit.projectTitle}
              projectId={jobFit.projectId}
              projects={initialProjectProgress.map((p) => ({
                projectId: p.projectId,
                projectTitle: p.projectTitle,
                stageLabel: p.currentStageLabel,
                updatedAt: p.updatedAt,
              }))}
            />
          ) : (
            <div className="ds-card h-fade-up cand-detail-card-pad">
              <div className="v740-section-tag">
                <h2>岗位适配</h2>
              </div>
              <div className="cand-detail-empty-note">
                {initialProjectProgress.length === 0
                  ? "该候选人尚未加入任何项目 · 加入项目后按项目视角计算岗位适配 (四维画像不含项目匹配维度)"
                  : "暂无可评估的岗位信息 (项目暂无职位分析 / JD)"}
              </div>
            </div>
          )}
        </section>

        {/* 4. 项目进展 (保留既有锚点 id=section-progress) */}
        <ProjectProgressSection
          candidateId={c.id}
          candidateName={c.name}
          initialProjects={initialProjectProgress}
        />

        {/* 5. 面试 (服务端预取, 默认展开; 保留既有锚点 id=section-interview) */}
        <InterviewSection candidateId={c.id} initialInterviews={initialInterviews} />

        {/* 6. 面试纪要 AI 评估 (保留既有锚点 id=section-interview-evaluation) */}
        <section id="section-interview-evaluation" aria-label="面试纪要 AI 评估">
          <InterviewEvaluationPanel
            candidateId={c.id}
            projects={projectOptions}
            initialEvaluations={initialEvaluations}
          />
        </section>

        {/* 7. 面试分项评分 (保留既有锚点 id=section-interview-score) */}
        <InterviewScorePanel candidateId={c.id} scores={interviewScores} />

        {/* 8. 求职意向与偏好 (原「求职意向」+「候选人偏好」合并成一卡) */}
        <section id="section-job-intent" aria-label="求职意向与偏好" className="ds-card h-fade-up cand-detail-section">
          <div className="ds-card__bd">
            <div className="v740-section-tag">
              <h2>求职意向与偏好</h2>
              <span className="sub">期望岗位 / 地点 / 薪资 / 到岗时间 + 沟通诉求</span>
            </div>
            <div className="v740-intent-grid">
              <div className="item">
                <div className="label">期望职位</div>
                <div className="value">{c.title || "—"}</div>
              </div>
              <div className="item">
                <div className="label">期望薪资</div>
                <div className="value">{c.expectedSalary || "面议"}</div>
              </div>
              <div className="item">
                <div className="label">期望地点</div>
                <div className="value">{c.location || "—"}</div>
              </div>
              <div className="item">
                <div className="label">到岗时间</div>
                <div className="value">{(dbCandidate as any).availableIn || "—"}</div>
              </div>
            </div>
            {/* 2026-12-10: 候选人偏好 (顾问从沟通记录里提取的诉求) */}
            <CandidatePreferencesSection
              candidateId={dbCandidate.id}
              initialRows={initialPreferences}
              embedded
            />
          </div>
        </section>

        {/* 9. 四维人才画像 (放在简历关键信息前) */}
        <section id="section-profile" aria-label="四维人才画像" className="ds-card h-fade-up cand-detail-section">
          <div className="ds-card__bd">
            <div className="v740-section-tag">
              <h2>四维人才画像</h2>
              {/* v0.7.31: 画像匹配卡 toggle 开关 (候选人级偏好, 默认关) */}
              <AutoRegenerateProfileToggle
                candidateId={dbCandidate.id}
                initialState={Boolean(dbCandidate.autoRegenerateOnJoin)}
              />
              <span className="count">四维评估 · 数据驱动</span>
              <span className="sub">基础条件 / 专业能力 / 职业特质 / 成长潜力</span>
            </div>

            {/* 四维人才画像卡 (由 buildTalentProfile 从 教育/工作/项目 经历 + Assessment 推导) */}
            <TalentProfileCard profile={talentProfile} />
          </div>
        </section>

        {/* 10. 简历关键信息 (精简: 所在公司 / 职位 / 经验 / 技能标签) */}
        <section id="section-resume-key" aria-label="简历关键信息" className="ds-card h-fade-up cand-detail-section">
          <div className="ds-card__bd">
            <div className="v740-section-tag">
              <h2>简历关键信息</h2>
              <span className="sub">地点 / 期望薪资 / 跟进信息见左侧「求职意向与偏好」与右栏「跟进信息」</span>
            </div>
            <dl className="v740-info-grid">
              <dt>所在公司</dt>
              <dd>
                {c.currentCompany} · {c.currentLevel}
              </dd>
              <dt>职位</dt>
              <dd>{c.title}</dd>
              <dt>经验</dt>
              <dd>{c.years} 年</dd>
              <dt>技能标签</dt>
              <dd>
                {c.tags.length > 0
                  ? c.tags.map((t: string) => (
                      <span
                        key={t}
                        className="h-tag h-tag-blue cand-detail-skill"
                      >
                        {t}
                      </span>
                    ))
                  : "—"}
              </dd>
              {dbCandidate.mergedFromCandidateId && (
                <>
                  <dt>记录来源</dt>
                  <dd className="cand-detail-dd-meta">
                    由重复导入合并产生
                    {mergedFrom ? ` · 原记录: ${mergedFrom.name}` : " · 原记录已删除"}
                    {dbCandidate.dedupedAt
                      ? ` · ${new Date(dbCandidate.dedupedAt).toLocaleDateString("zh-CN")}`
                      : ""}
                  </dd>
                </>
              )}
            </dl>
          </div>
        </section>

        {/* 11. 简历经历 (工作 / 项目 / 教育子表; 服务端预取, 不再先显示 0 条) */}
        <ResumeSubSections
          candidateId={c.id}
          candidate={{
            id: dbCandidate.id,
            name: dbCandidate.name,
            email: dbCandidate.email,
            phone: dbCandidate.phone,
            gender: dbCandidate.gender,
            age: dbCandidate.age,
            location: dbCandidate.location,
            currentCompany: dbCandidate.currentCompany,
            currentPosition: dbCandidate.currentPosition,
            currentLevel: dbCandidate.currentLevel,
            currentSalary: dbCandidate.currentSalary,
            expectedSalary: dbCandidate.expectedSalary,
            totalWorkYears: dbCandidate.totalWorkYears,
            skills: dbCandidate.skills,
            techStack: dbCandidate.techStack,
          }}
          initialWorks={initialWorks}
          initialProjects={initialProjects}
          initialEdus={initialEdus}
        />

        {/* 12. 自我评价 */}
        <section id="section-self-eval" aria-label="自我评价" className="ds-card h-fade-up cand-detail-section">
          <div className="ds-card__bd">
            <div className="v740-section-tag">
              <h2>自我评价</h2>
              <span className="sub">候选人自述</span>
            </div>
            <div className="v740-self-eval">
              {(dbCandidate as any).selfEvaluation ||
                "该候选人暂未填写自我评价。可在沟通时补充要点, 便于后续推荐时快速判断。"}
            </div>
          </div>
        </section>
      </div>

      {/* ============ 右侧 280px sidebar ============ */}
      <div className="v740-side">
        {/* 1. 重复检查 (右侧第一) */}
        <DuplicateCheckCard
          candidateId={dbCandidate.id}
          name={dbCandidate.name}
          email={dbCandidate.email}
          phone={dbCandidate.phone}
          currentCompany={dbCandidate.currentCompany}
        />

        {/* 2. 附件 (右侧第二; 默认折叠, 标题带总件数) */}
        <AttachmentSection candidateId={c.id} initialCount={attachmentCount} />

        {/* 3. 沟通记录 (可展开录入; 展示最近 5 条) */}
        <section aria-label="沟通记录" className="v740-side-card">
          <h2 className="v740-side-card-hd">
            沟通记录
            <span className="cand-detail-hd-sub">
              {lastComm ? `${Math.floor((Date.now() - new Date(lastComm.occurredAt).getTime()) / 86400000)} 天前` : "暂无"}
            </span>
          </h2>
          <div className="v740-side-card-bd">
            <CommunicationPanel
              candidateId={c.id}
              initialComms={comms}
              projects={initialProjectProgress.map((p) => ({
                id: p.projectId,
                title: p.projectTitle,
                stage: p.currentStage,
                stageLabel: p.currentStageLabel,
              }))}
            />
          </div>
        </section>

        {/* 4. 跟进信息 (跟进顾问 + 真实最近沟通时间) */}
        <section aria-label="跟进信息" className="v740-side-card">
          <h2 className="v740-side-card-hd">跟进信息</h2>
          <div className="v740-side-card-bd">
            <div className="item">
              <div className="meta">跟进顾问</div>
              <div className="title">{ownerName || "未分配"}</div>
              {dbCandidate.originalOwnerId && dbCandidate.originalOwnerId !== dbCandidate.ownerId && (
                <div className="meta">
                  原 owner: {originalOwnerName || "—"}
                </div>
              )}
            </div>
            <div className="item">
              <div className="meta">最近沟通</div>
              <div className="title">
                {lastComm ? new Date(lastComm.occurredAt).toLocaleString("zh-CN") : "暂无"}
              </div>
            </div>
          </div>
        </section>

        {/* 5. 快捷工具 (从主栏挪来: 简历图片 OCR + 脱敏导出) */}
        <section aria-label="快捷工具" className="v740-side-card">
          <h2 className="v740-side-card-hd">快捷工具</h2>
          <div
            className="v740-side-card-bd cand-detail-tools"
          >
            <ResumeOcrTrigger
              candidateId={c.id}
              candidateName={c.name}
            />
            <ResumeRedactorTrigger
              candidateId={c.id}
              candidateName={c.name}
              rawResumeText={c.rawResumeText || ""}
            />
          </div>
        </section>

        {/* 6. 推荐职位 */}
        <section aria-label="推荐职位" className="v740-side-card">
          <h2 className="v740-side-card-hd">
            推荐职位
            <span className="cand-detail-hd-sub">按优先级</span>
          </h2>
          <div className="v740-side-card-bd">
            {recommendedProjects.length > 0 ? (
              recommendedProjects.map((p) => (
                <div key={p.id} className="item">
                  <div className="title">{p.title}</div>
                  <div className="meta">
                    {p.client} · {p.salary}
                  </div>
                </div>
              ))
            ) : (
              <div className="cand-detail-empty-jobs">
                暂无开放职位
              </div>
            )}
            <Link
              href="/advisor/projects"
              className="cand-detail-more-link"
            >
              查看全部职位 →
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
