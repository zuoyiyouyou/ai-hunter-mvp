/**
 * AI Hunter · 小有 (Xiaoyou) 多轮会话 (Session) 模块 (M2-3 / v0.8.43+)
 *
 * 职责:
 *   1. 3 个 tool 的业务实现: createSession / listSessions / archiveSession
 *   2. 软删: archiveSession 不真删, 加 archived=true (可 restore)
 *   3. workspace 隔离: 跨 workspace 不可见 (admin 例外)
 *   4. 鉴权: 只能操作自己的 session (admin 例外)
 *
 * 数据流 (创建):
 *   1. 校验 args + 检查 sessionId 冲突
 *   2. 调 ContextManager 创建实例 + 持久化到 DB
 *   3. 返 sessionId + title + turns (复用时) + tokenCount
 *
 * 复用:
 *   - src/lib/xiaoyou/context-manager.ts: ContextManager 类
 *   - prisma.xiaoyouSession: model
 *
 * 注意:
 *   - 不在 session.ts 里做 TypeBox 校验 (tool-wrapper 已经做了)
 *   - 不在 session.ts 里做 role 校验 (tool-wrapper 已经做了)
 *   - workspace 隔离 + ownership 校验在这里做 (跟 journal.ts 一致)
 */

import { prisma } from "../prisma";
import { ContextManager } from "./context-manager";
import type { ToolContext } from "./tools";

// ============== 类型定义 ==============

/** createSession 入参 */
export interface CreateSessionInput {
  sessionId?: string;
  title?: string;
  candidateId?: string;
  projectId?: string;
  /** 已存在时是否复用 (true: 复用, false: 报 session_already_exists) */
  reuse?: boolean;
}

/** createSession 返回值 */
export interface CreateSessionResult {
  id: string;
  title: string | null;
  turns: number;
  tokenCount: number;
  reused: boolean;
  candidateId: string | null;
  projectId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** listSessions filter */
export interface ListSessionsFilter {
  archived?: boolean;
  candidateId?: string;
  projectId?: string;
  limit?: number;
}

/** listSessions 返回值 */
export interface ListSessionsResult {
  total: number;
  sessions: Array<{
    id: string;
    title: string | null;
    tokenCount: number;
    turnCount: number;
    candidateId: string | null;
    projectId: string | null;
    archived: boolean;
    updatedAt: Date;
  }>;
}

/** archiveSession 入参 */
export interface ArchiveSessionInput {
  sessionId: string;
  /** true = 取消归档 */
  restore?: boolean;
}

/** archiveSession 返回值 */
export interface ArchiveSessionResult {
  id: string;
  archived: boolean;
  restored: boolean;
}

// ============== 鉴权 helper ============

/**
 * 检查 session 所有权 (workspace 隔离)
 * - admin: 例外, 可跨 workspace
 * - 其他: 必须 user.workspaceId == session.workspaceId AND session.userId == ctx.user.id
 *   注: 即使是同 workspace 其他人, 也不能改 (跟 journal 一样, 个人资源)
 */
async function checkSessionAccess(
  sessionId: string,
  ctx: ToolContext,
  needOwnership: boolean = true,
): Promise<{ allowed: true; workspaceId: string; userId: string } | { allowed: false; error: "not_found" | "no_permission"; message: string }> {
  const session = await prisma.xiaoyouSession.findUnique({
    where: { id: sessionId },
    select: { workspaceId: true, userId: true, archived: true },
  });
  if (!session) {
    return { allowed: false, error: "not_found", message: `session 不存在: ${sessionId}` };
  }

  // admin 例外
  if (ctx.user.role === "admin") {
    return { allowed: true, workspaceId: session.workspaceId, userId: session.userId };
  }

  // workspace 隔离
  const dbUser = await prisma.user.findUnique({
    where: { id: ctx.user.id },
    select: { workspaceId: true },
  });
  if (!dbUser?.workspaceId) {
    return { allowed: false, error: "no_permission", message: `user ${ctx.user.id} 无 workspaceId` };
  }
  if (session.workspaceId !== dbUser.workspaceId) {
    return {
      allowed: false,
      error: "no_permission",
      message: `workspace 隔离: user=${dbUser.workspaceId}, session=${session.workspaceId}, 不匹配`,
    };
  }

  // ownership 校验 (修改操作必须是自己创建的)
  if (needOwnership && session.userId !== ctx.user.id) {
    return {
      allowed: false,
      error: "no_permission",
      message: `无权操作他人 session (owner=${session.userId}, 当前=${ctx.user.id})`,
    };
  }

  return { allowed: true, workspaceId: session.workspaceId, userId: session.userId };
}

// ============== 错误归类 helper ==============

function classifySessionError(e: any): string {
  const msg = String(e?.message || e || "");
  if (msg.includes("session_already_exists") || msg.includes("session 已存在")) return "session_already_exists";
  if (msg.includes("session_not_found") || msg.includes("session 不存在") || msg.includes("not found") || msg.includes("Record to update not found")) return "not_found";
  if (msg.includes("workspace 隔离") || msg.includes("无权操作") || msg.includes("无 workspaceId")) return "no_permission";
  if (msg.includes("prisma") || /P\d{4}/.test(msg)) return "db_error";
  return "internal_error";
}

// ============== 业务实现 ============

/**
 * 1. createSession - 创建/复用会话
 * 输入: { sessionId?, title?, candidateId?, projectId?, reuse? }
 */
export async function createSession(
  args: CreateSessionInput,
  ctx: ToolContext,
): Promise<CreateSessionResult> {
  // 0. 参数 sanity
  if (!ctx?.user?.id) throw new Error("ctx.user 必填");

  // 1. 取 user 的 workspaceId (data.ts mock 没 workspaceId, 从 prisma 拿)
  const dbUser = await prisma.user.findUnique({
    where: { id: ctx.user.id },
    select: { workspaceId: true },
  });
  if (!dbUser?.workspaceId) {
    throw new Error(`user ${ctx.user.id} 无 workspaceId (数据异常)`);
  }

  // 2. sessionId 不传 → 生成
  const sessionId = args.sessionId || ContextManager.generateSessionId();

  // 3. 检查是否已存在
  const existing = await prisma.xiaoyouSession.findUnique({
    where: { id: sessionId },
  });

  if (existing) {
    if (!args.reuse) {
      const err: any = new Error(`session 已存在: ${sessionId} (传 reuse=true 可复用)`);
      err.code = "session_already_exists";
      throw err;
    }
    // 复用模式: 检查 workspace 隔离
    const access = await checkSessionAccess(sessionId, ctx, false);
    if (!access.allowed) throw new Error(access.message);

    return {
      id: existing.id,
      title: existing.title,
      turns: parseTurnCount(existing.turns),
      tokenCount: existing.tokenCount,
      reused: true,
      candidateId: existing.candidateId ?? null,
      projectId: existing.projectId ?? null,
      createdAt: existing.createdAt,
      updatedAt: existing.updatedAt,
    };
  }

  // 4. 创建新 session (走 ContextManager)
  const mgr = new ContextManager({
    sessionId,
    defaultStrategy: "extract_events",
  });
  mgr.setMeta({
    workspaceId: dbUser.workspaceId,
    userId: ctx.user.id,
    candidateId: args.candidateId,
    projectId: args.projectId,
  });
  if (args.title) mgr.title = args.title;
  const result = await mgr.archiveSession();

  // 5. 返结果
  const created = await prisma.xiaoyouSession.findUnique({
    where: { id: result.id },
  });
  if (!created) throw new Error(`create session 后查询失败: ${result.id}`);

  return {
    id: created.id,
    title: created.title,
    turns: result.turns,
    tokenCount: result.tokenCount,
    reused: false,
    candidateId: created.candidateId ?? null,
    projectId: created.projectId ?? null,
    createdAt: created.createdAt,
    updatedAt: created.updatedAt,
  };
}

/**
 * 2. listSessions - 列历史会话
 * 输入: { archived?, candidateId?, projectId?, limit? }
 */
export async function listSessions(
  args: ListSessionsFilter,
  ctx: ToolContext,
): Promise<ListSessionsResult> {
  // 0. 参数 sanity
  if (!ctx?.user?.id) throw new Error("ctx.user 必填");

  // 1. 取 user 的 workspaceId
  const dbUser = await prisma.user.findUnique({
    where: { id: ctx.user.id },
    select: { workspaceId: true },
  });
  if (!dbUser?.workspaceId) {
    throw new Error(`user ${ctx.user.id} 无 workspaceId (数据异常)`);
  }

  // 2. 构造 query
  const where: any = {
    workspaceId: dbUser.workspaceId,
    userId: ctx.user.id,  // 只列自己创建的
    archived: args.archived ?? false,  // 默认未归档
  };
  if (args.candidateId) where.candidateId = args.candidateId;
  if (args.projectId) where.projectId = args.projectId;

  // 3. 查
  const rows = await prisma.xiaoyouSession.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    take: args.limit ?? 50,
  });

  return {
    total: rows.length,
    sessions: rows.map((r) => ({
      id: r.id,
      title: r.title,
      tokenCount: r.tokenCount,
      turnCount: parseTurnCount(r.turns),
      candidateId: r.candidateId ?? null,
      projectId: r.projectId ?? null,
      archived: r.archived,
      updatedAt: r.updatedAt,
    })),
  };
}

