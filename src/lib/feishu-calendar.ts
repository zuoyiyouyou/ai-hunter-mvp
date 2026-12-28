// AI Hunter · 工具 #9: 飞书日历同步 (D1 P1, 2026-07-14)
// 规格: 7-ai-tools-spec/9-feishu-calendar-sync.md (v1.0)
//
// 背景: 飞书卡片是"软提醒"(易漏),飞书日历是"硬提醒"(系统级提醒)。
// 双通道: 飞书卡片(详情 + 行动项) + 飞书日历(系统级事件 + 冲突检测 + 原生推送)
//
// 设计要点 (维护者敲定 2026-07-14):
//   1) 走 lark-cli 子进程封装,**不直接 fetch 飞书 Open API** (避免 token 重复维护)
//   2) **每个函数先 checkCalendarScopes()**: 缺 scope 时返友好错误,不调 lark-cli,不抛 throw
//   3) 时间统一用 **ISO 8601** 入参,内部转 Unix timestamp 喂给 lark-cli
//   4) 复用 feishu-notify.ts 的 lark-cli 路径 (system PATH 已有,默认从 PATH 找)
//
// 当前状态 (2026-07-14):
//   - 飞书 App **暂未加** 4 个 calendar scope
//   - 维护者后续在飞书开放平台给飞书 App 加 4 个 scope:
//       calendar:calendar
//       calendar:calendar:readonly
//       calendar:calendar.event:create
//       calendar:calendar.event:read
//   - 重新走 OAuth 授权后,飞书 App 才有 calendar API 调用权限
//   - 本期: 框架完整 + 友好错误 + admin 页面,等 scope 加上后即可跑通
//
// 数据存储 (DB): 不动 prisma/schema.prisma,日历事件 ID 存 Communication.transcript (借字段)
//
// 复用:
//   - lark-cli (system PATH,飞书 App 视角)
//   - feishu-notify.ts 的 lark-cli 调用模式参考

import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

// ============== 错误码与常量 ==============

export const CALENDAR_SCOPE_MISSING_CODE = "calendar_scope_missing";

/** 飞书日历所需的 4 个 scope(飞书 App 需申请) */
export const REQUIRED_CALENDAR_SCOPES: readonly string[] = [
  "calendar:calendar",
  "calendar:calendar:readonly",
  "calendar:calendar.event:create",
  "calendar:calendar.event:read",
] as const;

/** lark-cli 可执行路径(默认从 PATH 找,可被 LARK_CLI_BIN 环境变量覆盖) */
const LARK_CLI_BIN = process.env.LARK_CLI_BIN || "lark-cli";

/** 飞书开放平台应用配置 URL(SVG: 维护者加 scope 操作指引用) */
export const FEISHU_OPEN_PLATFORM_APP_URL =
  "https://open.feishu.cn/app";

// ============== 类型定义 ==============

/** 飞书卡片 1.0 schema 标记:缺 scope */
export interface ScopeMissingResult {
  ok: false;
  error: typeof CALENDAR_SCOPE_MISSING_CODE;
  requiredScopes: readonly string[];
  message: string;
  /** 操作指引(链接到 飞书开放平台) */
  actionUrl: string;
  /** 操作步骤(给人看) */
  steps: string[];
}

export interface ScopeCheckOk {
  ok: true;
  hasAllScopes: boolean;
  missingScopes: readonly string[];
  /** 调试用:实际 lark-cli 原始返回 */
  raw?: unknown;
}

export type ScopeCheckResult = ScopeCheckOk | ScopeMissingResult;

/** 公共成功结果 */
export interface CalendarOkResult<T = unknown> {
  ok: true;
  data: T;
}

export type CalendarResult<T = unknown> = CalendarOkResult<T> | ScopeMissingResult;

