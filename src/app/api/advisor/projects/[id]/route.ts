// AI Hunter · Advisor Project 修改 API (v0.7.9.4 新增)
// /api/advisor/projects/[id]
//   GET   - 详情
//   PATCH - 修改 (鉴权: 创建者/主项目顾问/部门权限人 + 上级链)
//
// 维护者 14:46 决策 #4: 只有创建者或主项目顾问或有部门权限的人, 才能修改项目基本信息
// admin 例外 (后台管理可改所有)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { checkProjectEditor } from "@/lib/admin-auth";
import { normalizeReviewStatus } from "@/lib/review-shared";
import {
  parseJobBrief,
  sanitizeJobBrief,
  isJobBriefEmpty,
  buildProfileFromJobBrief,
  buildJdParsedFromJobBrief,
  buildProfileRawFromJobBrief,
} from "@/lib/job-brief";
import { hasJobBriefBlocks } from "@/lib/job-brief-blocks";
import {
  canReviewProject,
  getProjectReviewerId,
  getReviewUserRoles,
  notifyReviewEvent,
  appBaseUrl,
} from "@/lib/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  let me;
  try {
    me = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const project = await (prisma as any).project.findUnique({
    where: { id: params.id },
    include: { owner: { select: { id: true, name: true } }, mainConsultant: { select: { id: true, name: true } } },
  });
  if (!project) return NextResponse.json({ error: "not_found", message: "项目不存在" }, { status: 404 });

  // 2026-12-24: 项目只对项目成员可见 (admin 例外)
  const { getProjectAccess } = await import("@/lib/project-visibility");
  const access = await getProjectAccess(me.id, params.id);
  if (!access.canView) {
    return NextResponse.json(
      { error: "forbidden", message: "无权查看该项目（仅项目成员可见）" },
      { status: 403 }
    );
  }
  // 是否可管理成员 (与 POST/DELETE members 同一套鉴权: owner/mainConsultant/上级链/admin)
  let canManage = false;
  try {
    const guard = await checkProjectEditor(req, params.id);
    canManage = guard.allowed;
  } catch {
    canManage = false;
  }

  // 2026-12-15: 审核相关操作能力 (前端据此决定是否展示审核/重新提交按钮)
  const reviewerId = await getProjectReviewerId(project.ownerId);
  let reviewerName: string | null = null;
  if (reviewerId) {
    const reviewer = await prisma.user
      .findUnique({ where: { id: reviewerId }, select: { name: true } })
      .catch(() => null);
    reviewerName = reviewer?.name ?? null;
  }
  const roles = await getReviewUserRoles(me.id);
  const isAdmin = roles.includes("admin") || me.role === "admin";
  const review = {
    canReview: await canReviewProject(project, me.id),
    canResubmit:
      normalizeReviewStatus(project.reviewStatus) === "rejected" &&
      (me.id === project.ownerId || me.id === project.mainConsultantId || isAdmin),
    reviewerId,
    reviewerName,
  };

  // 2026-12-25 品聘借鉴: 详情返回带 isShared (project 全字段已含, 这里显式兜底布尔值)
  return NextResponse.json({
    ok: true,
    project: { ...project, isShared: !!project.isShared },
    review,
    canManage,
  });
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // v0.7.9.4: 鉴权 - 创建者/主项目顾问/上级链
  const guard = await checkProjectEditor(req, params.id);
  if (!guard.allowed) {
    return NextResponse.json(
      { error: "forbidden", message: guard.reason || "无权修改此项目" },
      { status: 403 }
    );
  }

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const data: any = {};
  if (body.title !== undefined) {
    const t = String(body.title).trim();
    if (!t) return NextResponse.json({ error: "missing_title" }, { status: 400 });
    data.title = t;
  }
  if (body.jdText !== undefined) data.jdText = body.jdText ? String(body.jdText) : null;
  if (body.profileRaw !== undefined) data.profileRaw = body.profileRaw ? String(body.profileRaw) : null;
  if (body.budget !== undefined) {
    const b = Number(body.budget);
    data.budget = isNaN(b) ? null : b;
  }
  if (body.feePercent !== undefined) {
    const f = Number(body.feePercent);
    data.feePercent = isNaN(f) ? null : f;
  }
  if (body.stage !== undefined) {
    const s = String(body.stage).trim();
    if (s) data.stage = s;
  }
  // 2026-12-22 品聘借鉴: 项目状态 (含新增 completed「已完成」) 白名单校验
  if (body.status !== undefined) {
    const PROJECT_STATUS_VALUES = ["active", "paused", "closed", "archived", "completed"];
    const st = String(body.status).trim();
    if (!PROJECT_STATUS_VALUES.includes(st)) {
      return NextResponse.json(
        { error: "invalid_status", message: `项目状态不合法, 允许值: ${PROJECT_STATUS_VALUES.join(" / ")}` },
        { status: 400 }
      );
    }
    data.status = st;
  }
  if (body.mainConsultantId !== undefined) {
    data.mainConsultantId = body.mainConsultantId ? String(body.mainConsultantId) : null;
  }
  // 2026-12-25 品聘借鉴: 共享给全员 (true=所有登录用户可见, false=仅项目成员+admin)
  if (body.isShared !== undefined) {
    data.isShared = body.isShared === true || body.isShared === "true";
  }

  // 2026-12-24: 顾问可多选 — consultantIds 是完整顾问列表; 首位写入 mainConsultantId (兼容旧逻辑),
  //   其余以 ProjectMember role="owner"(主顾问) 存成员表; 取消勾选则移除对应 owner 成员
  let consultantIdsToSync: string[] | null = null;
  if (body.consultantIds !== undefined) {
    if (!Array.isArray(body.consultantIds)) {
      return NextResponse.json(
        { error: "invalid_consultantIds", message: "consultantIds 必须是数组" },
        { status: 400 }
      );
    }
    const ids: string[] = Array.from(
      new Set(body.consultantIds.map((x: any) => String(x || "").trim()).filter(Boolean))
    );
    if (ids.length > 20) {
      return NextResponse.json(
        { error: "too_many_consultants", message: "顾问最多选择 20 位" },
        { status: 400 }
      );
    }
    if (ids.length > 0) {
      const found = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true } });
      const foundIds = new Set(found.map((u: any) => u.id));
      const missing = ids.filter((x) => !foundIds.has(x));
      if (missing.length > 0) {
        return NextResponse.json(
          { error: "invalid_consultant", message: `顾问不存在: ${missing.join(", ")}` },
          { status: 400 }
        );
      }
    }
    data.mainConsultantId = ids[0] || null;
    consultantIdsToSync = ids;
  }

  // v0.8.50.5: 项目/职位基础字段 (编辑页可直接改; 原白名单缺失导致改不了)
  for (const k of ["city", "industry", "jobFunction", "address", "highlight", "clientContact"] as const) {
    if (body[k] !== undefined) data[k] = body[k] ? String(body[k]).trim().slice(0, 2000) : null;
  }
  // 2026-12-22 品聘借鉴: 预计到岗日期
  if (body.dateNeeded !== undefined) {
    if (body.dateNeeded === "" || body.dateNeeded === null) data.dateNeeded = null;
    else {
      const dn = new Date(body.dateNeeded);
      if (Number.isNaN(dn.getTime())) {
        return NextResponse.json({ error: "invalid_date_needed", message: "预计到岗日期格式不正确" }, { status: 400 });
      }
      data.dateNeeded = dn;
    }
  }
  for (const k of ["salaryMin", "salaryMax"] as const) {
    if (body[k] !== undefined) {
      if (body[k] === "" || body[k] === null) data[k] = null;
      else {
        const n = Number(body[k]);
        data[k] = Number.isFinite(n) ? n : null;
      }
    }
  }

  // v0.8.50.5: 猎头 SOP 职位分析 (jobBrief)
  //   保存时若职位分析非空 ⇒ 用结构化字段确定性重算 profile / jdParsed,
  //   不再出现「改了 JD 但画像/评分还是旧的」的问题。
  let briefSubmitted = false;
  let briefObj = null as ReturnType<typeof parseJobBrief> | null;
  if (body.jobBrief !== undefined) {
    briefSubmitted = true;
    const parsed = parseJobBrief(body.jobBrief);
    briefObj = parsed;
    // 2026-12-17: 结构化字段为空但四段原文 blocks 非空时也要落库 (供编辑页回显)
    data.jobBrief =
      isJobBriefEmpty(parsed) && !hasJobBriefBlocks(parsed) ? null : JSON.stringify(parsed);
  }

  // 2026-12-15: 已驳回的项目职位可重新提交审核 (允许同时修改其他字段)
  const resubmit = body.resubmit === true;
  if (resubmit) {
    if (normalizeReviewStatus(guard.project?.reviewStatus) !== "rejected") {
      return NextResponse.json(
        { ok: false, error: "not_rejected", message: "只有已驳回的项目职位可以重新提交审核" },
        { status: 409 }
      );
    }
    data.reviewStatus = "pending";
    data.reviewedById = null;
    data.reviewedAt = null;
    data.reviewNote = null;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "no_fields", message: "至少传一个可修改字段" }, { status: 400 });
  }

  let profileRecalculated = false;
  if (briefSubmitted && briefObj && !isJobBriefEmpty(briefObj)) {
    const existing = await (prisma as any).project.findUnique({
      where: { id: params.id },
      select: { title: true, city: true, industry: true, salaryMin: true, salaryMax: true, jdText: true, profileRaw: true },
    }).catch(() => null);
    const meta = {
      title: data.title ?? existing?.title ?? "",
      city: data.city !== undefined ? data.city : existing?.city ?? null,
      industry: data.industry !== undefined ? data.industry : existing?.industry ?? null,
      salaryMin: data.salaryMin !== undefined ? data.salaryMin : existing?.salaryMin ?? null,
      salaryMax: data.salaryMax !== undefined ? data.salaryMax : existing?.salaryMax ?? null,
      jdText: data.jdText !== undefined ? data.jdText : existing?.jdText ?? null,
    };
    data.profile = JSON.stringify(buildProfileFromJobBrief(meta, briefObj));
    data.jdParsed = JSON.stringify(buildJdParsedFromJobBrief(meta, briefObj));
    if (data.profileRaw === undefined && !String(existing?.profileRaw || "").trim()) {
      data.profileRaw = buildProfileRawFromJobBrief(meta, briefObj);
    }
    profileRecalculated = true;
  }

  try {
    const updated = await (prisma as any).project.update({ where: { id: params.id }, data });
    // 2026-12-24: 同步多位顾问到 ProjectMember (role="owner" 表示主顾问, 可多位)
    if (consultantIdsToSync) {
      const ownerUserId = updated.ownerId;
      const existingMembers = await (prisma as any).projectMember.findMany({
        where: { projectId: params.id },
        select: { id: true, userId: true, role: true },
      });
      const desired = new Set(consultantIdsToSync);
      for (const m of existingMembers) {
        if (m.role === "owner" && !desired.has(m.userId)) {
          await (prisma as any).projectMember.delete({ where: { id: m.id } });
        }
      }
      for (const uid of consultantIdsToSync) {
        if (uid === ownerUserId) continue; // 创建者本身已是 owner, 不重复入成员表
        const ex = existingMembers.find((m: any) => m.userId === uid);
        if (ex) {
          if (ex.role !== "owner") {
            await (prisma as any).projectMember.update({ where: { id: ex.id }, data: { role: "owner" } });
          }
        } else {
          await (prisma as any).projectMember.create({
            data: { projectId: params.id, userId: uid, role: "owner", joinedById: guard.user.id },
          });
        }
      }
    }
    if (resubmit) {
      // 重新提交后通知审核人 (best-effort)
      const reviewerId = await getProjectReviewerId(updated.ownerId);
      if (reviewerId && reviewerId !== guard.user.id) {
        const submitterName = (guard.user as any).name || guard.user.id;
        void notifyReviewEvent({
          workspaceId: updated.workspaceId,
          type: "project_review_submitted",
          recipientIds: [reviewerId],
          excludeUserId: guard.user.id,
          payload: {
            projectId: updated.id,
            projectTitle: updated.title,
            ownerId: updated.ownerId,
            action: "resubmitted",
          },
          title: `项目职位待审核 · ${updated.title}`,
          lines: [
            `**项目职位**: ${updated.title}`,
            `**提交人**: ${submitterName}`,
            "请审核：通过后项目职位才生效",
          ],
          tone: "orange",
          url: `${appBaseUrl()}/advisor/projects/${updated.id}`,
        });
      }
    }
    return NextResponse.json({
      ok: true,
      project: updated,
      profileRecalculated,
      message: resubmit
        ? "项目已重新提交审核"
        : profileRecalculated
          ? "项目已更新，并已按职位分析重算岗位画像"
          : "项目已更新",
    });
  } catch (e: any) {
    return NextResponse.json({ error: "update_failed", message: e?.message || String(e) }, { status: 500 });
  }
}
