// AI Hunter · 审核规则服务端封装 (2026-12-15)
//
// 两个审核流程:
//   1) 项目职位审核: 猎头顾问新建项目职位 → pending 待审核 → 创建者直属上级
//      (User.managerId) 审核; 创建者本身是 leader/boss/admin 或无上级则免审 (approved)。
//      待审核/驳回期间禁止加候选人、生成推荐报告、约面试; 驳回后可修改再提交。
//   2) 推荐报告审核: 推荐人登记推荐 → pending 待审核 →
//      审核人 = 项目主顾问 (Project.mainConsultantId) + 项目创建者 (Project.ownerId)
//             + 项目成员 (ProjectMember.userId), 排除推荐人本人 (不允许自审);
//      无可审人时由 leader/admin/boss 角色兜底。
//      审核通过才计入推荐报告绩效; 驳回后可重新提交。
//
// 说明:
//   - reviewedById 只在「人工审核」时写入; 免审记录 reviewedById=null, reviewNote 写免审原因。
//   - 通知复用飞书卡片 + FeishuNotification, 失败永不抛出 (best-effort)。

import { prisma } from "@/lib/prisma";
import { getUserRoles } from "@/lib/user-roles";
import { sendFeishuCard } from "@/lib/feishu";
import { normalizeReviewStatus, type ReviewStatus } from "@/lib/review-shared";

/** 兜底审核权限: 老板 / 管理员 (项目职位审核兜底) */
export const PRIVILEGED_REVIEW_ROLES = ["boss", "admin"] as const;
/** 推荐报告审核兜底角色: 主管 / 老板 / 管理员 (问卷确认口径: admin / leader / boss 兜底) */
export const RECOMMENDATION_FALLBACK_ROLES = ["leader", "boss", "admin"] as const;
/** 创建者拥有这些角色时项目职位免审 */
export const PROJECT_EXEMPT_ROLES = ["leader", "boss", "admin"] as const;

export async function getReviewUserRoles(userId: string): Promise<string[]> {
  if (!userId) return [];
  try {
    return await getUserRoles(userId);
  } catch {
    return [];
  }
}

function isPrivileged(roles: string[]): boolean {
  return roles.some((r) => (PRIVILEGED_REVIEW_ROLES as readonly string[]).includes(r));
}

function isRecommendationFallback(roles: string[]): boolean {
  return roles.some((r) => (RECOMMENDATION_FALLBACK_ROLES as readonly string[]).includes(r));
}

/** 创建者的直属上级 (User.managerId), 无效/不存在/自指时返回 null */
export async function getDirectManagerId(userId: string): Promise<string | null> {
  if (!userId) return null;
  const user = await prisma.user
    .findUnique({ where: { id: userId }, select: { id: true, managerId: true } })
    .catch(() => null);
  if (!user?.managerId || user.managerId === user.id) return null;
  const manager = await prisma.user
    .findUnique({ where: { id: user.managerId }, select: { id: true } })
    .catch(() => null);
  return manager?.id ?? null;
}

export interface ProjectInitialReview {
  reviewStatus: ReviewStatus;
  reviewedById: string | null;
  reviewedAt: Date | null;
  reviewNote: string | null;
}

/**
 * 新建项目职位时的初始审核状态
 *  - 创建者是 leader/boss/admin → 免审 approved
 *  - 创建者无直属上级 → 免审 approved
 *  - 否则 → pending 待审核 (审核人 = 创建者直属上级)
 */
export async function resolveProjectInitialReview(creatorId: string): Promise<ProjectInitialReview> {
  const roles = await getReviewUserRoles(creatorId);
  if (roles.some((r) => (PROJECT_EXEMPT_ROLES as readonly string[]).includes(r))) {
    return {
      reviewStatus: "approved",
      reviewedById: null,
      reviewedAt: new Date(),
      reviewNote: "免审：创建者为 leader/boss/admin",
    };
  }
  const managerId = await getDirectManagerId(creatorId);
  if (!managerId) {
    return {
      reviewStatus: "approved",
      reviewedById: null,
      reviewedAt: new Date(),
      reviewNote: "免审：创建者无直属上级",
    };
  }
  return { reviewStatus: "pending", reviewedById: null, reviewedAt: null, reviewNote: null };
}