/** 创建日历事件入参 */
export interface CreateCalendarEventInput {
  /** 事件标题 */
  summary: string;
  /** 事件描述(支持 Markdown 飞书语法) */
  description?: string;
  /** 开始时间 ISO 8601 */
  startTime: string;
  /** 结束时间 ISO 8601 */
  endTime: string;
  /** 参会人 open_id 列表(顾问 / 项目负责人等) */
  attendees?: string[];
  /** 地点(可选) */
  location?: string;
  /** 日历 ID,默认 "primary" */
  calendarId?: string;
  /** 时区,默认 Asia/Shanghai */
  timezone?: string;
  /** 提醒(分钟),默认 [1440, 120] 即 24h + 2h */
  reminders?: number[];
  /** 忙闲状态,默认 "busy" */
  freeBusyStatus?: "busy" | "free";
}

export interface CreateCalendarEventResult {
  eventId: string;
  url?: string;
  raw?: unknown;
}

export interface UpdateCalendarEventInput {
  eventId: string;
  summary?: string;
  description?: string;
  startTime?: string;
  endTime?: string;
  attendees?: string[];
  location?: string;
  calendarId?: string;
}

export interface CalendarEventInfo {
  eventId: string;
  summary?: string;
  description?: string;
  startTime?: string;
  endTime?: string;
  location?: string;
  attendees?: string[];
  raw?: unknown;
}

export interface ListCalendarEventsOptions {
  start: string;
  end: string;
  calendarId?: string;
  /** 搜索关键词 */
  query?: string;
  pageSize?: number;
}

export interface FreeBusyInput {
  userId: string;
  start: string;
  end: string;
}

export interface FreeBusySlot {
  start: string;
  end: string;
  status: "busy" | "free" | "tentative";
  eventId?: string;
}

export interface FreeBusyResult {
  userId: string;
  start: string;
  end: string;
  busySlots: FreeBusySlot[];
  raw?: unknown;
}

// ============== 错误类 ==============

/** scope 缺失时使用 — 用于 caller 区分"框架错误"vs"业务错误" */
export class CalendarScopeMissingError extends Error {
  code = CALENDAR_SCOPE_MISSING_CODE;
  requiredScopes: readonly string[];
  constructor(missing: readonly string[] = REQUIRED_CALENDAR_SCOPES) {
    super(`飞书 App 缺 calendar scope: ${missing.join(", ")}`);
    this.name = "CalendarScopeMissingError";
    this.requiredScopes = missing;
  }
}

// ============== 工具函数 ==============

/** ISO 8601 → Unix timestamp (秒) */
export function isoToUnixSeconds(iso: string): number {
  if (!iso) {
    throw new Error("isoToUnixSeconds: 输入为空");
  }
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) {
    throw new Error(`isoToUnixSeconds: 无法解析 ISO: ${iso}`);
  }
  return Math.floor(ms / 1000);
}

/** 生成缺 scope 时的友好错误(供所有内部函数用) */
function scopeMissingResult(
  missing: readonly string[] = REQUIRED_CALENDAR_SCOPES
): ScopeMissingResult {
  return {
    ok: false,
    error: CALENDAR_SCOPE_MISSING_CODE,
    requiredScopes: missing,
    message: `飞书 App 暂未加飞书日历 scope (${missing.length} 个缺失),维护者需在飞书开放平台给飞书 App 加 calendar scope 后重新授权。`,
    actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
    steps: [
      "1. 飞书开放平台 → 我的应用 → 找到你的飞书自建应用",
      "2. 权限管理 → API 权限 → 搜索 'calendar'",
      "3. 勾选 4 个 scope:",
      `   - calendar:calendar (访问日历)`,
      `   - calendar:calendar:readonly (只读日历)`,
      `   - calendar:calendar.event:create (创建日程)`,
      `   - calendar:calendar.event:read (读日程)`,
      "4. 申请发布 (通常即时通过)",
      "5. 重新触发 OAuth 授权,小有 才能调 calendar API",
    ],
  };
}

// ============== lark-cli 封装 ==============

interface LarkCliResult {
  ok: boolean;
  /** 原始 stdout (--format json) */
  raw: unknown;
  /** 解析后的 code (lark-cli 顶层) */
  code?: number;
  /** 错误信息 */
  error?: string;
}

