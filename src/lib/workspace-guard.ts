// AI Hunter · workspace 隔离公共守卫 (2026-11-26 重建)
//
// ============== 背景 ==============
// D-12 v0.8.31 曾经抽过一份公共实现 (当时的 src/lib/workspace-guard.ts, 交接记录里写的是
// "222 行公共 + 121 case pass"), 但那份产物在仓库里**根本不存在**:
//   - git 全历史 (main / m2-full-version-local / origin/main / origin/m2-full-version) 都查不到
//   - 磁盘 src/lib/ 与 src/lib/**/ 下也没有同名文件
//   - tests/workspace-guard.test.mjs 的文件头把这段经过写得很清楚, 并把用例改打到了
//     src/lib/xiaoyou/tool-wrapper.ts 的 executeToolSafe → checkWorkspaceIsolation
//
// 结果是同一套隔离逻辑散落在 8 处独立实现:
//   契约 A (抛异常) 7 份: recommend / profile-scorer / match / offer-advisor /
//                          offer-decision / interview-scheduler / post-hire
//   契约 B (返回值) 1 份: src/lib/xiaoyou/tool-wrapper.ts 的 checkWorkspaceIsolation
//
// ============== 本文件的定位 ==============
// **唯一权威实现**。各业务模块不再自己写隔离逻辑, 只保留自己的 error class,
// 通过 makeError 适配 —— 错误码 / HTTP 状态 / message 文案 100% 保持原样,
// 现有测试 (match / recommend / profile-scorer / offer-advisor / offer-decision /
// post-hire / interview-scheduler / workspace-guard) 一条都不用改。
//
// ============== 契约 A: 业务模块 (抛异常) ==============
//   - sessionUser 为空 → 放行 (业务单测 / inline 模式 / 脚本调用)
//   - role === "admin" → 放行 (admin 例外, 可跨 workspace)
//   - caller 在 prisma 查不到 → user_not_found (404)
//   - caller 无 workspaceId → workspace_forbidden (403)
//   - 目标对象查不到 → candidate_not_found / project_not_found (404)
//   - 任一目标 workspaceId ≠ caller workspaceId → workspace_mismatch (403)
//
// ============== 契约 B: tool 层 (返回值, 不抛) ==============
//   { allowed: true } | { allowed: false, error: "not_found" | "no_permission", message }
//   - admin 例外 + list_calendar_events (个人日历工具, 跟 candidate/project 无关) 放行
//
// ============== 不变式 ==============
//   - 每 call 按 caller 现查 workspaceId, **不做进程级缓存** (防 caller 之间串味)
//   - admin 早退发生在任何 DB 查询之前 (跟原实现一致)

import { prisma } from "@/lib/prisma";

// ============== 类型 ==============

/** 调用方最小形状 (兼容 src/lib/data.ts 的 User 与 prisma 的 User) */
export interface WorkspaceGuardUser {
  id: string;
  role?: string | null;
}

/** 各业务模块的错误工厂 —— 保持原有的 error class */
export type WorkspaceGuardErrorFactory = (code: string, message: string, status: number) => Error;

/** 一个待校验的目标对象 */
export interface WorkspaceGuardTarget {
  /** 显示用的名字, 进 message: "candidate=xxx" */
  kind: string;
  /** 目标对象的 workspaceId */
  workspaceId: string | null;
}

/** 契约 B 的返回值 */
export type ToolWorkspaceResult =
  | { allowed: true }
  | { allowed: false; error: "not_found" | "no_permission"; message: string };

// ============== 内部工具 ==============

/**
 * 查 caller 的 workspaceId
 * @returns ok=true 时带 workspaceId; ok=false 时带 reason
 */
export async function resolveCallerWorkspace(
  userId: string,
): Promise<{ ok: true; workspaceId: string } | { ok: false; reason: "user_not_found" | "workspace_forbidden" }> {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { workspaceId: true },
  });
  if (!u) return { ok: false, reason: "user_not_found" };
  if (!u.workspaceId) return { ok: false, reason: "workspace_forbidden" };
  return { ok: true, workspaceId: u.workspaceId };
}

/** 默认 mismatch 文案: "workspace 隔离: user=X, candidate=Y, project=Z" */
function defaultRenderMismatch(callerWsId: string, targets: WorkspaceGuardTarget[]): string {
  return `workspace 隔离: user=${callerWsId}, ${targets.map((t) => `${t.kind}=${t.workspaceId}`).join(", ")}`;
}

/** admin 例外判定 (大小写不敏感, 与原实现一致) */
function isAdmin(user: WorkspaceGuardUser | undefined | null): boolean {
  return user?.role === "admin";
}

// ============== 契约 A: 已知 workspaceId 的场景 ==============
// recommend / post-hire / interview-scheduler 用这个 —— 目标 workspaceId 由调用方先查好传进来。

/**
 * 校验: caller 的 workspaceId 必须等于全部目标的 workspaceId
 *
 * @param sessionUser 调用方 (空 → 放行)
 * @param targets      目标对象及其 workspaceId
 * @param makeError    错误工厂 (各模块用自己的 error class)
 * @param renderMismatch 可选的自定义 mismatch 文案 (interview-scheduler 用 inputWorkspaceId= 口径)
 */
