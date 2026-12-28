// AI Hunter · M5 Day 1 Upgrade: ctx.* 命名空间类型定义
//   拍板: 2026-08-26 14:00 维护者, 借鉴 DSH v0.1.1-rc.2 ctx.* 风格
//   范围: 新增纯加法层, 现有 agent-registry / tool-registry / with-agent 0 改动
//   参考: docs/M5-DAY1-UPGRADE.md
//
// 设计 (跟 Cordis / DSH ctx 模式对齐):
//   1. Ctx 是 ctx 命名空间的根对象, 持有 tools/agents/sessions/profiles 4 个子命名空间
//   2. ctx.tools 跟现有 tool-registry 等价, 复用 _tools Map
//   3. ctx.agents 跟现有 agent-registry 等价, 复用 _registry Map
//   4. ctx.sessions 是新增 append-only event stream (走 Communication 表 kind=session_event)
//   5. ctx.profiles 是新增 profile/bundle 加载器, 决定 ctx 装哪些能力
//   6. makeCtx(profile) 工厂, 默认 profile=default (跟当前行为完全一致)
//
// 复用 (不修改):
//   - tool-registry.ts: _tools Map + makeToolRegistry()
//   - agent-registry.ts: _registry Map + getAgent/listAgents/registerAgent
//   - prisma.ts: prisma client
//   - llm.ts: llmChat + safeJsonParse
//   - feishu-notify.ts: notifyProgress
//   - communication.ts: Communication 表 (prisma model, 走 ctx.sessions.append 时用)

import type { prisma } from "../prisma";
import type { llmChat, safeJsonParse } from "../llm";
import type { notifyProgress } from "../feishu-notify";
import type { Agent, AgentContext } from "../agent-registry";
import type { Tool, ToolRegistry } from "../tool-registry";

/**
 * SessionEvent — append-only 事件流
 *  复用现有 Communication 表 (不增 schema), 用 kind = 'session_event' 标记
 *  type 字段区分: agent_started / tool_called / llm_called / ptc_code_executed / agent_completed / agent_failed
 */
export interface SessionEvent {
  /** trace 唯一标识 (跟 ctx.traceId 对齐) */
  traceId: string;
  /** 事件类型 */
  type:
    | "agent_started"
    | "tool_called"
    | "llm_called"
    | "ptc_code_executed"
    | "agent_completed"
    | "agent_failed";
  /** 关联 agent 名 (可选, 端点级事件可不填) */
  agentName?: string;
  /** 事件 payload (按 type 自定 schema, JSON 序列化) */
  payload: Record<string, any>;
  /** Unix ms */
  ts: number;
  // ===== P1 SessionEvent 独立表新增列 (2026-08-31 拍板, 全可选, 旧调用方 0 改动) =====
  /** 软关联 Candidate/Project (不建外键, D-87) */
  jobId?: string;
  /** 耗时 ms (agent_completed / ptc_code_executed 用) */
  durationMs?: number;
  /** ok | error | timeout */
  status?: string;
  /** 错误信息 (db 写入时截断到 500 字) */
  errorMsg?: string;
}

/**
 * Sessions 命名空间 — append-only 事件流
 *  跟 Communication 表打通, 不动 schema
 */
export interface SessionsNamespace {
  /** append 事件 (不抛, 失败仅 console.error) */
  append(event: Omit<SessionEvent, "ts">): Promise<void>;
  /** 按 traceId 查所有事件 (返时间升序; P1 起 db 优先, 异常 fallback 内存 buffer) */
  query(traceId: string): Promise<SessionEvent[]>;
  /** 跟现有 communication.ts 兼容: 写 Communication 表 + tag kind=session_event */
  count(traceId: string): Promise<number>;
  /** P1 SessionEvent 表清理口子: 删 before 之前的事件, 返删除数 (TTL 未来接) */
  deleteBefore(before: Date): Promise<number>;
}

/**
 * Profiles 命名空间 — 加载 profile 配置, 决定 ctx 装哪些能力
 *  跟 DSH Profile/Bundle 概念对齐
 */
export interface Profile {
  /** profile 名 (e.g. 'default' / 'ptc' / 'headless' / 'creative') */
  name: string;
  /** 人类可读描述 */
  description: string;
  /** 该 profile 启用的 agent 列表 (空 = 全部) */
  agents?: string[];
  /** 该 profile 启用的 tool 列表 (空 = 全部) */
  tools?: string[];
  /** profile 级 context 覆盖 (e.g. maxDurationMs, sandbox.timeoutMs) */
  overrides?: Record<string, any>;
}

export interface ProfilesNamespace {
  /** 按名拿 profile (没找到返 undefined) */
  get(name: string): Profile | undefined;
  /** 列所有 profile 名 */
  list(): string[];
  /** 当前 active profile (makeCtx 时设) */
  current(): string;
}

/**
 * Ctx 根对象 — 跟 DSH ctx.* 服务注册模式对齐
 *  agents/tools/sessions/profiles 4 个子命名空间, 加上 traceId / prisma / llm / feishu 顶层 deps
 */
export interface Ctx {
  /** 顶层 deps (跟 AgentContext 对齐) */
  prisma: typeof prisma;
  llm: { chat: typeof llmChat; safeJsonParse: typeof safeJsonParse };
  feishu: { notify: typeof notifyProgress };
  /** 4 个命名空间 */
  tools: ToolRegistry;
  agents: {
    get(name: string): Agent<any, any> | undefined;
    list(): Array<{ name: string; description: string; maxDurationSec: number; errors: readonly string[] }>;
  };
  sessions: SessionsNamespace;
  profiles: ProfilesNamespace;
  /** 顶层元信息 */
  traceId: string;
  profile: string;
  /** user (可选) */
  user?: { id: string; role: string };
  /** feishu 老板 openId (im-trigger 注入) */
  feishuOpenId?: string;
}

/**
 * 跟 AgentContext 兼容 — 任何 ctx 自动可降级到 AgentContext
 *  这是兼容层, 现有 Agent.run(input, AgentContext) 不需要改
 */
export function ctxToAgentContext(ctx: Ctx): AgentContext {
  return {
    prisma: ctx.prisma,
    llm: ctx.llm,
    feishu: ctx.feishu,
    tools: ctx.tools,
    traceId: ctx.traceId,
    user: ctx.user,
    feishuOpenId: ctx.feishuOpenId,
  };
}

/**
 * Ctx 构造选项
 */
export interface MakeCtxOptions {
  /** profile 名, 默认 'default' (跟当前行为一致) */
  profile?: string;
  /** trace id (传 req 时从 X-Trace-Id header 拿, 没传自己生成) */
  traceId?: string;
  /** user (鉴权后注入) */
  user?: { id: string; role: string };
  /** feishu 老板 openId (im-trigger 注入) */
  feishuOpenId?: string;
}

/**
 * Ctx 工厂 — 加载 profile, 装 4 个命名空间, 返 ctx
 *  纯函数, 多次调用返等价 ctx
 */
export type MakeCtxFn = (options?: MakeCtxOptions) => Ctx;