/** 执行 lark-cli 命令,捕获 stdout + stderr,统一返 LarkCliResult */
async function runLarkCli(
  args: string[],
  timeoutMs: number = 30000
): Promise<LarkCliResult> {
  // 用单引号包裹,内部单引号转义为 '\''
  const escaped = args
    .map((a) => `'${a.replace(/'/g, "'\\''")}'`)
    .join(" ");
  const cmd = `${LARK_CLI_BIN} ${escaped}`;
  try {
    const { stdout, stderr } = await execAsync(cmd, { timeout: timeoutMs });
    if (stderr && stderr.trim().length > 0) {
      // lark-cli 经常把 warning 打到 stderr,但实际 stdout 是有效 JSON
      console.warn(`[feishu-calendar] lark-cli stderr: ${stderr.trim().slice(0, 300)}`);
    }
    let raw: any = null;
    try {
      raw = JSON.parse(stdout);
    } catch {
      // 兜底:返回原始 stdout 字符串
      return { ok: false, raw: stdout, error: "lark-cli 输出非 JSON" };
    }
    // lark-cli 标准:顶层 ok=true / code=0 表示成功
    const code = typeof raw?.code === "number" ? raw.code : undefined;
    const ok = raw?.ok !== false && (code === undefined || code === 0);
    return { ok, raw, code };
  } catch (e: any) {
    // exec 错误: 可能是 lark-cli 不在 PATH,或命令失败
    return {
      ok: false,
      raw: null,
      error: e?.message?.slice(0, 500) || String(e),
    };
  }
}

// ============== 核心: checkCalendarScopes ==============

/**
 * 检查飞书 App 是否已加 4 个 calendar scope
 * 走 lark-cli calendar calendars list 验证(scope 缺失会返 99991663/99991679 等权限错)
 *
 * @returns 返 ScopeCheckResult
 *   - 有 scope: { ok: true, hasAllScopes: true, missingScopes: [], raw }
 *   - 缺 scope: { ok: true, hasAllScopes: false, missingScopes: [...] }
 *   - 工具不可用: { ok: false, error: 'lark_cli_unavailable', ... }
 */
export async function checkCalendarScopes(): Promise<ScopeCheckResult> {
  // 调 `lark-cli calendar calendars list --as user` 验证 calendar:calendar scope
  // 这是 lark-cli 的 raw API path,对应飞书 OpenAPI GET /calendar/v4/calendars
  // 任何 calendar 写入/读取命令都需要 calendar:calendar scope
  const result = await runLarkCli([
    "calendar",
    "calendars",
    "list",
    "--as",
    "bot",
    "--format",
    "json",
  ]);

  // lark-cli 不在 PATH
  if (result.error && /command not found|ENOENT/i.test(result.error)) {
    return {
      ok: false,
      error: CALENDAR_SCOPE_MISSING_CODE,
      requiredScopes: REQUIRED_CALENDAR_SCOPES,
      message: "lark-cli 不可用 (command not found),请确认 PATH 配置",
      actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
      steps: [
        "1. 确认 lark-cli 已安装: lark-cli --version",
        "2. 确认 PATH 含 lark-cli (维护者 mac: lark-cli)",
        "3. 可设 LARK_CLI_BIN 环境变量指定绝对路径",
      ],
    };
  }

  // 缺 scope: lark-cli 返 code 非 0 (典型 99991663 / 99991679)
  if (!result.ok || (result.code !== undefined && result.code !== 0)) {
    const rawObj = result.raw as { code?: number; msg?: string; message?: string } | null;
    const errMsg = rawObj?.msg || rawObj?.message || result.error || "未知错误";
    return {
      ok: true,
      hasAllScopes: false,
      missingScopes: REQUIRED_CALENDAR_SCOPES,
      raw: {
        code: result.code,
        msg: errMsg,
        hint: "lark-cli 拒绝调用 calendar API,通常是 scope 缺失或 app 未授权",
      },
    };
  }

  return {
    ok: true,
    hasAllScopes: true,
    missingScopes: [],
    raw: result.raw,
  };
}

// ============== 内部: gate 函数 ==============

