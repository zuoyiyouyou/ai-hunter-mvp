// AI Hunter · Advisor Projects 汇总 API (v0.7.7.12 新增)
// GET /api/advisor/projects
// 返: 当前顾问 (owner) 参与的所有项目 + 阶段进度 + 候选人分布
// 用途: /advisor 工作台"项目汇总"区块
// 权限: 任意登录用户 (返 ownerId === 当前 user.id 的 project)
//
// 实现: 走 prisma Project.findMany (include client + ProjectCandidate), 计算进度 + 阶段分布

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { requireUser, authErrorResponse, getSession } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { normalizeReviewStatus } from "@/lib/review-shared";
import {
  parseJobBrief,
  isJobBriefEmpty,
  buildProfileFromJobBrief,
  buildJdParsedFromJobBrief,
  buildProfileRawFromJobBrief,
} from "@/lib/job-brief";
import { hasJobBriefBlocks } from "@/lib/job-brief-blocks";
import {
  resolveProjectInitialReview,
  getProjectReviewerId,
  canReviewProject,
  notifyReviewEvent,
  appBaseUrl,
} from "@/lib/review";

// 2026-12-22: 可选日期字段解析 —— 空值→null, 非法→400 由调用方判断 (这里返回 null 表示未填/非法同口径)
function parseDateNeeded(v: unknown): Date | null {
  if (v === undefined || v === null || v === "") return null;
  const d = new Date(v as any);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STAGE_PROGRESS: Record<string, number> = {
  sourced: 10,
  screened: 30,
  interview: 50,
  offered: 75,
  hired: 100,
  // 异常/完成态
  onJob: 100,
  paused: 0,
  rejected: 0,
  closed: 0,
  left: 0,
};

const STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  screened: "已沟通",
  interview: "面试中",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
  left: "离职",
};

// 阶段色走设计系统 token, 不下发裸 hex。
// 前端 MyProjectsSummary 已改为按阶段映射 tone 上色, 这个字段只作为历史字段保留。
const STAGE_COLOR: Record<string, string> = {
  sourced: "var(--ds-text-3)",
  screened: "var(--ds-info-ink)",
  interview: "var(--ds-warn-ink)",
  offered: "var(--ds-accent-ink)",
  hired: "var(--ds-ok-ink)",
  onJob: "var(--ds-ok-ink)",
  paused: "var(--ds-text-3)",
  rejected: "var(--ds-danger-ink)",
  closed: "var(--ds-text-3)",
  left: "var(--ds-text-3)",
};

