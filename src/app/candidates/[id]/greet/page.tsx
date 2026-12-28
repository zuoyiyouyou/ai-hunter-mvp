// AI Hunter · M4-2 候选人打招呼编辑页 (方案 C Phase 1)
//
// 功能:
//   1. AI 生成 (4 维): 邀约话术 + 招呼话术 + 候选人分级 + 命令
//   2. 人工编辑: textarea + 候选人画像 5 个 input, 改完保存
//   3. 复制按钮: 命令一键复制
//   4. 保存编辑: 调 POST /api/agent/greet 带 editorId + edited*
//   5. 打招呼记录: 后端自动写, 前端不感知
//
// 数据流:
//   server: 查候选人 (id from URL) → 传给 client
//   client: 点"AI 生成" → POST /api/agent/greet (无 editorId) → 展示
//           点"保存编辑" → POST /api/agent/greet (带 editorId + edited*) → 重新展示
//           点"复制命令" → navigator.clipboard.writeText(...)
//
// 0 emoji (维护者反感 AI 模板风), 纯文字 + 简洁边框

import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { PageHeader } from "@/components/ds";
import { GreetEditor } from "./GreetEditor";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ projectId?: string }>;
}

export default async function GreetPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  // 1. 查候选人
  const candidate = await prisma.candidate.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      name: true,
      currentCompany: true,
      currentPosition: true,
      education: true,
      totalWorkYears: true,
      skills: true,
      age: true,
      location: true,
      currentSalary: true,
      expectedSalary: true,
      workspaceId: true,
    },
  }).catch(() => null);

  if (!candidate) {
    notFound();
  }

  // 2. 查项目 (URL ?projectId= 可选)
  let project: {
    id: string;
    title: string;
    description: string | null;
    jdText: string | null;
  } | null = null;
  if (searchParams.projectId) {
    const projectRow = await prisma.project.findUnique({
      where: { id: searchParams.projectId },
      select: {
        id: true,
        title: true,
        jdText: true,
      },
    }).catch(() => null);
    if (projectRow) {
      project = {
        id: projectRow.id,
        title: projectRow.title,
        // Project 无 description 字段, 用 JD 文本首行作副信息展示
        description: projectRow.jdText ? projectRow.jdText.split("\n")[0] || null : null,
        jdText: projectRow.jdText,
      };
    }
  }

  // 3. 查最近 3 个 projectCandidate (用于快速切换项目)
  const projectCandidates = await prisma.projectCandidate.findMany({
    where: { candidateId: candidate.id },
    orderBy: { id: "desc" },
    take: 5,
    select: {
      id: true,
      projectId: true,
      stage: true,
      project: { select: { id: true, title: true } },
    },
  }).catch(() => []);

  // 4. 查最新 5 条打招呼记录 (展示历史话术版本)
  const recentAudits = await prisma.communication.findMany({
    where: { candidateId: candidate.id, type: "ai_greet" },
    orderBy: { id: "desc" },
    take: 5,
    select: {
      id: true,
      subject: true,
      content: true,
      occurredAt: true,
    },
  }).catch(() => []);

  return (
    <div className="pg-page">
      {/* 2026-12-19 P1 收口: 统一 ds PageHeader (与其他页面同 22px 页头) */}
      <PageHeader
        breadcrumb={
          <Link href={`/advisor/candidates/${candidate.id}`} className="pg-back-link">
            ← 返回候选人详情
          </Link>
        }
        title="AI 打招呼 + 邀约话术"
        description={
          <>
            <p className="pg-muted">
              候选人 <strong className="pg-strong">{candidate.name}</strong> · {candidate.currentCompany || "—"} {candidate.currentPosition || "—"} · {candidate.totalWorkYears || "—"} 年 · {candidate.education || "—"}
            </p>
            {project && (
              <p className="pg-muted">
                关联项目: <strong className="pg-strong">{project.title}</strong>
                {project.description?.split('\n')[0] && ` · ${project.description?.split('\n')[0]}`}
              </p>
            )}
          </>
        }
      />

      <GreetEditor
        candidateId={candidate.id}
        candidate={{
          name: candidate.name,
          currentCompany: candidate.currentCompany,
          currentPosition: candidate.currentPosition,
          education: candidate.education,
          totalWorkYears: candidate.totalWorkYears,
          skills: candidate.skills,
          age: candidate.age,
          location: candidate.location,
          expectedSalary: candidate.expectedSalary,
        }}
        project={project}
        projectCandidates={projectCandidates.map((pc) => ({
          id: pc.id,
          projectId: pc.projectId,
          stage: pc.stage,
          projectTitle: pc.project?.title || pc.projectId,
        }))}
        recentAudits={recentAudits.map((a) => ({
          id: a.id,
          subject: a.subject,
          content: a.content,
          occurredAt: a.occurredAt.toISOString(),
        }))}
      />
    </div>
  );
}
