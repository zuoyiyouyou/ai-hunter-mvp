// AI Hunter · M5 P3-B: PTC LLM 闭环端点 (2026-08-31 维护者拍板一次性做完 P3)
//   范围: 新加 /api/agent/source/loop, LLM 写多段 PTC 代码 + 调 tool, 直到 done=true 或 maxRounds
//   参考: docs/M5-DAY1-UPGRADE.md, DSH "agent loop" 模式
//   关联: src/lib/ctx/ptc-runner.ts (runPTC 复用, 0 改动), src/lib/llm.ts (llmChat jsonMode)
//
// 设计 (P3-B):
//   1. 入参: { jobId, task: 一句话任务, maxRounds?: 1-10 默认 5, profile?: "ptc" }
//   2. 每轮: LLM 出 { ptcCode, done: bool, summary: string } (jsonMode)
//   3. 沙箱跑 ptcCode → 拿 output + toolCalls → 拼成"对话历史"喂下一轮 LLM
//   4. 终止: done=true OR maxRounds 满 OR 单轮 ptc 失败 OR LLM 返非法 JSON
//   5. 全部历史落 ctx.sessions (llm_called + ptc_code_executed + agent_completed/failed)
//   6. 鉴权: withDualAuth (跟其他 agent 端点一致)
//   7. middleware: PUBLIC_PATHS 加 /api/agent/source/loop (P3-A PTC 同款)
//
// 不破坏 (基线):
//   - /api/agent/source/ptc 单次端点 100% 兼容 (P3-A 危险模式拦截也照样工作)
//   - 老 4 agent 端点 0 改动
//   - 不用 P3-C 的 ctx-driven 改造 (Phase 2 收尾, source agent 仍走顶层 import)

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { withDualAuth } from "@/lib/with-auth";
import { getOrGenTraceId } from "@/lib/trace-id";
import { apiError, apiErrorByCode, handleApiError } from "@/lib/api-errors";
import { makeCtx } from "@/lib/ctx";
import { runPTC } from "@/lib/ctx/ptc-runner";
import { llmChat } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;  // 5 轮 × 60s + LLM 解析每轮 30s + 缓冲

/** Loop 端点入参 schema (P3-B) */
const LoopInputSchema = z.object({
  jobId: z.string({ message: "jobId 必填" }).min(1, { message: "jobId 不能为空" }),
  task: z.string({ message: "task 必填" }).min(1, { message: "task 不能为空" }).max(2000, { message: "task 最多 2000 字" }),
  maxRounds: z.number().int().min(1).max(10).optional().default(5),
  profile: z.string().optional().default("ptc"),
  /** 可选上下文: 给 LLM 的额外提示 (e.g. "候选人 ID 范围 c-1~c-50") */
  context: z.string().max(4000).optional(),
});

/** Loop 内部状态 */
interface LoopRound {
  round: number;
  /** LLM 解析出的指令 */
  llmParsed: { ptcCode: string; done: boolean; summary: string } | null;
  /** ptc 执行结果 (成功) */
  ptcOk?: boolean;
  /** 沙箱 output (成功时) */
  ptcOutput?: any;
  /** 沙箱 tool calls (成功时) */
  ptcToolCalls?: number;
  /** 错误 (LLM 解析失败 或 ptc 失败) */
  error?: string;
  /** 该轮耗时 ms */
  durationMs: number;
}

/**
 * GET 返元信息
 */
export async function GET(req: NextRequest) {
  return NextResponse.json({
    ok: true,
    name: "source-loop",
    description: "PTC LLM 闭环 (2026-08-31 拍板 P3-B): LLM 写多段 PTC 代码 + 调 tool, 直到 done=true 或 maxRounds 满, 复用 P3-A sandbox 8 类危险模式拦截 + P1 SessionEvent 落全链",
    features: [
      "每轮 LLM 出 { ptcCode, done, summary } (jsonMode), 沙箱跑完拿 output 喂回",
      "终止: done=true / maxRounds (默认 5, 上限 10) / 沙箱失败 / LLM 非法 JSON",
      "复用 P3-A 8 类危险模式拦截 (require/eval/Function/process 危险属性/__dirname/globalThis/static & dynamic import)",
      "复用 P1 SessionEvent: 每轮 ptc_code_executed, 终止 agent_completed/failed, 全 traceId 可查",
      "工具白名单 = profile.tools (默认 ptc profile = prisma)",
      "LLM prompt 走 ptc profile (maxDurationMs 120_000 兼容)",
    ],
    inputs: {
      jobId: "必填, 任务 ID (1-100 字符, POST)",
      task: "必填, 一句话任务描述 (POST, ≤ 2000 字, 给 LLM 解读)",
      maxRounds: "可选, 1-10, 默认 5",
      profile: "可选, 默认 'ptc' (其他 profile: default/headless/creative)",
      context: "可选, 额外提示 (≤ 4000 字)",
    },
    auth: {
      "cookie (advisor+)": "内部用户 (boss/leader/admin)",
      "X-Cron-Secret / Bearer CRON_SECRET": "飞书 IM 触发 / mac 端 wrapper 调",
    },
    limits: { maxDurationSeconds: 300, maxRounds: 10, ptcCodeMaxLength: 100_000 },
    errors: [
      "missing_jobId", "missing_task", "invalid_request", "invalid_json",
      "unauthorized", "forbidden", "loop_llm_failed", "loop_ptc_failed",
      "loop_max_rounds", "internal_error",
    ],
    _meta: { upgradedFrom: "DSH agent loop pattern (2026-08-31)" },
  });
}