export async function GET(req: NextRequest) {
  try {
    const session = await getSessionFromCookiesAsync();
    if (!session) {
      return NextResponse.json({ error: "unauthorized", message: "未登录" }, { status: 401 });
    }

    // 2026-12-24: 项目只对项目成员可见 (owner / 主顾问 / ProjectMember); admin 看全部
    // 之前按「本人 + 下级链」算, 既漏了 ProjectMember, 又让非成员能看到别人的项目
    const { visibleProjectWhere } = await import("@/lib/project-visibility");
    const where: any = {
      workspaceId: await resolveDefaultWorkspaceId(),
      ...(await visibleProjectWhere(session.id)),
    };

    const projects = await (prisma as any).project.findMany({
      where,
      include: {
        client: { select: { id: true, name: true, tag: true } },
        candidates: { select: { id: true, stage: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 20,
    });

    const result = await Promise.all(projects.map(async (p: any) => {
      const candByStage: Record<string, number> = {};
      for (const pc of p.candidates) {
        candByStage[pc.stage] = (candByStage[pc.stage] || 0) + 1;
      }
      const total = p.candidates.length;
      const offeredCount = candByStage.offered || 0;
      const hiredCount = (candByStage.hired || 0) + (candByStage.onJob || 0);
      // 2026-12-27 品聘项目列表 5 列对齐: 推荐/面试为累计口径 (到过该阶段及之后的人)
      const recommendedCount = ["recommended", "screened", "interview", "negotiating", "offered", "hired", "onJob"]
        .reduce((n, k) => n + (candByStage[k] || 0), 0);
      const interviewedCount = ["interview", "negotiating", "offered", "hired", "onJob"]
        .reduce((n, k) => n + (candByStage[k] || 0), 0);
      const progress = STAGE_PROGRESS[p.stage] ?? 0;

      return {
        id: p.id,
        title: p.title,
        stage: p.stage,
        stageLabel: STAGE_LABEL[p.stage] || p.stage,
        stageColor: STAGE_COLOR[p.stage] || "var(--ds-text-3)",
        status: p.status,
        clientName: p.client?.name || "(无客户)",
        clientTag: p.client?.tag,
        budget: p.budget,
        feePercent: p.feePercent,
        stalledDays: p.stalledDays || 0,
        candidates: {
          total,
          byStage: candByStage,
        },
        metrics: {
          recommended: recommendedCount,
          interviewed: interviewedCount,
          offered: offeredCount,
          hired: hiredCount,
        },
        progress,
        // 2026-12-15: 项目职位审核状态 + 当前用户是否可审核
        reviewStatus: normalizeReviewStatus(p.reviewStatus),
        reviewNote: p.reviewNote ?? null,
        reviewedAt: p.reviewedAt ?? null,
        canReview: await canReviewProject(p, session.id),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
      };
    }));

    return NextResponse.json({
      ok: true,
      projects: result,
      count: result.length,
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "fetch_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}

// v0.7.28: POST 创建项目 (OA 字段对齐 路线 A Day 3-4)
// Body: { title, clientId, jdText, jdParsed, profileRaw, profile, profilePresetId,
//         budget, feePercent, feeRate, ...v0.7.28 14 字段, ownerId }
// 鉴权: 5 角色都允许 (requireUser, advisor/leader/boss/admin/finance)
// 自动用 ws-default-001 workspace
export async function POST(req: NextRequest) {
  let me: { id: string; role: string } | null = null;
  try {
    requireUser(req);
    me = getSession(req);
    if (!me) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }

  // 必填字段: title + workspaceId (默认 ws-default-001)
  if (!body.title || typeof body.title !== "string" || !body.title.trim()) {
    return NextResponse.json(
      { ok: false, error: "title_required", message: "项目名称必填" },
      { status: 400 }
    );
  }
  const workspaceId = await resolveDefaultWorkspaceId(); // 2026-12-08: 不再写死 ws-default-001 (生产真实 id 是 ws-demo-001)
  // ownerId: body.ownerId 优先, 否则用 me.id
  const ownerId = (typeof body.ownerId === "string" && body.ownerId) || me!.id;

  // v0.7.28: 14 字段 + 兜底 (类型安全 + 防 null)
  const v0728Fields = {
    clientContact:  body.clientContact   ?? null,
    priority:       typeof body.priority === "string" && body.priority ? body.priority : "P1",
    industry:       body.industry        ?? null,
    jobFunction:    body.jobFunction     ?? null,
    city:           body.city            ?? null,
    address:        body.address         ?? null,
    feeRate:        typeof body.feeRate === "number" ? body.feeRate : null,
    guaranteeMonths: typeof body.guaranteeMonths === "number" ? body.guaranteeMonths : null,
    exclusivity:    Boolean(body.exclusivity),
    companySize:    body.companySize     ?? null,
    urgentReason:   body.urgentReason    ?? null,
    salaryMin:      typeof body.salaryMin === "number" ? body.salaryMin : null,
    salaryMax:      typeof body.salaryMax === "number" ? body.salaryMax : null,
    highlight:      body.highlight       ?? null,
    // 2026-12-22 品聘借鉴: 预计到岗日期 (品聘 joborder.startDate)
    dateNeeded:     parseDateNeeded(body.dateNeeded),
  };

  // v0.8.50.5: 猎头 SOP 职位分析 — 结构化字段非空时确定性合成 profile / jdParsed (优先于零散画像)
  const brief = body.jobBrief !== undefined ? parseJobBrief(body.jobBrief) : null;
  const hasBrief = !!brief && !isJobBriefEmpty(brief);
  // 2026-12-17: 只有四段原文 blocks 也要落库 (供编辑页回显); 但 profile/jdParsed 仍只在结构化字段非空时重算
  const hasBlocks = !!brief && hasJobBriefBlocks(brief);
  const briefMeta = {
    title: body.title.trim(),
    city: body.city || null,
    industry: body.industry || null,
    salaryMin: typeof body.salaryMin === "number" ? body.salaryMin : null,
    salaryMax: typeof body.salaryMax === "number" ? body.salaryMax : null,
    jdText: body.jdText || null,
  };
  const profileToSave = hasBrief
    ? JSON.stringify(buildProfileFromJobBrief(briefMeta, brief!))
    : body.profile || null;
  const jdParsedToSave = hasBrief
    ? JSON.stringify(buildJdParsedFromJobBrief(briefMeta, brief!))
    : body.jdParsed || null;
  const profileRawToSave = body.profileRaw || (hasBrief ? buildProfileRawFromJobBrief(briefMeta, brief!) : null);

  try {
    // 2026-12-15: 项目职位审核初始状态 (leader/boss/admin 或无直属上级免审 approved; 否则 pending)
    const initialReview = await resolveProjectInitialReview(ownerId);
    const project = await (prisma as any).project.create({
      data: {
        workspaceId,
        title: body.title.trim(),
        ownerId,
        clientId: body.clientId || null,
        jdText: body.jdText || null,
        jdParsed: jdParsedToSave,
        profileRaw: profileRawToSave,
        profile: profileToSave,
        profilePresetId: body.profilePresetId || null,
        jobBrief: hasBrief || hasBlocks ? JSON.stringify(brief) : null,
        budget: typeof body.budget === "number" ? body.budget : null,
        feePercent: typeof body.feePercent === "number" ? body.feePercent : null,
        // 14 v0.7.28 字段
        ...v0728Fields,
        // 2026-12-15: 审核初始字段
        ...initialReview,
        stage: "sourced",
        status: "active",
        stalledDays: 0,
        // 2026-12-25 品聘借鉴: 共享给全员 (可选, 默认 false 仅项目成员+admin 可见)
        isShared: body.isShared === true || body.isShared === "true",
      },
      select: {
        id: true,
        title: true,
        clientId: true,
        ownerId: true,
        priority: true,
        industry: true,
        city: true,
        reviewStatus: true,
        isShared: true,
        createdAt: true,
      },
    });
    // 待审核: 通知创建者直属上级 (best-effort, 不阻塞创建响应)
    if (initialReview.reviewStatus === "pending") {
      const reviewerId = await getProjectReviewerId(ownerId);
      if (reviewerId && reviewerId !== me.id) {
        const submitterName = (me as any).name || me.id;
        void notifyReviewEvent({
          workspaceId,
          type: "project_review_submitted",
          recipientIds: [reviewerId],
          excludeUserId: me.id,
          payload: { projectId: project.id, projectTitle: project.title, ownerId },
          title: `项目职位待审核 · ${project.title}`,
          lines: [
            `**项目职位**: ${project.title}`,
            `**提交人**: ${submitterName}`,
            "请审核：通过后项目职位才生效",
          ],
          tone: "orange",
          url: `${appBaseUrl()}/advisor/projects/${project.id}`,
        });
      }
    }
    return NextResponse.json({ ok: true, project });
  } catch (e: any) {
    return NextResponse.json(
      { ok: false, error: "create_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
