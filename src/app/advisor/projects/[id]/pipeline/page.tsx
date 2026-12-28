// AI Hunter · 项目 Pipeline 看板页面 (顾问端)
// 用途: 顾问在项目里按阶段横向卡片看板, 拖拽改候选人 stage
// 路径: /advisor/projects/[id]/pipeline
//
// 2026-12-27 优化 (对照品聘 Pipeline):
//   - 补全 12 列 (补 离职 left / 谈薪 negotiating), 旧数据别名归一后不丢人
//   - 入口补上: 项目详情页头 / 项目卡 / 本页
//   - 拖拽走校验弹窗 (淘汰必选结局+原因; 入职填入职日/保证期; 拖到面试中提示去安排面试)
//   - 卡片挂共享动作菜单 (流程备注/推荐/约面/签 Offer/淘汰/回退/移除)

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getProjectAccess } from "@/lib/project-visibility";
import { PageHeader } from "@/components/ds";
import { PipelineBoard } from "./PipelineBoard";
import { ProjectEditButton } from "@/components/ProjectEditButton";
import { normalizePipelineStage } from "@/lib/pipeline-stages";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

const STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  recommended: "已推荐",
  screened: "已沟通",
  interview: "面试中",
  negotiating: "谈薪",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  left: "离职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
};

// 阶段分隔线用色 (只用设计系统 token)
const STAGE_COLOR: Record<string, string> = {
  sourced: "var(--ds-text-3)",
  recommended: "var(--ds-accent-ink)",
  screened: "var(--ds-accent)",
  interview: "var(--ds-warn-ink)",
  negotiating: "var(--ds-accent)",
  offered: "var(--ds-accent)",
  hired: "var(--ds-ok-ink)",
  onJob: "var(--ds-ok-ink)",
  left: "var(--ds-text-3)",
  paused: "var(--ds-text-3)",
  rejected: "var(--ds-danger-ink)",
  closed: "var(--ds-text-3)",
};

const STAGES = [
  "sourced", "recommended", "screened", "interview", "negotiating", "offered",
  "hired", "onJob", "left", "paused", "rejected", "closed",
];

export default async function ProjectPipelinePage(props: PageProps) {
  const params = await props.params;
  // 2026-12-24: 项目只对项目成员可见, 非成员直接 404 (不暴露项目存在性)
  const session = await getSessionFromCookiesAsync().catch(() => null);
  if (!session) redirect("/login");
  const access = await getProjectAccess(session.id, params.id);
  if (!access.exists || !access.canView) notFound();
  const project = await (prisma as any).project.findUnique({
    where: { id: params.id },
    select: { id: true, title: true, stage: true, status: true, ownerId: true, mainConsultantId: true, guaranteeMonths: true },
  });
  if (!project) {
    notFound();
  }
  const guaranteeMonths = Number(project.guaranteeMonths) > 0 ? Number(project.guaranteeMonths) : 3;

  const projectCandidates = await (prisma as any).projectCandidate.findMany({
    where: { projectId: params.id },
    orderBy: { updatedAt: "desc" },
    include: {
      candidate: {
        select: {
          id: true, name: true, currentCompany: true, currentPosition: true,
          currentLevel: true, location: true,
        },
      },
      interviews: {
        select: { round: true },
        orderBy: { scheduledAt: "desc" },
        take: 1,
      },
    },
  });

  // 按 stage 分组 (旧数据别名归一: interviewed→interview / offer→offered / contacted→screened 等)
  const grouped: Record<string, any[]> = {};
  for (const stage of STAGES) {
    grouped[stage] = [];
  }
  for (const pc of projectCandidates) {
    const raw = pc.stage || "sourced";
    let s = normalizePipelineStage(raw);
    if (!grouped[s]) s = "sourced";
    const latestRound = pc.interviews?.[0]?.round ?? 0;
    grouped[s].push({
      pcId: pc.id,
      candidateId: pc.candidateId,
      name: pc.candidate?.name || "(已删除)",
      currentCompany: pc.candidate?.currentCompany || "",
      currentPosition: pc.candidate?.currentPosition || "",
      currentLevel: pc.candidate?.currentLevel || "",
      location: pc.candidate?.location || "",
      outcome: pc.outcome || null,
      outcomeReason: pc.outcomeReason || null,
      onboardDate: pc.onboardDate ? new Date(pc.onboardDate).toISOString() : null,
      probationEndDate: pc.probationEndDate ? new Date(pc.probationEndDate).toISOString() : null,
      nextRound: latestRound > 0 ? latestRound + 1 : 1,
      updatedAt: pc.updatedAt,
    });
  }

  return (
    <div className="adv-page">
      <PageHeader
        title={`${project.title} · Pipeline 看板`}
        description={`共 ${projectCandidates.length} 个候选人 · ${STAGES.length} 个阶段`}
        breadcrumb={
          <Link href={`/advisor/projects/${params.id}`} className="adv-link">
            ← 返回项目详情
          </Link>
        }
        // 2026-12-14 (维护者): Pipeline 页也是"职位详情"的一环, 原来只能返回, 不能改
        actions={<ProjectEditButton projectId={params.id} />}
      />

      <div className="adv-note adv-mb-4">
        拖拽候选人卡片到其他阶段列即可推进。拖到「已淘汰」会要求选结局+原因；拖到「已入职」会要求填入职日期；
        卡片的「操作」菜单可做流程备注、推荐、约面、签 Offer、回退上一步、从项目中移除。
      </div>

      <PipelineBoard
        projectId={params.id}
        projectTitle={project.title}
        guaranteeMonths={guaranteeMonths}
        initialGrouped={grouped}
        stageLabel={STAGE_LABEL}
        stageColor={STAGE_COLOR}
        stages={STAGES}
      />
    </div>
  );
}