/**
 * POST 跑 LLM 闭环
 */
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

  // 2. 入参校验
  const parsed = LoopInputSchema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const fieldName = first?.path?.[0] as string | undefined;
    let errorCode = "invalid_request";
    if (fieldName && (first?.code === "too_small" || first?.code === "invalid_type")) {
      errorCode = `missing_${fieldName}`;
    }
    return apiError(
      "validation_error" as any,
      errorCode as any,
      `loop 入参校验失败: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
      400,
      { totalDurationMs: Date.now() - t0 },
      traceId
    );
  }

  const { jobId, task, maxRounds, profile, context } = parsed.data;

  // 3. 装 ctx
  const ctx = makeCtx({ profile, traceId });

  // 4. 写 ctx.sessions: agent_started
  try {
    await ctx.sessions.append({
      traceId,
      type: "agent_started",
      agentName: "source-loop",
      payload: { jobId, task, maxRounds, profile },
    });
  } catch { /* ignore */ }

  // 5. 构造 system prompt
  const systemPrompt = buildSystemPrompt(ctx.tools.list());

  // 6. 跑 loop
  const rounds: LoopRound[] = [];
  const dialogueHistory: Array<{ role: "user" | "assistant"; content: string }> = [
    { role: "user", content: buildUserPrompt(task, context, ctx.tools.list(), 1) },
  ];
  let finalOutput: any = null;
  let finalSummary: string | null = null;
  let loopFailed = false;
  let failureReason: string | null = null;

  for (let round = 1; round <= maxRounds; round++) {
    const r0 = Date.now();
    let llmParsed: LoopRound["llmParsed"] = null;
    let llmErr: string | undefined;

    // 6.1 LLM 解析
    try {
      // 重写 user prompt 含历史
      dialogueHistory[dialogueHistory.length - 1] = {
        role: "user",
        content: buildUserPrompt(task, context, ctx.tools.list(), round, dialogueHistory),
      };
      const llmResp = await llmChat(systemPrompt, dialogueHistory.map((m) => `${m.role}: ${m.content}`).join("\n\n"), {
        temperature: 0.3,
        jsonMode: true,
        maxTokens: 8000,
      });
      try {
        llmParsed = JSON.parse(llmResp);
        if (typeof llmParsed?.ptcCode !== "string" || typeof llmParsed?.done !== "boolean" || typeof llmParsed?.summary !== "string") {
          llmErr = "LLM 返 JSON 缺字段 (ptcCode/done/summary)";
          llmParsed = null;
        }
      } catch {
        llmErr = `LLM 返非 JSON: ${llmResp.slice(0, 200)}`;
      }
      // 落 llm_called
      try {
        await ctx.sessions.append({
          traceId,
          type: "llm_called",
          agentName: "source-loop",
          payload: { round, parsed: llmParsed, error: llmErr, responsePreview: llmResp.slice(0, 200) },
          durationMs: Date.now() - r0,
          status: llmErr ? "error" : "ok",
        });
      } catch { /* ignore */ }
    } catch (e: any) {
      llmErr = `LLM 调用失败: ${e?.message || String(e)}`;
    }

    if (llmErr || !llmParsed) {
      rounds.push({ round, llmParsed, error: llmErr || "llm parse failed", durationMs: Date.now() - r0 });
      loopFailed = true;
      failureReason = "loop_llm_failed";
      break;
    }

    // 6.2 沙箱跑 ptcCode
    const ptcR = await runPTC(llmParsed.ptcCode, ctx, {
      timeoutMs: 60_000,
      collectCalls: true,
      traceId,
      agentName: "source-loop",
    });

    if (!ptcR.ok) {
      rounds.push({
        round,
        llmParsed,
        ptcOk: false,
        error: ptcR.error,
        durationMs: Date.now() - r0,
      });
      loopFailed = true;
      failureReason = "loop_ptc_failed";
      // 把失败喂回, 让 LLM 知道
      dialogueHistory.push({
        role: "assistant",
        content: JSON.stringify(llmParsed),
      });
      dialogueHistory.push({
        role: "user",
        content: `上轮 PTC 失败: ${ptcR.error}\n请重写 ptcCode 或 done=true 收尾。`,
      });
      continue;
    }

    rounds.push({
      round,
      llmParsed,
      ptcOk: true,
      ptcOutput: ptcR.output,
      ptcToolCalls: ptcR.toolCalls.length,
      durationMs: Date.now() - r0,
    });
    finalOutput = ptcR.output;
    finalSummary = llmParsed.summary;

    // 6.3 检查 done
    if (llmParsed.done) break;

    // 6.4 未 done, 把这一轮喂回 LLM
    dialogueHistory.push({
      role: "assistant",
      content: JSON.stringify(llmParsed),
    });
    dialogueHistory.push({
      role: "user",
      content: `第 ${round} 轮执行成功:\noutput: ${truncate(ptcR.output, 2000)}\ntoolCalls: ${ptcR.toolCalls.length}\n如果任务完成, 设置 done=true; 否则写下一段 ptcCode。`,
    });
  }

  // 7. 收尾落 sessions
  const totalDurationMs = Date.now() - t0;
  const reachedMax = !loopFailed && rounds.length === maxRounds && rounds[rounds.length - 1].llmParsed?.done !== true;
  const finalErrorCode = loopFailed
    ? failureReason
    : reachedMax
      ? "loop_max_rounds"
      : null;

  if (finalErrorCode) {
    try {
      await ctx.sessions.append({
        traceId,
        type: "agent_failed",
        agentName: "source-loop",
        payload: {
          rounds: rounds.length,
          failureReason: finalErrorCode,
          lastError: rounds[rounds.length - 1]?.error,
        },
        status: "error",
        errorMsg: rounds[rounds.length - 1]?.error?.slice(0, 500),
        durationMs: totalDurationMs,
      });
    } catch { /* ignore */ }
  } else {
    try {
      await ctx.sessions.append({
        traceId,
        type: "agent_completed",
        agentName: "source-loop",
        payload: {
          rounds: rounds.length,
          totalToolCalls: rounds.reduce((s, r) => s + (r.ptcToolCalls || 0), 0),
        },
        durationMs: totalDurationMs,
        status: "ok",
      });
    } catch { /* ignore */ }
  }

  return NextResponse.json({
    ok: !finalErrorCode,
    traceId,
    jobId,
    task,
    rounds: rounds.length,
    finalOutput,
    finalSummary,
    history: rounds,
    totalDurationMs,
    ...(finalErrorCode
      ? { sub_code: finalErrorCode, error: finalErrorCode, message: rounds[rounds.length - 1]?.error || "loop 失败" }
      : {}),
  });
});

/** 系统 prompt: LLM 知道怎么写 PTC + 用 ctx.tools + 终止条件 */
function buildSystemPrompt(toolNames: string[]): string {
  return `你是 AI Hunter 的 LLM agent, 任务是帮老板完成"寻源 / 简历 / 候选人"等业务操作。
你可以写 PTC (Programmatic Tool Calling) 代码, 在沙箱里调 tool 完成实际工作。

# 沙箱规则 (P3-A 危险模式拦截, 任何一条违反会直接拒绝)
- 禁止: require / import / eval / new Function / process.cwd / process.env / __dirname / __filename / globalThis
- 只能通过 \`await call('<toolName>', args)\` 调 tool
- \`return ...\` 返值, 上层拿

# 可用 tool 列表 (来自 profile 配置)
${toolNames.map((n) => `- ${n}`).join("\n") || "(无)"}

# 你的输出必须是严格 JSON (jsonMode), 字段:
{
  "ptcCode": "string, 你要执行的 PTC 代码",
  "done": "boolean, true=任务完成, false=继续下一轮",
  "summary": "string, ≤ 200 字中文摘要, 给老板/审计看"
}

# 完成判断
- 数据已查/已改/已入库, 任务完成 → done=true
- 还需要再查一次 / 链式操作 → done=false, 写下一段 ptcCode
- 不要重复调同样的 tool, 浪费轮次

返回 ONLY JSON, 不要加 markdown fence。`;
}

/** User prompt: 任务 + 工具列表 + 轮次 + 历史(从第 2 轮起) */
function buildUserPrompt(
  task: string,
  context: string | undefined,
  toolNames: string[],
  round: number,
  history?: Array<{ role: "user" | "assistant"; content: string }>
): string {
  const parts: string[] = [];
  parts.push(`# 任务 (老板指令)\n${task}`);
  if (context) parts.push(`\n# 额外上下文\n${context}`);
  parts.push(`\n# 工具\n${toolNames.join(", ") || "(无)"}`);
  parts.push(`\n# 当前轮次: ${round}`);
  if (history && history.length > 1) {
    parts.push(`\n# 历史 (前 ${history.length - 1} 轮)`);
    parts.push(JSON.stringify(history.slice(0, -1), null, 0).slice(0, 6000));
  }
  return parts.join("\n");
}

/** 截断防止 prompt 爆炸 */
function truncate(v: any, maxBytes: number): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  if (Buffer.byteLength(s, "utf8") <= maxBytes) return s;
  return s.slice(0, maxBytes) + "…(截断)";
}
