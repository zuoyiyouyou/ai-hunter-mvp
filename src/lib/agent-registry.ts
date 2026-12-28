// AI Hunter · M5 Day 1: Agent Plugin Registry
//   拍板: 2026-08-19 23:40 维护者, 借鉴 DeepSeek Harness "Everything is a Plugin"
//   范围: M4-1/2/3 三个 agent 重构成统一 interface, M4-4 留 Phase 2
//   参考: docs/M5-DAY1-AGENT-REFACTOR.md
//
// 设计 (维护者 2026-08-19 拍板):
//   1. Agent 统一形状 — 任何 agent 都是 { name, description, inputSchema, maxDurationSec, errors, run }
//   2. Context 注入 — 不用 import { prisma / llm / feishu }, 由 ctx 传入, 方便 mock
//   3. 失败不抛 — run 返 { ok: false, error, message }, wrapper 不 try-catch
//   4. 全局唯一 — 重复 register 幂等覆盖 + warn (HMR 二次求值属正常, 见 registerAgent 注释)
//   5. Lazy 注册 — 每个 agent 文件顶层调 registerAgent(), 启动时一次性注册
//
// 关联 (复用不修改):
//   - llm.ts: llmChat + safeJsonParse
//   - prisma.ts: prisma client
//   - feishu-notify.ts: notifyProgress (P1 卡片)
//   - api-errors.ts: apiError / apiErrorByCode / handleApiError

import type { z } from "zod";
import type { prisma } from "./prisma";
import type { llmChat, safeJsonParse } from "./llm";
import type { notifyProgress } from "./feishu-notify";
import type { ToolRegistry } from "./tool-registry";

/** Agent 上下文, run() 期间所有外部依赖都从 ctx 拿 (便于测试 mock) */
export interface AgentContext {
  prisma: typeof prisma;
  llm: {
    chat: typeof llmChat;
    safeJsonParse: typeof safeJsonParse;
  };
  feishu: {
    notify: typeof notifyProgress;
  };
  tools: ToolRegistry;
  traceId: string;
  user?: { id: string; role: string };
  feishuOpenId?: string;
  // ===== M5 P3-C (2026-08-31): AgentContext 补 sessions/profile, 让 source agent 走 ctx-driven =====
  /** SessionEvent 命名空间 (M1 升级 P1 落地, 全可选) */
  sessions?: {
    append(event: {
      traceId: string;
      type: string;
      agentName?: string;
      jobId?: string;
      payload: Record<string, any>;
      durationMs?: number;
      status?: string;
      errorMsg?: string;
    }): Promise<void>;
    query(traceId: string): Promise<Array<{ traceId: string; type: string; ts: number; payload: any }>>;
    count(traceId: string): Promise<number>;
    deleteBefore(before: Date): Promise<number>;
  };
  /** Profile 名 (默认 'default'), 让 agent 知道自己跑在哪个 profile */
  profile?: string;
}

/** Agent 统一形状 */
export interface Agent<I = any, O = any> {
  /** 唯一名, 用于 registry / dispatch / GET 元信息 */
  name: string;
  /** 人类可读描述, GET 元信息用 */
  description: string;
  /** 入参校验, 走 zod */
  inputSchema: z.ZodType<I>;
  /** Next.js route maxDuration 透传, 秒 */
  maxDurationSec: number;
  /** 已知错误码列表, GET 元信息用 */
  errors: readonly string[];
  /** 主逻辑: 校验后入参 + ctx → 结果 (成功 { ok: true, ... } 或失败 { ok: false, error, message }) */
  run(input: I, ctx: AgentContext): Promise<O>;
}

// ============== 全局 registry ==============

const _registry: Map<string, Agent<any, any>> = (globalThis as any).__hunterAgentRegistry
  || new Map<string, Agent<any, any>>();
(globalThis as any).__hunterAgentRegistry = _registry;

/**
 * 注册 agent (幂等覆盖)
 *
 * 2026-11-26 修复: 原实现「重复注册直接抛错」。但 Next dev 的 HMR 会让 agent 模块
 *   被二次求值, 而 registry 挂在 globalThis 上跨求值存活
 *   ⇒ 同一个 agent 二次注册是**正常现象**, 不是 typo。
 *   实测后果: /api/agent/{source,greet,followup,im-trigger} 4 个 GET 元信息接口
 *   在 dev 下全部 500 (dev 日志累计 182 次 `Agent "source" already registered`)。
 *
 * 「防 typo」的本意由「名字唯一」保证 —— 拼错会产生一个**新名字**而不是撞名,
 *   所以覆盖注册不会掩盖拼写错误; 撞名只可能来自重复求值或同义重复注册。
 */
export function registerAgent<I, O>(agent: Agent<I, O>): void {
  if (_registry.has(agent.name)) {
    console.warn(
      `[agent-registry] Agent "${agent.name}" 重复注册, 已覆盖 ` +
      `(Next dev HMR 二次求值属正常现象)。` +
      `当前已注册: ${Array.from(_registry.keys()).join(", ")}`
    );
  }
  _registry.set(agent.name, agent);
}

/** 拿 agent */
export function getAgent(name: string): Agent<any, any> | undefined {
  return _registry.get(name);
}

/** 列出所有 agent (元信息用) */
export function listAgents(): Array<{ name: string; description: string; maxDurationSec: number; errors: readonly string[] }> {
  return Array.from(_registry.values()).map((a) => ({
    name: a.name,
    description: a.description,
    maxDurationSec: a.maxDurationSec,
    errors: a.errors,
  }));
}

// ============== 统一响应包装 (跟现有 apiError 体系对齐) ==============

/** Agent 返的 ok/false 统一格式 */
export type AgentResult<T> = ({ ok: true } & T) | { ok: false; error: string; message: string };

/** 构造失败结果 (helper, 减少重复) */
export function failResult(error: string, message: string): { ok: false; error: string; message: string } {
  return { ok: false, error, message };
}

/** 校验入参 (zod), 失败返 null (caller 决定怎么处理)
 *  实战铁律: error code 优先用 "missing_<field>" (前端老 wrapper 兼容, 原字段名不改)
 *            fallback "invalid_request" (字段超长/格式错)
 */
export function parseAgentInput<I>(agent: Agent<I, any>, raw: unknown): { ok: true; input: I } | { ok: false; error: string; message: string } {
  const parsed = agent.inputSchema.safeParse(raw);
  if (!parsed.success) {
    // 推断 error code: 第一个 issue 决定
    //   - path = ["candidateId"] + kind = "too_small" 或 "invalid_type" → "missing_candidateId"
    //   - 其它 → "invalid_request"
    const first = parsed.error.issues[0];
    const fieldName = first?.path?.[0] as string | undefined;
    let errorCode = "invalid_request";
    if (fieldName && (first?.code === "too_small" || first?.code === "invalid_type")) {
      errorCode = `missing_${fieldName}`;
    }
    return failResult(
      errorCode,
      `入参校验失败: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`
    );
  }
  return { ok: true, input: parsed.data as I };
}
