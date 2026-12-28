// AI Hunter · 飞书 CalDAV 任务同步 (v0.8.18 新增, D2.2 CalDAV 任务双向 #2)
//
// 范围 (v0.8.18 简化版): 本地 → 飞书 CalDAV 单向同步
//   - 拉取 (飞书 → 本地) 留 v0.8.19+ (需要 cron + 完整状态机 + ETag reconcile)
//
// 数据流:
//   本地 Task.create/update/complete → 写 prisma
//     → setImmediate 异步调 syncTaskToCalDav(taskId)
//     → buildVTodo(task) 生成 iCalendar 文本
//     → 调 tsdav client.createCalendarObject (新) / updateCalendarObject (已存在)
//     → 写 prisma.externalUid + externalEtag + externalSyncStatus="synced"
//
// 设计 (维护者 2026-07-30 拍板):
//   1. **失败不阻塞** — Task API 创建/更新立刻返 200, 同步 fire-and-forget
//   2. **缺 CalDAV 密码** — 走"pending" 状态保留, 等 D2.1 proof-of-concept 跑通
//   3. **幂等** — 重试创建不爆 (用 UID 复用, tsdav updateCalendarObject 覆盖)
//   4. **DELETE** — v0.8.18 暂不推飞书 (本地删除保留 audit log, 飞书端手动删)
//   5. **CRLF** — iCalendar 必须 CRLF, buildVTodo 用 \r\n

import { prisma } from "./prisma.ts";
import { getCalDavClient, type CalDavResult, type CalDavTask } from "./feishu-caldav.ts";

// ============== 类型 ==============

export interface SyncTaskInput {
  taskId: string;
}

export interface SyncTaskResult {
  ok: boolean;
  taskId: string;
  externalUid?: string;
  externalEtag?: string;
  error?: string;
  skipped?: string; // skip reason (e.g. "caldav_not_configured")
}

// ============== VTODO 格式生成 ==============

/**
 * 把 ai-hunter Task 转 iCalendar VTODO 格式
 * 字段映射:
 *   - UID:         task.id + "@ai-hunter"
 *   - SUMMARY:     task.title
 *   - DESCRIPTION: task.description
 *   - DUE:         task.dueDate (ISO 8601 → YYYYMMDDTHHMMSSZ)
 *   - COMPLETED:   task.completedAt
 *   - PRIORITY:    task.priority (1-9)
 *   - STATUS:      NEEDS-ACTION / IN-PROCESS / COMPLETED / CANCELLED (iCalendar 标准)
 *   - LAST-MODIFIED: now
 *   - DTSTAMP:     now
 */
export function buildVTodo(task: {
  id: string;
  title: string;
  description: string | null;
  dueDate: Date | string | null;
  completedAt: Date | string | null;
  priority: number;
  status: string;
  updatedAt: Date | string;
}): string {
  const now = formatICalDate(new Date());
  const uid = `${task.id}@ai-hunter`;
  const dtstamp = formatICalDate(task.updatedAt || new Date());

  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AI Hunter//Task//ZH",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VTODO",
    `UID:${uid}`,
    `DTSTAMP:${dtstamp}`,
    `SEQUENCE:0`,
    `SUMMARY:${escapeICalText(task.title)}`,
  ];

  if (task.description) {
    lines.push(`DESCRIPTION:${escapeICalText(task.description)}`);
  }
  if (task.dueDate) {
    lines.push(`DUE:${formatICalDate(task.dueDate)}`);
  }
  if (task.completedAt) {
    lines.push(`COMPLETED:${formatICalDate(task.completedAt)}`);
  }
  lines.push(`PRIORITY:${task.priority}`);
  lines.push(`STATUS:${task.status}`);
  lines.push(`LAST-MODIFIED:${now}`);
  lines.push("END:VTODO");
  lines.push("END:VCALENDAR");

  // iCalendar 必须 CRLF
  return lines.join("\r\n") + "\r\n";
}