/** 内部 gate: 缺 scope 时返 ScopeMissingResult,否则返 null (放行) */
async function gateScopes(): Promise<ScopeMissingResult | null> {
  const check = await checkCalendarScopes();
  if (!check.ok || (check.ok && !check.hasAllScopes)) {
    return scopeMissingResult(check.ok ? check.missingScopes : REQUIRED_CALENDAR_SCOPES);
  }
  return null;
}

// ============== createCalendarEvent ==============

/**
 * 创建飞书日历事件
 * 缺 scope 时返 ScopeMissingResult,**不调 lark-cli**
 */
export async function createCalendarEvent(
  input: CreateCalendarEventInput
): Promise<CalendarResult<CreateCalendarEventResult>> {
  // 1) 校验入参
  if (!input || typeof input !== "object") {
    return scopeMissingResult();
  }
  if (!input.summary || typeof input.summary !== "string") {
    return { ...scopeMissingResult(), message: "summary 必填" };
  }
  if (!input.startTime || !input.endTime) {
    return { ...scopeMissingResult(), message: "startTime / endTime 必填 (ISO 8601)" };
  }

  // 2) scope 门禁
  const gate = await gateScopes();
  if (gate) return gate;

  // 3) 调 lark-cli calendar +create
  // 用 +create 的 typed flags 模式(--summary / --start / --end / --description)
  const args: string[] = [
    "calendar",
    "+create",
    "--as",
    "bot",
    "--summary",
    input.summary,
    "--start",
    input.startTime,
    "--end",
    input.endTime,
    "--format",
    "json",
  ];
  if (input.description) {
    args.push("--description", input.description);
  }
  if (input.location) {
    // +create 没有 --location typed flag,塞 --data (走 raw JSON body 模式)
    // 这里走更通用的 events create 子命令:
    // 简化:把 location 塞 description 末尾(飞书日历支持)
    args[args.length - 1] = (input.description || "") +
      (input.description ? "\n\n" : "") +
      `📍 地点: ${input.location}`;
    if (!input.description) args.push("--description", (args.pop() as string) || "");
  }
  if (input.attendees && input.attendees.length > 0) {
    args.push("--attendee-ids", input.attendees.join(","));
  }
  if (input.calendarId) {
    args.push("--calendar-id", input.calendarId);
  }

  const result = await runLarkCli(args);
  if (!result.ok) {
    return {
      ok: false,
      error: CALENDAR_SCOPE_MISSING_CODE,
      requiredScopes: REQUIRED_CALENDAR_SCOPES,
      message: `lark-cli 创建日历事件失败: ${result.error || "未知错误"}`,
      actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
      steps: [
        "请确认飞书 App 已加 4 个 calendar scope 并已重新授权",
      ],
    };
  }

  // 解析事件 ID — lark-cli +create 返回形如 { ok: true, data: { event: { id, ... } } } 或 { event_id, ... }
  const rawObj = result.raw as any;
  const eventId: string | undefined =
    rawObj?.data?.event?.id ||
    rawObj?.data?.event_id ||
    rawObj?.event_id ||
    rawObj?.id;
  const url: string | undefined =
    rawObj?.data?.event?.url ||
    rawObj?.data?.event_url ||
    rawObj?.event_url;

  if (!eventId) {
    return {
      ok: false,
      error: CALENDAR_SCOPE_MISSING_CODE,
      requiredScopes: REQUIRED_CALENDAR_SCOPES,
      message: "lark-cli 返回 200 但未含 eventId,可能 scope 实际仍缺失或返回结构异常",
      actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
      steps: ["请查看 lark-cli 原始输出", "如果 code=99991663 等权限错,需加 scope"],
    };
  }

  return {
    ok: true,
    data: {
      eventId,
      url,
      raw: result.raw,
    },
  };
}

// ============== updateCalendarEvent ==============

/**
 * 更新飞书日历事件
 * 缺 scope 时返 ScopeMissingResult
 */
