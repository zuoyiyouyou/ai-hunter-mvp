// AI Hunter · 小有 (Xiaoyou) Copilot Tool Handlers
// D-12 阶段 3 续: tools.ts 拆 3 文件 - 2/3 (26 handler + 2 classify + 鉴权 + TOOL_HANDLERS)
//
// 包含:
//   - 26 个 handler 实现 (26 工具的全部分支)
//   - 2 个 classify helper (classifyJournalError / classifySessionError)
//   - 2 个鉴权 helper (isUserAuthorizedForCandidate / isUserAuthorizedForProject)
//   - TOOL_HANDLERS 路由表 (工具名 → handler)
//
// 跟 tools-types.ts 的对应关系: handler 完全按 ALL_TOOLS 顺序对应, 0 漏

import { prisma } from "../prisma";
import { getStageAdvice, type StageAdviceInput } from "../stage-advisor";
import { listCalendarEvents } from "../feishu-calendar";
import { generateFollowupPlan } from "../post-hire";
import { addCommunication, type AddCommunicationInput } from "../communication";
import { listMyApprovals, approve, reject } from "../feishu-approval";
import { batchResolveUsers } from "../feishu-contact";
import { createTask, updateTask, listTasks, completeTask } from "../feishu-task";
import { executeKnowledgeTool } from "./knowledge-base";
import { createSession, listSessions, archiveSession, classifySessionError as classifySessionErrorInternal } from "./session";
import { TEAM_MEMBERS, type User } from "../data";
// v0.8.49+ M5-1: mmx-cli wrapper (M5-1 寻源 + 后续 Phase 3 OCR 复用)
import { mmxSearch, MmxError } from "../mmx-cli";
import {
  createNote as createNoteImpl,
  listNotes as listNotesImpl,
  getNote as getNoteImpl,
  updateNote as updateNoteImpl,
  deleteNote as deleteNoteImpl,
  type CreateNoteInput,
  type ListNotesFilter,
  type UpdateNotePatch,
} from "./journal";
import type { ToolContext, ToolResult } from "./tools-types";

// ============== 鉴权 helpers ==============

/**
 * 找 user 是不是候选人 owner / 上级链 / admin
 * 跟 communication.canAddCommunication 逻辑一致, 但给其他 tool 复用
 */
export async function isUserAuthorizedForCandidate(
  user: User,
  candidateId: string
): Promise<boolean> {
  if (!user || !candidateId) return false;
  if (user.role === "admin") return true;
  if (user.role === "finance") return false; // finance 不管业务数据

  const c = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { ownerId: true },
  });
  if (!c) return false;
  if (c.ownerId === user.id) return true;

  // 上级链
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
 * 找 user 是不是项目成员 / owner / mainConsultant / 上级链 / admin
 * 跟 admin-auth.checkProjectMemberOrEditor 逻辑一致
 */
