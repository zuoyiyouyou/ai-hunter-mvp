// AI Hunter · 飞书任务集成 (M2-7 飞书工具集完整版, 2026-08-01)
//
// 范围: 创建/更新/完成/列表飞书任务
// 走 飞书 OpenAPI: https://open.feishu.cn/open-apis/task/v2/
//   - create task:           POST /task/v2/tasks
//   - get task:              GET  /task/v2/tasks/{task_id}
//   - update task:           PATCH /task/v2/tasks/{task_id}
//   - complete task:         POST /task/v2/tasks/{task_id}/complete
//   - uncomplete task:       POST /task/v2/tasks/{task_id}/uncomplete
//   - delete task:           DELETE /task/v2/tasks/{task_id}
//   - list tasks:            GET /task/v2/tasks?task_list_id=...&page=...
//
// 鉴权: 复用 feishu-notify.ts 的 tenant_access_token 缓存
//
// 设计:
//   - 任务列表 (task_list_id) 是飞书任务的容器, 1 个 user 可有多个 list
//   - 跟模块 1 的 lark-task skill 配合: lib 负责 API, skill 负责语义
//   - createTask / listTasks 需指定 taskListId (不然飞书会返 230001 invalid param)
//   - completeTask / updateTask 只需 taskId
//
// 复用:
//   - src/lib/feishu-notify.ts: getTenantAccessToken (M2-7 共享)

import { getTenantAccessToken } from "./feishu-notify";

const FEISHU_BASE = "https://open.feishu.cn/open-apis";

function getAppId(): string {
  return process.env.FEISHU_AI_HUNTER_APP_ID || "";
}
function getAppSecret(): string {
  return process.env.FEISHU_AI_HUNTER_APP_SECRET || "";
}
function getDefaultUserOpenId(): string {
  return process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";
}

export type TaskErrorCode =
  | "no_config"
  | "api_error"
  | "not_found"
  | "invalid_args"
  | "no_permission"
  | "unknown";

export interface TaskOkResult<T = unknown> {
  ok: true;
  data: T;
}

export interface TaskErrorResult {
  ok: false;
  error: TaskErrorCode;
  code: number;
  message: string;
  details?: unknown;
}

export type TaskResult<T = unknown> = TaskOkResult<T> | TaskErrorResult;

/** 飞书任务状态 */
export type TaskStatus = "todo" | "done" | "archived";

/** 飞书任务优先级 (0=低 1=中 2=高 3=紧急) */
export type TaskPriority = 0 | 1 | 2 | 3;

/** 飞书任务 (精简) */
export interface FeishuTask {
  taskId: string;
  taskListId: string;
  title: string;
  description?: string;
  status: TaskStatus;
  priority?: TaskPriority;
  /** 截止时间 ISO 8601 (毫秒转 ISO 字符串) */
  due?: string;
  /** 创建者 open_id */
  creatorId?: string;
  /** 负责人 open_id 列表 */
  followers?: string[];
  /** 协作人 open_id 列表 */
  collaborators?: string[];
  /** 完成时间 ISO 8601 */
  completedAt?: string;
  /** 创建时间 ISO 8601 */
  createdAt?: string;
  /** 更新时间 ISO 8601 */
  updatedAt?: string;
  raw?: unknown;
}

/** 创建任务入参 */
export interface CreateTaskInput {
  taskListId: string;
  title: string;
  description?: string;
  priority?: TaskPriority;
  /** 截止时间 ISO 8601 */
  due?: string;
  /** 负责人 open_id 列表 (默认 [当前用户]) */
  followers?: string[];
  /** 协作人 open_id 列表 */
  collaborators?: string[];
  /** 创建者 open_id (默认当前用户) */
  creatorId?: string;
}

/** 更新任务入参 (partial) */
export interface UpdateTaskInput {
  title?: string;
  description?: string;
  priority?: TaskPriority;
  due?: string;
  followers?: string[];
  collaborators?: string[];
  /** 更新人 open_id (默认当前用户) */
  updaterId?: string;
}

/** 列表任务入参 */
export interface ListTasksInput {
  taskListId: string;
  /** 状态过滤 (默认 ["todo"]) */
  status?: TaskStatus | TaskStatus[];
  /** 页码 (1-based, 默认 1) */
  page?: number;
  /** 页大小 (1-100, 默认 20) */
  pageSize?: number;
  /** 创建者 open_id (可选) */
  creatorId?: string;
}

