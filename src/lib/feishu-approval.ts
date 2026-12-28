// AI Hunter · 飞书审批集成 (M2-7 飞书工具集完整版, 2026-08-01)
//
// 范围: 查询/审批/拒绝飞书审批实例
// 走 飞书 OpenAPI: https://open.feishu.cn/open-apis/approval/v4/
//   - list instances:        GET  /approval/v4/instances?approval_code=...&status=...&page=...&page_size=...
//   - get instance detail:   GET  /approval/v4/instances/{instance_id}
//   - approve instance:     POST /approval/v4/instances/{instance_id}/approve
//   - reject instance:      POST /approval/v4/instances/{instance_id}/reject
//
// 鉴权: 复用 feishu-notify.ts 的 tenant_access_token 缓存 (App: FEISHU_AI_HUNTER_APP_ID)
//
// 复用:
//   - src/lib/feishu-notify.ts: 共享 getTenantAccessToken (避免 token 重复维护)
//
// 错误模式 (跟 feishu-calendar 一致): 框架错误 vs 业务错误 分离
//   - 框架错误: no_config (凭证缺失) / api_error (飞书 5xx / 鉴权)
//   - 业务错误: not_found (实例不存在) / rejected (已被处理) / no_permission (无权审批)
//
// 凭证读取顺序:
//   FEISHU_AI_HUNTER_APP_ID      必填
//   FEISHU_AI_HUNTER_APP_SECRET  必填, 缺失返 no_config
//   FEISHU_AI_HUNTER_USER_OPEN_ID 必填 (默认接收人)

import {
  getTenantAccessToken,
} from "./feishu-notify";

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

/** 审批状态 (飞书 5 种) */
export type ApprovalStatus =
  | "PENDING"      // 待审批
  | "APPROVED"     // 已通过
  | "REJECTED"     // 已拒绝
  | "CANCELED"     // 已撤回
  | "TRANSFERRED"; // 已转交

/** 错误码 */
export type ApprovalErrorCode =
  | "no_config"         // 凭证缺失
  | "api_error"         // 飞书 API 错误 (5xx/网络)
  | "not_found"         // 实例不存在
  | "rejected"          // 已被处理 (不能重复审批)
  | "no_permission"     // 无权审批
  | "invalid_args"      // 参数缺失/非法
  | "unknown";          // 未分类

export interface ApprovalOkResult<T = unknown> {
  ok: true;
  data: T;
}

export interface ApprovalErrorResult {
  ok: false;
  error: ApprovalErrorCode;
  code: number;            // 飞书 code (0 表示无)
  message: string;
  details?: unknown;
}

export type ApprovalResult<T = unknown> = ApprovalOkResult<T> | ApprovalErrorResult;

/** 审批实例 (精简) */
export interface ApprovalInstance {
  instanceId: string;
  approvalCode: string;
  status: ApprovalStatus;
  title: string;
  userId: string;        // 发起人 open_id
  startTime?: number;    // ms
  endTime?: number;      // ms
  /** form 数据摘要 (原样保留) */
  form?: unknown;
  /** 审批历史 */
  timeline?: ApprovalTimelineNode[];
  raw?: unknown;
}

export interface ApprovalTimelineNode {
  type: "START" | "APPROVE" | "REJECT" | "TRANSFER" | "ADD" | "COMMENT";
  userId: string;
  comment?: string;
  timestamp?: number;
  raw?: unknown;
}

/** list 入参 */
export interface ListMyApprovalsInput {
  /** 用户 open_id (默认维护者) */
  userId?: string;
  /** 审批定义 code (业务方定义,可选) */
  approvalCode?: string;
  /** 状态过滤 (默认 PENDING) */
  status?: ApprovalStatus | ApprovalStatus[];
  /** 页码 (1-based, 默认 1) */
  page?: number;
  /** 页大小 (1-200, 默认 20) */
  pageSize?: number;
  /** 时间下界 ISO 8601 (可选) */
  startTimeFrom?: string;
  /** 时间上界 ISO 8601 (可选) */
  startTimeTo?: string;
}

/** list 出参 */
export interface ListApprovalsResult {
  items: ApprovalInstance[];
  total: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
  raw?: unknown;
}

// ============== 内部: 错误构造 ==============

function errorResult(
  code: ApprovalErrorCode,
  apiCode: number,
  message: string,
  details?: unknown,
): ApprovalErrorResult {
  return { ok: false, error: code, code: apiCode, message, details };
}

function configMissingResult(): ApprovalErrorResult {
  return {
    ok: false,
    error: "no_config",
    code: 0,
    message: "[feishu-approval] FEISHU_AI_HUNTER_APP_SECRET 未配置, 跳过调用",
  };
}