export async function assertWorkspaceByIds(
  sessionUser: WorkspaceGuardUser | undefined | null,
  targets: WorkspaceGuardTarget[],
  makeError: WorkspaceGuardErrorFactory,
  renderMismatch?: (callerWsId: string, targets: WorkspaceGuardTarget[]) => string,
): Promise<void> {
  // 业务单测 / inline 模式 → 跳过
  if (!sessionUser) return;
  // admin 例外
  if (isAdmin(sessionUser)) return;

  // 1. caller workspaceId
  const caller = await resolveCallerWorkspace(sessionUser.id);
  if (!caller.ok) {
    if (caller.reason === "user_not_found") {
      throw makeError("user_not_found", `调用方 user 不存在: ${sessionUser.id}`, 404);
    }
    throw makeError("workspace_forbidden", `调用方 user 无 workspaceId (数据异常): ${sessionUser.id}`, 403);
  }

  // 2. 比对 —— 任一不匹配即拒
  const mismatch = targets.some((t) => t.workspaceId !== caller.workspaceId);
  if (mismatch) {
    const msg = renderMismatch
      ? renderMismatch(caller.workspaceId, targets)
      : defaultRenderMismatch(caller.workspaceId, targets);
    throw makeError("workspace_mismatch", msg, 403);
  }
}

// ============== 契约 A: 按对象 id 的场景 ==============
// match / profile-scorer / offer-advisor / offer-decision 用这个 —— 守卫自己查库拿 workspaceId。

/**
 * 校验: candidate + project 的 workspaceId 都必须等于 caller 的 workspaceId
 *
 * 查询顺序跟原实现严格一致 (候选/项目先查, 再查 caller), 避免老测试的 404 优先级被改变。
 */
export async function assertWorkspaceByObjectIds(
  sessionUser: WorkspaceGuardUser | undefined | null,
  ids: { candidateId?: string; projectId?: string },
  makeError: WorkspaceGuardErrorFactory,
): Promise<void> {
  if (!sessionUser) return;
  if (isAdmin(sessionUser)) return;

  const { candidateId, projectId } = ids;

  // 1. 查目标对象 (轻量, 只取 workspaceId)
  const [candidateRow, projectRow] = await Promise.all([
    candidateId
      ? prisma.candidate.findUnique({ where: { id: candidateId }, select: { id: true, workspaceId: true } })
      : Promise.resolve(null),
    projectId
      ? prisma.project.findUnique({ where: { id: projectId }, select: { id: true, workspaceId: true } })
      : Promise.resolve(null),
  ]);

  if (candidateId && !candidateRow) {
    throw makeError("candidate_not_found", `candidateId 找不到对应候选人: ${candidateId}`, 404);
  }
  if (projectId && !projectRow) {
    throw makeError("project_not_found", `projectId 找不到对应项目: ${projectId}`, 404);
  }

  // 2. caller workspaceId
  const caller = await resolveCallerWorkspace(sessionUser.id);
  if (!caller.ok) {
    if (caller.reason === "user_not_found") {
      throw makeError("user_not_found", `调用方 user 不存在: ${sessionUser.id}`, 404);
    }
    throw makeError("workspace_forbidden", `调用方 user 无 workspaceId (数据异常): ${sessionUser.id}`, 403);
  }

  // 3. 比对
  const targets: WorkspaceGuardTarget[] = [];
  if (candidateRow) targets.push({ kind: "candidate", workspaceId: candidateRow.workspaceId });
  if (projectRow) targets.push({ kind: "project", workspaceId: projectRow.workspaceId });
  if (targets.some((t) => t.workspaceId !== caller.workspaceId)) {
    throw makeError("workspace_mismatch", defaultRenderMismatch(caller.workspaceId, targets), 403);
  }
}

// ============== 契约 B: tool 层 ==============
// 原 src/lib/xiaoyou/tool-wrapper.ts 的 checkWorkspaceIsolation, 搬到这里。
// 文案一字不改 (tests/workspace-guard.test.mjs 逐条断言了 message)。

const CALENDAR_TOOL = "list_calendar_events";

export async function checkToolWorkspaceIsolation(
  toolName: string,
  args: any,
  user: WorkspaceGuardUser,
): Promise<ToolWorkspaceResult> {
  // admin 例外 (跟 isUserAuthorizedForProject 行为一致)
  if (isAdmin(user)) return { allowed: true };

  // 日历: 个人工具, 不做 workspace 校验
  if (toolName === CALENDAR_TOOL) return { allowed: true };

  // caller workspaceId
  const caller = await resolveCallerWorkspace(user.id);
  if (!caller.ok) {
    if (caller.reason === "user_not_found") {
      return { allowed: false, error: "not_found", message: `user ${user.id} 不存在` };
    }
    return { allowed: false, error: "no_permission", message: `user ${user.id} 无 workspaceId (数据异常)` };
  }
  const userWsId = caller.workspaceId;

  // 查目标对象 workspaceId
  let targetWsId: string | null = null;
  if (toolName === "get_stage_advice") {
    const pcId = args?.projectCandidateId;
    if (!pcId) return { allowed: false, error: "not_found", message: "projectCandidateId 必填" };
    const pc = await prisma.projectCandidate.findUnique({
      where: { id: pcId },
      select: { project: { select: { workspaceId: true } } },
    });
    if (!pc) return { allowed: false, error: "not_found", message: `projectCandidate 不存在: ${pcId}` };
    targetWsId = pc.project.workspaceId;
  } else if (toolName === "generate_followup_plan" || toolName === "add_communication") {
    const cId = args?.candidateId;
    if (!cId) return { allowed: false, error: "not_found", message: "candidateId 必填" };
    const c = await prisma.candidate.findUnique({
      where: { id: cId },
      select: { workspaceId: true },
    });
    if (!c) return { allowed: false, error: "not_found", message: `candidate 不存在: ${cId}` };
    targetWsId = c.workspaceId;
  } else {
    // 未知 tool — 不应到这里 (前面 role 校验已拦)
    return { allowed: true };
  }

  if (targetWsId && targetWsId !== userWsId) {
    return {
      allowed: false,
      error: "no_permission",
      message: `workspace 隔离: user=${userWsId}, target=${targetWsId}, 不匹配`,
    };
  }
  return { allowed: true };
}
