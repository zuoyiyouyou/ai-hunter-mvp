// AI Hunter · 小有 (Xiaoyou) pi-agent-core AgentTool 主入口
// D-12 阶段 3 续: agent-tools.ts 1331 行 拆 2 文件 - 2/2 (主入口, re-export + helpers)
//
// 28 tool TypeBox schema 版本 (跟 src/lib/xiaoyou/tools.ts 的 OpenAI function calling 版本等价):
//   - 4 基础: get_stage_advice / list_calendar_events / generate_followup_plan / add_communication
//   - 7 飞书: xiaoyou_feishu_approval_{list,action} / contact_resolve / task_{create,update,list,complete}
//   - 2 LLM 监控 (M2-4 Smart Failover, admin only): xiaoyou_llm_{status,test}
//   - 5 journal: xiaoyou_journal_{create,list,get,update,delete}
//   - 7 knowledge: xiaoyou_knowledge_{create,update,delete,list,get,search,history}
//   - 3 session: xiaoyou_session_{create,list,archive}
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - agent-tools-defs.ts (~1290 行): 28 tool TypeBox schema + ALL_AGENT_TOOLS 数组
//   - agent-tools.ts (本文件, ~120 行): re-export 全部 + toolResultToAgent + setToolContext + getToolDisplayName 透传
//
// 1 个外部 import 路径完全不变 (向后兼容):
//   - src/app/api/xiaoyou/chat/route.ts: import ALL_AGENT_TOOLS from '@/lib/xiaoyou/agent-tools'
//   - src/lib/xiaoyou/agent.ts: import ALL_AGENT_TOOLS + setToolContext from './agent-tools.ts'
//
// 跟 src/lib/xiaoyou/tools.ts 的关系:
//   - tools.ts: OpenAI function calling schema (type/function/parameters), 26 tool
//   - agent-tools.ts: pi-agent-core TypeBox schema (name/label/description/schema), 28 tool (多 2 个 LLM 监控)
//   - 两者 schema 格式不同, 业务执行复用 tools.ts 的 executeTool()

import type { ToolContext } from "./tool-wrapper.ts";
import { enterToolContext } from "./tool-context-store.ts";
export { ALL_AGENT_TOOLS } from "./agent-tools-defs.ts";

/**
 * ToolContext 注入函数 — 由 xiaoyouStream 调用。
 *
 * 2026-11-26 越权竞态修复: 原来只写进程级 globalThis, 并发请求互相覆盖 ⇒
 *   角色校验会跑在别的用户身上 (实测 finance 能执行 advisor-only 的工具)。
 *   现在:
 *   - 主路径: agent-core.ts 用 bindToolContext(tools, ctx) 把 ctx 绑进每个 tool,
 *     execute 时在 als.run(ctx) 内执行 ⇒ 与 async 上下文继承无关, 并发下必然正确。
 *   - 本函数: 兜底路径, 把 ctx 写进当前 async context (als.enterWith),
 *     同时保留 globalThis 写入以兼容还没切过来的调用点。
 *   详见 tool-context-store.ts。
 */
export function setToolContext(ctx: ToolContext): void {
	enterToolContext(ctx);
	(globalThis as any).__xiaoyouToolCtx = ctx;
}

/** 取 display name 透传 (从 tools.ts 复用,避免重复维护) */
export { getToolDisplayName } from "./tools.ts";