export interface ListTasksResult {
  items: FeishuTask[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  raw?: unknown;
}

// ============== 内部: 错误构造 ==============

function errorResult(
  code: TaskErrorCode,
  apiCode: number,
  message: string,
  details?: unknown,
): TaskErrorResult {
  return { ok: false, error: code, code: apiCode, message, details };
}

function configMissingResult(): TaskErrorResult {
  return {
    ok: false,
    error: "no_config",
    code: 0,
    message: "[feishu-task] FEISHU_AI_HUNTER_APP_SECRET 未配置, 跳过调用",
  };
}

function classifyApiError(apiCode: number, msg: string): { code: TaskErrorCode; httpCode: number } {
  if (apiCode === 99991663 || apiCode === 99991679) {
    return { code: "no_permission", httpCode: 403 };
  }
  if (apiCode === 99991400 || apiCode === 230001) {
    return { code: "not_found", httpCode: 404 };
  }
  if (apiCode === 230002) {
    return { code: "invalid_args", httpCode: 400 };
  }
  if (apiCode >= 500000) {
    return { code: "api_error", httpCode: 502 };
  }
  return { code: "unknown", httpCode: 500 };
}

// ============== 内部: 通用 fetch ==============

interface FeishuApiResponse<T = unknown> {
  code: number;
  msg: string;
  data?: T;
}

async function callFeishuTask<T = unknown>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {}
): Promise<FeishuApiResponse<T> | { __error: TaskErrorResult }> {
  if (!getAppSecret()) {
    return { __error: configMissingResult() };
  }
  let token: string;
  try {
    token = await getTenantAccessToken();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return { __error: errorResult("api_error", 0, `get token failed: ${msg}`) };
  }
  const qs = opts.query
    ? "?" +
      Object.entries(opts.query)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&")
    : "";
  const url = `${FEISHU_BASE}${path}${qs}`;
  try {
    const res = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${token}`,
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (!res.ok) {
      return { __error: errorResult("api_error", res.status, `HTTP ${res.status}`) };
    }
    return (await res.json()) as FeishuApiResponse<T>;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[feishu-task]", msg);
    return { __error: errorResult("api_error", 0, msg) };
  }
}

// ============== 归一化 ==============

function secondsToIso(sec: number | string | undefined): string | undefined {
  if (sec === undefined || sec === null) return undefined;
  const n = typeof sec === "string" ? Number(sec) : sec;
  if (Number.isNaN(n) || n === 0) return undefined;
  // 飞书 task v2 给的是秒, 自动检测 ms (13 位)
  const ms = n > 1e12 ? n : n * 1000;
  return new Date(ms).toISOString();
}

function normalizeTask(raw: Record<string, any>): FeishuTask {
  return {
    taskId: raw.id || raw.task_id || "",
    taskListId: raw.task_list_id || raw.taskListId || "",
    title: raw.summary || raw.title || "(无标题)",
    description: raw.description,
    status: (raw.status as TaskStatus) || "todo",
    priority: raw.priority !== undefined ? (Number(raw.priority) as TaskPriority) : undefined,
    due: secondsToIso(raw.due?.timestamp || raw.due),
    creatorId: raw.creator_id || raw.creator?.id,
    followers: Array.isArray(raw.followers) ? raw.followers : undefined,
    collaborators: Array.isArray(raw.collaborators) ? raw.collaborators : undefined,
    completedAt: secondsToIso(raw.completed_at),
    createdAt: secondsToIso(raw.created_at),
    updatedAt: secondsToIso(raw.updated_at),
    raw,
  };
}

// ============== 1. createTask ==============

export async function createTask(input: CreateTaskInput): Promise<TaskResult<FeishuTask>> {
  if (!input.taskListId) return errorResult("invalid_args", 0, "taskListId 必填");
  if (!input.title || !input.title.trim()) {
    return errorResult("invalid_args", 0, "title 必填");
  }

  const creatorId = input.creatorId || getDefaultUserOpenId();

  const body: Record<string, unknown> = {
    task_list_id: input.taskListId,
    summary: input.title.trim(),
    description: input.description,
    creator_id: creatorId,
    followers: input.followers && input.followers.length ? input.followers : [creatorId],
    collaborators: input.collaborators,
  };
  if (input.priority !== undefined) body.priority = input.priority;
  if (input.due) {
    const ts = Math.floor(new Date(input.due).getTime() / 1000);
    body.due = { timestamp: String(ts) };
  }

  const resp = await callFeishuTask<{ task?: Record<string, any> }>(
    "POST",
    "/task/v2/tasks",
    { body }
  );

  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 create task 失败: ${resp.msg}`);
  }
  const task = resp.data?.task ? normalizeTask(resp.data.task) : null;
  if (!task) {
    return errorResult("api_error", 0, "飞书返回 200 但无 task 数据");
  }
  return { ok: true, data: task };
}

// ============== 2. getTask (附赠) ==============

