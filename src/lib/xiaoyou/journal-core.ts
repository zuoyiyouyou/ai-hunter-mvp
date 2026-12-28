// AI Hunter · 小有 (Xiaoyou) 随手记 (Journal) · 业务层 (D-12 阶段 3 续, 2026-08-19)
// journal.ts 722 行 拆 3 文件 - 2/3
//
// 职责:
//   1. 5 个 tool 的业务实现: createNote / listNotes / getNote / updateNote / deleteNote
//   2. 软删: deleteNote 不真删, 加 deletedAt 字段
//   3. web-search 集成: createNote 时 searchWeb=true → 调 ai-hunter web-search skill 搜补充信息
//      失败降级: 只存笔记内容, 标 webSearchSkipped=true
//
// 数据流 (创建):
//   1. validate input + build 7 字段 (id/userId/workspaceId/category/title/content/...)
//   2. optional web-search: 拼 query (候选人 + 公司), 调 skills/web-search/index.mjs
//   3. prisma.xiaoyouNote.create({...metadata: {webSearch: {query, results, usedAt}}})
//   4. 返 createdNote (含 webSearch metadata if used)
//
// 鉴权 (M2-5 决策):
//   - advisor/leader/boss/admin 都能 create + read
//   - update/delete: 只能改自己创建的 (admin 例外, 可改任意)
//   - workspace 隔离: tool-wrapper 层强制
//
// 复用:
//   - prisma.xiaoyouNote: model (prisma/schema.prisma 末尾)
//   - skills/web-search/index.mjs: child_process execFile 调
//   - src/lib/xiaoyou/tools.ts: ToolContext (跟 4 老 tool 一样)
//
// 注意:
//   - 不在 journal-core.ts 里做 TypeBox 校验 (tool-wrapper 已经做了)
//   - 不在 journal-core.ts 里做 role 校验 (tool-wrapper 已经做了)
//   - 不在 journal-core.ts 里做 workspace 校验 (tool-wrapper 已经做了)
//   - 这里只做: 参数 sanity check + 业务逻辑 + prisma 写库 + web-search 调用

import { parseJsonLoose } from "@/lib/json-safe";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { prisma } from "../prisma";
import type { ToolContext } from "./tools";
import {
  NOTE_CATEGORIES,
  _getWebSearchPathForTest,
  type CreateNoteInput,
  type ListNotesFilter,
  type NoteView,
  type UpdateNotePatch,
  type WebSearchResult,
} from "./journal-types";

// ============== 内部常量 ==============

const execFileAsync = promisify(execFile);

// ============== 工具函数 (内部, 不 export) ==============

/** tags JSON 序列化 (兼容 prisma String 字段) */
function tagsToJson(tags: string[] | null | undefined): string | null {
  if (tags == null) return null;
  if (!Array.isArray(tags)) return null;
  // 去重 + trim
  const uniq = Array.from(new Set(tags.map((t) => String(t).trim()).filter(Boolean)));
  if (uniq.length === 0) return null;
  return JSON.stringify(uniq);
}

function jsonToTags(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const arr = JSON.parse(json);
    if (Array.isArray(arr)) return arr.map((x) => String(x));
  } catch {
    /* ignore */
  }
  return [];
}

/** prisma note → plain NoteView */
function noteToView(n: any): NoteView {
  return {
    id: n.id,
    workspaceId: n.workspaceId,
    userId: n.userId,
    candidateId: n.candidateId,
    projectId: n.projectId,
    category: n.category,
    title: n.title,
    content: n.content,
    tags: jsonToTags(n.tags),
    pinned: !!n.pinned,
    metadata: n.metadata ? parseJsonLoose(n.metadata) : null,
    lastEditorId: n.lastEditorId,
    createdAt: (n.createdAt instanceof Date ? n.createdAt : new Date(n.createdAt)).toISOString(),
    updatedAt: (n.updatedAt instanceof Date ? n.updatedAt : new Date(n.updatedAt)).toISOString(),
    deletedAt: n.deletedAt ? (n.deletedAt instanceof Date ? n.deletedAt : new Date(n.deletedAt)).toISOString() : null,
    deletedBy: n.deletedBy ?? null,
  };
}


/** 把 user.id 转成 workspaceId (从 prisma 查, 防 ctx 里没 workspaceId) */
async function resolveWorkspaceId(userId: string): Promise<string> {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { workspaceId: true },
  });
  if (!u?.workspaceId) {
    throw new Error(`user ${userId} 无 workspaceId (数据异常)`);
  }
  return u.workspaceId;
}

