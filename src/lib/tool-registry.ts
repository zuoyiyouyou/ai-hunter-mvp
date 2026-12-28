// AI Hunter · M5 Day 1: Tool Registry
//   拍板: 2026-08-19 23:40 维护者, 借鉴 DSH "Everything is a Plugin"
//   范围: Phase 1 注入 prisma / llm / feishu 3 个 core tool
//         Phase 2 扩展 boss-cmd / lark-card / candidate-grader / feishu-im
//   参考: docs/M5-DAY1-AGENT-REFACTOR.md
//
// 设计:
//   1. 工具是命名的可执行单元, { name, description, execute }
//   2. 跟 agent 一样, 启动时 register 一次
//   3. Agent 通过 ctx.tools 拿, 不直接 import
//   4. Phase 1 只暴露 prisma/llm/feishu 3 个, 避免一次性引入太多
//
// 复用 (不修改):
//   - prisma.ts: prisma client
//   - llm.ts: llmChat
//   - feishu-notify.ts: notifyProgress

import type { prisma } from "./prisma";
import type { llmChat } from "./llm";
import type { notifyProgress } from "./feishu-notify";
import type { AgentContext } from "./agent-registry";

/** Tool 统一形状 */
export interface Tool {
  name: string;
  description: string;
  execute(args: any, ctx: AgentContext): Promise<any>;
}

/** Tool registry, ctx.tools 拿到这个 */
export interface ToolRegistry {
  list(): string[];
  get(name: string): Tool | undefined;
  has(name: string): boolean;
}

// ============== 默认 3 个 core tool ==============

const toolPrisma: Tool = {
  name: "prisma",
  description: "Prisma client (db read/write, 跟 lib/prisma.ts 同实例)",
  async execute(_args, ctx) {
    return ctx.prisma;
  },
};

const toolLlm: Tool = {
  name: "llm",
  description: "LLM 调用 (llmChat, 跟 lib/llm.ts 同实例, 走 2 KEY failover)",
  async execute(_args, ctx) {
    // 注意: 这个 tool 返 ctx.llm 对象, 由 caller 决定调 chat/safeJsonParse
    return ctx.llm;
  },
};

const toolFeishu: Tool = {
  name: "feishu",
  description: "飞书 P1 卡片推送 (notifyProgress, 跟 lib/feishu-notify.ts 同实例)",
  async execute(_args, ctx) {
    return ctx.feishu;
  },
};

// ============== 全局 registry ==============

const _tools: Map<string, Tool> = (globalThis as any).__hunterToolRegistry
  || new Map<string, Tool>();
(globalThis as any).__hunterToolRegistry = _tools;

/** 注册 tool (启动时一次性, 重复抛错) */
export function registerTool(tool: Tool): void {
  if (_tools.has(tool.name)) {
    throw new Error(
      `[tool-registry] Tool "${tool.name}" already registered. ` +
      `当前已注册: ${Array.from(_tools.keys()).join(", ")}`
    );
  }
  _tools.set(tool.name, tool);
}

/** 拿 tool */
export function getTool(name: string): Tool | undefined {
  return _tools.get(name);
}

// ============== 启动时初始化 default 3 个 ==============

let _initialized = false;

/** 一次性初始化默认 tool, 避免循环依赖 (agent-registry 引用 tool-registry, 反之亦然) */
export function ensureDefaultTools(): void {
  if (_initialized) return;
  // 用 try-catch 防重复 register
  const tryAdd = (t: Tool) => {
    if (!_tools.has(t.name)) _tools.set(t.name, t);
  };
  tryAdd(toolPrisma);
  tryAdd(toolLlm);
  tryAdd(toolFeishu);
  _initialized = true;
}

/** 构造 ctx.tools 视图 */
export function makeToolRegistry(): ToolRegistry {
  ensureDefaultTools();
  return {
    list: () => Array.from(_tools.keys()),
    get: (name: string) => _tools.get(name),
    has: (name: string) => _tools.has(name),
  };
}

// 立即初始化 (跟 agent-registry 一样 lazy 一次)
ensureDefaultTools();
