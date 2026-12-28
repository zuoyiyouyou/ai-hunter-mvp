// AI Hunter · M5 Day 1: withAgent() route wrapper
//   拍板: 2026-08-19 23:40 维护者, 替代 4 段重复 route.ts 样板
//   范围: withDualAuth 替代品 + GET 元信息 + POST 入参校验 + Agent 调度
//   参考: docs/M5-DAY1-AGENT-REFACTOR.md
//
// 设计 (维护者 2026-08-19 拍板):
//   1. 单个函数替代 4 个 route.ts 重复段 (~140 行 × 4 = 560 行 → ~30 行 × 4 = 120 行)
//   2. 沿用 withDualAuth 鉴权 (cookie + X-Cron-Secret)
//   3. GET 返元信息 (跟现有 4 个 route.ts 一样)
//   4. POST 走 agent.run + parseAgentInput
//   5. 保留 maxDuration 透传 (LLM 慢, 180s)
//
// 复用 (不修改):
//   - with-auth.ts: withDualAuth
//   - trace-id.ts: getOrGenTraceId
//   - api-errors.ts: apiError / apiErrorByCode / handleApiError
//   - agent-registry.ts: getAgent / parseAgentInput / AgentContext
//   - tool-registry.ts: makeToolRegistry

import { NextRequest, NextResponse } from "next/server";
import { withDualAuth } from "./with-auth";
import { apiError, apiErrorByCode, handleApiError } from "./api-errors";
import { getOrGenTraceId } from "./trace-id";
import { getAgent, parseAgentInput, type AgentContext, type Agent } from "./agent-registry";
import { makeToolRegistry } from "./tool-registry";
import { makeCtx } from "./ctx";
import { prisma } from "./prisma";
import { llmChat, safeJsonParse } from "./llm";
import { notifyProgress } from "./feishu-notify";

export interface WithAgentOptions {
  /** "dual" = withDualAuth (cookie + X-Cron-Secret), "open" = 公开 */
  auth: "dual" | "open";
}

export interface WithAgentMetaOptions extends WithAgentOptions {
  /** GET 元信息额外 features 描述 (按 agent 定制) */
  features?: string[];
  /** GET 元信息额外 inputs 描述 */
  inputs?: Record<string, string>;
  /** GET 元信息额外顶层字段透传 (e.g. examples / constants, M5 P1: im-trigger 用) */
  extra?: Record<string, unknown>;
}

/**
 * 统一 agent route wrapper
 *
 * 用法:
 *   // src/app/api/agent/source/route.ts
 *   export const POST = withAgent("source", { auth: "dual" });
 *   export const GET = withAgentMeta("source", { auth: "dual" });
 */
export function withAgent(agentName: string, options: WithAgentOptions) {
  const agent = getAgent(agentName);
  if (!agent) {
    throw new Error(`[withAgent] Agent "${agentName}" not registered. ` +
      `当前已注册: 见 agent-registry listAgents()`);
  }

  const handler = async (req: NextRequest, _user?: any) => {
    void _user;
    const t0 = Date.now();
    const traceId = getOrGenTraceId(req);

    // 1. body 解析
    let body: any;
    try {
      body = await req.json();
    } catch {
      return apiErrorByCode("invalid_json", "请求体 JSON 解析失败", undefined, traceId);
    }

    // 2. 入参校验
    const parsed = parseAgentInput(agent, body);
    if (!parsed.ok) {
      // parseAgentInput 已推断 error code (e.g. "missing_candidateId"), 直接 cast
      // (apiError 限制 ErrorSubCode union, parseAgentInput 字符串不在 union 里, 强制 cast)
      return apiError(
        "validation_error",
        parsed.error as any,
        parsed.message,
        400,
        { totalDurationMs: Date.now() - t0 },
        traceId
      );
    }

    // 3. 构造 ctx (M5 P3-C 2026-08-31: AgentContext 补 sessions + profile, 让 source agent 走 ctx-driven)
    const fullCtx = makeCtx({ traceId, user: _user });
    const ctx: AgentContext = {
      prisma,
      llm: { chat: llmChat, safeJsonParse },
      feishu: { notify: notifyProgress },
      tools: makeToolRegistry(),
      traceId,
      user: _user,
      sessions: fullCtx.sessions,
      profile: fullCtx.profile,
    };

    // 4. 调 agent.run
    try {
      const result = await agent.run(parsed.input, ctx);

      // 推断 HTTP status: 老 wrapper 行为
      //   - ok: true → 200
      //   - ok: false + error 是 "*_not_found" → 404
      //   - ok: false + error 是 "missing_*" → 400
      //   - ok: false + error 是 "unauthorized" / "forbidden" → 403 (M5 P1: im-trigger M4-4 桥接, BOSS_OPEN_ID 校验)
      //   - ok: false + error 是 "*_failed" / "unhandled" → 500
      //   - 其它 → 400
      let status = 200;
      let subCode: string | undefined;
      if (result && (result as any).ok === false && (result as any).error) {
        const errCode = String((result as any).error);
        subCode = errCode;
        if (/_not_found$/.test(errCode)) status = 404;
        else if (/^missing_/.test(errCode)) status = 400;
        else if (errCode === "unauthorized" || errCode === "forbidden") status = 403;
        else if (/_failed$/.test(errCode) || errCode === "unhandled_error" || errCode === "internal_error") status = 500;
        else status = 400;
      }

      return NextResponse.json(
        {
          ...result,
          // 兼容老 wrapper: agent.run 失败时同步返 sub_code (原 result.error 也保留)
          ...(subCode ? { sub_code: subCode } : {}),
          totalDurationMs: Date.now() - t0,
        },
        { status }
      );
    } catch (e: any) {
      console.error(`[api/agent/${agentName} POST] error:`, e);
      return handleApiError(e, `api/agent/${agentName} POST`, "unhandled_error", traceId);
    }
  };

  // 鉴权模式
  if (options.auth === "dual") {
    return withDualAuth(handler);
  } else {
    return handler;
  }
}

/**
 * 统一 GET 元信息 wrapper
 *
 * 默认返 agent.name / description / errors / maxDurationSec,
 * 可选 features + inputs 追加定制
 */
export function withAgentMeta(agentName: string, options: WithAgentMetaOptions) {
  const agent = getAgent(agentName);
  if (!agent) {
    throw new Error(`[withAgentMeta] Agent "${agentName}" not registered.`);
  }

  return async (_req: NextRequest) => {
    const t0 = Date.now();
    return NextResponse.json({
      ok: true,
      name: agent.name,
      description: agent.description,
      features: options.features || [],
      inputs: options.inputs || {},
      ...(options.extra || {}),
      auth: {
        "cookie (advisor+)": "内部用户 (boss/leader/admin)",
        "X-Cron-Secret / Bearer CRON_SECRET": "飞书 IM 触发 / mac 端 wrapper 调",
      },
      limits: {
        maxDurationSeconds: agent.maxDurationSec,
      },
      errors: agent.errors,
      _meta: { totalDurationMs: Date.now() - t0 },
    });
  };
}