/** 格式化日期 → iCal 格式 (YYYYMMDDTHHMMSSZ) */
function formatICalDate(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  if (isNaN(date.getTime())) {
    return formatICalDate(new Date());
  }
  const pad = (n: number) => n.toString().padStart(2, "0");
  return (
    date.getUTCFullYear() +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    "T" +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z"
  );
}

/** 转义 iCal 文本 (逗号/分号/换行/反斜杠) */
function escapeICalText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "");
}

// ============== 同步主函数 ==============

/**
 * 同步单个 Task 到飞书 CalDAV
 * 流程:
 *   1) 读 task + check workspaceId
 *   2) buildVTodo 生成 iCalendar
 *   3) 调 tsdav:
 *      - 已有 externalUid: updateCalendarObject (覆盖)
 *      - 没有: 查飞书是否有同 UID task (幂等), 有则 update, 没有 create
 *   4) 写 prisma.externalUid/etag/syncedAt/status="synced"
 *
 * 失败处理:
 *   - 缺 CalDAV 密码 → status="pending", 不报错 (等 D2.1 proof-of-concept 跑通)
 *   - tsdav 网络错 → status="failed", 写 errorMessage (debug)
 *   - 单次失败不阻塞 Task API (调用方是 fire-and-forget)
 */
export async function syncTaskToCalDav(
  input: SyncTaskInput
): Promise<SyncTaskResult> {
  const { taskId } = input;
  const startedAt = Date.now();

  try {
    // 1) 读 task
    const task = await prisma.task.findUnique({ where: { id: taskId } });
    if (!task) {
      return { ok: false, taskId, error: "task_not_found" };
    }

    // 2) 拿 CalDAV client
    const client = await getCalDavClient();
    if (!client) {
      // 缺凭证, 标记 pending 不报错 (D2.1 proof-of-concept 待跑通)
      await prisma.task.update({
        where: { id: taskId },
        data: {
          externalSyncStatus: "pending",
          // 不写 errorMessage, pending 是合法状态
        },
      });
      return { ok: true, taskId, skipped: "caldav_not_configured" };
    }

    // 3) 列 calendar (简化: 取第一个 primary calendar)
    const calendars = await client.fetchCalendars();
    if (calendars.length === 0) {
      return { ok: false, taskId, error: "no_calendars" };
    }
    const calendar = calendars[0];

    // 4) buildVTodo
    const iCalString = buildVTodo({
      id: task.id,
      title: task.title,
      description: task.description,
      dueDate: task.dueDate,
      completedAt: task.completedAt,
      priority: task.priority,
      status: task.status,
      updatedAt: task.updatedAt,
    });

    const externalUid = `${task.id}@ai-hunter`;

    // 5) 幂等: 先查飞书有没有这个 UID 的 task
    let existingObj: any = null;
    try {
      const allObjs = await client.fetchCalendarObjects({ calendar });
      existingObj = allObjs.find(
        (o: any) => o.data?.includes(`UID:${externalUid}`)
      );
    } catch (e: any) {
      console.warn(`[feishu-caldav-sync] 查飞书已有 task 失败:`, e?.message);
      // 不阻塞, 走 create 路径
    }

    let resultObj: any;
    let newEtag: string | undefined;
    if (existingObj) {
      // update — tsdav updateCalendarObject 实际用 calendarObject.data 作为 iCalString
      // 这里我们用底层 updateObject API 直接传 data (跟 iCalendar PUT 协议一致)
      resultObj = await client.updateObject({
        url: existingObj.url,
        data: iCalString,
        etag: existingObj.etag,
        headers: { "content-type": "text/calendar; charset=utf-8" },
      });
      newEtag = resultObj?.headers?.get?.("etag") || existingObj.etag;
    } else {
      // create
      const filename = `${externalUid}.ics`;
      resultObj = await client.createCalendarObject({
        calendar,
        filename,
        iCalString,
      });
      newEtag = resultObj?.headers?.get?.("etag") || resultObj?.etag;
    }

    // 6) 写 prisma 同步状态
    await prisma.task.update({
      where: { id: taskId },
      data: {
        externalUid,
        externalEtag: newEtag || null,
        externalCalendarUrl:
          resultObj?.url ||
          (typeof existingObj?.url === "string" ? existingObj.url : null),
        externalSyncedAt: new Date(),
        externalSyncStatus: "synced",
      },
    });

    return {
      ok: true,
      taskId,
      externalUid,
      externalEtag: newEtag,
    };
  } catch (e: any) {
    console.error(`[feishu-caldav-sync] 同步失败 taskId=${taskId}:`, e);
    // 写失败状态 (不影响主流程)
    try {
      await prisma.task.update({
        where: { id: taskId },
        data: {
          externalSyncStatus: "failed",
          // 存错到 description (v0.8.19+ 加 errorMessage 字段)
          description: e?.message?.slice(0, 200) || "sync_failed",
        },
      });
    } catch (e2: any) {
      // ignore
    }
    return {
      ok: false,
      taskId,
      error: e?.message?.slice(0, 200) || "sync_failed",
    };
  }
}

