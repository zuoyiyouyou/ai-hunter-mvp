// AI Hunter · 飞书 CalDAV 任务同步 (v0.8.18 新增, D2.1 CalDAV 任务双向 #1)
//
// 数据流:
//   维护者个人 CalDAV 账号 (caldav.feishu.cn + 飞书生成的 CalDAV 密码)
//     → tsdav 客户端 → PROPFIND / REPORT (查询任务) / PUT (创建) / DELETE (删除)
//
// 设计 (维护者 2026-07-30 拍板):
//   1. **单 HR 账号** — 飞书 CalDAV 是个人账号 (不是 AI Hunter App), 鉴权是 CalDAV 密码
//      维护者飞书端"设置 → 日历 → CalDAV 同步配置"生成, 1 个 HR 1 个密码
//      后续 v0.8.19+ 多 HR 方案: 每个 HR 单独生成 CalDAV 密码存 User.feishuCalDavPassword
//   2. **VJOURNAL / VEVENT / VTODO** 都支持, 但目前只关注 VTODO (任务)
//   3. **失败兜底** — 写 log, 不抛错 (CalDAV 跟飞书日历一样, 失败不阻塞主流程)
//   4. **配置走 env** — 跟之前 feishu-calendar.ts 一样, 凭证在 .env.local
//      FEISHU_CALDAV_USERNAME / FEISHU_CALDAV_PASSWORD
//   5. **proof-of-concept 跑通** — D2.1 简化版只写连接 + 拉任务, 完整双向同步 (D2.2) 留 v0.8.19+
//      D2.3 Task 模型 + UI 留 v0.8.19+
import { DAVClient } from "tsdav";

// v0.8.42: 改 any, tsdav 的 DAVObject 是 export type, Node 22 ESM 跑 .ts 时 type export 解析不到
//   运行时不影响, parseVTodo 内部还是用 obj.data / obj.url / obj.etag 这些普通字段
type DAVObject = any;

// ============== 类型 ==============

export interface FeishuCalDavConfig {
  /** 飞书 CalDAV 用户名 (e.g. "user@example.com" 或 "open_id") */
  username: string;
  /** 飞书 CalDAV 密码 (飞书设置 → 日历 → CalDAV 同步配置生成) */
  password: string;
  /** CalDAV server URL (e.g. "https://caldav.feishu.cn") */
  serverUrl: string;
  /** 默认 calendar ID (e.g. "primary" 或具体 calendar id) */
  defaultCalendarId?: string;
}

export interface CalDavTask {
  /** VTODO UID (iCalendar UID 字段) */
  uid: string;
  /** 任务标题 (SUMMARY) */
  summary: string;
  /** 任务描述 (DESCRIPTION) */
  description?: string;
  /** 截止时间 (DUE, ISO 8601) */
  due?: string;
  /** 完成时间 (COMPLETED) */
  completed?: string;
  /** 优先级 (PRIORITY, 1-9, 1=highest) */
  priority?: number;
  /** 状态 (STATUS: NEEDS-ACTION / IN-PROCESS / COMPLETED / CANCELLED) */
  status?: "NEEDS-ACTION" | "IN-PROCESS" | "COMPLETED" | "CANCELLED";
  /** 原始 iCal 数据 (调试用) */
  raw?: string;
}

export interface CalDavResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

// ============== 默认配置 ==============

const DEFAULT_CALDAV_URL = "https://caldav.feishu.cn";

function getDefaultConfig(): FeishuCalDavConfig | null {
  const username = process.env.FEISHU_CALDAV_USERNAME;
  const password = process.env.FEISHU_CALDAV_PASSWORD;
  if (!username || !password) {
    return null;
  }
  return {
    username,
    password,
    serverUrl: process.env.FEISHU_CALDAV_URL || DEFAULT_CALDAV_URL,
    defaultCalendarId: process.env.FEISHU_CALDAV_DEFAULT_CALENDAR || "primary",
  };
}

// ============== 客户端单例 ==============

let cachedClient: DAVClient | null = null;
let cachedConfig: FeishuCalDavConfig | null = null;

/**
 * 获取 CalDAV 客户端 (单例缓存)
 * 缺凭证返 null (调用方需降级处理)
 */
export async function getCalDavClient(
  config?: FeishuCalDavConfig
): Promise<DAVClient | null> {
  const cfg = config || getDefaultConfig();
  if (!cfg) {
    return null;
  }

  // 简化: config 没变复用 client, 变了重建
  if (cachedClient && cachedConfig && JSON.stringify(cachedConfig) === JSON.stringify(cfg)) {
    return cachedClient;
  }

  try {
    const client = new DAVClient({
      serverUrl: cfg.serverUrl,
      credentials: {
        username: cfg.username,
        password: cfg.password,
      },
      authMethod: "Basic",
    });
    // v0.8.42 实装修 (D-47 实战铁律): tsdav 2.3.1 DAVClient 构造函数不调 login(),
    //   调 fetchCalendars 之前必须先 await client.login() 才有 this.account
    //   否则抛 "no account for fetchCalendars"
    await client.login();
    cachedClient = client;
    cachedConfig = cfg;
    return client;
  } catch (e: any) {
    console.error(`[feishu-caldav] 创建客户端失败:`, e?.message);
    return null;
  }
}