// ============== 鉴权 (tool wrapper 之外, 业务级) ==============

/**
 * 检查 user 是不是 note 的 author, 或者 admin
 * - admin: 例外, 永远允许
 * - 自己创建的: 允许
 * - 其他: 不允许
 *
 * @returns 允许 → null; 不允许 → 错误消息
 */
export async function checkNoteEditPermission(
  userId: string,
  userRole: string,
  noteAuthorId: string,
): Promise<string | null> {
  if (userRole === "admin") return null;
  if (userId === noteAuthorId) return null;
  return `无权限修改/删除他人笔记 (note.userId=${noteAuthorId}, you=${userId}, role=${userRole})`;
}

// ============== Web-Search 集成 ==============

/**
 * 调 ai-hunter web-search skill (走 child_process, 不污染 import 链)
 *
 * @returns 结果列表 + 是否跳过 (网络失败/限流都标 skipped=true)
 */
export async function callWebSearch(
  query: string,
  options: { limit?: number; region?: string; timeoutMs?: number } = {},
): Promise<{ results: WebSearchResult[]; skipped: boolean; skipReason?: string }> {
  const { limit = 5, region = "cn-zh", timeoutMs = 20_000 } = options;
  const start = Date.now();

  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,  // node binary
      [_getWebSearchPathForTest(), JSON.stringify({ action: "search", params: { query, limit, region } })],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
    );
    if (stderr) {
      // web-search skill 把错误也走 console.log (json), stderr 仅警告, 忽略
      // console.warn(`[web-search] stderr: ${stderr.slice(0, 200)}`);
    }
    const parsed = JSON.parse(stdout);
    if (!parsed.ok) {
      return {
        results: [],
        skipped: true,
        skipReason: parsed.message || parsed.error || "web-search 失败",
      };
    }
    const results = Array.isArray(parsed.data?.results) ? parsed.data.results : [];
    return { results, skipped: false };
  } catch (e: any) {
    const msg = e?.message || String(e);
    // 区分网络错/超时/限流
    const isTimeout = e?.code === "ETIMEDOUT" || msg.includes("timeout") || msg.includes("aborted");
    const isNetwork = msg.includes("ECONN") || msg.includes("ENOTFOUND") || msg.includes("fetch");
    return {
      results: [],
      skipped: true,
      skipReason: isTimeout
        ? `web-search 超时 (${timeoutMs}ms)`
        : isNetwork
        ? `web-search 网络错误: ${msg.slice(0, 100)}`
        : `web-search 异常: ${msg.slice(0, 200)}`,
    };
  } finally {
    void start;  // 暂时不用, 留个 trace hook
  }
}

/**
 * 自动拼 web-search query
 * 优先级: 显式 webSearchQuery > 候选人姓名 + 公司
 */
async function buildAutoWebSearchQuery(
  candidateId: string | null,
  explicitQuery: string | null,
  userWorkspaceId: string,
): Promise<string | null> {
  if (explicitQuery && explicitQuery.trim().length > 0) return explicitQuery.trim();
  if (!candidateId) return null;
  // 查候选人姓名 + 当前公司
  const c = await prisma.candidate.findUnique({
    where: { id: candidateId },
    select: { name: true, currentCompany: true, workspaceId: true },
  });
  if (!c) return null;
  // workspace 隔离
  if (c.workspaceId !== userWorkspaceId) return null;
  const parts = [c.name, c.currentCompany].filter(Boolean);
  if (parts.length === 0) return null;
  return parts.join(" ");
}

// ============== Tool 1: createNote ==============

/**
 * 创建一条小有随手记
 *
 * 流程:
 *   1. sanity check (title/content/category)
 *   2. 解析 workspaceId (从 user)
 *   3. 校验 candidateId/projectId 存在 + 同 workspace (防 LLM 瞎传)
 *   4. 可选 web-search 拼 query + 搜
 *   5. prisma create
 *
 * 失败情况:
 *   - 缺参数 → invalid_args
 *   - 候选人/项目 不存在或跨 workspace → not_found / no_permission
 *   - DB 错误 → exception (被 tool-wrapper 归类为 db_error)
 */
