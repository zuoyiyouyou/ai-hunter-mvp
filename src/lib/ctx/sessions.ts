// AI Hunter · M5 Day 1 Upgrade: Session Event Stream (append-only)
//   拍板: 2026-08-26 14:00 维护者 (DSH "Every run is traceable") + 2026-08-31 P1 独立表 4 点拍板
//   范围: append-only event stream
//   参考: docs/M5-DAY1-UPGRADE.md, prisma/schema.prisma SessionEvent 注释块
//
// 设计 (P1 起, 2026-08-31 拍板 "全按推荐"):
//   1. append = console.log + 内存 ring buffer (永不失败) + db.create (独立 try/catch, 失败不抛仅 console.error)
//   2. query/count = db 优先 (SessionEvent 表), db 异常 (表未建/连接失败) fallback 内存 buffer
//   3. payload 超 64KB 截断: 替换为 {truncated:true, originalSize, preview} + payloadTruncated 标记,
//      不硬切字符串 (避免切坏 JSON); errorMsg 入库截断 500 字
//   4. ts 兼容: 库里只存 createdAt, 查询返回时补 ts = createdAt.getTime(), 上层拿到的形状不变
//   5. deleteBefore = 清理口子 (db deleteMany + buffer 同步淘汰), TTL 未来接
//   6. Day 1 行为保留: append 失败不抛, 跟 failResult 风格一致; _debugGetSessionBuffer 给测试用
//
// 历史 (Day 1 Upgrade): 纯内存 + console.log, 因 Communication.candidateId 必填外键
//   装不下与候选无关的事件 (D-87), Phase 2 落地本表

import { prisma } from "../prisma";
import type { SessionsNamespace, SessionEvent } from "./types";

/**
 * 进程级内存 ring buffer (上限 1000 条, FIFO 淘汰)
 *  P1 起: 降级为 db 异常时的 fallback + 测试观测口, append 仍同步维护
 */
const SESSION_BUFFER: SessionEvent[] = [];
const SESSION_BUFFER_MAX = 1000;

/** payload 截断阈值 (2026-08-31 拍板 64KB) 与 preview 大小 */
const PAYLOAD_MAX_BYTES = 64 * 1024;
const PAYLOAD_PREVIEW_BYTES = 4096;
/** errorMsg 入库截断长度 */
const ERROR_MSG_MAX_CHARS = 500;

/**
 * payload 序列化 + 64KB 截断 (2026-08-31 拍板点 2)
 *  - 超限不硬切 (避免切坏 JSON), 替换为 {truncated, originalSize, preview}
 *  - 序列化本身失败 (循环引用等) 兜底 {unserializable:true}
 */
function buildPayloadRow(payload: Record<string, any>): { payload: string; payloadTruncated: boolean } {
  let raw: string;
  try {
    raw = JSON.stringify(payload) ?? "null";
  } catch {
    raw = JSON.stringify({ unserializable: true });
  }
  const size = Buffer.byteLength(raw, "utf8");
  if (size <= PAYLOAD_MAX_BYTES) {
    return { payload: raw, payloadTruncated: false };
  }
  return {
    payload: JSON.stringify({
      truncated: true,
      originalSize: size,
      preview: raw.slice(0, PAYLOAD_PREVIEW_BYTES),
    }),
    payloadTruncated: true,
  };
}

/** SessionEvent 表行 → SessionEvent (ts 从 createdAt 补, 上层形状不变) */
function rowToEvent(row: {
  traceId: string;
  type: string;
  agentName: string | null;
  payload: string;
  jobId: string | null;
  durationMs: number | null;
  status: string | null;
  errorMsg: string | null;
  createdAt: Date;
}): SessionEvent {
  let parsed: Record<string, any>;
  try {
    parsed = JSON.parse(row.payload);
  } catch {
    parsed = { raw: row.payload };
  }
  return {
    traceId: row.traceId,
    type: row.type as SessionEvent["type"],
    agentName: row.agentName ?? undefined,
    payload: parsed,
    ts: row.createdAt.getTime(),
    jobId: row.jobId ?? undefined,
    durationMs: row.durationMs ?? undefined,
    status: row.status ?? undefined,
    errorMsg: row.errorMsg ?? undefined,
  };
}

