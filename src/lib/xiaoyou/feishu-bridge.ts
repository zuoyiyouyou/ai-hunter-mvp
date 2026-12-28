// AI Hunter · 小有 (Xiaoyou) 飞书反向通道桥接 (v0.7.57+)
//
// 数据流:
//   飞书 webhook (im.message.receive_v1) → handleFeishuIncoming()
//     → openId → userId 映射 (getUserByOpenId)
//     → 上下文推断 (inferRecentContextForUser, 拉最近 1h activity)
//     → xiaoyouStream() 流式 LLM 调用
//     → 拼成完整 reply
//     → 推飞书回复卡片 (sendNotifyCard, tag HR)
//
// 设计 (维护者 2026-07-28 拍板):
//   1. sessionKey 跨平台: 小有 chat 用 `${userId}:${candidateId}`,
//      飞书发的话用 `${userId}:${candidateId-from-latest-activity}`
//      (查 ProjectCandidateStageEvent.byUserId 找最新 1h 活动 → 反推)
//   2. openId 映射优先用 v0.7.57 新加的 User.openId 字段,
//      fallback 老 feishuUserId (历史数据兼容)
//   3. 流式 chunk 拼成完整 reply (飞书卡片是同步推送, 不走 SSE, 一次性发)
//   4. 错误兜底: LLM 失败 / user 未绑定 / 无上下文, 都给友好卡片回执

// 2026-09-11 交接优化: 直连 agent-core / agent-types, 绕开 agent.ts re-export 链 (同 chat/route.ts)
import { xiaoyouStream } from "./agent-core";
import type { XiaoyouContext } from "./agent-types";
import { prisma } from "../prisma";
import { getUserByOpenId, inferRecentContextForUser } from "../admin-auth";
import { sendNotifyCard } from "../feishu-notify";

// ============== 类型 ==============

export interface FeishuIncomingInput {
  /** 飞书 open_id (HR 发送者) */
  openId: string;
  /** 飞书 chat_id (HR 私聊) */
  chatId: string;
  /** 飞书 message_id (用于回复, 暂时不直接用) */
  messageId?: string;
  /** HR 发的消息文本 (text 类型) */
  text: string;
  /** 飞书 sender_id (sender.sender_id.open_id 跟 openId 等价, 这里冗余) */
  senderId?: string;
}

export type ContextSource = "stage_event" | "project_recent" | "manual" | "none";

export interface FeishuIncomingResult {
  ok: boolean;
  reply?: string;
  error?: string;
  /** 是否成功推飞书卡片 */
  notified?: boolean;
  /** 诊断信息 (供日志) */
  diag?: {
    userId: string | null;
    sessionKey: string;
    candidateId: string | null;
    contextSource: ContextSource;
    latencyMs: number;
    replyLen: number;
  };
}

// ============== 主入口 ==============

/**
 * 飞书消息入口 — 调 xiaoyouStream 拿 LLM 回复, 推飞书卡片
 *
 * 用法:
 *   const result = await handleFeishuIncoming({ openId, chatId, text });
 *   // result.ok === true 表示 LLM 调用 + 飞书卡片推送都成功
 */
