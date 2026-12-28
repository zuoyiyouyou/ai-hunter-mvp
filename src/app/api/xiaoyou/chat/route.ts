// AI Hunter · 小有 Copilot chat API (v0.7.56+)
// POST /api/xiaoyou/chat
//   body: { message, context: { candidateId?, projectId?, currentPath? } }
//   resp: text/event-stream (SSE)
//   事件格式:
//     data: {"chunk":"<text>"}\n\n                        (流式文本 chunk 累加)
//     data: {"toolCall":{"name":"X","status":"calling",...}}\n\n   (tool 开始调用)
//     data: {"toolCall":{"name":"X","status":"done",...}}\n\n       (tool 调完, 含 result)
//     data: {"toolCall":{"name":"X","status":"error",...}}\n\n     (tool 调失败, 含 error)
//     data: {"done":true,"toolCallCount":N}\n\n            (结束)
//     data: {"error":"<code>","message":"<text>"}\n\n     (错误)
//
// 设计 (v0.7.56, 维护者 2026-07-28 拍板 P0-B 5-7 天):
//   1. SSE 流式 (text/event-stream), 客户端拼 chunk
//   2. 鉴权: cookie session (v0.7.7.5+ middleware 强制), 走 getSession(req)
//   3. 限速: 进程内 Map 简单限速 30 req/min/user
//   4. 上下文注入: 自动从 query 拉候选人/项目数据 (不需 tool call)
//   5. 历史: 进程内 Map<sessionKey, messages[]>, 保留 20 条
//   6. 4 tool use: get_stage_advice / list_calendar_events / generate_followup_plan / add_communication
//   7. 5 轮 tool call 上限防死循环

import { NextRequest, NextResponse } from "next/server";
// 2026-09-11 交接优化: 直连 agent-core, 绕开 agent.ts re-export 链
//   (next build 曾报 "export 'xiaoyouStream' was not found in './agent-core'" warning,
//    webpack 对 async generator re-export 解析不稳, 直连消除隐患)
import { xiaoyouStream, xiaoyouChat } from "@/lib/xiaoyou/agent-core";
import type { XiaoyouStreamEvent } from "@/lib/xiaoyou/agent-types";
import { getSession } from "@/lib/admin-auth";
import { ALL_AGENT_TOOLS } from "@/lib/xiaoyou/agent-tools";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ============== 限速 (进程内, 简单实现) ==============

const RATE_LIMIT_WINDOW = 60_000; // 1 分钟
const RATE_LIMIT_MAX = 30;        // 每用户每分钟 30 条消息
const userBuckets = new Map<string, number[]>();

function checkRate(userId: string): boolean {
  const now = Date.now();
  const arr = userBuckets.get(userId) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    userBuckets.set(userId, fresh);
    return false;
  }
  fresh.push(now);
  userBuckets.set(userId, fresh);
  return true;
}

// ============== 入口 ==============

export async function POST(req: NextRequest) {
  // ===== 鉴权 (v0.7.56 改: 从 cookie session 拿 user, 不依赖 body userId) =====
  let session;
  try {
    session = getSession(req);
    if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "unauthorized", message: e?.message || "未登录" }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ error: "invalid_json", message: "请求体不是合法 JSON" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const message = (body?.message || "").trim();
  // v0.8.4: 多模态 (图片 base64 data URI, 用于 LLM vision)
  const imageUrl = (body?.imageUrl || "").trim() || undefined;
  const context = body?.context || {};
  // v0.7.56 改: userId 优先用 cookie session, body 传的 userId 兜底
  const userId = session?.id || context.userId || "u-1";

  // ===== 入参校验 =====
  if (typeof message !== "string" || (message.length === 0 && !imageUrl)) {
    return new Response(
      JSON.stringify({ error: "missing_message", message: "缺少 message 或 imageUrl 字段" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  if (message.length > 2000) {
    return new Response(
      JSON.stringify({ error: "message_too_long", message: "消息过长, 请限制在 2000 字以内" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  // v0.8.4: imageUrl 大小限制 (5MB base64 约 6.7MB 字符串, 加上 text ~ 7MB)
  if (imageUrl && imageUrl.length > 7 * 1024 * 1024) {
    return new Response(
      JSON.stringify({ error: "image_too_large", message: "图片太大, 请限制在 5MB 以内" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // ===== 限速 =====
  if (!checkRate(userId)) {
    return new Response(
      JSON.stringify({ error: "rate_limited", message: "请求过于频繁, 请稍后再试" }),
      { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60" } }
    );
  }

  // ===== SSE 响应 =====
  const sessionKey = `${userId}:${context.candidateId || context.projectId || "general"}`;

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        let toolCallCount = 0;
        for await (const evt of xiaoyouStream({ sessionKey, message, imageUrl, context: { ...context, userId } })) {
          if (evt.type === "toolCall") {
            // 新事件: 推 tool call (calling/done/error)
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify({ toolCall: evt })}\n\n`)
            );
            if (evt.status === "done" || evt.status === "error") {
              toolCallCount++;
            }
          } else if (evt.type === "chunk") {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ chunk: evt.content })}\n\n`));
          } else if (evt.type === "done") {
            // 结束事件
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({ done: true, sessionKey, toolCallCount: evt.toolCallCount })}\n\n`
              )
            );
          }
        }
      } catch (e: any) {
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ error: "stream_failed", message: e?.message || "unknown" })}\n\n`
          )
        );
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // 禁用 nginx buffer
    },
  });
}

// ============== 非流式端点 (e2e 测试用) ==============

/**
 * POST /api/xiaoyou/chat?mode=sync
 * 不走 SSE, 直接返 JSON {reply, toolCalls, roundCount}
 * 用于 node:test e2e (测试不需要流式)
 */
export async function PUT(req: NextRequest) {
  let session;
  try {
    session = getSession(req);
    if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "unauthorized", message: e?.message || "未登录" }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ error: "invalid_json", message: "请求体不是合法 JSON" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const message = (body?.message || "").trim();
  const context = body?.context || {};
  const userId = session?.id || context.userId || "u-1";

  if (!message) {
    return new Response(
      JSON.stringify({ error: "missing_message", message: "缺少 message 字段" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const sessionKey = `${userId}:${context.candidateId || context.projectId || "general"}`;

  try {
    const result = await xiaoyouChat({ sessionKey, message, context: { ...context, userId } });
    return new Response(
      JSON.stringify({
        ok: true,
        reply: result.reply,
        toolCalls: result.toolCalls.map((tc) => ({
          name: tc.name,
          args: tc.args,
          ok: tc.result.ok,
          error: tc.result.ok ? undefined : (tc.result as any).error,
          message: tc.result.ok ? undefined : (tc.result as any).message,
          data: tc.result.ok ? tc.result.data : undefined,
          latencyMs: tc.result.latencyMs,
        })),
        roundCount: result.roundCount,
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e: any) {
    return new Response(
      JSON.stringify({ error: "chat_failed", message: e?.message || "unknown" }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}

// ============== 健康检查 ==============

export async function GET() {
  return new Response(
    JSON.stringify({
      status: "ok",
      name: "小有 AI Copilot",
      version: "0.7.56",
      endpoint: "POST /api/xiaoyou/chat (SSE stream) + PUT /api/xiaoyou/chat (sync for tests)",
      tools: ALL_AGENT_TOOLS.map((t) => t.name),
      maxToolRounds: 5,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}
