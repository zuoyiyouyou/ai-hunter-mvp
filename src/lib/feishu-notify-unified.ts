// AI Hunter · 飞书通知统一入口 (M2-7 飞书工具集完整版, 2026-08-01)
//
// 用途: 统一所有飞书通知的入口, 上层 (scripts / API / LLM tool) 统一从这里发
// 优势:
//   1. 单一 API 形状 (notifyCard / notifyText / notifyP1Progress / ...)
//   2. 多目标支持 (一个通知可推 N 个 user/chat/department)
//   3. 标准 P1 卡片格式 (维护者/ai-hunter 派活链专用, 固定标题 / 字段 / 颜色)
//   4. 复用 feishu-notify.ts 的单目标能力, 此模块只做 wrapper + 卡片构造
//   5. 测试时每个函数可单独 mock (pure builder + thin dispatcher)
//
// 复用:
//   - src/lib/feishu-notify.ts: sendNotifyText / sendNotifyCard (单目标)
//
// 飞书 P1 卡片规范 (M2-7 v1.0 跟维护者敲定):
//   - 标题: "P1 进度 | YYYY-MM-DD HH:MM" (固定格式, 进度卡必须带时间戳)
//   - 模板颜色: 进度 = indigo (金 #FFD700 飞书不支持, 用 indigo 近似) / 总结 = green / 报警 = red
//   - 字段: 完成度 / 下一步 / 阻塞 / token 用量
//   - note: "AI Hunter · M2-7 派活链"

import {
  sendNotifyText as innerSendNotifyText,
  sendNotifyCard as innerSendNotifyCard,
  type FeishuNotifyResult,
} from "./feishu-notify";

// ============== 类型 ==============

/** 通知目标 (单目标) */
export type NotifyTarget =
  | { type: "open_id"; id: string }
  | { type: "user_id"; id: string }
  | { type: "email"; id: string }
  | { type: "chat_id"; id: string };

/** 多目标入口 (兼容老 API 也能用单个) */
export type NotifyTargetInput = NotifyTarget | NotifyTarget[] | string;

function normalizeTargets(input: NotifyTargetInput): NotifyTarget[] {
  if (typeof input === "string") {
    return [{ type: "open_id", id: input }];
  }
  if (Array.isArray(input)) {
    return input;
  }
  return [input];
}

// ============== 1. notifyText (多目标) ==============

/**
 * 推送文本通知到 1+ 个目标
 * @param targets 单个 / 数组 / 字符串 (默认 open_id)
 * @param text 文本内容
 * @returns 数组 (按 targets 顺序, ok: false 不影响其他目标)
 */
export async function notifyText(
  targets: NotifyTargetInput,
  text: string
): Promise<FeishuNotifyResult[]> {
  const list = normalizeTargets(targets);
  const results: FeishuNotifyResult[] = [];
  for (const t of list) {
    if (t.type === "open_id") {
      results.push(await innerSendNotifyText(text, t.id));
    } else {
      results.push(await sendToTypedTarget(t, "text", { text }));
    }
  }
  return results;
}

// ============== 2. notifyCard (多目标) ==============

export async function notifyCard(
  targets: NotifyTargetInput,
  card: Record<string, unknown>
): Promise<FeishuNotifyResult[]> {
  const list = normalizeTargets(targets);
  const results: FeishuNotifyResult[] = [];
  for (const t of list) {
    if (t.type === "open_id") {
      results.push(await innerSendNotifyCard(card, t.id));
    } else {
      results.push(await sendToTypedTarget(t, "interactive", card));
    }
  }
  return results;
}

// ============== 3. notifyP1Progress (P1 进度卡) ==============

/** P1 进度卡数据 */
export interface P1ProgressPayload {
  /** 模块名 (例: "M2-7") */
  module: string;
  /** 完成度 0-100 */
  completion: number;
  /** 当前在做 */
  doing?: string;
  /** 下一步 (数组, 1-3 个) */
  nextSteps: string[];
  /** 阻塞项 (没有就传空数组) */
  blockers?: string[];
  /** token 用量 (可读字符串, 例: "42.3k in / 12.1k out") */
  tokenUsage?: string;
  /** 耗时秒数 */
  durationSec?: number;
  /** 详情 URL (可选) */
  url?: string;
  /** 接收人 (默认维护者) */
  to?: NotifyTargetInput;
  /** 时间戳覆盖 (默认 now) */
  timestamp?: Date;
}