export async function handleFeishuIncoming(input: FeishuIncomingInput): Promise<FeishuIncomingResult> {
  const startTs = Date.now();
  const { openId, chatId, text } = input;

  // 1. 消息清理
  const cleanText = (text || "").trim().slice(0, 2000);
  if (!cleanText) {
    return {
      ok: false,
      error: "empty_message",
      diag: { userId: null, sessionKey: "n/a", candidateId: null, contextSource: "none", latencyMs: 0, replyLen: 0 },
    };
  }

  // 2. openId → userId 映射
  const user = await getUserByOpenId(openId);
  if (!user) {
    // 未绑定, 推"请联系管理员绑定"卡片
    const card = buildUnboundCard(openId);
    const notifRes = await sendNotifyCard(card, openId);
    return {
      ok: false,
      error: "user_not_bound",
      notified: notifRes.ok,
      diag: { userId: null, sessionKey: "n/a", candidateId: null, contextSource: "none", latencyMs: Date.now() - startTs, replyLen: 0 },
    };
  }

  // 3. 上下文推断 (最近 1h 活动 → candidateId/projectId)
  const inferredCtx = await inferRecentContextForUser(user.id, 1);
  const context: XiaoyouContext = {
    candidateId: inferredCtx?.candidateId || undefined,
    projectId: inferredCtx?.projectId || undefined,
    userId: user.id,
    currentPath: "/advisor/candidates/" + (inferredCtx?.candidateId || ""),
  };

  // 4. sessionKey 跨平台
  const sessionKey = `${user.id}:${inferredCtx?.candidateId || inferredCtx?.projectId || "general"}`;
  const contextSource: ContextSource = inferredCtx
    ? (inferredCtx.candidateId && inferredCtx.projectId ? "stage_event" : "project_recent")
    : "none";

  // 5. 调小有 LLM (流式 chunk 拼成完整 reply)
  let fullReply = "";
  try {
    for await (const chunk of xiaoyouStream({ sessionKey, message: cleanText, context })) {
      fullReply += chunk;
    }
  } catch (e: any) {
    // LLM 失败, 推错误卡片
    const errCard = buildErrorCard(user.name, e?.message || "unknown", cleanText);
    const notifRes = await sendNotifyCard(errCard, openId);
    return {
      ok: false,
      error: "llm_failed",
      notified: notifRes.ok,
      diag: {
        userId: user.id,
        sessionKey,
        candidateId: context.candidateId || null,
        contextSource,
        latencyMs: Date.now() - startTs,
        replyLen: 0,
      },
    };
  }

  if (!fullReply) {
    fullReply = "(小有无回复)";
  }

  // 6. 推飞书回复卡片
  const replyCard = buildReplyCard({
    userName: user.name,
    userRole: user.role,
    hrText: cleanText,
    xiaoyouReply: fullReply,
    candidateId: context.candidateId,
    projectId: context.projectId,
    sessionKey,
    latencyMs: Date.now() - startTs,
    chatId,
  });
  const notifRes = await sendNotifyCard(replyCard, openId);

  // 7. 写 AuditLog (飞书通道使用记录)
  try {
    await prisma.auditLog.create({
      data: {
        action: "xiaoyou_feishu_incoming",
        resourceType: "User",
        resourceId: user.id,
        workspaceId: user.workspaceId,
        metadata: JSON.stringify({
          openId,
          chatId,
          messageLen: cleanText.length,
          replyLen: fullReply.length,
          latencyMs: Date.now() - startTs,
          sessionKey,
          contextSource,
          candidateId: context.candidateId,
          projectId: context.projectId,
          notified: notifRes.ok,
          notifError: notifRes.error || null,
        }),
        createdAt: new Date(),
      },
    });
  } catch {
    // audit log 失败不阻断 (fire-and-forget)
  }

  return {
    ok: true,
    reply: fullReply,
    notified: notifRes.ok,
    diag: {
      userId: user.id,
      sessionKey,
      candidateId: context.candidateId || null,
      contextSource,
      latencyMs: Date.now() - startTs,
      replyLen: fullReply.length,
    },
  };
}

// ============== 飞书卡片构造 ==============

interface ReplyCardParams {
  userName: string;
  userRole: string;
  hrText: string;
  xiaoyouReply: string;
  candidateId?: string;
  projectId?: string;
  sessionKey: string;
  latencyMs: number;
  chatId: string;
}

/**
 * 主回复卡片 — HR 在飞书给小有发消息, 小有 LLM 回答, 推这张卡片
 *
 * 关键设计 (维护者 2026-7-28 拍板):
 *   1. 顶部 @ HR (tag 在 at 元素, 飞书会高亮通知)
 *   2. 「💬 HR 问」块: 原文
 *   3. 「🤖 小有答」块: LLM 回答 (限 1500 字, 飞书卡片单 div 限制 8000 字符)
 *   4. 元信息: sessionKey / 上下文 / latency / 跳转链接
 *   5. note: AI Hunter · v0.7.57 飞书双向通道
 */
