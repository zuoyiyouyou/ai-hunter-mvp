// AI Hunter · ToolContext 请求级隔离存储 (2026-11-26 越权竞态修复)
//
// 背景 (真实越权, 非理论):
//   ToolContext 原来存在**进程级** `globalThis.__xiaoyouToolCtx` 里,
//   由 xiaoyouStream 每请求覆写一次, 而 tool 的 execute 在**执行时**才去读它。
//   ⇒ 并发请求互相覆盖 ⇒ 角色校验会跑在别的用户身上。
//   实测: 4 个并发 chat (2×u-1 advisor + 2×u-10 finance) 中,
//         2 个 finance 请求成功执行了仅限 advisor/leader/boss/admin 的
//         xiaoyou_journal_list (角色矩阵见 tool-wrapper.ts 的 TOOL_ROLE_MATRIX)。
//   生产同样存在 (不是测试环境特有)。
//
// 修法: AsyncLocalStorage 做请求级隔离, 且**每次 tool 执行**都在该 ctx 的
//   async context 内跑 (als.run) ⇒ 与 async 上下文继承无关, 并发下必然正确。
//   - bindToolContext(tools, ctx): 给每个 tool 包一层, execute 时用 als.run(ctx, ...)
//   - getToolContext(): 读当前 async context 里的 ctx; 读不到就返空对象 (fail-closed)
//     ⇒ 没绑定 ctx 的 tool 会拿到空 ctx → 鉴权判定 no_permission, 而不是"拿到别人的 ctx"
//
// 为什么用 node:async_hooks:
//   唯一 import 本模块的 route 是 src/app/api/xiaoyou/chat/route.ts (runtime = "nodejs")。

import { AsyncLocalStorage } from "node:async_hooks";
import type { ToolContext } from "./tool-wrapper.ts";

// 全局单例保护:
//   Next 打包会把本模块内联进使用它的 chunk。若 agent-core.ts 与 agent-tools-defs.ts
//   被拆进**不同 chunk**, 就会出现两个 AsyncLocalStorage 实例 ——
//   bindToolContext() 写入的 store 在 getToolContext() 里读不到 (undefined)
//   ⇒ 所有 tool 一律 fail-closed (no_permission), 功能整体失效。
//   挂到 globalThis 上 (Symbol.for 保证跨 chunk/跨副本唯一) 即可杜绝。
const _GLOBAL_KEY = Symbol.for("ai-hunter.xiaoyou.tool-context-store");
const _store = ((globalThis as any)[_GLOBAL_KEY] ??= {
  als: new AsyncLocalStorage<ToolContext>(),
}) as { als: AsyncLocalStorage<ToolContext> };

const _als = _store.als;

/** 读当前 async context 里的 ToolContext (读不到返空对象 = fail-closed) */
export function getToolContext(): ToolContext {
	return _als.getStore() ?? ({} as ToolContext);
}

/**
 * 给一批 tool 绑定 ctx —— 返回新数组, 每个 tool 的 execute 都在 als.run(ctx) 内执行。
 * 用法: const allTools = [...bindToolContext(ALL_AGENT_TOOLS, toolCtx), ...];
 */
export function bindToolContext<T extends { execute: (...args: any[]) => any }>(
	tools: T[],
	ctx: ToolContext,
): T[] {
	return tools.map((t) => ({
		...t,
		execute: (toolCallId: string, params: any, signal: any) =>
			_als.run(ctx, () => t.execute.call(t, toolCallId, params, signal)),
	})) as unknown as T[];
}

/**
 * 把 ctx 写进**当前** async context (als.enterWith)。
 * 用途: 给没有走 bindToolContext 的调用路径兜底 (如同步直调 tool)。
 * 注意: enterWith 对当前 async context 及其后续异步链生效, 所以不能替代 bindToolContext。
 */
export function enterToolContext(ctx: ToolContext): void {
	_als.enterWith(ctx);
}