export async function updateCalendarEvent(
  eventId: string,
  updates: Omit<UpdateCalendarEventInput, "eventId">
): Promise<CalendarResult<{ eventId: string; raw?: unknown }>> {
  if (!eventId || typeof eventId !== "string") {
    return { ...scopeMissingResult(), message: "eventId 必填" };
  }
  const gate = await gateScopes();
  if (gate) return gate;

  // 用 events patch 子命令 + --data raw JSON
  const dataObj: Record<string, unknown> = {};
  if (updates.summary !== undefined) dataObj.summary = updates.summary;
  if (updates.description !== undefined) dataObj.description = updates.description;
  if (updates.startTime !== undefined) {
    dataObj.start_time = {
      timestamp: String(isoToUnixSeconds(updates.startTime)),
      timezone: "Asia/Shanghai",
    };
  }
  if (updates.endTime !== undefined) {
    dataObj.end_time = {
      timestamp: String(isoToUnixSeconds(updates.endTime)),
      timezone: "Asia/Shanghai",
    };
  }
  if (updates.location !== undefined) dataObj.location = { name: updates.location };
  if (updates.attendees && updates.attendees.length > 0) {
    dataObj.attendees = updates.attendees.map((id) => ({
      type: "user",
      user_id: id,
    }));
  }

  const args: string[] = [
    "calendar",
    "events",
    "patch",
    "--calendar-id",
    updates.calendarId || "primary",
    "--event-id",
    eventId,
    "--data",
    JSON.stringify(dataObj),
    "--format",
    "json",
    "--as",
    "bot",
  ];

  const result = await runLarkCli(args);
  if (!result.ok) {
    return {
      ok: false,
      error: CALENDAR_SCOPE_MISSING_CODE,
      requiredScopes: REQUIRED_CALENDAR_SCOPES,
      message: `lark-cli 更新日历事件失败: ${result.error || "未知错误"}`,
      actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
      steps: ["请确认飞书 App 已加 4 个 calendar scope 并已重新授权"],
    };
  }

  return { ok: true, data: { eventId, raw: result.raw } };
}

// ============== deleteCalendarEvent ==============

/**
 * 删除飞书日历事件
 * 缺 scope 时返 ScopeMissingResult
 */
export async function deleteCalendarEvent(
  eventId: string,
  opts: { calendarId?: string; needNotification?: boolean } = {}
): Promise<CalendarResult<{ eventId: string; deleted: boolean }>> {
  if (!eventId || typeof eventId !== "string") {
    return { ...scopeMissingResult(), message: "eventId 必填" };
  }
  const gate = await gateScopes();
  if (gate) return gate;

  const args: string[] = [
    "calendar",
    "events",
    "delete",
    "--calendar-id",
    opts.calendarId || "primary",
    "--event-id",
    eventId,
    "--format",
    "json",
    "--as",
    "bot",
  ];
  if (opts.needNotification !== undefined) {
    args.push("--need-notification", String(opts.needNotification));
  }

  const result = await runLarkCli(args);
  if (!result.ok) {
    return {
      ok: false,
      error: CALENDAR_SCOPE_MISSING_CODE,
      requiredScopes: REQUIRED_CALENDAR_SCOPES,
      message: `lark-cli 删除日历事件失败: ${result.error || "未知错误"}`,
      actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
      steps: ["请确认飞书 App 已加 4 个 calendar scope 并已重新授权"],
    };
  }

  return { ok: true, data: { eventId, deleted: true } };
}

// ============== getCalendarEvent ==============

/**
 * 查询单个日历事件
 * 缺 scope 时返 ScopeMissingResult
 */