export async function createNote(
  input: CreateNoteInput,
  ctx: ToolContext,
): Promise<NoteView> {
  // 1. sanity check (tool-wrapper 已经校验过必填, 这里做更严格的语义检查)
  if (!input.title || typeof input.title !== "string" || input.title.trim().length === 0) {
    throw new Error("createNote.invalid_args: title 必填且非空");
  }
  if (input.title.length > 200) {
    throw new Error("createNote.invalid_args: title 不能超过 200 字");
  }
  if (!input.content || typeof input.content !== "string" || input.content.trim().length === 0) {
    throw new Error("createNote.invalid_args: content 必填且非空");
  }
  if (input.content.length > 20_000) {
    throw new Error("createNote.invalid_args: content 不能超过 20000 字");
  }
  if (!input.category || !NOTE_CATEGORIES.includes(input.category)) {
    throw new Error(
      `createNote.invalid_args: category 必填且是 ${NOTE_CATEGORIES.join("/")} 之一, 实际: ${input.category}`,
    );
  }
  if (!ctx.user?.id) {
    throw new Error("createNote.invalid_args: ctx.user.id 必填");
  }

  // 2. 解析 workspaceId
  const workspaceId = await resolveWorkspaceId(ctx.user.id);

  // 3. 校验 candidateId (如果给了)
  if (input.candidateId) {
    const c = await prisma.candidate.findUnique({
      where: { id: input.candidateId },
      select: { id: true, workspaceId: true, name: true, currentCompany: true },
    });
    if (!c) {
      throw new Error(`createNote.not_found: 候选人不存在: ${input.candidateId}`);
    }
    if (c.workspaceId !== workspaceId) {
      throw new Error(
        `createNote.no_permission: candidate workspace (${c.workspaceId}) ≠ user workspace (${workspaceId})`,
      );
    }
  }

  // 3.5 校验 projectId
  if (input.projectId) {
    const p = await prisma.project.findUnique({
      where: { id: input.projectId },
      select: { id: true, workspaceId: true },
    });
    if (!p) {
      throw new Error(`createNote.not_found: 项目不存在: ${input.projectId}`);
    }
    if (p.workspaceId !== workspaceId) {
      throw new Error(
        `createNote.no_permission: project workspace (${p.workspaceId}) ≠ user workspace (${workspaceId})`,
      );
    }
  }

  // 4. 可选 web-search
  let metadata: Record<string, any> | null = null;
  if (input.searchWeb) {
    const query = await buildAutoWebSearchQuery(
      input.candidateId ?? null,
      input.webSearchQuery ?? null,
      workspaceId,
    );
    if (!query) {
      // 没 candidateId 又没显式 query, 跳过 (不能瞎搜)
      metadata = {
        webSearch: {
          query: "",
          results: [],
          usedAt: new Date().toISOString(),
          skipped: true,
          skipReason: "未提供 candidateId 或 webSearchQuery, 无法自动拼 query",
        },
      };
    } else {
      const ws = await callWebSearch(query, { limit: 5 });
      metadata = {
        webSearch: {
          query,
          results: ws.results,
          usedAt: new Date().toISOString(),
          skipped: ws.skipped,
          skipReason: ws.skipReason,
        },
      };
    }
  }

  // 5. prisma create
  const created = await prisma.xiaoyouNote.create({
    data: {
      workspaceId,
      userId: ctx.user.id,
      candidateId: input.candidateId ?? null,
      projectId: input.projectId ?? null,
      category: input.category,
      title: input.title.trim(),
      content: input.content,
      tags: tagsToJson(input.tags),
      pinned: input.pinned ?? false,
      metadata: metadata ? JSON.stringify(metadata) : null,
      lastEditorId: ctx.user.id,
    },
  });

  return noteToView(created);
}

// ============== Tool 2: listNotes ==============

/**
 * 列表小有随手记
 *
 * 鉴权 (M2-5 决策):
 *   - 默认只返当前 user 自己创建的 (userId=ctx.user.id)
 *   - admin (role="admin") 返全 workspace
 *   - 其他角色可加 includeOthers=true 看到同 workspace 别人的笔记 (M2-5 v2 决定, 先不做)
 *
 * 过滤:
 *   - category / candidateId / projectId / pinned
 *   - 默认排除软删, includeDeleted=true 包含
 *   - limit/offset 分页 (默认 50 / 0)
 */