function buildReplyCard(p: ReplyCardParams): Record<string, unknown> {
  const replyTrimmed = p.xiaoyouReply.length > 1500
    ? p.xiaoyouReply.slice(0, 1500) + "…"
    : p.xiaoyouReply;

  const elements: unknown[] = [
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content: `💼 **${p.userName}** (${p.userRole})`,
      },
    },
    { tag: "hr" },
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content: `💬 **HR 问**\n${p.hrText}`,
      },
    },
    { tag: "hr" },
    {
      tag: "div",
      text: {
        tag: "lark_md",
        content: `🤖 **小有答**\n${replyTrimmed}`,
      },
    },
  ];

  // 元信息 block
  const metaLines: string[] = [];
  if (p.candidateId) metaLines.push(`**候选人**: ${p.candidateId}`);
  if (p.projectId) metaLines.push(`**项目**: ${p.projectId}`);
  metaLines.push(`**sessionKey**: \`${p.sessionKey}\``);
  metaLines.push(`**延迟**: ${p.latencyMs}ms`);
  metaLines.push(`**时间**: ${new Date().toLocaleString("zh-CN", { hour12: false })}`);

  elements.push({ tag: "hr" });
  elements.push({
    tag: "div",
    text: { tag: "lark_md", content: metaLines.join("\n") },
  });

  // 跳转 AI Hunter (如果有候选人)
  if (p.candidateId) {
    elements.push({ tag: "hr" });
    elements.push({
      tag: "action",
      actions: [
        {
          tag: "button",
          text: { tag: "plain_text", content: "在小有 chat 继续对话" },
          type: "primary",
          url: `https://aihunter.example.com/advisor/candidates/${p.candidateId}`,
        },
      ],
    });
  }

  elements.push({ tag: "hr" });
  elements.push({
    tag: "note",
    elements: [{ tag: "plain_text", content: "AI Hunter · v0.7.57 小有飞书双向通道 · 来自 HR 飞书私聊" }],
  });

  return {
    config: { wide_screen_mode: true },
    header: {
      template: "blue",
      title: { tag: "plain_text", content: "💬 小有回复 (飞书反向通道)" },
    },
    elements,
  };
}

/**
 * 未绑定卡片 — openId 在 User 表找不到
 * 引导 HR 联系管理员 (admin) 绑定
 */
function buildUnboundCard(openId: string): Record<string, unknown> {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "orange",
      title: { tag: "plain_text", content: "⚠️ 飞书账号未绑定" },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `小有收到了你的消息, 但还没法回复 —— 你的飞书账号还没绑定 AI Hunter。\n\n` +
            `**open_id**: \`${openId}\`\n\n` +
            `请联系系统管理员 (admin) 帮你绑定, 或者在 AI Hunter 后台「飞书绑定」页面填入上面的 open_id 完成绑定。`,
        },
      },
      { tag: "hr" },
      {
        tag: "action",
        actions: [
          {
            tag: "button",
            text: { tag: "plain_text", content: "打开 AI Hunter 绑定页" },
            type: "primary",
            url: "https://aihunter.example.com/admin/feishu-bind",
          },
        ],
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · v0.7.57 小有飞书双向通道" }],
      },
    ],
  };
}

/**
 * 错误卡片 — LLM 调用失败
 */
function buildErrorCard(userName: string, errMsg: string, hrText: string): Record<string, unknown> {
  return {
    config: { wide_screen_mode: true },
    header: {
      template: "red",
      title: { tag: "plain_text", content: "❌ 小有暂不可用" },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `${userName}, 抱歉, 我现在有点小问题, 稍后再试。\n\n` +
            `**错误**: \`${errMsg.slice(0, 200)}\`\n\n` +
            `**你的问题**: ${hrText.slice(0, 200)}`,
        },
      },
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · v0.7.57 小有飞书双向通道" }],
      },
    ],
  };
}

// ============== 导出: 给 admin-bind / 测试用 ==============

/**
 * 纯 LLM 调用入口 (admin-bind 路由 + 测试用, 不推飞书)
 * 跟 handleFeishuIncoming 区别: 不发卡片, 只返 reply 字符串
 */
export async function callXiaoyouForFeishu(
  userId: string,
  candidateId: string | null,
  projectId: string | null,
  message: string,
): Promise<{ ok: boolean; reply: string; sessionKey: string }> {
  const sessionKey = `${userId}:${candidateId || projectId || "general"}`;
  const context: XiaoyouContext = {
    candidateId: candidateId || undefined,
    projectId: projectId || undefined,
    userId,
    currentPath: "/advisor/candidates/" + (candidateId || ""),
  };
  let fullReply = "";
  try {
    for await (const chunk of xiaoyouStream({ sessionKey, message, context })) {
      fullReply += chunk;
    }
  } catch (e: any) {
    return { ok: false, reply: `LLM 调用失败: ${e?.message || "unknown"}`, sessionKey };
  }
  return { ok: true, reply: fullReply, sessionKey };
}