export async function getTask(taskId: string): Promise<TaskResult<FeishuTask>> {
  if (!taskId) return errorResult("invalid_args", 0, "taskId 必填");
  const resp = await callFeishuTask<{ task?: Record<string, any> }>(
    "GET",
    `/task/v2/tasks/${taskId}`
  );
  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 get task 失败: ${resp.msg}`);
  }
  const task = resp.data?.task ? normalizeTask(resp.data.task) : null;
  if (!task) return errorResult("not_found", 0, `task ${taskId} 找不到`);
  return { ok: true, data: task };
}

// ============== 3. updateTask ==============

export async function updateTask(
  taskId: string,
  input: UpdateTaskInput
): Promise<TaskResult<FeishuTask>> {
  if (!taskId) return errorResult("invalid_args", 0, "taskId 必填");

  const body: Record<string, unknown> = {
    updater_id: input.updaterId || getDefaultUserOpenId(),
  };
  const updateFields: Record<string, unknown> = {};
  if (input.title !== undefined) updateFields.summary = input.title;
  if (input.description !== undefined) updateFields.description = input.description;
  if (input.priority !== undefined) updateFields.priority = input.priority;
  if (input.due !== undefined) {
    const ts = Math.floor(new Date(input.due).getTime() / 1000);
    updateFields.due = { timestamp: String(ts) };
  }
  if (input.followers) updateFields.followers = input.followers;
  if (input.collaborators) updateFields.collaborators = input.collaborators;

  if (Object.keys(updateFields).length === 0) {
    return errorResult("invalid_args", 0, "至少传一个更新字段");
  }
  body.update_fields = updateFields;

  const resp = await callFeishuTask<{ task?: Record<string, any> }>(
    "PATCH",
    `/task/v2/tasks/${taskId}`,
    { body }
  );

  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 update task 失败: ${resp.msg}`);
  }
  const task = resp.data?.task ? normalizeTask(resp.data.task) : null;
  if (!task) return errorResult("not_found", 0, `task ${taskId} 更新后无法读取`);
  return { ok: true, data: task };
}

// ============== 4. completeTask ==============

export async function completeTask(taskId: string, userId?: string): Promise<TaskResult<FeishuTask>> {
  if (!taskId) return errorResult("invalid_args", 0, "taskId 必填");
  const resp = await callFeishuTask<{ task?: Record<string, any> }>(
    "POST",
    `/task/v2/tasks/${taskId}/complete`,
    { body: { user_id: userId || getDefaultUserOpenId() } }
  );
  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 complete task 失败: ${resp.msg}`);
  }
  const task = resp.data?.task ? normalizeTask(resp.data.task) : null;
  if (!task) return errorResult("not_found", 0, `task ${taskId} 完成确认后无法读取`);
  return { ok: true, data: task };
}

/** 附赠: 取消完成 */
export async function uncompleteTask(taskId: string, userId?: string): Promise<TaskResult<FeishuTask>> {
  if (!taskId) return errorResult("invalid_args", 0, "taskId 必填");
  const resp = await callFeishuTask<{ task?: Record<string, any> }>(
    "POST",
    `/task/v2/tasks/${taskId}/uncomplete`,
    { body: { user_id: userId || getDefaultUserOpenId() } }
  );
  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 uncomplete task 失败: ${resp.msg}`);
  }
  const task = resp.data?.task ? normalizeTask(resp.data.task) : null;
  if (!task) return errorResult("not_found", 0, `task ${taskId} 取消完成后无法读取`);
  return { ok: true, data: task };
}

/** 附赠: 删除任务 */
export async function deleteTask(taskId: string): Promise<TaskResult<{ taskId: string; deleted: true }>> {
  if (!taskId) return errorResult("invalid_args", 0, "taskId 必填");
  const resp = await callFeishuTask<unknown>("DELETE", `/task/v2/tasks/${taskId}`);
  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 delete task 失败: ${resp.msg}`);
  }
  return { ok: true, data: { taskId, deleted: true } };
}

// ============== 5. listTasks ==============

export async function listTasks(input: ListTasksInput): Promise<TaskResult<ListTasksResult>> {
  if (!input.taskListId) return errorResult("invalid_args", 0, "taskListId 必填");
  const page = input.page ?? 1;
  const pageSize = input.pageSize ?? 20;
  if (page < 1 || pageSize < 1 || pageSize > 100) {
    return errorResult("invalid_args", 0, "page >= 1, pageSize 1-100");
  }
  const statuses: string[] = Array.isArray(input.status)
    ? input.status
    : input.status
    ? [input.status]
    : ["todo"];

  const resp = await callFeishuTask<{
    items?: Array<Record<string, any>>;
    page?: { total?: number; page?: number; page_size?: number; has_more?: boolean };
  }>("GET", "/task/v2/tasks", {
    query: {
      task_list_id: input.taskListId,
      page,
      page_size: pageSize,
      completed: statuses.includes("done") && statuses.length === 1 ? "true" : "false",
      creator_id: input.creatorId,
    },
  });

  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 list tasks 失败: ${resp.msg}`);
  }

  const items = (resp.data?.items || []).map((t) => normalizeTask(t));
  return {
    ok: true,
    data: {
      items,
      total: resp.data?.page?.total ?? items.length,
      page: resp.data?.page?.page ?? page,
      pageSize: resp.data?.page?.page_size ?? pageSize,
      hasMore: Boolean(resp.data?.page?.has_more),
      raw: resp.data,
    },
  };
}

// ============== 配置自检 ==============

export function getTaskConfig() {
  return {
    appId: getAppId(),
    hasSecret: Boolean(getAppSecret()),
    defaultUserId: getDefaultUserOpenId(),
  };
}