/**
 * 3. archiveSession - 归档 / 恢复
 * 输入: { sessionId, restore? }
 *  - restore=true: 取消归档
 *  - restore=false (默认): 软删
 */
export async function archiveSession(
  args: ArchiveSessionInput,
  ctx: ToolContext,
): Promise<ArchiveSessionResult> {
  // 0. 参数 sanity
  if (!args?.sessionId) throw new Error("sessionId 必填");
  if (!ctx?.user?.id) throw new Error("ctx.user 必填");

  // 1. ownership + workspace 校验
  const access = await checkSessionAccess(args.sessionId, ctx, true);
  if (!access.allowed) throw new Error(access.message);

  // 2. 读当前状态
  const session = await prisma.xiaoyouSession.findUnique({
    where: { id: args.sessionId },
    select: { archived: true },
  });
  if (!session) {
    throw new Error(`session 不存在: ${args.sessionId}`);
  }

  // 3. 计算新状态
  const restoreMode = args.restore === true;
  const newArchived = restoreMode ? false : true;

  // 4. 幂等性检查
  if (session.archived === newArchived) {
    return {
      id: args.sessionId,
      archived: newArchived,
      restored: restoreMode,
    };
  }

  // 5. 更新
  await prisma.xiaoyouSession.update({
    where: { id: args.sessionId },
    data: { archived: newArchived, updatedAt: new Date() },
  });

  return {
    id: args.sessionId,
    archived: newArchived,
    restored: restoreMode,
  };
}

// ============== 内部 helpers ==============

/** 解析 turns JSON 字符串, 返 turn 数 */
function parseTurnCount(turnsJson: string): number {
  try {
    const arr = JSON.parse(turnsJson);
    return Array.isArray(arr) ? arr.length : 0;
  } catch {
    return 0;
  }
}

// ============== 错误分类 export (tools.ts handler 包装用) ============

export { classifySessionError };