/** P1 进度卡 builder (纯函数) */
export function buildP1ProgressCard(p: P1ProgressPayload): Record<string, unknown> {
  const ts = (p.timestamp || new Date())
    .toLocaleString("zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })
    .replace(/\//g, "-");
  const title = `P1 进度 | ${ts}`;

  const completionColor = p.completion >= 100 ? "🟢" : p.completion >= 60 ? "🟡" : "🔴";
  const completionLine = `${completionColor} **完成度** · ${p.completion}%`;

  const doingLine = p.doing ? `\n🛠 **当前在做** · ${p.doing}` : "";
  const nextLines =
    p.nextSteps && p.nextSteps.length
      ? `\n\n**🎯 下一步**\n${p.nextSteps
          .slice(0, 3)
          .map((s, i) => `${i + 1}. ${s}`)
          .join("\n")}`
      : "";
  const blockerLines =
    p.blockers && p.blockers.length
      ? `\n\n**⛔ 阻塞**\n${p.blockers.slice(0, 3).map((b) => `- ${b}`).join("\n")}`
      : "";
  const tokenLine = p.tokenUsage ? `\n\n📊 **token** · ${p.tokenUsage}` : "";
  const durLine = p.durationSec !== undefined ? ` · ⏱ ${formatDuration(p.durationSec)}` : "";

  const elements: unknown[] = [
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content: `**模块** · ${p.module}${durLine}\n${completionLine}${doingLine}${nextLines}${blockerLines}${tokenLine}`,
      },
    },
  ];
  if (p.url) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: { tag: "plain_text", content: "查看详情" },
          type: "primary",
          url: p.url,
        },
      ],
    });
  }
  elements.push({ tag: "hr" });
  elements.push({
    tag: "note",
    elements: [{ tag: "plain_text", content: "AI Hunter · M2-7 飞书派活链" }],
  });

  return {
    config: { wide_screen_mode: true },
    header: {
      template: "indigo", // 飞书模板不含金色, indigo 近似 #FFD700
      title: { tag: "plain_text", content: title },
    },
    elements,
  };
}

/** 推 P1 进度卡 (默认推维护者) */
export async function notifyP1Progress(p: P1ProgressPayload): Promise<FeishuNotifyResult[]> {
  const card = buildP1ProgressCard(p);
  const targets = p.to || process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";
  return notifyCard(targets, card);
}

// ============== 4. notifyP1Summary (P1 总结卡) ==============

export interface P1SummaryPayload {
  module: string;
  title: string;
  /** 总结: 已完成项 */
  doneItems: string[];
  /** 总结: 关键指标 (例: { "测试通过率": "100%" }) */
  metrics?: Record<string, string>;
  /** 提交 hash (可选) */
  commitHash?: string;
  /** 改动文件数 */
  filesChanged?: number;
  /** token 用量 */
  tokenUsage?: string;
  /** 耗时秒 */
  durationSec?: number;
  /** 详情 URL */
  url?: string;
  /** 接收人 (默认维护者) */
  to?: NotifyTargetInput;
}

export function buildP1SummaryCard(p: P1SummaryPayload): Record<string, unknown> {
  const doneLines = p.doneItems.slice(0, 8).map((d, i) => `${i + 1}. ${d}`).join("\n");
  const metricLines = p.metrics
    ? Object.entries(p.metrics)
        .slice(0, 6)
        .map(([k, v]) => `- **${k}** · ${v}`)
        .join("\n")
    : "";
  const meta: string[] = [];
  if (p.commitHash) meta.push(`commit · \`${p.commitHash.slice(0, 10)}\``);
  if (p.filesChanged !== undefined) meta.push(`files · ${p.filesChanged}`);
  if (p.tokenUsage) meta.push(`token · ${p.tokenUsage}`);
  if (p.durationSec !== undefined) meta.push(`⏱ ${formatDuration(p.durationSec)}`);

  const elements: unknown[] = [
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content:
          `**${p.title}**\n` +
          (meta.length ? `\n${meta.join(" · ")}` : ""),
      },
    },
    { tag: "hr" },
    {
      tag: "div",
      text: { tag: "lark_md", content: `**✅ 已完成**\n${doneLines || "(无)"}` },
    },
  ];
  if (metricLines) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "div",
      text: { tag: "lark_md", content: `**📊 关键指标**\n${metricLines}` },
    });
  }
  if (p.url) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: { tag: "plain_text", content: "查看代码" },
          type: "primary",
          url: p.url,
        },
      ],
    });
  }
  elements.push({ tag: "hr" });
  elements.push({
    tag: "note",
    elements: [{ tag: "plain_text", content: "AI Hunter · M2-7 派活链 · 总结" }],
  });

  return {
    config: { wide_screen_mode: true },
    header: {
      template: "green",
      title: { tag: "plain_text", content: `✅ ${p.module} · 总结` },
    },
    elements,
  };
}

export async function notifyP1Summary(p: P1SummaryPayload): Promise<FeishuNotifyResult[]> {
  const card = buildP1SummaryCard(p);
  const targets = p.to || process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";
  return notifyCard(targets, card);
}

// ============== 5. notifyP1Alert (报警卡) ==============