/** 项目职位审核人 = 创建者 (ownerId) 的直属上级 */
export async function getProjectReviewerId(ownerId: string): Promise<string | null> {
  return getDirectManagerId(ownerId);
}

export async function canReviewProject(
  project: { ownerId: string; reviewStatus?: string | null },
  userId: string,
): Promise<boolean> {
  if (!userId) return false;
  if (normalizeReviewStatus(project.reviewStatus) !== "pending") return false;
  // 创建者不能自审
  if (project.ownerId === userId) return false;
  const reviewerId = await getDirectManagerId(project.ownerId);
  if (reviewerId && reviewerId === userId) return true;
  const roles = await getReviewUserRoles(userId);
  return isPrivileged(roles);
}

export interface RecommendationReviewerOpts {
  /** 项目 ID: 传入时自动从库里补全 ownerId / mainConsultantId / ProjectMember */
  projectId?: string | null;
  projectOwnerId?: string | null;
  mainConsultantId?: string | null;
  /** 可选: 调用方已查到的项目成员 userId 列表 (与库里 ProjectMember 取并集) */
  memberIds?: string[] | null;
  submitterId: string;
}

/**
 * 推荐报告审核人列表 (问卷确认口径, 2026-12-16)
 *  - 组成: 项目主顾问 (mainConsultantId) + 项目创建者 (ownerId) + 项目成员 (ProjectMember.userId)
 *  - 顺序: 主顾问 → 创建者 → 项目成员; 去重; 排除推荐人本人 (不允许自审)
 *  - 列表为空表示没有可审人, 由 leader/admin/boss 角色兜底
 */
export async function resolveRecommendationReviewers(
  opts: RecommendationReviewerOpts,
): Promise<string[]> {
  let ownerId = (opts.projectOwnerId || "").trim();
  let mainConsultantId = (opts.mainConsultantId || "").trim();
  const memberIds = new Set<string>(
    (opts.memberIds || []).map((id) => (id || "").trim()).filter(Boolean),
  );

  const projectId = (opts.projectId || "").trim();
  if (projectId) {
    // 分表查询再合并, 避免 Prisma 嵌套 include (生产曾因嵌套 include 崩过)
    const [project, members] = await Promise.all([
      prisma.project
        .findUnique({
          where: { id: projectId },
          select: { ownerId: true, mainConsultantId: true },
        })
        .catch(() => null),
      prisma.projectMember
        .findMany({ where: { projectId }, select: { userId: true }, orderBy: { id: "asc" } })
        .catch(() => [] as Array<{ userId: string }>),
    ]);
    if (project) {
      ownerId = ownerId || (project.ownerId || "").trim();
      mainConsultantId = mainConsultantId || (project.mainConsultantId || "").trim();
    }
    for (const m of members) {
      const uid = (m.userId || "").trim();
      if (uid) memberIds.add(uid);
    }
  }

  const submitterId = (opts.submitterId || "").trim();
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (id: string) => {
    if (!id || id === submitterId || seen.has(id)) return;
    seen.add(id);
    out.push(id);
  };
  push(mainConsultantId);
  push(ownerId);
  for (const id of memberIds) push(id);
  return out;
}

/**
 * 推荐报告审核人 (单个, 兼容旧调用: 取审核人列表第一个)
 *  - 列表为空返回 null → 由 leader/admin/boss 兜底
 */
export async function resolveRecommendationReviewer(
  opts: RecommendationReviewerOpts,
): Promise<string | null> {
  const ids = await resolveRecommendationReviewers(opts);
  return ids[0] ?? null;
}

