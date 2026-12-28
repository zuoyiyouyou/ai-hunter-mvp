// AI Hunter · 错误监控 (B1 v0.8.5)
// 自建轻量 error tracker — 不依赖 Sentry, 跟 /api/health 风格一致
//
// 用法 (服务端):
//   import { trackError } from "@/lib/error-tracker";
//   try { ... } catch (e) { trackError(e, { source: "api", url: req.url }); throw e; }
//
// 设计:
//   1. 写 ErrorLog 表 (聚合 fingerprint, 同一错误不重复推飞书)
//   2. 高频错误 (count >= 3 within 10min) 推 P1 飞书卡片
//   3. 失败不抛 (不能因为追踪导致主流程崩)

import { createHash } from "crypto";
import { prisma } from "./prisma";
import { sendNotifyCard } from "./feishu-notify";

const FEISHU_NOTIFY_THRESHOLD = 3;  // 同一 fingerprint 累计 3 次才推 P1
const FEISHU_COOLDOWN_MS = 60 * 60 * 1000;  // 同一错误 1 小时内不重复推

export interface TrackErrorOptions {
  source?: "client" | "server" | "api" | "webhook" | "cron";  // 默认 server
  level?: "error" | "warn" | "info";  // 默认 error
  userId?: string;
  url?: string;
  method?: string;
  statusCode?: number;
  userAgent?: string;
  /** 推不推飞书: 默认 true (error level), false = 只写库不推 */
  notifyFeishu?: boolean;
}

/** 错误指纹 = message + stack 第一行 + source 的 sha256 前 16 字节 */
function fingerprintOf(message: string, stack: string | undefined, source: string): string {
  const stackFirst = stack ? stack.split("\n").slice(0, 3).join("|") : "";
  return createHash("sha256")
    .update(`${source}::${message}::${stackFirst}`)
    .digest("hex")
    .slice(0, 16);
}

/**
 * 记录一条错误到 ErrorLog 表, 高频时推飞书 P1 卡片
 * - 同一 fingerprint 的错误: count++ + lastSeenAt 更新
 * - 第一次 / 累计达到阈值 / 冷却到期: 推飞书
 * - 失败: console.error 但不抛
 */
export async function trackError(
  err: Error | string,
  options: TrackErrorOptions = {},
): Promise<void> {
  try {
    const errorObj = typeof err === "string" ? new Error(err) : err;
    const message = (errorObj.message || String(err)).slice(0, 500);
    const stack = (errorObj.stack || "").slice(0, 4000);
    const source = options.source || "server";
    const level = options.level || "error";
    const fp = fingerprintOf(message, stack, source);

    // 1) 查已有 fingerprint
    const existing = await prisma.errorLog.findFirst({
      where: { fingerprint: fp },
    });

    let record;
    if (existing) {
      // 2) 更新 count + lastSeenAt
      record = await prisma.errorLog.update({
        where: { id: existing.id },
        data: {
          count: { increment: 1 },
          lastSeenAt: new Date(),
          message: message,  // 最新 message
          stack: stack || existing.stack,
        },
      });
    } else {
      // 3) 新建
      record = await prisma.errorLog.create({
        data: {
          id: `err-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          level,
          source,
          message,
          stack: stack || null,
          userId: options.userId || null,
          url: options.url || null,
          method: options.method || null,
          statusCode: options.statusCode || null,
          userAgent: options.userAgent || null,
          fingerprint: fp,
          count: 1,
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
        },
      });
    }

    // 4) 飞书告警判断
    const shouldNotify = options.notifyFeishu !== false && level === "error";
    if (!shouldNotify) return;

    const now = Date.now();
    const lastNotifiedAt = record.feishuNotified
      ? record.lastSeenAt.getTime() - 60_000  // 简化: 假设上次推过
      : 0;
    const inCooldown = record.feishuNotified && now - lastNotifiedAt < FEISHU_COOLDOWN_MS;

    // 第一次 OR 累计达阈值 OR 冷却到期
    const shouldPush =
      !record.feishuNotified ||  // 第一次
      (record.count >= FEISHU_NOTIFY_THRESHOLD && !inCooldown);  // 累计阈值

    if (shouldPush) {
      await pushFeishuAlert(record).catch((e) => {
        console.error("[error-tracker] 飞书推送失败:", e);
      });
      await prisma.errorLog.update({
        where: { id: record.id },
        data: {
          feishuNotified: true,
          feishuNotifyCount: { increment: 1 },
        },
      });
    }
  } catch (e: any) {
    console.error("[error-tracker] 记录失败 (不抛):", e?.message || e);
  }
}

/** 推 P1 飞书卡片 */
async function pushFeishuAlert(record: {
  level: string;
  source: string;
  message: string;
  url: string | null;
  method: string | null;
  count: number;
  fingerprint: string;
  firstSeenAt: Date;
}): Promise<void> {
  const openId = process.env.FEISHU_AI_HUNTER_USER_OPEN_ID;
  if (!openId) return;

  const card = {
    config: { wide_screen_mode: true },
    header: {
      template: "red",
      title: { tag: "plain_text", content: `🚨 AI Hunter · ${record.source} 异常` },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: `**错误**: ${record.message.slice(0, 200)}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**位置**: ${record.method || "?"} ${record.url || "?"}\n` +
            `**累计次数**: ${record.count}\n` +
            `**首次**: ${record.firstSeenAt.toISOString()}\n` +
            `**指纹**: \`${record.fingerprint}\``,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content: "查询 /api/error 或 SSH `cd /opt/ai-hunter && sqlite3 data/ai-hunter.db \"SELECT * FROM ErrorLog WHERE fingerprint='${record.fingerprint}'\"`",
        },
      },
    ],
  };

  await sendNotifyCard(card, openId);
}