function classifyApiError(
  apiCode: number,
  msg: string,
): { code: ApprovalErrorCode; httpCode: number } {
  // 飞书标准错误码
  if (apiCode === 99991663 || apiCode === 99991679) {
    return { code: "no_permission", httpCode: 403 };
  }
  if (apiCode === 99991400) {
    return { code: "not_found", httpCode: 404 };
  }
  if (apiCode === 230020 || apiCode === 230002) {
    return { code: "rejected", httpCode: 409 };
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

/** 走 tenant_access_token 调飞书 OpenAPI */
async function callFeishuApproval<T = unknown>(
  method: "GET" | "POST",
  path: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown; silent?: boolean } = {}
): Promise<FeishuApiResponse<T> | { __error: ApprovalErrorResult }> {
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

  // 拼 query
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
    const data = (await res.json()) as FeishuApiResponse<T>;
    return data;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    if (!opts.silent) console.error("[feishu-approval]", msg);
    return { __error: errorResult("api_error", 0, msg) };
  }
}

// ============== 1. listMyApprovals ==============

/**
 * 查询待我审批的审批实例
 * @returns { ok, data: { items, total, page, pageSize, hasMore, raw } } 或 ApprovalErrorResult
 */
export async function listMyApprovals(
  input: ListMyApprovalsInput = {}
): Promise<ApprovalResult<ListApprovalsResult>> {
  const userId = input.userId || getDefaultUserOpenId();
  if (!userId) {
    return errorResult("invalid_args", 0, "userId 必填");
  }
  const page = input.page ?? 1;
  const pageSize = input.pageSize ?? 20;
  if (page < 1 || pageSize < 1 || pageSize > 200) {
    return errorResult("invalid_args", 0, "page >= 1, pageSize 1-200");
  }
  const statuses: string[] = Array.isArray(input.status)
    ? input.status
    : input.status
    ? [input.status]
    : ["PENDING"];

  const startTimeFromMs = input.startTimeFrom
    ? Math.floor(new Date(input.startTimeFrom).getTime() / 1000)
    : undefined;
  const startTimeToMs = input.startTimeTo
    ? Math.floor(new Date(input.startTimeTo).getTime() / 1000)
    : undefined;

  const resp = await callFeishuApproval<{
    instance_list?: Array<Record<string, any>>;
    page?: { total?: number; page?: number; page_size?: number; has_more?: boolean };
  }>("GET", "/approval/v4/instances", {
    query: {
      user_id: userId,
      approval_code: input.approvalCode,
      status: statuses.join(","),
      page,
      page_size: pageSize,
      start_time_from: startTimeFromMs,
      start_time_to: startTimeToMs,
    },
  });

  if ("__error" in resp) return resp.__error;

  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 list instances 失败: ${resp.msg}`, {
      api_msg: resp.msg,
    });
  }

  const items = (resp.data?.instance_list || []).map((it) => normalizeInstance(it));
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

// ============== 2. getApprovalDetail ==============

/**
 * 查询审批实例详情 (含 timeline 审批历史)
 */
export async function getApprovalDetail(
  instanceId: string,
  opts: { userId?: string; language?: string } = {}
): Promise<ApprovalResult<ApprovalInstance>> {
  if (!instanceId) {
    return errorResult("invalid_args", 0, "instanceId 必填");
  }
  const userId = opts.userId || getDefaultUserOpenId();

  const resp = await callFeishuApproval<Record<string, any>>("GET", `/approval/v4/instances/${instanceId}`, {
    query: { user_id: userId, language: opts.language },
  });

  if ("__error" in resp) return resp.__error;

  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 get instance 失败: ${resp.msg}`);
  }

  const instance = normalizeInstance(resp.data || {});
  return { ok: true, data: instance };
}

// ============== 3. approve ==============

/** 审批意见入参 */
export interface ApprovalActionInput {
  userId?: string;
  comment?: string;
  /** 任务 ID (多级审批时必填, 单级可不传) */
  taskId?: string;
  /** 节点 (单级审批一般 "1") */
  node?: string;
}

/**
 * 批准审批实例
 * @returns 成功时返 {ok: true, data: { instanceId, status: "APPROVED" }}
 */