export async function listNotes(
  filter: ListNotesFilter,
  ctx: ToolContext,
): Promise<{ total: number; notes: NoteView[]; filter: ListNotesFilter }> {
  if (!ctx.user?.id) {
    throw new Error("listNotes.invalid_args: ctx.user.id 必填");
  }

  // 1. workspaceId
  const workspaceId = await resolveWorkspaceId(ctx.user.id);

  // 2. where 条件
  const where: any = { workspaceId };
  if (filter.category) {
    if (!NOTE_CATEGORIES.includes(filter.category)) {
      throw new Error(
        `listNotes.invalid_args: category 必须是 ${NOTE_CATEGORIES.join("/")} 之一`,
      );
    }
    where.category = filter.category;
  }
  if (filter.candidateId) where.candidateId = filter.candidateId;
  if (filter.projectId) where.projectId = filter.projectId;
  if (typeof filter.pinned === "boolean") where.pinned = filter.pinned;
  if (!filter.includeDeleted) {
    where.deletedAt = null;
  }

  // 默认: user 自己的笔记 (admin 看见全部, M2-5 决策)
  if (ctx.user.role !== "admin") {
    where.userId = ctx.user.id;
  }

  // 3. 分页
  const limit = Math.min(Math.max(filter.limit || 50, 1), 200);
  const offset = Math.max(filter.offset || 0, 0);

  // 4. 查
  const [total, rows] = await Promise.all([
    prisma.xiaoyouNote.count({ where }),
    prisma.xiaoyouNote.findMany({
      where,
      orderBy: [{ pinned: "desc" }, { createdAt: "desc" }],
      take: limit,
      skip: offset,
    }),
  ]);

  return {
    total,
    notes: rows.map(noteToView),
    filter: { ...filter, limit, offset },
  };
}

// ============== Tool 3: getNote ==============

/**
 * 取单条笔记详情
 *
 * 鉴权 (M2-5 决策):
 *   - admin 永远能看
 *   - 同 workspace 的人能看
 *   - 软删的笔记 (deletedAt != null) 默认看不到, includeDeleted=true 可以看
 */
export async function getNote(
  id: string,
  ctx: ToolContext,
  options: { includeDeleted?: boolean } = {},
): Promise<NoteView> {
  if (!ctx.user?.id) {
    throw new Error("getNote.invalid_args: ctx.user.id 必填");
  }
  if (!id || typeof id !== "string") {
    throw new Error("getNote.invalid_args: id 必填");
  }
  const workspaceId = await resolveWorkspaceId(ctx.user.id);

  const note = await prisma.xiaoyouNote.findUnique({
    where: { id },
  });
  if (!note) {
    throw new Error(`getNote.not_found: 笔记不存在: ${id}`);
  }
  // workspace 隔离
  if (ctx.user.role !== "admin" && note.workspaceId !== workspaceId) {
    throw new Error(
      `getNote.no_permission: note workspace (${note.workspaceId}) ≠ user workspace (${workspaceId})`,
    );
  }
  // 软删可见性
  if (note.deletedAt && !options.includeDeleted) {
    throw new Error(`getNote.not_found: 笔记已删除 (id=${id}, deletedAt=${note.deletedAt.toISOString()})`);
  }
  return noteToView(note);
}

// ============== Tool 4: updateNote ==============

/**
 * 更新笔记
 *
 * 鉴权:
 *   - admin: 可改任意
 *   - 其他: 只能改自己创建的 (userId=ctx.user.id)
 *
 * 软删保护: 已删除的笔记不能 update (除非 includeDeleted=true + admin)
 */
