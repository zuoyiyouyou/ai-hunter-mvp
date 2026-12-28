// AI Hunter · 飞书反向通道 helpers (2026-09-11 从 admin-auth.ts 拆分)
//
// 内容: getUserByOpenId / inferRecentContextForUser (v0.7.57 飞书 webhook 上下文注入)
// 拆出原因: 独立的"飞书 open_id 反查 + 最近活动反推"域, 内部仅依赖 prisma, 边界干净
// 注意: admin-auth.ts re-export, 外部 import 路径不变

import { prisma as _prismaForAuth } from "./prisma";

/**
 * 飞书 open_id 反查 user (走 prisma DB, 不用 TEAM_MEMBERS 静态数据)
 * 用途: HR 在飞书给小有发消息 → webhook 收到 open_id → 查 userId → 注入 context
 *
 * 决策 (维护者 2026-07-28 拍板):
 *   1. 优先查 openId 列 (v0.7.57 新字段, Admin bind 流程写入)
 *   2. fallback 查 feishuUserId 列 (老 v0.7.0 字段, 部分 user 已写入)
 *   3. 都没找到 → return null (webhook 返"未绑定"卡片)
 *
 * 注: 返回 prisma User 行 (含 role/workspaceId), 跟 TEAM_MEMBERS User 兼容 (字段名一致)
 */
export async function getUserByOpenId(openId: string): Promise<{
  id: string;
  name: string;
  role: string;
  workspaceId: string;
  phone: string | null;
  feishuUserId: string | null;
  openId: string | null;
} | null> {
  if (!openId || typeof openId !== "string") return null;
  // 1. 优先 v0.7.57 openId 字段
  let user = await (_prismaForAuth as any).user.findUnique({
    where: { openId },
    select: {
      id: true,
      name: true,
      role: true,
      workspaceId: true,
      phone: true,
      feishuUserId: true,
      openId: true,
    },
  });
  if (user) return user;
  // 2. fallback feishuUserId (老字段, 历史数据兜底)
  user = await (_prismaForAuth as any).user.findUnique({
    where: { feishuUserId: openId },
    select: {
      id: true,
      name: true,
      role: true,
      workspaceId: true,
      phone: true,
      feishuUserId: true,
      openId: true,
    },
  });
  return user;
}

/**
 * v0.7.57: HR 最近 1 小时活动反推 candidateId/projectId (飞书发消息的上下文)
 * 优先 Communication 表 (老 entry 路径), 兜底 ProjectCandidateStageEvent (新 stage 事件)
 *
 * 返回: { candidateId, projectId } | null
 */
export async function inferRecentContextForUser(userId: string, windowHours = 1): Promise<{
  candidateId: string;
  projectId: string | null;
} | null> {
  const since = new Date(Date.now() - windowHours * 3600 * 1000);

  // 1. Communication 表 (老 entry 路径) — candidateId 直接有
  // v0.7.57 修: Communication 暂无 userId 字段, 走 ProjectCandidateStageEvent 优先
  // 注: Communication.candidateId 必有, 但不知道哪个 user 触发的 (无 userId 字段)
  // 所以走 stageEvent (有 byUserId 字段)

  // 2. ProjectCandidateStageEvent (新 stage 事件, 有 byUserId 字段, v0.7.39+)
  const recentEvent = await (_prismaForAuth as any).projectCandidateStageEvent.findFirst({
    where: {
      byUserId: userId,
      at: { gte: since },
    },
    orderBy: { at: "desc" },
    select: {
      projectCandidate: {
        select: { candidateId: true, projectId: true },
      },
    },
  });
  if (recentEvent?.projectCandidate) {
    return {
      candidateId: recentEvent.projectCandidate.candidateId,
      projectId: recentEvent.projectCandidate.projectId,
    };
  }

  // 3. Project.ownerId 兜底 (HR 最近创建/编辑的项目 → 关联到 first candidate)
  const recentProject = await (_prismaForAuth as any).project.findFirst({
    where: {
      OR: [{ ownerId: userId }, { mainConsultantId: userId }],
      updatedAt: { gte: since },
    },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      // v0.7.57 修: prisma schema 上 Project 的关联字段叫 candidates, 不是 projectCandidates
      candidates: {
        select: { candidateId: true },
        take: 1,
        orderBy: { updatedAt: "desc" },
      },
    },
  });
  if (recentProject?.candidates?.[0]) {
    return {
      candidateId: recentProject.candidates[0].candidateId,
      projectId: recentProject.id,
    };
  }

  return null;
}