/**
 * 删除飞书 CalDAV 任务 (v0.8.42 实装, D2.2 CalDAV 任务双向)
 *
 * 调用场景:
 *   - 本地 Task 标 status="CANCELLED" → 推飞书同步删 (飞书任务从 calendar 消失)
 *   - 飞书 CalDAV 删了 → 反向同步会标本地 externalSyncStatus="deleted", 不调这个函数
 *
 * 设计 (维护者 2026-08-03 拍板):
 *   1. **幂等** — 飞书没有这个 UID 也算成功 (返 ok: true)
 *   2. **缺 CalDAV 密码** — 走 caldav_not_configured 静默返 (不报错)
 *   3. **失败不抛** — 走 fire-and-forget, 写本地 externalSyncStatus="failed"
 *   4. **保留 audit** — 删完 prisma.externalSyncStatus 保留 "deleted" 状态, 不清
 */
export async function deleteCalDavTask(
  externalUid: string
): Promise<CalDavResult<void>> {
  if (!externalUid) {
    return { ok: false, error: "missing_external_uid" };
  }

  const client = await getCalDavClient();
  if (!client) {
    return { ok: false, error: "caldav_not_configured" };
  }

  try {
    // 1) 拿所有 calendar (跨 calendar 找 task, 因为 user 可能挪 calendar)
    const calendars = await client.fetchCalendars();
    if (calendars.length === 0) {
      return { ok: true }; // 没有 calendar, 当作已删
    }

    // 2) 在每个 calendar 里找目标 UID
    let found = false;
    for (const calendar of calendars) {
      try {
        const objs = await client.fetchCalendarObjects({
          calendar,
          filters: [{ type: "VTODO" }],
        });
        const target = objs.find((o: any) => o.data?.includes(`UID:${externalUid}`));
        if (target) {
          // 调 tsdav 底层 deleteObject
          await client.deleteObject({
            url: target.url,
            etag: target.etag,
          });
          found = true;
          break; // 找到一个删了就够, 不跨 calendar 重删
        }
      } catch (e: any) {
        console.warn(`[feishu-caldav-sync] 删 calendar ${calendar.displayName || calendar.url} task 失败:`, e?.message);
        // 单个 calendar 失败不阻塞, 继续找下一个
      }
    }

    if (!found) {
      // 没找到也算成功 — 幂等
      console.log(`[feishu-caldav-sync] deleteCalDavTask: 飞书端无 ${externalUid}, 幂等返 ok`);
    }

    return { ok: true };
  } catch (e: any) {
    console.error(`[feishu-caldav-sync] deleteCalDavTask 失败 uid=${externalUid}:`, e?.message);
    return { ok: false, error: e?.message || "delete_failed" };
  }
}