export async function getCalendarEvent(
  eventId: string,
  opts: { calendarId?: string } = {}
): Promise<CalendarResult<CalendarEventInfo>> {
  if (!eventId || typeof eventId !== "string") {
    return { ...scopeMissingResult(), message: "eventId 必填" };
  }
  const gate = await gateScopes();
  if (gate) return gate;

  const args: string[] = [
    "calendar",
    "+get",
    "--event-id",
    eventId,
    "--calendar-id",
    opts.calendarId || "primary",
    "--format",
    "json",
    "--as",
    "bot",
  ];

  const result = await runLarkCli(args);
  if (!result.ok) {
    return {
      ok: false,
      error: CALENDAR_SCOPE_MISSING_CODE,
      requiredScopes: REQUIRED_CALENDAR_SCOPES,
      message: `lark-cli 查询日历事件失败: ${result.error || "未知错误"}`,
      actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
      steps: ["请确认飞书 App 已加 4 个 calendar scope 并已重新授权"],
    };
  }

  const rawObj = result.raw as any;
  const ev = rawObj?.data?.event || rawObj?.event || rawObj;
  return {
    ok: true,
    data: {
      eventId,
      summary: ev?.summary,
      description: ev?.description,
      startTime: ev?.start_time?.timestamp
        ? new Date(Number(ev.start_time.timestamp) * 1000).toISOString()
        : undefined,
      endTime: ev?.end_time?.timestamp
        ? new Date(Number(ev.end_time.timestamp) * 1000).toISOString()
        : undefined,
      location: ev?.location?.name || ev?.location,
      attendees: Array.isArray(ev?.attendees)
        ? ev.attendees.map((a: any) => a?.user_id || a?.id).filter(Boolean)
        : undefined,
      raw: result.raw,
    },
  };
}

// ============== listCalendarEvents ==============

/**
 * 时间窗查事件(+search-event 子命令)
 * 缺 scope 时返 ScopeMissingResult
 */
export async function listCalendarEvents(
  opts: ListCalendarEventsOptions
): Promise<CalendarResult<{ events: CalendarEventInfo[]; total: number; raw?: unknown }>> {
  if (!opts || !opts.start || !opts.end) {
    return { ...scopeMissingResult(), message: "start / end 必填 (ISO 8601)" };
  }
  const gate = await gateScopes();
  if (gate) return gate;

  const args: string[] = [
    "calendar",
    "+search-event",
    "--start",
    opts.start,
    "--end",
    opts.end,
    "--format",
    "json",
    "--as",
    "bot",
  ];
  if (opts.calendarId) {
    args.push("--calendar-id", opts.calendarId);
  }
  if (opts.query) {
    args.push("--query", opts.query);
  }
  if (opts.pageSize) {
    args.push("--page-size", String(opts.pageSize));
  }

  const result = await runLarkCli(args);
  if (!result.ok) {
    return {
      ok: false,
      error: CALENDAR_SCOPE_MISSING_CODE,
      requiredScopes: REQUIRED_CALENDAR_SCOPES,
      message: `lark-cli 查询事件列表失败: ${result.error || "未知错误"}`,
      actionUrl: FEISHU_OPEN_PLATFORM_APP_URL,
      steps: ["请确认飞书 App 已加 4 个 calendar scope 并已重新授权"],
    };
  }

  const rawObj = result.raw as any;
  const eventsRaw: any[] = Array.isArray(rawObj?.data?.events)
    ? rawObj.data.events
    : Array.isArray(rawObj?.events)
      ? rawObj.events
      : [];

  const events: CalendarEventInfo[] = eventsRaw.map((ev) => ({
    eventId: ev?.event_id || ev?.id,
    summary: ev?.summary,
    description: ev?.description,
    startTime: ev?.start_time?.timestamp
      ? new Date(Number(ev.start_time.timestamp) * 1000).toISOString()
      : undefined,
    endTime: ev?.end_time?.timestamp
      ? new Date(Number(ev.end_time.timestamp) * 1000).toISOString()
      : undefined,
    location: ev?.location?.name || ev?.location,
    attendees: Array.isArray(ev?.attendees)
      ? ev.attendees.map((a: any) => a?.user_id || a?.id).filter(Boolean)
      : undefined,
  }));

  return {
    ok: true,
    data: {
      events,
      total: events.length,
      raw: result.raw,
    },
  };
}

// ============== getUserFreeBusy ==============

