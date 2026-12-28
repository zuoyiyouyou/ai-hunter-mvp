// AI Hunter · R1 Mapping Promote API (2026-09-02 M5 P4 R1)
// POST /api/mapping/targets/[id]/promote
// Body: {} (或 { skipDedup: true } 强转, admin only)
// 返: { target, candidate, isDuplicate, matchInfo? }
// 权限: 任意登录用户
// 行为:
//   1. 校验 target 存在 + status 不是已 recommended
//   2. 查重: 走 quickCheckDuplicate (name + currentRole 充当 company 兜底)
//   3. 不重复 → 建 candidate (workspaceId 暂用项目 owner workspace, ownerId 取当前 user)
//      → 回填 target.candidateId, status="recommended"
//   4. 重复 → 返 200 + isDuplicate=true + 不建 candidate, 不回填 (顾问手动决定)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, requireMappingWrite } from "@/lib/admin-auth";
import { quickCheckDuplicate } from "@/lib/dedup";
import { normalizeReviewStatus } from "@/lib/review-shared";
import {
  resolveRecommendationReviewers,
  notifyReviewEvent,
  appBaseUrl,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  const targetId = params.id;
  let body: { skipDedup?: boolean; autoRecommend?: boolean; reportUrl?: string } = {};
  try { body = await req.json().catch(() => ({})); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  // M5 P4 R1 阶段三-3 (2026-09-03): Mapping → R2 联动 — promote 成功后自动建 R2 推荐报告
  //   - 默认 true (跟 advisor 实际工作流吻合: promote=推荐到客户, R2 推荐报告同步)
  //   - 显式传 autoRecommend=false 可跳过 (一次性采集不推荐场景)
  const autoRecommend = body.autoRecommend !== false;
  const reportUrl = body.reportUrl?.trim() || null;

  const target = await prisma.mappingTarget.findUnique({
    where: { id: targetId },
    include: { company: { select: { name: true, projectId: true } } },
  });
  if (!target) return NextResponse.json({ error: "target_not_found" }, { status: 404 });

  // M5 P4 #3 角色权限 (2026-09-02): 写权限校验 (promote 创建 candidate, 关键)
  try {
    await requireMappingWrite(user, target.company.projectId);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  if (target.candidateId) {
    return NextResponse.json(
      { error: "already_promoted", message: `该人选已 promote, candidateId=${target.candidateId}` },
      { status: 409 }
    );
  }
  if (target.status === "recommended") {
    return NextResponse.json(
      { error: "already_recommended", message: "状态已 recommended 但无 candidateId, 数据异常" },
      { status: 409 }
    );
  }

  // 查项目 owner 拿 workspaceId (新 candidate 必须有 workspaceId, NOT NULL)
  // 2026-12-15: 同时取出审核状态, 未通过审核时在创建候选人/关联/推荐前拦截
  const project = await prisma.project.findUnique({
    where: { id: target.company.projectId },
    select: {
      workspaceId: true,
      ownerId: true,
      mainConsultantId: true,
      title: true,
      reviewStatus: true,
    },
  });
  if (!project) return NextResponse.json({ error: "project_not_found" }, { status: 404 });
  if (normalizeReviewStatus(project.reviewStatus) !== "approved") {
    return NextResponse.json(
      {
        ok: false,
        error: "project_not_approved",
        message: `项目「${project.title}」尚未通过审核，审核通过后才能继续操作`,
      },
      { status: 409 }
    );
  }

  // 查重 (除非要跳过)
  let dedupResult: Awaited<ReturnType<typeof quickCheckDuplicate>> | null = null;
  if (!body.skipDedup) {
    dedupResult = await quickCheckDuplicate({
      name: target.name,
      email: undefined,
      phone: target.contact ?? undefined,
      currentCompany: target.company?.name,
      currentPosition: target.currentRole ?? undefined,
    });
    if (dedupResult.isDuplicate) {
      return NextResponse.json(
        {
          target,
          candidate: null,
          isDuplicate: true,
          matchInfo: dedupResult,
          message: "查重命中, 未建 candidate。请人工确认是否复用现有 candidate。",
        },
        { status: 200 }
      );
    }
  }

  // 必填字段填充最小可用 candidate
  // Candidate 有 8 个 NOT NULL 字段 (8 String: skills/languages/certifications + industryExp/companyTierHistory/businessFocus/softSkillsSignals/potentialSignals/redFlagSignals)
  // + 2 个外键 (workspace, owner) 走 connect
  const candidate = await prisma.candidate.create({
    data: {
      name: target.name,
      currentCompany: target.company?.name,
      currentPosition: target.currentRole,
      // contact 是脱敏存储的"电话/微信", 这里放到 phone 字段 (实际是简化, 后续可拆)
      phone: target.contact,
      // 8 NOT NULL String 字段全部用空字符串兜底 (后续可填)
      skills: "",
      languages: "",
      certifications: "",
      industryExp: "",
      companyTierHistory: "",
      businessFocus: "",
      softSkillsSignals: "",
      potentialSignals: "",
      redFlagSignals: "",
      // 2 外键走 connect
      workspace: { connect: { id: project.workspaceId } },
      owner: { connect: { id: project.ownerId } },
    },
  });

  // 回填 target
  const updatedTarget = await prisma.mappingTarget.update({
    where: { id: targetId },
    data: {
      candidateId: candidate.id,
      status: "recommended",
    },
  });

  // M5 P4 R1 阶段三-3 (2026-09-03): Mapping → R2 联动 — promote 成功后自动建 R2 推荐报告
  let recommendation: Awaited<ReturnType<typeof prisma.recommendation.create>> | null = null;
  if (autoRecommend) {
    try {
      recommendation = await prisma.recommendation.create({
        data: {
          workspaceId: project.workspaceId,
          projectId: target.company.projectId,
          candidateId: candidate.id,
          reportUrl,
          sentById: user.id,
          // 2026-12-15: 推荐报告审核 — 自动建的推荐同样待审核
          reviewStatus: "pending",
          reviewedById: null,
          reviewedAt: null,
          reviewNote: null,
        },
      });

      // 2026-12-16: 通知推荐报告审核人 = 主顾问 + 创建者 + 项目成员 (best-effort; 排除推荐人本人)
      const reviewerIds = await resolveRecommendationReviewers({
        projectId: target.company.projectId,
        projectOwnerId: project.ownerId,
        mainConsultantId: project.mainConsultantId,
        submitterId: user.id,
      });
      if (reviewerIds.length > 0) {
        void notifyReviewEvent({
          workspaceId: project.workspaceId,
          type: "recommendation_review_submitted",
          recipientIds: reviewerIds,
          excludeUserId: user.id,
          payload: {
            recommendationId: recommendation.id,
            projectId: target.company.projectId,
            submitterId: user.id,
          },
          title: `推荐报告待审核 · ${target.name}`,
          lines: [
            `**候选人**: ${target.name}`,
            `**项目**: ${project.title}`,
            `**推荐人**: ${user.name || user.id}`,
            "请审核：通过后才计入推荐报告绩效",
          ],
          tone: "orange",
          url: `${appBaseUrl()}/recommendations`,
        });
      }
    } catch (recErr: any) {
      // R2 创建失败不阻塞 promote 成功 (mapping → R2 联动是 best-effort)
      console.warn("[promote → R2 auto-recommend] 失败 (但 promote 已成功):", recErr?.message);
    }
  }

  return NextResponse.json({
    target: updatedTarget,
    candidate,
    isDuplicate: false,
    dedupResult: dedupResult ?? null,
    recommendation,  // null = 未联动 R2, {id...} = 已自动建推荐报告
    autoRecommend,
  }, { status: 201 });
}
