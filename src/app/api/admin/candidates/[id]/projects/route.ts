// AI Hunter · Candidate-Project 关联 API (v0.7.7.6 新增, v0.7.30.1 修权限)
// POST   /api/admin/candidates/[id]/projects  body: { projectId }
// DELETE /api/admin/candidates/[id]/projects  body: { projectId }  (从 body 取,不是 query)
// 用途: 把候选人加入项目 / 移出项目 (顾问核心工作流)
// 权限 v0.7.30.1 修:
//   - requireBusinessUser (排除 admin/finance)
//   - 项目级 checkProjectMemberOrEditor (admin 例外 + ownerId/mainConsultantId + ProjectMember consultant/owner + 上级链)
//
// 实现: 走 prisma ProjectCandidate.create / delete, 跟 schema.prisma 对应
//   model ProjectCandidate { id, projectId, candidateId, stage, stageHistory, ... }

import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, checkProjectMemberOrEditor, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { profileJob } from "@/lib/job-profile";
import { normalizeReviewStatus } from "@/lib/review-shared";
import { projectNotApprovedResponse } from "@/lib/review-guard";

/**
 * v0.7.31: 加入项目时, 异步触发 AI 重画像
 * 输入: 候选人 + 项目 + ProjectCandidate id
 * 流程:
 *   1. 读候选人 rawResumeText + 项目 jdText
 *   2. 拼 jd = `项目标题: ${projectTitle}\n\n${jdText}\n\n候选人简历:\n${rawResumeText}`
 *   3. 调 profileJob(jd) → 新 7 维度画像
 *   4. 写 ProjectCandidate.assessmentId (新 Assessment) 或单独存 (v0.7.31 简化: 不存, 仅触发, 评分逻辑下次迭代)
 *
 * v0.7.31.1 计划: 把画像结果存到 ProjectCandidate 的新字段, 让评分用项目级画像
 */