/**
 * v0.8.43 P1-7 升级: 走飞书 OpenAPI fetch 直接调 (绕开 lark-cli binary, lh 端 lark-cli 没装)
 * 复用 feishu-notify.getTenantAccessToken 拿 access_token
 *
 * 飞书 OpenAPI: POST /open-apis/calendar/v4/freebusy/list
 * 鉴权: tenant_access_token (内部 app)
 * 必填 scope: calendar:calendar:readonly
 * 缺 scope 时返 99991663/99991679 权限错, 转 ScopeMissingResult
 */
/**
 * 2026-09-11 交接优化: 签名改为真实返回联合 (原承诺 CalendarResult<FreeBusyResult> 但实现
 *   返回 4 种形状: 成功带顶层 userId/busySlots + 3 种 { ok:false, error, message })
 */
export type FreeBusyCallResult =
  | ({ ok: true } & FreeBusyResult)
  | { ok: false; error: string; message: string };

export async function getUserFreeBusy(
  input: FreeBusyInput
): Promise<FreeBusyCallResult> {
  if (!input || !input.userId || !input.start || !input.end) {
    return { ...scopeMissingResult(), message: "userId / start / end 必填" };
  }
  const gate = await gateScopes();
  if (gate) return gate;

  // 走飞书 OpenAPI fetch (跟 feishu-notify 同款, 不依赖 lark-cli binary)
  let token: string;
  try {
    const { getTenantAccessToken } = await import("./feishu-notify");
    token = await getTenantAccessToken();
  } catch (e: any) {
    return {
      ok: false,
      error: "lark_cli_unavailable",
      message: `getTenantAccessToken failed: ${e?.message || e}`,
    };
  }

  try {
    // 飞书 OpenAPI freebusy/list: 
    //   - user_id_type 在 query string (v0.8.43 P1-7 v1.2 修)
    //   - 字段是 user_id (单数字符串), 不是 user_ids (复数数组)! (v0.8.43 P1-7 v1.2 修, 之前用 user_ids 一直 190002)
    //   - 实测 code 0 + data={} (空对象, 表示无 busy slot)
    // 文档: https://open.feishu.cn/document/server-docs/calendar-v4/calendar/freebusy-list
    const url = new URL("https://open.feishu.cn/open-apis/calendar/v4/freebusy/list");
    url.searchParams.set("user_id_type", "open_id");
    const r = await fetch(url.toString(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        time_min: input.start,
        time_max: input.end,
        user_id: input.userId,  // 单数! 跟 user_ids 数组不一样
      }),
    });
    const d = (await r.json()) as {
      code: number;
      msg: string;
      data?: {
        freebusy_list?: Array<{
          user_id: string;
          busy: Array<{ start_time: string; end_time: string; status?: string }>;
        }>;
      };
    };

    // 权限错 → scope_missing graceful (跟原 lark-cli 路径一致)
    if (d.code === 99991663 || d.code === 99991679 || d.code === 99991672) {
      return { ...scopeMissingResult() };
    }
    if (d.code !== 0) {
      return {
        ok: false,
        error: "freebusy_failed",
        message: `飞书 freebusy 返错: ${d.code} ${d.msg}`,
      };
    }

    // 解析 → 统一 FreeBusyResult.busySlots 格式
    const item = d.data?.freebusy_list?.[0];
    const busySlots: FreeBusySlot[] =
      item?.busy?.map((b) => ({
        start: b.start_time,
        end: b.end_time,
        status: (b.status as FreeBusySlot["status"]) || "busy",
      })) || [];

    return {
      ok: true,
      userId: input.userId,
      start: input.start,
      end: input.end,
      busySlots,
      raw: d,
    };
  } catch (e: any) {
    return {
      ok: false,
      error: "fetch_failed",
      message: `freebusy fetch 失败: ${e?.message || e}`,
    };
  }
}

// (lark-cli 路径的旧实现已删除, v0.8.43 P1-7 升级为走 OpenAPI fetch)

// ============== 操作指引: requestCalendarScopes ==============

/**
 * 返"维护者需要在飞书 App 加 4 个 scope + 重新授权"的操作指引
 * 供 admin 页面和 API 使用
 */
export function requestCalendarScopes(): ScopeMissingResult {
  return scopeMissingResult();
}
