// AI Hunter · M5 Day 1 Upgrade: Ctx 工厂 + 4 个命名空间装配
//   拍板: 2026-08-26 14:00 维护者, 借鉴 DSH Cordis 风格 ctx 装配
//   范围: makeCtx() 工厂, 把 tools/agents/sessions/profiles 4 个 namespace 装一起
//   参考: docs/M5-DAY1-UPGRADE.md
//
// 设计 (跟 DSH ctx 装配模式对齐):
//   1. makeCtx(options) 返 Ctx, 默认 profile='default' (跟 Day 1 现状行为完全一致)
//   2. ctx.tools 复用 makeToolRegistry() (Day 1 已实现)
//   3. ctx.agents 复用 getAgent/listAgents (Day 1 已实现)
//   4. ctx.sessions 走 Communication 表 (本批次新增)
//   5. ctx.profiles 走内置 4 套 (本批次新增)
//   6. ctxToAgentContext() 兼容层, 让现有 Agent.run(ctx) 不用改
//
// 复用 (不修改):
//   - prisma.ts: prisma client
//   - llm.ts: llmChat + safeJsonParse
//   - feishu-notify.ts: notifyProgress
//   - tool-registry.ts: makeToolRegistry (Day 1)
//   - agent-registry.ts: getAgent / listAgents (Day 1)
//   - communication.ts: Communication 表 (复用 ctx.sessions 写入)

import { prisma } from "../prisma";
import { llmChat, safeJsonParse } from "../llm";
import { notifyProgress } from "../feishu-notify";
import { makeToolRegistry } from "../tool-registry";
import { getAgent, listAgents } from "../agent-registry";
import { getOrGenTraceId } from "../trace-id";
import { makeSessions } from "./sessions";
import { makeProfiles, setActiveProfile } from "./profiles";
import type {
  Ctx,
  MakeCtxOptions,
  MakeCtxFn,
} from "./types";

/**
 * 生成随机 trace id (用 crypto.randomUUID, 跟 Day 1 getOrGenTraceId 一致)
 *  单独抽出来是给 makeCtx(options) 不传 traceId 时 fallback
 */
function genTraceId(): string {
  // 跟 trace-id.ts getOrGenTraceId 行为对齐: 32 字符 hex
  // 简化: 用 crypto.randomUUID().replace(/-/g, '').slice(0, 32)
  try {
    return (globalThis as any).crypto?.randomUUID?.()?.replace(/-/g, "")?.slice(0, 32)
      || Math.random().toString(36).slice(2, 34);
  } catch {
    return Math.random().toString(36).slice(2, 34);
  }
}

/**
 * Ctx 工厂 — makeCtx(options?) 返 Ctx
 *
 * 默认行为 (options 不传 / profile='default'):
 *   - profile: 'default'
 *   - tools: 全部 (prisma/llm/feishu)
 *   - agents: 全部 (source/greet/followup + Phase 2 im-trigger)
 *   - 跟 Day 1 行为完全一致
 *
 * 用法:
 *   import { makeCtx, ctxToAgentContext } from "@/lib/ctx";
 *   const ctx = makeCtx({ traceId, user });
 *   const agent = ctx.agents.get("source");
 *   const result = await agent.run(input, ctxToAgentContext(ctx));
 */
export const makeCtx: MakeCtxFn = (options: MakeCtxOptions = {}): Ctx => {
  const profileName = options.profile || "default";
  const traceId = options.traceId || genTraceId();

  // 1. 装 profiles namespace (4 套内置)
  const profiles = makeProfiles();
  setActiveProfile(profiles, profileName);

  // 2. 装 sessions namespace (Phase 1 走内存 buffer, Phase 2 改 db 持久化)
  const sessions = makeSessions();

  // 3. 装 agents namespace (复用 Day 1 agent-registry)
  const agents = {
    get: (name: string) => getAgent(name),
    list: () => listAgents(),
  };

  // 4. 装 tools namespace (复用 Day 1 tool-registry)
  const tools = makeToolRegistry();

  // 5. 返 ctx
  return {
    // 顶层 deps (跟 Day 1 AgentContext 字段一致)
    prisma,
    llm: { chat: llmChat, safeJsonParse },
    feishu: { notify: notifyProgress },
    // 4 个命名空间
    tools,
    agents,
    sessions,
    profiles,
    // 顶层元信息
    traceId,
    profile: profileName,
    // user (可选)
    user: options.user,
    // feishu 老板 openId (im-trigger 注入, Phase 2)
    feishuOpenId: options.feishuOpenId,
  };
};

// 重新导出 Ctx 类型 + ctxToAgentContext, 方便外部 import
export { ctxToAgentContext, type Ctx, type MakeCtxOptions } from "./types";