export interface P1AlertPayload {
  module: string;
  /** 报警等级 */
  severity: "low" | "medium" | "high" | "critical";
  title: string;
  detail: string;
  /** 错误信息 (技术细节) */
  error?: string;
  /** 阻塞项 (业务影响) */
  impact?: string;
  /** 已尝试的修复 (可选) */
  attemptedFixes?: string[];
  /** 需要维护者决策的下一步 */
  needsAction?: string[];
  url?: string;
  to?: NotifyTargetInput;
}

const SEVERITY_TEMPLATE: Record<P1AlertPayload["severity"], "orange" | "red"> = {
  low: "orange",
  medium: "orange",
  high: "red",
  critical: "red",
};

const SEVERITY_EMOJI: Record<P1AlertPayload["severity"], string> = {
  low: "⚠️",
  medium: "⚠️",
  high: "🚨",
  critical: "🆘",
};

export function buildP1AlertCard(p: P1AlertPayload): Record<string, unknown> {
  const emoji = SEVERITY_EMOJI[p.severity];
  const attemptedLines =
    p.attemptedFixes && p.attemptedFixes.length
      ? `\n\n**🛠 已尝试**\n${p.attemptedFixes.slice(0, 5).map((a) => `- ${a}`).join("\n")}`
      : "";
  const actionLines =
    p.needsAction && p.needsAction.length
      ? `\n\n**👉 请维护者决策**\n${p.needsAction.slice(0, 3).map((n) => `- ${n}`).join("\n")}`
      : "";
  const impactLine = p.impact ? `\n\n💥 **影响**\n${p.impact}` : "";
  const errorLine = p.error ? `\n\n\`\`\`\n${p.error}\n\`\`\`` : "";

  const elements: unknown[] = [
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content:
          `${emoji} **${p.title}** (level: ${p.severity})\n\n${p.detail}${impactLine}${errorLine}${attemptedLines}${actionLines}`,
      },
    },
  ];
  if (p.url) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: { tag: "plain_text", content: "查看详情" },
          type: "primary",
          url: p.url,
        },
      ],
    });
  }
  elements.push({ tag: "hr" });
  elements.push({
    tag: "note",
    elements: [{ tag: "plain_text", content: "AI Hunter · M2-7 飞书报警 · 红玫瑰" }],
  });

  return {
    config: { wide_screen_mode: true },
    header: {
      template: SEVERITY_TEMPLATE[p.severity],
      title: { tag: "plain_text", content: `🆘 ${p.module} · 报警` },
    },
    elements,
  };
}

export async function notifyP1Alert(p: P1AlertPayload): Promise<FeishuNotifyResult[]> {
  const card = buildP1AlertCard(p);
  const targets = p.to || process.env.FEISHU_AI_HUNTER_USER_OPEN_ID || "";
  return notifyCard(targets, card);
}

// ============== 内部: sendToTypedTarget (支持 chat_id/email/user_id) ==============

async function sendToTypedTarget(
  target: NotifyTarget,
  msgType: "text" | "interactive",
  content: unknown
): Promise<FeishuNotifyResult> {
  // feishu-notify.ts 的 sendNotify 不暴露, 这里走 raw fetch (跟 sendNotify 一致)
  const FEISHU_BASE = "https://open.feishu.cn/open-apis";
  // token 复用 feishu-notify 的缓存 (通过 getTenantAccessToken)
  // 避免 import 循环, 走动态 import
  const { getTenantAccessToken } = await import("./feishu-notify");
  const APP_SECRET = process.env.FEISHU_AI_HUNTER_APP_SECRET;
  if (!APP_SECRET) {
    return { ok: false, error: "[feishu-notify-unified] FEISHU_AI_HUNTER_APP_SECRET not set" };
  }
  let token: string;
  try {
    token = await getTenantAccessToken();
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  const receiveIdType = target.type === "user_id" ? "open_id" : target.type; // 飞书 API 实际接 open_id/email/chat_id
  try {
    const res = await fetch(
      `${FEISHU_BASE}/im/v1/messages?receive_id_type=${receiveIdType}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          receive_id: target.id,
          msg_type: msgType,
          content: JSON.stringify(content),
        }),
      }
    );
    const data = (await res.json()) as { code: number; msg: string; data?: { message_id?: string } };
    if (data.code === 0) {
      return { ok: true, messageId: data.data?.message_id };
    }
    return { ok: false, error: `${data.code} ${data.msg}` };
  } catch (e: unknown) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ============== 工具: 秒数 → 可读时长 ==============

export function formatDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "?";
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) {
    const m = Math.floor(sec / 60);
    const s = Math.round(sec % 60);
    return s ? `${m}m${s}s` : `${m}m`;
  }
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return m ? `${h}h${m}m` : `${h}h`;
}

// ============== 配置自检 ==============

export function getUnifiedNotifyConfig() {
  return {
    version: "M2-7 v1.0",
    targetsSupported: ["open_id", "user_id", "email", "chat_id"],
    p1Templates: ["P1Progress", "P1Summary", "P1Alert"],
  };
}