export async function isUserAuthorizedForProject(
  user: User,
  projectId: string
): Promise<boolean> {
  if (!user || !projectId) return false;
  if (user.role === "admin") return true;
  if (user.role === "finance") return false;

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true, mainConsultantId: true },
  });
  if (!project) return false;
  if (project.ownerId === user.id) return true;
  if (project.mainConsultantId === user.id) return true;

  // ProjectMember 表
  const m = await prisma.projectMember.findUnique({
    where: { projectId_userId: { projectId, userId: user.id } },
  });
  if (m && m.role !== "contributor") return true;

  // 上级链 (owner)
  let current: any = await prisma.user.findUnique({
    where: { id: project.ownerId },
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

  // 上级链 (mainConsultant)
  if (project.mainConsultantId) {
    current = await prisma.user.findUnique({
      where: { id: project.mainConsultantId },
      select: { managerId: true },
    });
    depth = 0;
    while (current?.managerId && depth < 10) {
      if (current.managerId === user.id) return true;
      current = await prisma.user.findUnique({
        where: { id: current.managerId },
        select: { managerId: true },
      });
      depth++;
    }
  }

  return false;
}

// ============== Journal Handlers (5 个) ==============

/**
 * 1. xiaoyou_journal_create - 创建一条笔记
 * 输入: { title, content, category, candidateId?, projectId?, tags?, pinned?, searchWeb?, webSearchQuery? }
 * 鉴权: advisor/leader/boss/admin 都能 create
 * 业务级鉴权: candidate/project 必须同 workspace (journal.ts 内部)
 * 软删: 不适用 (create 新行)
 */
async function handleJournalCreate(
  args: CreateNoteInput,
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  // 必填参数 check (tool-wrapper 已经校验过, 这里 defensive 一下)
  if (!args?.title || !args?.content || !args?.category) {
    return {
      ok: false, toolName: "xiaoyou_journal_create",
      error: "missing_args",
      message: "title / content / category 必填",
      latencyMs: Date.now() - start,
    };
  }

  try {
    const note = await createNoteImpl(args, ctx);
    return {
      ok: true,
      toolName: "xiaoyou_journal_create",
      data: {
        id: note.id,
        title: note.title,
        category: note.category,
        content: note.content,
        candidateId: note.candidateId,
        projectId: note.projectId,
        tags: note.tags,
        pinned: note.pinned,
        metadata: note.metadata,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false,
      toolName: "xiaoyou_journal_create",
      error: classifyJournalError(e),
      message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 2. xiaoyou_journal_list - 列表笔记
 * 输入: { category?, candidateId?, projectId?, pinned?, includeDeleted?, limit?, offset? }
 * 鉴权: advisor/leader/boss/admin 都能 list
 * 默认只返自己创建的, admin 看全 workspace
 */
async function handleJournalList(
  args: ListNotesFilter,
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  try {
    const result = await listNotesImpl(args || {}, ctx);
    return {
      ok: true,
      toolName: "xiaoyou_journal_list",
      data: {
        total: result.total,
        notes: result.notes.map((n) => ({
          id: n.id,
          title: n.title,
          category: n.category,
          content: n.content.length > 200 ? n.content.slice(0, 200) + "..." : n.content,
          candidateId: n.candidateId,
          projectId: n.projectId,
          tags: n.tags,
          pinned: n.pinned,
          createdAt: n.createdAt,
          updatedAt: n.updatedAt,
        })),
        filter: result.filter,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false,
      toolName: "xiaoyou_journal_list",
      error: classifyJournalError(e),
      message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 3. xiaou_journal_get - 取单条笔记详情
 * 输入: { id, includeDeleted? }
 * 鉴权: advisor/leader/boss/admin 都能 get (workspace 隔离)
 */
async function handleJournalGet(
  args: { id: string; includeDeleted?: boolean },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  if (!args?.id) {
    return {
      ok: false, toolName: "xiaoyou_journal_get",
      error: "missing_args",
      message: "id 必填",
      latencyMs: Date.now() - start,
    };
  }
  try {
    const note = await getNoteImpl(args.id, ctx, { includeDeleted: !!args.includeDeleted });
    return {
      ok: true,
      toolName: "xiaoyou_journal_get",
      data: note,
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false,
      toolName: "xiaoyou_journal_get",
      error: classifyJournalError(e),
      message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 4. xiaoyou_journal_update - 更新笔记
 * 输入: { id, patch: { title?, content?, category?, tags?, pinned?, candidateId?, projectId? } }
 * 鉴权: 只能改自己创建的, admin 例外
 */
async function handleJournalUpdate(
  args: { id: string; patch: UpdateNotePatch },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  if (!args?.id) {
    return {
      ok: false, toolName: "xiaoyou_journal_update",
      error: "missing_args",
      message: "id 必填",
      latencyMs: Date.now() - start,
    };
  }
  if (!args?.patch || typeof args.patch !== "object") {
    return {
      ok: false, toolName: "xiaoyou_journal_update",
      error: "missing_args",
      message: "patch 必填且是 object",
      latencyMs: Date.now() - start,
    };
  }
  try {
    const note = await updateNoteImpl(args.id, args.patch, ctx);
    return {
      ok: true,
      toolName: "xiaoyou_journal_update",
      data: {
        id: note.id,
        title: note.title,
        category: note.category,
        content: note.content,
        candidateId: note.candidateId,
        projectId: note.projectId,
        tags: note.tags,
        pinned: note.pinned,
        updatedAt: note.updatedAt,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false,
      toolName: "xiaoyou_journal_update",
      error: classifyJournalError(e),
      message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 5. xiaoyou_journal_delete - 软删笔记
 * 输入: { id }
 * 鉴权: 只能删自己创建的, admin 例外
 * 幂等: 二次软删不报错
 */
async function handleJournalDelete(
  args: { id: string },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  if (!args?.id) {
    return {
      ok: false, toolName: "xiaoyou_journal_delete",
      error: "missing_args",
      message: "id 必填",
      latencyMs: Date.now() - start,
    };
  }
  try {
    const r = await deleteNoteImpl(args.id, ctx);
    return {
      ok: true,
      toolName: "xiaoyou_journal_delete",
      data: r,
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false,
      toolName: "xiaoyou_journal_delete",
      error: classifyJournalError(e),
      message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * journal 错误码归类 (跟 M1.4 风格一致, 简化版)
 * journal.ts throw 的 Error.message 形如 "xxx.invalid_args: ..."
 * 或 "xxx.not_found: ..." 或 "xxx.no_permission: ..."
 */
function classifyJournalError(e: any): string {
  const msg = e?.message || String(e);
  if (msg.includes("invalid_args")) return "invalid_args";
  if (msg.includes("not_found")) return "not_found";
  if (msg.includes("no_permission")) return "forbidden";
  if (msg.includes("prisma") || /p\d{4}/.test(msg)) return "exception";
  return "exception";
}

// ============== Session Handlers (3 个) ==============
//
// 3 个 tool 的 handler 统一调 src/lib/xiaoyou/session.ts 的业务函数
//   - xiaoyou_session_create  → createSession
//   - xiaoyou_session_list    → listSessions
//   - xiaoyou_session_archive → archiveSession
//
// session.ts 内部已做:
//   - ctx.user 取 workspaceId (走 prisma, 兼容 data.ts mock 缺 workspaceId)
//   - workspace 隔离 + ownership 校验
//   - 业务级 error code (session_already_exists / not_found / no_permission)
//
// 这里只做:
//   - 工具名 / 错误归类 (跟 journal handler 风格一致)
//   - 把 business result 包装成 ToolResult (ok/data 形状对齐)

/**
 * 1. xiaoyou_session_create - 创建/复用会话
 * 输入: { sessionId?, title?, candidateId?, projectId?, reuse? }
 * 鉴权: advisor/leader/boss/admin 都能 create (tool-wrapper 已校验)
 */
async function handleSessionCreate(
  args: { sessionId?: string; title?: string; candidateId?: string; projectId?: string; reuse?: boolean },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  try {
    const result = await createSession(args || {}, ctx);
    return {
      ok: true,
      toolName: "xiaoyou_session_create",
      data: {
        id: result.id,
        title: result.title,
        turns: result.turns,
        tokenCount: result.tokenCount,
        reused: result.reused,
        candidateId: result.candidateId,
        projectId: result.projectId,
        createdAt: result.createdAt,
        updatedAt: result.updatedAt,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false,
      toolName: "xiaoyou_session_create",
      error: classifySessionError(e),
      message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 2. xiaoyou_session_list - 列表会话
 * 输入: { archived?, candidateId?, projectId?, limit? }
 * 鉴权: advisor/leader/boss/admin 都能 list (workspace 隔离 + ownership 在 session.ts 内部)
 */
async function handleSessionList(
  args: { archived?: boolean; candidateId?: string; projectId?: string; limit?: number },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  try {
    const result = await listSessions(args || {}, ctx);
    return {
      ok: true,
      toolName: "xiaoyou_session_list",
      data: {
        total: result.total,
        sessions: result.sessions,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false,
      toolName: "xiaoyou_session_list",
      error: classifySessionError(e),
      message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * 3. xiaoyou_session_archive - 归档/恢复
 * 输入: { sessionId, restore? }
 * 鉴权: 只能操作自己创建的; admin 例外
 */
async function handleSessionArchive(
  args: { sessionId: string; restore?: boolean },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  if (!args?.sessionId) {
    return {
      ok: false,
      toolName: "xiaoyou_session_archive",
      error: "missing_args",
      message: "sessionId 必填",
      latencyMs: Date.now() - start,
    };
  }
  try {
    const result = await archiveSession(args, ctx);
    return {
      ok: true,
      toolName: "xiaoyou_session_archive",
      data: {
        id: result.id,
        archived: result.archived,
        restored: result.restored,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return {
      ok: false,
      toolName: "xiaoyou_session_archive",
      error: classifySessionError(e),
      message: e?.message || String(e),
      latencyMs: Date.now() - start,
    };
  }
}

/**
 * session 错误码归类 (跟 journal handler 风格一致)
 * session.ts 抛错的 message 形如:
 *   - "session 已存在: sess-xxx (传 reuse=true 可复用)" → session_already_exists
 *   - "session 不存在: sess-xxx" → not_found
 *   - "workspace 隔离: ..." → no_permission
 *   - "无权操作他人 session ..." → no_permission
 *   - "user xxx 无 workspaceId ..." → no_permission
 *   - 其它: 看 prisma / P-code → db_error
 */
function classifySessionError(e: any): string {
  return classifySessionErrorInternal(e);
}

// ============== 4 个基础 Handler (getStageAdvice / listCalendar / generateFollowup / addCommunication) ==============

/**
 * 1. get_stage_advice handler
 * 输入: { projectCandidateId }
 * 流程: 查 ProjectCandidate → 拉候选人 + 项目 + 沟通 + stageHistory → 调 getStageAdvice
 * 鉴权: 5 角色都能用 (这是建议, 不是写入), 但要求 user 对该项目有访问权
 */
async function handleGetStageAdvice(
  args: { projectCandidateId: string },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const { projectCandidateId } = args;

  if (!projectCandidateId || typeof projectCandidateId !== "string") {
    return {
      ok: false, toolName: "get_stage_advice",
      error: "missing_project_candidate_id",
      message: "projectCandidateId 必填",
      latencyMs: Date.now() - start,
    };
  }

  try {
    // 1) 查 ProjectCandidate
    const pc = await prisma.projectCandidate.findUnique({
      where: { id: projectCandidateId },
      include: {
        candidate: { select: { id: true, name: true, currentLevel: true, currentPosition: true, totalWorkYears: true, currentCompany: true, location: true } },
        project: { select: { id: true, title: true, clientId: true, industry: true, jobFunction: true, priority: true, client: { select: { name: true } } } },
        stageEvents: { orderBy: { at: "desc" }, take: 10 },
      },
    });
    if (!pc) {
      return { ok: false, toolName: "get_stage_advice", error: "not_found", message: `ProjectCandidate 不存在: ${projectCandidateId}`, latencyMs: Date.now() - start };
    }

    // 2) 鉴权
    const allowed = await isUserAuthorizedForProject(ctx.user, pc.projectId);
    if (!allowed) {
      return { ok: false, toolName: "get_stage_advice", error: "forbidden", message: `无权访问项目 ${pc.projectId}`, latencyMs: Date.now() - start };
    }

    // 3) 拉沟通
    const comms = await prisma.communication.findMany({
      where: { candidateId: pc.candidateId },
      orderBy: { occurredAt: "desc" },
      take: 5,
      select: { occurredAt: true, type: true, content: true, subject: true, direction: true },
    });

    // 4) 拼 StageAdviceInput
    const input: StageAdviceInput = {
      projectCandidateId: pc.id,
      candidateId: pc.candidateId,
      candidateSnapshot: {
        name: pc.candidate.name,
        currentLevel: pc.candidate.currentLevel,
        currentPosition: pc.candidate.currentPosition,
        totalWorkYears: pc.candidate.totalWorkYears,
        latestCompany: pc.candidate.currentCompany,
        city: pc.candidate.location,
      },
      projectSnapshot: {
        title: pc.project.title,
        clientName: pc.project.client?.name,
        industry: pc.project.industry,
        jobFunction: pc.project.jobFunction,
        priority: pc.project.priority,
      },
      currentStage: pc.stage,
      recentCommunications: comms.map((c) => ({
        occurredAt: c.occurredAt.toISOString(),
        type: c.type,
        summary: c.content?.slice(0, 200) || c.subject,
        direction: (c.direction === "inbound" || c.direction === "outbound") ? c.direction : null,
      })),
      stageHistory: pc.stageEvents.map((e) => ({
        stage: e.toStage,
        at: e.at.toISOString(),
        note: e.note,
      })),
      lastStageChangeAt: pc.stageEvents[0]?.at?.toISOString() || null,
    };

    // 5) 调 getStageAdvice
    const advice = await getStageAdvice(input);

    return {
      ok: true,
      toolName: "get_stage_advice",
      data: {
        candidateName: pc.candidate.name,
        projectTitle: pc.project.title,
        currentStage: pc.stage,
        nextStage: advice.nextStage,
        reason: advice.reason,
        confidence: advice.confidence,
        alert: advice.alert,
        llmModel: advice.llmModel,
        llmLatencyMs: advice.llmLatencyMs,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName: "get_stage_advice", error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 2. list_calendar_events handler
 * 输入: { start, end, query?, pageSize? }
 * 流程: 直接调 feishu-calendar.ts listCalendarEvents (lark-cli 子进程)
 * 鉴权: 5 角色都能用 (查自己日历)
 * 注意: 需要飞书 App 已加 calendar scope, 否则返友好错误
 */
async function handleListCalendarEvents(
  args: { start: string; end: string; query?: string; pageSize?: number },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  if (!args?.start || !args?.end) {
    return { ok: false, toolName: "list_calendar_events", error: "missing_args", message: "start / end 必填", latencyMs: Date.now() - start };
  }

  try {
    const result = await listCalendarEvents({
      start: args.start,
      end: args.end,
      query: args.query,
      pageSize: args.pageSize,
    });

    if (!result.ok) {
      return {
        ok: false,
        toolName: "list_calendar_events",
        error: result.error,
        message: result.message,
        latencyMs: Date.now() - start,
      };
    }

    return {
      ok: true,
      toolName: "list_calendar_events",
      data: {
        total: result.data.total,
        events: result.data.events.map((e) => ({
          eventId: e.eventId,
          summary: e.summary,
          startTime: e.startTime,
          endTime: e.endTime,
          location: e.location,
        })),
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName: "list_calendar_events", error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 3. generate_followup_plan handler
 * 输入: { candidateId, projectId, contractMonths?, hireDate? }
 * 流程: 调 post-hire.ts generateFollowupPlan (LLM 生成月度回访计划)
 * 鉴权: user 对 projectId 有访问权
 */
async function handleGenerateFollowupPlan(
  args: { candidateId: string; projectId: string; contractMonths?: number; hireDate?: string },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  if (!args?.candidateId || !args?.projectId) {
    return { ok: false, toolName: "generate_followup_plan", error: "missing_args", message: "candidateId / projectId 必填", latencyMs: Date.now() - start };
  }

  try {
    // 1) 鉴权 (项目访问权)
    const allowed = await isUserAuthorizedForProject(ctx.user, args.projectId);
    if (!allowed) {
      return { ok: false, toolName: "generate_followup_plan", error: "forbidden", message: `无权访问项目 ${args.projectId}`, latencyMs: Date.now() - start };
    }

    // 2) 查候选人 workspaceId (post-hire.require)
    const c = await prisma.candidate.findUnique({
      where: { id: args.candidateId },
      select: { workspaceId: true, name: true },
    });
    if (!c) {
      return { ok: false, toolName: "generate_followup_plan", error: "candidate_not_found", message: `候选人不存在: ${args.candidateId}`, latencyMs: Date.now() - start };
    }

    // 3) 调 generateFollowupPlan
    const output = await generateFollowupPlan({
      candidateId: args.candidateId,
      projectId: args.projectId,
      contractMonths: args.contractMonths || 3,
      hireDate: args.hireDate,
      workspaceId: c.workspaceId,
    });

    return {
      ok: true,
      toolName: "generate_followup_plan",
      data: {
        candidateName: c.name,
        contractMonths: args.contractMonths || 3,
        followupPlan: output.followupPlan,
        overallAssessment: output.overallAssessment,
        keyRiskSignals: output.keyRiskSignals,
        coreWatchpoints: output.coreWatchpoints,
        confidence: output.confidence,
        model: output.model,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName: "generate_followup_plan", error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 4. add_communication handler
 * 输入: { candidateId, content, subject?, type?, direction? }
 * 流程: 调 communication.ts addCommunication (写 prisma)
 * 鉴权: 候选人 owner / 上级链 / admin
 */
async function handleAddCommunication(
  args: AddCommunicationInput,
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  if (!args?.candidateId || !args?.content) {
    return { ok: false, toolName: "add_communication", error: "missing_args", message: "candidateId / content 必填", latencyMs: Date.now() - start };
  }

  try {
    const result = await addCommunication(ctx.user, args);
    if (!result.ok) {
      return { ok: false, toolName: "add_communication", error: result.error, message: result.message, latencyMs: Date.now() - start };
    }

    return {
      ok: true,
      toolName: "add_communication",
      data: {
        id: result.id,
        candidateId: result.candidateId,
        type: result.type,
        subject: result.subject,
        direction: result.direction,
        createdAt: result.createdAt,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName: "add_communication", error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

// ============== 飞书扩展 7 个 handler ==============
// 鉴权: 走 tool-wrapper.executeToolSafe (role + workspace + TypeBox 校验)
// 这里只做: 参数 sanity + 调 feishu-{approval,contact,task} + 转错误码

// v0.8.49+ M5-1: 1 个 mmx search handler (走 mmx-cli wrapper)
// 鉴权: advisor/leader/boss/admin 都能调 (跟寻源一致, finance 不能, 已在 tool-wrapper.role 矩阵卡)
async function handleMmxSearch(
  args: { query: string; limit?: number },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const toolName = "xiaoyou_mmx_search";
  if (!args?.query || typeof args.query !== "string") {
    return { ok: false, toolName, error: "missing_args", message: "query 必填 (string)", latencyMs: Date.now() - start };
  }
  try {
    const response = await mmxSearch(args.query, { limit: args.limit ?? 10 });
    return {
      ok: true,
      toolName,
      data: {
        query: args.query,
        total: response.organic.length,
        results: response.organic.map((r) => ({
          title: r.title,
          link: r.link,
          snippet: r.snippet,
          date: r.date,
        })),
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    if (e instanceof MmxError) {
      return { ok: false, toolName, error: e.code, message: e.message, latencyMs: Date.now() - start };
    }
    return { ok: false, toolName, error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 1. xiaoyou_feishu_approval_list - 调 feishu-approval.listMyApprovals
 * 输入: { userId?, approvalCode?, status?, page?, pageSize? }
 * 鉴权: 已由 wrapper 走 role 矩阵 + workspace (本工具不查 candidate/project, 无 workspace 限制)
 */
async function handleFeishuApprovalList(
  args: { userId?: string; approvalCode?: string; status?: any; page?: number; pageSize?: number },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const toolName = "xiaoyou_feishu_approval_list";
  try {
    const result = await listMyApprovals({
      userId: args.userId,
      approvalCode: args.approvalCode,
      status: args.status,
      page: args.page,
      pageSize: args.pageSize,
    });
    if (!result.ok) {
      return { ok: false, toolName, error: result.error, message: result.message, latencyMs: Date.now() - start };
    }
    return {
      ok: true,
      toolName,
      data: {
        total: result.data.total,
        page: result.data.page,
        pageSize: result.data.pageSize,
        hasMore: result.data.hasMore,
        items: result.data.items.map((it) => ({
          instanceId: it.instanceId,
          title: it.title,
          status: it.status,
          submitter: it.userId,
          submitTime: it.startTime ? new Date(it.startTime).toISOString() : undefined,
          approvalCode: it.approvalCode,
        })),
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName, error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 2. xiaoyou_feishu_approval_action - 调 feishu-approval.approve / reject
 * 输入: { instanceId, action: "approve"|"reject", comment?, taskId?, node? }
 */
async function handleFeishuApprovalAction(
  args: { instanceId: string; action: "approve" | "reject"; comment?: string; taskId?: string; node?: string },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const toolName = "xiaoyou_feishu_approval_action";
  if (!args?.instanceId || !args?.action) {
    return { ok: false, toolName, error: "missing_args", message: "instanceId / action 必填", latencyMs: Date.now() - start };
  }
  if (args.action === "reject" && (!args.comment || !args.comment.trim())) {
    return { ok: false, toolName, error: "missing_comment", message: "reject 必须填 comment (拒绝理由)", latencyMs: Date.now() - start };
  }
  try {
    const result = args.action === "approve"
      ? await approve(args.instanceId, { comment: args.comment, taskId: args.taskId, node: args.node })
      : await reject(args.instanceId, { comment: args.comment || "", taskId: args.taskId, node: args.node });
    if (!result.ok) {
      return { ok: false, toolName, error: result.error, message: result.message, latencyMs: Date.now() - start };
    }
    return {
      ok: true,
      toolName,
      data: { instanceId: result.data.instanceId, status: result.data.status, action: args.action },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName, error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 3. xiaoyou_feishu_contact_resolve - 调 feishu-contact.batchResolveUsers
 * 输入: { queries: [{type, value, departmentId?}, ...] }
 */
async function handleFeishuContactResolve(
  args: { queries: Array<{ type: "open_id" | "email" | "name"; value: string; departmentId?: string }> },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const toolName = "xiaoyou_feishu_contact_resolve";
  if (!args?.queries || !Array.isArray(args.queries) || args.queries.length === 0) {
    return { ok: false, toolName, error: "missing_args", message: "queries 必填 (非空数组)", latencyMs: Date.now() - start };
  }
  if (args.queries.length > 50) {
    return { ok: false, toolName, error: "too_many", message: "单批最多 50 个", latencyMs: Date.now() - start };
  }
  try {
    const result = await batchResolveUsers(args.queries);
    if (!result.ok) {
      return { ok: false, toolName, error: result.error, message: result.message, latencyMs: Date.now() - start };
    }
    return {
      ok: true,
      toolName,
      data: {
        users: result.data.users,
        errors: result.data.errors,
        cacheHits: result.data.cacheHits,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName, error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 4. xiaoyou_feishu_task_create - 调 feishu-task.createTask
 * 输入: { taskListId, title, description?, priority?, due?, followers?, collaborators? }
 */
async function handleFeishuTaskCreate(
  args: { taskListId: string; title: string; description?: string; priority?: 0 | 1 | 2 | 3; due?: string; followers?: string[]; collaborators?: string[] },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const toolName = "xiaoyou_feishu_task_create";
  if (!args?.taskListId || !args?.title) {
    return { ok: false, toolName, error: "missing_args", message: "taskListId / title 必填", latencyMs: Date.now() - start };
  }
  try {
    const result = await createTask({
      taskListId: args.taskListId,
      title: args.title,
      description: args.description,
      priority: args.priority,
      due: args.due,
      followers: args.followers,
      collaborators: args.collaborators,
    });
    if (!result.ok) {
      return { ok: false, toolName, error: result.error, message: result.message, latencyMs: Date.now() - start };
    }
    return {
      ok: true,
      toolName,
      data: {
        taskId: result.data.taskId,
        taskListId: result.data.taskListId,
        title: result.data.title,
        status: result.data.status,
        priority: result.data.priority,
        due: result.data.due,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName, error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 5. xiaoyou_feishu_task_update - 调 feishu-task.updateTask
 * 输入: { taskId, title?, description?, priority?, due?, followers?, collaborators? }
 */
async function handleFeishuTaskUpdate(
  args: { taskId: string; title?: string; description?: string; priority?: 0 | 1 | 2 | 3; due?: string; followers?: string[]; collaborators?: string[] },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const toolName = "xiaoyou_feishu_task_update";
  if (!args?.taskId) {
    return { ok: false, toolName, error: "missing_args", message: "taskId 必填", latencyMs: Date.now() - start };
  }
  try {
    const result = await updateTask(args.taskId, {
      title: args.title,
      description: args.description,
      priority: args.priority,
      due: args.due,
      followers: args.followers,
      collaborators: args.collaborators,
    });
    if (!result.ok) {
      return { ok: false, toolName, error: result.error, message: result.message, latencyMs: Date.now() - start };
    }
    return {
      ok: true,
      toolName,
      data: {
        taskId: result.data.taskId,
        title: result.data.title,
        status: result.data.status,
        priority: result.data.priority,
        due: result.data.due,
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName, error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 6. xiaoyou_feishu_task_list - 调 feishu-task.listTasks
 * 输入: { taskListId, status?, page?, pageSize? }
 */
async function handleFeishuTaskList(
  args: { taskListId: string; status?: "todo" | "done" | "archived"; page?: number; pageSize?: number },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const toolName = "xiaoyou_feishu_task_list";
  if (!args?.taskListId) {
    return { ok: false, toolName, error: "missing_args", message: "taskListId 必填", latencyMs: Date.now() - start };
  }
  try {
    const result = await listTasks({
      taskListId: args.taskListId,
      status: args.status,
      page: args.page,
      pageSize: args.pageSize,
    });
    if (!result.ok) {
      return { ok: false, toolName, error: result.error, message: result.message, latencyMs: Date.now() - start };
    }
    return {
      ok: true,
      toolName,
      data: {
        total: result.data.total,
        page: result.data.page,
        pageSize: result.data.pageSize,
        hasMore: result.data.hasMore,
        items: result.data.items.map((t) => ({
          taskId: t.taskId,
          title: t.title,
          status: t.status,
          priority: t.priority,
          due: t.due,
        })),
      },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName, error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

/**
 * 7. xiaoyou_feishu_task_complete - 调 feishu-task.completeTask
 * 输入: { taskId }
 */
async function handleFeishuTaskComplete(
  args: { taskId: string },
  ctx: ToolContext
): Promise<ToolResult> {
  const start = Date.now();
  const toolName = "xiaoyou_feishu_task_complete";
  if (!args?.taskId) {
    return { ok: false, toolName, error: "missing_args", message: "taskId 必填", latencyMs: Date.now() - start };
  }
  try {
    const result = await completeTask(args.taskId);
    if (!result.ok) {
      return { ok: false, toolName, error: result.error, message: result.message, latencyMs: Date.now() - start };
    }
    return {
      ok: true,
      toolName,
      data: { taskId: result.data.taskId, status: result.data.status, completedAt: result.data.completedAt },
      latencyMs: Date.now() - start,
    };
  } catch (e: any) {
    return { ok: false, toolName, error: "exception", message: e?.message || String(e), latencyMs: Date.now() - start };
  }
}

// ============== 工具路由 ==============

/** 工具名 → handler 映射 */
export const TOOL_HANDLERS: Record<string, (args: any, ctx: ToolContext) => Promise<ToolResult>> = {
  get_stage_advice: handleGetStageAdvice,
  list_calendar_events: handleListCalendarEvents,
  generate_followup_plan: handleGenerateFollowupPlan,
  add_communication: handleAddCommunication,
  // M2-5 / v0.8.40+: 小有随手记 5 个 tool
  xiaoyou_journal_create: handleJournalCreate,
  xiaoyou_journal_list: handleJournalList,
  xiaoyou_journal_get: handleJournalGet,
  xiaoyou_journal_update: handleJournalUpdate,
  xiaoyou_journal_delete: handleJournalDelete,
  // M2-3 / v0.8.43+: 多轮上下文会话 3 个 tool
  xiaoyou_session_create: handleSessionCreate,
  xiaoyou_session_list: handleSessionList,
  xiaoyou_session_archive: handleSessionArchive,
  // M2-6 / v0.8.41+ P1-4 猎头知识库 7 个 tool (统一走 executeKnowledgeTool 路由)
  xiaoyou_knowledge_create: (args, ctx) => executeKnowledgeTool("xiaoyou_knowledge_create", args, ctx),
  xiaoyou_knowledge_update: (args, ctx) => executeKnowledgeTool("xiaoyou_knowledge_update", args, ctx),
  xiaoyou_knowledge_list:   (args, ctx) => executeKnowledgeTool("xiaoyou_knowledge_list", args, ctx),
  xiaoyou_knowledge_get:    (args, ctx) => executeKnowledgeTool("xiaoyou_knowledge_get", args, ctx),
  xiaoyou_knowledge_search: (args, ctx) => executeKnowledgeTool("xiaoyou_knowledge_search", args, ctx),
  xiaoyou_knowledge_delete: (args, ctx) => executeKnowledgeTool("xiaoyou_knowledge_delete", args, ctx),
  xiaoyou_knowledge_history:(args, ctx) => executeKnowledgeTool("xiaoyou_knowledge_history", args, ctx),
  // v0.8.22+ M2-7 飞书扩展 7 tool
  xiaoyou_feishu_approval_list: handleFeishuApprovalList,
  xiaoyou_feishu_approval_action: handleFeishuApprovalAction,
  xiaoyou_feishu_contact_resolve: handleFeishuContactResolve,
  xiaoyou_feishu_task_create: handleFeishuTaskCreate,
  xiaoyou_feishu_task_update: handleFeishuTaskUpdate,
  xiaoyou_feishu_task_list: handleFeishuTaskList,
  xiaoyou_feishu_task_complete: handleFeishuTaskComplete,
  // v0.8.49+ M5-1 mmx search (网页搜索, 1 tool)
  xiaoyou_mmx_search: handleMmxSearch,
};