async function triggerProfileRegenerate({
  candidateId,
  projectId,
  pcId,
}: {
  candidateId: string;
  projectId: string;
  pcId: string;
}): Promise<void> {
  const [candidate, project] = await Promise.all([
    (prisma as any).candidate.findUnique({
      where: { id: candidateId },
      select: { name: true, rawResumeText: true, currentCompany: true, currentPosition: true },
    }),
    (prisma as any).project.findUnique({
      where: { id: projectId },
      select: { title: true, jdText: true, profile: true, profileRaw: true },
    }),
  ]);
  if (!candidate || !project) {
    console.warn(`[triggerProfileRegenerate] candidate or project missing: c=${candidateId} p=${projectId}`);
    return;
  }

  // 拼 JD: 项目标题 + JD + 候选人简历
  const jd = [
    `项目: ${project.title}`,
    project.jdText ? `\n项目JD:\n${project.jdText}` : "",
    candidate.rawResumeText ? `\n\n候选人简历:\n${candidate.rawResumeText.slice(0, 5000)}` : `\n\n候选人: ${candidate.name} (${candidate.currentCompany || "?"} · ${candidate.currentPosition || "?"})`,
  ].join("");

  // 调 profileJob (D1 #1 v2.0 7 维度)
  const profile = await profileJob(jd);
  // v0.8.17 (修复 TODO v0.7.31.1): 写 ProjectCandidate.profileRegenerated + Assessment 关联
  //   1) 建 Assessment 记录 (跟 ProjectCandidate 关联)
  //   2) 写 ProjectCandidate.assessmentId + profileRegeneratedAt + profileData JSON
  //   3) 失败不阻塞主流程 (LLM 调用本身已成功, 仅持久化失败)
  try {
    const assessment = await (prisma as any).assessment.create({
      data: {
        candidateId,
        projectId,
        // 画像 v2 评分字段先用 null, 等后续评估逻辑填
        skillMatchScore: null,
        experienceMatchScore: null,
        techDepthScore: null,
        educationScore: null,
        potentialScore: null,
        overallScore: null,
        recommendationLevel: null,
        // v0.8.17 加: 存画像 snapshot (避免重查 Assessment 跨表)
        metadata: JSON.stringify({
          type: "profile_regenerate",
          profile,
          generatedAt: new Date().toISOString(),
        }),
      },
    });
    await (prisma as any).projectCandidate.update({
      where: { id: pcId },
      data: {
        assessmentId: assessment.id,
        profileRegeneratedAt: new Date(),
        profileData: JSON.stringify(profile),
      },
    });
    console.log(`[triggerProfileRegenerate] pcId=${pcId} candidate=${candidate.name} project=${project.title} → profile.level=${profile?.experienceRequirement?.level} industries=${JSON.stringify(profile?.experienceRequirement?.industry || []).slice(0, 100)} → assessmentId=${assessment.id}`);
  } catch (e: any) {
    console.error(`[triggerProfileRegenerate] 持久化失败 pcId=${pcId}:`, e?.message);
  }
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteParams {
  params: Promise<{ id: string }>;  // candidateId
}

export async function POST(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // v0.7.30.1: requireBusinessUser 排除 admin/finance (他们不管具体业务)
  //            + 项目级权限校验 (admin 走后门, 顾问/leader/boss 看项目角色)
  let user;
  try {
    user = await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const projectId = String(body.projectId || "").trim();
  if (!projectId) {
    return NextResponse.json({ error: "missing_projectId", message: "body.projectId 必填" }, { status: 400 });
  }

  // 项目级权限校验 (v0.7.30.1 新加)
  let accessProject: any = null;
  try {
    const access = await checkProjectMemberOrEditor(req, projectId);
    if (!access.allowed) {
      return NextResponse.json(
        { error: "project_forbidden", message: access.reason || `无权操作项目 ${projectId}` },
        { status: 403 }
      );
    }
    accessProject = access.project;
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2026-12-15: 项目职位未通过审核时禁止加候选人
  if (normalizeReviewStatus(accessProject?.reviewStatus) !== "approved") {
    return projectNotApprovedResponse(accessProject?.title);
  }

  try {
    // 1. 验证 candidate 存在
    const candidate = await (prisma as any).candidate.findUnique({ where: { id: params.id } });
    if (!candidate) {
      return NextResponse.json({ error: "candidate_not_found", message: `候选人 ${params.id} 不存在` }, { status: 404 });
    }

    // 2. 查已存在关联, 避免重复
    const existing = await (prisma as any).projectCandidate.findUnique({
      where: { projectId_candidateId: { projectId, candidateId: params.id } },
    });
    if (existing) {
      return NextResponse.json({ ok: true, projectCandidate: existing, note: "已存在关联, 返现有记录" });
    }

    // 3. 创建 ProjectCandidate
    const created = await (prisma as any).projectCandidate.create({
      data: {
        projectId,
        candidateId: params.id,
        stage: "sourced",  // 默认 sourced (刚加入)
        stageHistory: JSON.stringify([{ stage: "sourced", at: new Date().toISOString(), by: user.id }]),
      },
      select: {
        id: true, projectId: true, candidateId: true, stage: true,
        assessmentId: true, createdAt: true, updatedAt: true,
      },
    });

    // v0.7.31: 画像匹配卡 toggle 开时, 异步触发 AI 重画像
    // (背景任务, 不阻塞 join 响应; 失败不影响 join)
    if (candidate.autoRegenerateOnJoin) {
      triggerProfileRegenerate({
        candidateId: params.id,
        projectId,
        pcId: created.id,
      }).catch((e) => {
        console.error(`[join-project] trigger profile regenerate failed:`, e?.message);
      });
    }

    return NextResponse.json({
      ok: true,
      projectCandidate: created,
      profileRegenerateQueued: candidate.autoRegenerateOnJoin ? true : false,
    });
  } catch (e: any) {
    if (e?.code === "P2002") {
      return NextResponse.json({ error: "duplicate", message: "候选人已在该项目中" }, { status: 409 });
    }
    return NextResponse.json(
      { error: "create_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest, props: RouteParams) {
  const params = await props.params;
  // v0.7.30.1: 同 POST
  let user;
  try {
    user = await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json", message: "请求体格式错误" }, { status: 400 });
  }

  const projectId = String(body.projectId || "").trim();
  if (!projectId) {
    return NextResponse.json({ error: "missing_projectId", message: "body.projectId 必填" }, { status: 400 });
  }

  // 项目级权限校验 (v0.7.30.1 新加)
  try {
    const access = await checkProjectMemberOrEditor(req, projectId);
    if (!access.allowed) {
      return NextResponse.json(
        { error: "project_forbidden", message: access.reason || `无权操作项目 ${projectId}` },
        { status: 403 }
      );
    }
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  try {
    const existing = await (prisma as any).projectCandidate.findUnique({
      where: { projectId_candidateId: { projectId, candidateId: params.id } },
    });
    if (!existing) {
      return NextResponse.json({ error: "not_found", message: "候选人不在此项目中" }, { status: 404 });
    }
    await (prisma as any).projectCandidate.delete({
      where: { projectId_candidateId: { projectId, candidateId: params.id } },
    });
    return NextResponse.json({ ok: true, removed: { projectId, candidateId: params.id } });
  } catch (e: any) {
    if (e?.code === "P2025") {
      return NextResponse.json({ error: "not_found", message: "关联不存在" }, { status: 404 });
    }
    return NextResponse.json(
      { error: "delete_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
