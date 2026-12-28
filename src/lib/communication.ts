// AI Hunter · 沟通记录 service (v0.7.56+)
// 给小有 Copilot 写沟通记录的能力 (tool: add_communication)
//
// 设计 (维护者 2026-07-28 拍板):
//   1. 复用现有 Communication 表 (不动 prisma schema)
//   2. 鉴权: admin / project 成员 / 候选人 owner 都能写
//   3. 小有 写: type="ai_note" (跟人写的 call/wechat/message 区分)
//   4. direction 默认 outbound (顾问 → 候选人), 也可 inbound
//   5. content 长度 ≤ 4000 字 (跟 post-hire 反馈一致, 避免 LLM 一次性塞太多)
//
// 数据流:
//   小有 tool call → POST /api/xiaoyou/chat (cookie session)
//   → xiaoyouStream → addCommunication() (本文件)
//   → prisma.communication.create → 写 DB → 返 {ok, id}

import { prisma } from "./prisma";
import type { User } from "./data";

export type CommDirection = "outbound" | "inbound" | null;
export type CommType =
  | "ai_note"        // 小有 写 (本文件默认, 跟人写区分)
  | "call"           // 电话
  | "wechat"         // 微信
  | "message"        // 短信
  | "email"          // 邮件
  | "meeting"        // 面谈
  | "note"           // 备注
  | "followup"       // 入职回访 (post-hire 复用)
  | "onboarding_checkin"  // 入职检查节点
  | "post_hire_feedback"; // 入职反馈

export const VALID_COMM_TYPES: CommType[] = [
  "ai_note", "call", "wechat", "message", "email", "meeting", "note",
  "followup", "onboarding_checkin", "post_hire_feedback",
];

export const VALID_COMM_DIRECTIONS: CommDirection[] = ["outbound", "inbound", null];

export interface AddCommunicationInput {
  candidateId: string;
  /** 沟通类型, 默认 ai_note (小有 写) */
  type?: CommType;
  /** 主题, ≤ 200 字 */
  subject?: string;
  /** 内容, ≤ 4000 字 */
  content: string;
  /** 方向, 默认 outbound */
  direction?: CommDirection;
  /** 发生时间 ISO 8601, 默认 now */
  occurredAt?: string;
}

export interface AddCommunicationResult {
  ok: true;
  id: string;
  candidateId: string;
  type: CommType;
  subject: string | null;
  direction: CommDirection;
  createdAt: string;
}

export interface AddCommunicationError {
  ok: false;
  error: string;
  message: string;
}

export type AddCommunicationResponse = AddCommunicationResult | AddCommunicationError;

/**
 * 鉴权: 谁能给候选人写沟通记录?
 *   - admin: 例外, 都能写
 *   - 候选人 owner (Candidate.ownerId): 写
 *   - 候选人 owner 的上级 (manager chain, 递归 depth ≤ 10): 写
 *   - finance: 不允许 (跟其他业务操作一致)
 *   - 其他: 拒绝
 *
 * 决策 (v0.7.56): 跟 requireProjectMemberOrEditor 类似, 但范围是候选人 owner (不一定在项目组里)
 *   实战中候选人 owner = 当前负责该候选人的顾问, 大多数情况就是顾问本人
 */
export async function canAddCommunication(user: User, candidateId: string): Promise<boolean> {
  if (!user || !candidateId) return false;

  // admin 例外
  if (user.role === "admin") return true;

  // finance 不允许
  if (user.role === "finance") return false;

  // 查候选人
  const c = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { ownerId: true },
  });
  if (!c) return false;

  // 候选人 owner 本人
  if (c.ownerId === user.id) return true;

  // 候选人 owner 的上级链 (manager chain 向上递归)
  let current: any = await prisma.user.findUnique({
    where: { id: c.ownerId },
    select: { managerId: true },
  });
  let depth = 0;
  while (current?.managerId && depth < 10) {
    if (current.managerId === user.id) return true;
    current = await prisma.user.findUnique({
      where: { id: current.managerId },
      select: { managerId: true },
    });
    depth++;
  }

  return false;
}

/**
 * 加沟通记录 (小有 写)
 * 默认 type=ai_note, direction=outbound, 跟人写的沟通区分
 */
export async function addCommunication(
  user: User,
  input: AddCommunicationInput
): Promise<AddCommunicationResponse> {
  // 1. 入参校验
  if (!user) {
    return { ok: false, error: "no_user", message: "未登录" };
  }
  if (!input || typeof input !== "object") {
    return { ok: false, error: "invalid_input", message: "请求体必须为 JSON 对象" };
  }
  const candidateId = String(input.candidateId || "").trim();
  if (!candidateId) {
    return { ok: false, error: "missing_candidate_id", message: "candidateId 必填" };
  }
  const content = String(input.content || "").trim();
  if (!content) {
    return { ok: false, error: "missing_content", message: "content 必填" };
  }
  if (content.length > 4000) {
    return { ok: false, error: "content_too_long", message: `content 不能超过 4000 字, 实际 ${content.length}` };
  }
  const type: CommType = (input.type && VALID_COMM_TYPES.includes(input.type as CommType))
    ? (input.type as CommType)
    : "ai_note";
  const subject = String(input.subject || "").trim().slice(0, 200) || null;
  const direction: CommDirection = (input.direction && VALID_COMM_DIRECTIONS.includes(input.direction as CommDirection))
    ? (input.direction as CommDirection)
    : "outbound";
  const occurredAt = input.occurredAt && !Number.isNaN(Date.parse(input.occurredAt))
    ? new Date(input.occurredAt)
    : new Date();

  // 2. 鉴权
  const allowed = await canAddCommunication(user, candidateId);
  if (!allowed) {
    return {
      ok: false,
      error: "forbidden",
      message: `无权给该候选人写沟通记录 (您 ${user.role}:${user.id}, 候选人 ${candidateId})`,
    };
  }

  // 3. 候选人存在性校验 (避免 prisma 抛外键错)
  const c = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { id: true, name: true },
  });
  if (!c) {
    return { ok: false, error: "candidate_not_found", message: `候选人不存在: ${candidateId}` };
  }

  // 4. 写 DB
  const created = await prisma.communication.create({
    data: {
      candidateId,
      type,
      subject,
      content,
      direction,
      occurredAt,
    },
  });

  return {
    ok: true,
    id: created.id,
    candidateId: created.candidateId,
    type: type as CommType,
    subject: created.subject,
    direction,
    createdAt: created.createdAt.toISOString(),
  };
}
