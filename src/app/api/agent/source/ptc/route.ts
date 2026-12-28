// AI Hunter · M5 Day 1 Upgrade: /api/agent/source/ptc 端点
//   拍板: 2026-08-26 14:00 维护者, 借鉴 DSH Code Mode / PTC 模式
//   范围: 给 LLM 一个新端点, 写 TS 代码组合多 tool 调用, 1 步完成 N 步
//   参考: docs/M5-DAY1-UPGRADE.md
//
// 用法 (POST):
//   {
//     "jobId": "c-1",
//     "ptcCode": "await call('prisma', null); return 'ok';"
//   }
//
// 响应 (ok):
//   {
//     "ok": true,
//     "traceId": "...",
//     "toolCalls": [{ "tool": "prisma", "args": null, "result": ..., "durationMs": 5 }],
//     "output": "ok",
//     "totalDurationMs": 42
//   }
//
// 响应 (失败):
//   {
//     "ok": false,
//     "error": "ptc_execution_failed",
//     "message": "PTC 拒绝: ..."
//   }
//
// 复用 (不修改):
//   - lib/with-auth.ts: withDualAuth (cookie + X-Cron-Secret)
//   - lib/trace-id.ts: getOrGenTraceId
//   - lib/api-errors.ts: apiError / apiErrorByCode / handleApiError
//   - lib/ctx/index.ts: makeCtx (新加, Day 1 Upgrade 引入)
//   - lib/ctx/ptc-runner.ts: runPTC (新加, Day 1 Upgrade 引入)
//   - lib/sourcing-agent.ts: processSourcing (Day 1 已重构, 顶层 import 0 改动)

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withDualAuth } from "@/lib/with-auth";
import { getOrGenTraceId } from "@/lib/trace-id";
import { apiError, apiErrorByCode, handleApiError } from "@/lib/api-errors";
import { makeCtx } from "@/lib/ctx";
import { runPTC } from "@/lib/ctx/ptc-runner";

/**
 * PTC 端点入参 schema
 *  必填: jobId (跟 Day 1 source 端点对齐), ptcCode (LLM 写的 TS 代码)
 *  可选: profile (默认 'ptc'), timeoutMs (默认 30000)
 */
const PTCInputSchema = z.object({
  jobId: z.string({ message: "jobId 必填" }).min(1, { message: "jobId 不能为空" }),
  ptcCode: z.string({ message: "ptcCode 必填" }).min(1, { message: "ptcCode 不能为空" }),
  profile: z.string().optional(),
  timeoutMs: z.number().int().positive().max(60_000).optional(),
});

/** GET 返元信息 (跟 Day 1 withAgentMeta 风格一致) */
export async function GET(req: NextRequest) {
  return NextResponse.json({
    ok: true,
    name: "source-ptc",
    description: "PTC (Programmatic Tool Calling) 端点 — 借鉴 DSH v0.1.1-rc.2 Code Mode, LLM 写 TS 代码组合多 tool 调用, 1 步完成 N 步",
    features: [
      "ctx.sessions append-only event stream (M5 Day 1 Upgrade 引入)",
      "ctx.profiles ptc profile 配置 (M5 Day 1 Upgrade 引入)",
      "Node vm sandbox 隔离 + AST scan import 白名单",
      "默认 30s timeout, max 60s",
      "工具白名单 = ctx.tools.list() (默认 prisma)",
    ],
    inputs: {
      jobId: "候选 ID (跟 source 端点对齐, 1-100 字符)",
      ptcCode: "LLM 写的 TS 代码, 表达式或 async 表达式, 用 call(toolName, args) 调 tool",
      profile: "可选, 默认 'ptc' (其他: default/headless/creative)",
      timeoutMs: "可选, 默认 30000ms, 上限 60000ms",
    },
    auth: {
      "cookie (advisor+)": "内部用户 (boss/leader/admin)",
      "X-Cron-Secret / Bearer CRON_SECRET": "飞书 IM 触发 / mac 端 wrapper 调",
    },
    limits: {
      maxDurationSeconds: 60,
      ptcCodeMaxLength: 100_000,
    },
    errors: [
      "missing_jobId", "missing_ptcCode", "invalid_request", "invalid_json",
      "unauthorized", "forbidden", "ptc_execution_failed", "ptc_syntax_error",
      "ptc_timeout", "internal_error",
    ],
    _meta: {
      upgradedFrom: "DeepSeek Harness v0.1.1-rc.2 PTC mode (2026-08-26)",
      compatibility: "跟 Day 1 source 端点兼容, 互不干扰",
    },
  });
}

/** POST 跑 PTC */
export const POST = withDualAuth(async (req: NextRequest, _user?: any) => {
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

  // 2. 入参校验 (zod)
  const parsed = PTCInputSchema.safeParse(body);
  if (!parsed.success) {
    // 推断 error code: 跟 Day 1 source 端点风格一致 (missing_<field>)
    const first = parsed.error.issues[0];
    const fieldName = first?.path?.[0] as string | undefined;
    let errorCode = "invalid_request";
    if (fieldName && (first?.code === "too_small" || first?.code === "invalid_type")) {
      errorCode = `missing_${fieldName}`;
    }
    return apiError(
      "validation_error" as any,
      errorCode as any,
      `PTC 入参校验失败: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      400,
      { totalDurationMs: Date.now() - t0 },
      traceId
    );
  }

  // 3. 装 ctx (用 ptc profile)
  const ctx = makeCtx({
    profile: parsed.data.profile || "ptc",
    traceId,
  });

  // 4. 写 ctx.sessions: agent_started
  try {
    await ctx.sessions.append({
      traceId,
      type: "agent_started",
      agentName: "source-ptc",
      payload: {
        jobId: parsed.data.jobId,
        profile: ctx.profile,
        ptcCodeLength: parsed.data.ptcCode.length,
      },
    });
  } catch {
    // sessions.append 内部 catch, ignore
  }

  // 5. 跑 PTC
  let ptcResult;
  try {
    ptcResult = await runPTC(
      parsed.data.ptcCode,
      ctx,
      {
        timeoutMs: parsed.data.timeoutMs || 30_000,
        traceId,
        agentName: "source-ptc",
      }
    );
  } catch (e: any) {
    console.error(`[api/agent/source/ptc POST] error:`, e);
    return handleApiError(e, "api/agent/source/ptc POST", "unhandled_error", traceId);
  }

  // 6. 返结果
  // 跟 Day 1 withAgent 风格: ok=false 推断 HTTP status
  if (!ptcResult.ok) {
    return NextResponse.json(
      {
        ok: false,
        error: "ptc_execution_failed",
        message: ptcResult.error || "PTC 执行失败",
        sub_code: "ptc_execution_failed",
        toolCalls: ptcResult.toolCalls,
        traceId,
        totalDurationMs: Date.now() - t0,
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    traceId,
    toolCalls: ptcResult.toolCalls,
    output: ptcResult.output,
    totalDurationMs: Date.now() - t0,
  });
});