export async function canReviewRecommendation(
  rec: { sentById: string; reviewStatus?: string | null; projectId?: string | null },
  project: { id?: string | null; ownerId?: string | null; mainConsultantId?: string | null },
  userId: string,
): Promise<boolean> {
  if (!userId) return false;
  if (normalizeReviewStatus(rec.reviewStatus) !== "pending") return false;
  const reviewerIds = await resolveRecommendationReviewers({
    projectId: project.id || rec.projectId || null,
    projectOwnerId: project.ownerId,
    mainConsultantId: project.mainConsultantId,
    submitterId: rec.sentById,
  });
  const isSelf = userId === rec.sentById;
  const roles = await getReviewUserRoles(userId);
  const fallback = isRecommendationFallback(roles);
  // 审核人列表已排除推荐人本人 → 命中即非自审
  if (reviewerIds.includes(userId)) return true;
  if (fallback) {
    if (!isSelf) return true;
    // 推荐人本人是 leader/admin/boss: 仅当没有其他审核人时允许自审 (避免单人组织审核死锁)
    return reviewerIds.length === 0;
  }
  return false;
}

export interface ReviewNotifyParams {
  workspaceId: string;
  /** FeishuNotification.type, 例: project_review_submitted / recommendation_review_result */
  type: string;
  recipientIds: Array<string | null | undefined>;
  excludeUserId?: string | null;
  payload: Record<string, any>;
  title: string;
  lines: string[];
  tone?: "blue" | "green" | "red" | "orange";
  url?: string;
}

/** 审核相关飞书通知 (best-effort, 永不抛出) */
export async function notifyReviewEvent(params: ReviewNotifyParams): Promise<void> {
  try {
    const ids = Array.from(
      new Set(
        params.recipientIds.filter(
          (id): id is string => typeof id === "string" && id.length > 0 && id !== params.excludeUserId,
        ),
      ),
    );
    if (ids.length === 0) return;

    const users = await prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, openId: true, feishuUserId: true },
    });
    if (users.length === 0) return;

    const card: Record<string, any> = {
      config: { wide_screen_mode: true },
      header: {
        template: params.tone || "blue",
        title: { tag: "plain_text", content: params.title },
      },
      elements: [
        {
          tag: "div",
          text: { tag: "lark_md", content: params.lines.filter(Boolean).join("\n") },
        },
      ],
    };
    if (params.url) {
      card.elements.push({
        tag: "action",
        actions: [
          {
            tag: "button",
            text: { tag: "plain_text", content: "查看详情" },
            type: "primary",
            url: params.url,
          },
        ],
      });
    }

    await Promise.all(
      users.map(async (u) => {
        const receiveId = u.openId || u.feishuUserId;
        if (!receiveId) {
          await prisma.feishuNotification
            .create({
              data: {
                workspaceId: params.workspaceId,
                userId: u.id,
                type: params.type,
                payload: JSON.stringify({ ...params.payload, reason: "no_feishu_openId" }),
                status: "skipped",
                errorMsg: "无飞书 openId, 跳过推送",
              },
            })
            .catch(() => {});
          return;
        }
        const result = await sendFeishuCard(card, receiveId);
        await prisma.feishuNotification
          .create({
            data: {
              workspaceId: params.workspaceId,
              userId: u.id,
              type: params.type,
              payload: JSON.stringify(params.payload),
              status: result.ok ? "sent" : "failed",
              feishuMsgId: result.messageId,
              errorMsg: result.error,
              sentAt: result.ok ? new Date() : null,
            },
          })
          .catch(() => {});
      }),
    );
  } catch (e: any) {
    console.warn("[review-notify] 失败:", e?.message);
  }
}

/** 站内链接前缀 (飞书卡片按钮用, 未配置时回落到生产域名) */
export function appBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_APP_URL || "https://aihunter.example.com").replace(/\/+$/, "");
}