export async function updateNote(
  id: string,
  patch: UpdateNotePatch,
  ctx: ToolContext,
): Promise<NoteView> {
  if (!ctx.user?.id) {
    throw new Error("updateNote.invalid_args: ctx.user.id 必填");
  }
  if (!id || typeof id !== "string") {
    throw new Error("updateNote.invalid_args: id 必填");
  }

  // 1. 查原 note
  const existing = await prisma.xiaoyouNote.findUnique({ where: { id } });
  if (!existing) {
    throw new Error(`updateNote.not_found: 笔记不存在: ${id}`);
  }
  // 软删保护
  if (existing.deletedAt) {
    throw new Error(`updateNote.not_found: 笔记已删除, 不能 update (id=${id})`);
  }
  // 鉴权
  const permErr = await checkNoteEditPermission(ctx.user.id, ctx.user.role || "", existing.userId);
  if (permErr) {
    throw new Error(`updateNote.no_permission: ${permErr}`);
  }

  // 2. patch 校验
  const data: any = { lastEditorId: ctx.user.id };
  if (patch.title !== undefined) {
    if (typeof patch.title !== "string" || patch.title.trim().length === 0) {
      throw new Error("updateNote.invalid_args: title 必填且非空");
    }
    if (patch.title.length > 200) {
      throw new Error("updateNote.invalid_args: title 不能超过 200 字");
    }
    data.title = patch.title.trim();
  }
  if (patch.content !== undefined) {
    if (typeof patch.content !== "string" || patch.content.trim().length === 0) {
      throw new Error("updateNote.invalid_args: content 必填且非空");
    }
    if (patch.content.length > 20_000) {
      throw new Error("updateNote.invalid_args: content 不能超过 20000 字");
    }
    data.content = patch.content;
  }
  if (patch.category !== undefined) {
    if (!NOTE_CATEGORIES.includes(patch.category)) {
      throw new Error(
        `updateNote.invalid_args: category 必须是 ${NOTE_CATEGORIES.join("/")} 之一`,
      );
    }
    data.category = patch.category;
  }
  if (patch.tags !== undefined) {
    data.tags = tagsToJson(patch.tags);
  }
  if (patch.pinned !== undefined) {
    if (typeof patch.pinned !== "boolean") {
      throw new Error("updateNote.invalid_args: pinned 必须是 boolean");
    }
    data.pinned = patch.pinned;
  }
  if (patch.candidateId !== undefined) {
    if (patch.candidateId === null) {
      data.candidateId = null;
    } else if (typeof patch.candidateId === "string") {
      const c = await prisma.candidate.findUnique({
        where: { id: patch.candidateId },
        select: { id: true, workspaceId: true },
      });
      if (!c) {
        throw new Error(`updateNote.not_found: 候选人不存在: ${patch.candidateId}`);
      }
      if (c.workspaceId !== existing.workspaceId) {
        throw new Error(
          `updateNote.no_permission: candidate workspace (${c.workspaceId}) ≠ note workspace (${existing.workspaceId})`,
        );
      }
      data.candidateId = patch.candidateId;
    } else {
      throw new Error("updateNote.invalid_args: candidateId 必须是 string 或 null");
    }
  }
  if (patch.projectId !== undefined) {
    if (patch.projectId === null) {
      data.projectId = null;
    } else if (typeof patch.projectId === "string") {
      const p = await prisma.project.findUnique({
        where: { id: patch.projectId },
        select: { id: true, workspaceId: true },
      });
      if (!p) {
        throw new Error(`updateNote.not_found: 项目不存在: ${patch.projectId}`);
      }
      if (p.workspaceId !== existing.workspaceId) {
        throw new Error(
          `updateNote.no_permission: project workspace (${p.workspaceId}) ≠ note workspace (${existing.workspaceId})`,
        );
      }
      data.projectId = patch.projectId;
    } else {
      throw new Error("updateNote.invalid_args: projectId 必须是 string 或 null");
    }
  }

  // 3. prisma update
  const updated = await prisma.xiaoyouNote.update({
    where: { id },
    data,
  });
  return noteToView(updated);
}

// ============== Tool 5: deleteNote ==============

/**
 * 软删笔记 (M2-5 决策: 不真删, 加 deletedAt + deletedBy)
 *
 * 鉴权: 同 updateNote (admin 例外, 或自己创建的)
 *
 * 二次软删: 已经是 deleted 状态的再 delete 不报错 (幂等)
 */
export async function deleteNote(
  id: string,
  ctx: ToolContext,
): Promise<{ id: string; deleted: boolean; deletedAt: string; deletedBy: string }> {
  if (!ctx.user?.id) {
    throw new Error("deleteNote.invalid_args: ctx.user.id 必填");
  }
  if (!id || typeof id !== "string") {
    throw new Error("deleteNote.invalid_args: id 必填");
  }
  const existing = await prisma.xiaoyouNote.findUnique({ where: { id } });
  if (!existing) {
    throw new Error(`deleteNote.not_found: 笔记不存在: ${id}`);
  }
  // 已软删: 幂等返
  if (existing.deletedAt) {
    return {
      id,
      deleted: true,
      deletedAt: (existing.deletedAt instanceof Date ? existing.deletedAt : new Date(existing.deletedAt)).toISOString(),
      deletedBy: existing.deletedBy || ctx.user.id,
    };
  }
  // 鉴权
  const permErr = await checkNoteEditPermission(ctx.user.id, ctx.user.role || "", existing.userId);
  if (permErr) {
    throw new Error(`deleteNote.no_permission: ${permErr}`);
  }

  // 软删
  const now = new Date();
  await prisma.xiaoyouNote.update({
    where: { id },
    data: { deletedAt: now, deletedBy: ctx.user.id },
  });
  return { id, deleted: true, deletedAt: now.toISOString(), deletedBy: ctx.user.id };
}