/** 内存 buffer 按 traceId 取升序 (fallback 路径) */
function bufferQuery(traceId: string): SessionEvent[] {
  return SESSION_BUFFER.filter((e) => e.traceId === traceId).sort((a, b) => a.ts - b.ts);
}

/**
 * 实现 SessionsNamespace — append + query + count + deleteBefore
 */
export function makeSessions(): SessionsNamespace {
  return {
    /**
     * append 事件 (P1: console.log + buffer + db 三路, db 失败不抛)
     */
    async append(event: Omit<SessionEvent, "ts">): Promise<void> {
      const fullEvent: SessionEvent = { ...event, ts: Date.now() };
      // 1. console.log (DSH 行为: 任何事件立即可见)
      console.log(`[session] ${fullEvent.type} traceId=${fullEvent.traceId} agent=${fullEvent.agentName || "-"}`, JSON.stringify(fullEvent.payload));
      // 2. 推入 ring buffer (永不失败)
      SESSION_BUFFER.push(fullEvent);
      if (SESSION_BUFFER.length > SESSION_BUFFER_MAX) {
        SESSION_BUFFER.shift();  // FIFO 淘汰最旧
      }
      // 3. db 持久化 (P1 SessionEvent 表; 失败不抛, 仅 console.error — 业务主流程不受影响)
      try {
        const { payload, payloadTruncated } = buildPayloadRow(event.payload);
        await prisma.sessionEvent.create({
          data: {
            traceId: event.traceId,
            type: event.type,
            agentName: event.agentName ?? null,
            jobId: event.jobId ?? null,
            payload,
            payloadTruncated,
            durationMs: event.durationMs ?? null,
            status: event.status ?? null,
            errorMsg: event.errorMsg ? event.errorMsg.slice(0, ERROR_MSG_MAX_CHARS) : null,
          },
        });
      } catch (dbErr) {
        console.error(`[ctx/sessions] db write failed for traceId=${event.traceId} type=${event.type} (buffer fallback kept):`, dbErr);
      }
    },

    /**
     * 按 traceId 查所有事件 (时间升序; db 优先, 异常 fallback 内存 buffer)
     */
    async query(traceId: string): Promise<SessionEvent[]> {
      try {
        const rows = await prisma.sessionEvent.findMany({
          where: { traceId },
          orderBy: { createdAt: "asc" },
        });
        return rows.map(rowToEvent);
      } catch (dbErr) {
        console.error(`[ctx/sessions] db query failed for traceId=${traceId} (buffer fallback):`, dbErr);
        try {
          return bufferQuery(traceId);
        } catch {
          return [];
        }
      }
    },

    /**
     * 统计某 traceId 的事件数 (db 优先, 异常 fallback 内存 buffer)
     */
    async count(traceId: string): Promise<number> {
      try {
        return await prisma.sessionEvent.count({ where: { traceId } });
      } catch (dbErr) {
        console.error(`[ctx/sessions] db count failed for traceId=${traceId} (buffer fallback):`, dbErr);
        try {
          return bufferQuery(traceId).length;
        } catch {
          return 0;
        }
      }
    },

    /**
     * 清理口子 (P1 拍板点 3: 首版不自动清, TTL 未来接 cron)
     *  db deleteMany + buffer 同步淘汰, 返 db 删除数
     */
    async deleteBefore(before: Date): Promise<number> {
      try {
        const r = await prisma.sessionEvent.deleteMany({
          where: { createdAt: { lt: before } },
        });
        const cutoff = before.getTime();
        for (let i = SESSION_BUFFER.length - 1; i >= 0; i--) {
          if (SESSION_BUFFER[i].ts < cutoff) SESSION_BUFFER.splice(i, 1);
        }
        return r.count;
      } catch (dbErr) {
        console.error(`[ctx/sessions] deleteBefore failed (cutoff=${before.toISOString()}):`, dbErr);
        return 0;
      }
    },
  };
}

/**
 * 调试用: 拿整个 ring buffer 快照 (测试 + checkpoint 用)
 *  不暴露给外部业务代码
 */
export function _debugGetSessionBuffer(): readonly SessionEvent[] {
  return SESSION_BUFFER;
}