export async function approve(
  instanceId: string,
  input: ApprovalActionInput | string = {}
): Promise<ApprovalResult<{ instanceId: string; status: ApprovalStatus }>> {
  const params = typeof input === "string" ? { comment: input } : input;
  if (!instanceId) {
    return errorResult("invalid_args", 0, "instanceId 必填");
  }
  const userId = params.userId || getDefaultUserOpenId();

  const body: Record<string, unknown> = {
    user_id: userId,
    comment: params.comment || "同意",
  };
  if (params.taskId) body.task_id = params.taskId;
  if (params.node) body.node = params.node;

  const resp = await callFeishuApproval<unknown>(
    "POST",
    `/approval/v4/instances/${instanceId}/approve`,
    { body }
  );

  if ("__error" in resp) return resp.__error;

  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 approve 失败: ${resp.msg}`);
  }

  return { ok: true, data: { instanceId, status: "APPROVED" } };
}

// ============== 4. reject ==============

/**
 * 拒绝审批实例
 * @param comment 必填 (拒绝理由, 飞书要求非空)
 */
export async function reject(
  instanceId: string,
  input: ApprovalActionInput | string = {}
): Promise<ApprovalResult<{ instanceId: string; status: ApprovalStatus }>> {
  const params = typeof input === "string" ? { comment: input } : input;
  if (!instanceId) {
    return errorResult("invalid_args", 0, "instanceId 必填");
  }
  if (!params.comment || !params.comment.trim()) {
    return errorResult("invalid_args", 0, "reject 必须填 comment (拒绝理由)");
  }
  const userId = params.userId || getDefaultUserOpenId();

  const body: Record<string, unknown> = {
    user_id: userId,
    comment: params.comment,
  };
  if (params.taskId) body.task_id = params.taskId;
  if (params.node) body.node = params.node;

  const resp = await callFeishuApproval<unknown>(
    "POST",
    `/approval/v4/instances/${instanceId}/reject`,
    { body }
  );

  if ("__error" in resp) return resp.__error;

  if (resp.code !== 0) {
    const cls = classifyApiError(resp.code, resp.msg);
    return errorResult(cls.code, resp.code, `飞书 reject 失败: ${resp.msg}`);
  }

  return { ok: true, data: { instanceId, status: "REJECTED" } };
}

// ============== 内部: 归一化飞书原始返回 ==============

function normalizeInstance(raw: Record<string, any>): ApprovalInstance {
  const status = (raw.status || raw.instance_status || "PENDING") as ApprovalStatus;
  const timeline = Array.isArray(raw.timeline)
    ? raw.timeline.map((n: Record<string, any>) => normalizeTimelineNode(n))
    : [];
  return {
    instanceId: raw.instance_id || raw.instanceId || "",
    approvalCode: raw.approval_code || raw.approvalCode || "",
    status,
    title: raw.title || raw.user_id || "(无标题)",
    userId: raw.user_id || raw.userId || "",
    startTime: raw.start_time ? Number(raw.start_time) : undefined,
    endTime: raw.end_time ? Number(raw.end_time) : undefined,
    form: raw.form,
    timeline,
    raw,
  };
}

function normalizeTimelineNode(raw: Record<string, any>): ApprovalTimelineNode {
  return {
    type: (raw.type || "COMMENT") as ApprovalTimelineNode["type"],
    userId: raw.user_id || raw.userId || "",
    comment: raw.comment || raw.content,
    timestamp: raw.timestamp ? Number(raw.timestamp) : undefined,
    raw,
  };
}

// ============== 卡片: 审批待办 ==============

export interface ApprovalCardPayload {
  userName: string;
  approvals: Array<{ instanceId: string; title: string; submitter: string; submitTime: string }>;
  url?: string;
}

/** 纯函数: 构造"待审批"卡片 JSON (供 LLM/通知复用) */
export function buildApprovalCard(p: ApprovalCardPayload): Record<string, unknown> {
  const lines = p.approvals.slice(0, 8).map((a, i) => {
    return `${i + 1}. **${a.title}** (${a.submitter} · ${a.submitTime})\n   instance_id: \`${a.instanceId}\``;
  }).join("\n");
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "orange",
      title: { tag: "plain_text", content: `📋 待审批 · ${p.userName}` },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**共 ${p.approvals.length} 条待审批**\n\n${lines || "(无)"}`,
        },
      },
      ...(p.url ? [{ tag: "hr" }, {
        tag: "action",
        actions: [{
          tag: "button",
          text: { tag: "plain_text", content: "打开审批中心" },
          type: "primary",
          url: p.url,
        }],
      }] : []),
      { tag: "hr" },
      { tag: "note", elements: [{ tag: "plain_text", content: "AI Hunter · M2-7 飞书工具集" }] },
    ],
  };
}

/** 配置自检 */
export function getApprovalConfig() {
  return {
    appId: getAppId(),
    hasSecret: Boolean(getAppSecret()),
    defaultUserId: getDefaultUserOpenId(),
  };
}