// ============== 任务查询 ==============

/**
 * 列出 CalDAV 上的所有任务 (VTODO)
 * 简化版: 拿所有 calendar 的所有 todo, 解析关键字段
 */
export async function listTasks(
  config?: FeishuCalDavConfig
): Promise<CalDavResult<CalDavTask[]>> {
  const client = await getCalDavClient(config);
  if (!client) {
    return { ok: false, error: "caldav_not_configured" };
  }

  try {
    // 1) 列所有 calendar
    const calendars = await client.fetchCalendars();
    if (calendars.length === 0) {
      return { ok: true, data: [] };
    }

    // 2) 拉每个 calendar 的所有 todo
    const allTasks: CalDavTask[] = [];
    for (const cal of calendars) {
      try {
        const todos = await client.fetchCalendarObjects({
          calendar: cal,
          filters: [{ type: "VTODO" }],
        });

        for (const obj of todos) {
          const task = parseVTodo(obj);
          if (task) allTasks.push(task);
        }
      } catch (e: any) {
        // 单个 calendar 失败不阻塞
        console.warn(`[feishu-caldav] 拉 calendar ${cal.displayName || cal.url} 任务失败:`, e?.message);
      }
    }

    return { ok: true, data: allTasks };
  } catch (e: any) {
    console.error(`[feishu-caldav] 列任务失败:`, e?.message);
    return { ok: false, error: e?.message || "list_tasks_failed" };
  }
}

/**
 * 解析 VTODO iCalendar 数据 → CalDavTask
 * 简化版: 正则提取 SUMMARY/DESCRIPTION/DUE/COMPLETED/PRIORITY/STATUS/UID
 * 复杂 iCalendar (RRULE, VALARM, etc.) 留 v0.8.19+ 处理
 */
function parseVTodo(obj: DAVObject): CalDavTask | null {
  const data = obj.data || "";
  if (!data) return null;

  const uid = matchICalField(data, "UID");
  if (!uid) return null;

  return {
    uid,
    summary: matchICalField(data, "SUMMARY") || "(无标题)",
    description: matchICalField(data, "DESCRIPTION"),
    due: parseICalDate(matchICalField(data, "DUE")),
    completed: parseICalDate(matchICalField(data, "COMPLETED")),
    priority: matchICalField(data, "PRIORITY")
      ? Number(matchICalField(data, "PRIORITY"))
      : undefined,
    status: (matchICalField(data, "STATUS") as CalDavTask["status"]) || "NEEDS-ACTION",
    raw: data,
  };
}

/** 匹配 iCalendar 字段 (单行, 不处理跨行) */
function matchICalField(data: string, field: string): string | undefined {
  // 标准格式: FIELD:value
  // 也支持 FIELD;params:value (e.g. DUE;VALUE=DATE-TIME:20260101T120000Z)
  const re = new RegExp(`^${field}(?:;[^:]*)?:(.*)$`, "m");
  const m = data.match(re);
  if (!m) return undefined;
  return m[1].trim();
}

/** 解析 iCal 日期 (YYYYMMDDTHHMMSSZ 或 YYYYMMDD) → ISO 8601 */
function parseICalDate(s: string | undefined): string | undefined {
  if (!s) return undefined;
  // 20260101T120000Z → 2026-01-01T12:00:00Z
  const m1 = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (m1) {
    return `${m1[1]}-${m1[2]}-${m1[3]}T${m1[4]}:${m1[5]}:${m1[6]}Z`;
  }
  // 20260101 → 2026-01-01
  const m2 = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m2) {
    return `${m2[1]}-${m2[2]}-${m2[3]}`;
  }
  return s;
}

// ============== proof-of-concept 跑通测试 ==============

/**
 * 测试 CalDAV 连接 + 拉任务 (proof-of-concept)
 * 用于 D2.1 实装后跑一次, 证明链路通
 */
export async function testCalDavConnection(
  config?: FeishuCalDavConfig
): Promise<CalDavResult<{ calendars: number; tasks: number; sample?: CalDavTask }>> {
  const client = await getCalDavClient(config);
  if (!client) {
    return { ok: false, error: "caldav_not_configured" };
  }

  try {
    const calendars = await client.fetchCalendars();
    const taskResult = await listTasks(config);
    if (!taskResult.ok) {
      return { ok: false, error: taskResult.error || "list_tasks_failed" };
    }
    return {
      ok: true,
      data: {
        calendars: calendars.length,
        tasks: taskResult.data?.length || 0,
        sample: taskResult.data?.[0],
      },
    };
  } catch (e: any) {
    return { ok: false, error: e?.message || "test_connection_failed" };
  }
}
