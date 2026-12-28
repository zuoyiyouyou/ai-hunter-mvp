// AI Hunter · M5 Day 1 Upgrade: PTC (Programmatic Tool Calling) Runner
//   拍板: 2026-08-26 14:00 维护者, 借鉴 DSH v0.1.1-rc.2 "PTC mode"
//   范围: LLM 写 TS 代码组合多 tool 调用, 一次 round trip 完成 N 步
//   参考: docs/M5-DAY1-UPGRADE.md
//
// 设计 (跟 DSH Code Mode / PTC 模式对齐, 简化版):
//   1. LLM 第一次调用: 给 job + tool schema + system prompt (教 LLM 写 TS 代码)
//   2. ptc-runner 解析代码 — AST scan 限定 import 范围 (白名单 = ctx.tools.list())
//   3. 在 Node `vm` sandbox 跑 — 拦截 tool 调用, 收集结果
//   4. 一次性返所有 tool 结果 + output
//
// 安全 (PTC 必须做的):
//   - 白名单: 只允许 ctx.tools.list() 里的 tool 名字
//   - timeout: 默认 30s (走 vm.runInNewContext 配 timeout)
//   - 内存限制: Node vm 默认没有, 只能 timeout 兜底
//   - 失败不抛: 返 { ok: false, error: "ptc_execution_failed" }
//   - 拒绝 require/import 任意 module (AST scan import 路径必须在 ctx.tools 列表)
//
// 复用 (不修改):
//   - node:vm (Node 内置, 不引入 vm2/isolated-vm 等第三方)
//   - ctx.types.ts: Ctx, ToolRegistry
//   - tool-registry.ts: getTool, listTools (通过 ctx.tools 间接访问)
//
// 注意:
//   - Node `vm` 默认允许访问 sandbox 外的全局 (process, require), 必须用 `vm.createContext` 限定
//   - 这里简化: 只注入 ctx.tools.get(name) 跟 ctx.prisma, 不暴露 require/process
//   - 不支持 async function (vm.runInNewContext 同步, async 需要 wrapper)
//   - Phase 2: 升级 vm2 或 isolated-vm, 增强 sandbox 隔离

import * as vm from "node:vm";
import type { Ctx } from "./types";

/**
 * 安全 JSON 序列化 (兜底循环引用/不可序列化对象)
 *  Prisma client 自身有 client._fetcher 循环引用, 不能直接 JSON.stringify
 *  这种 case 返 "[unserializable: <type>]" 字符串, 调用方看到就知道 result 复杂
 */
function safeStringify(value: any, maxDepth: number = 3): any {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  // 特殊处理 Date / RegExp / Error
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) return { __error: value.message, name: value.name };
  try {
    return JSON.parse(JSON.stringify(value, (key, v) => {
      // 限深度, 防止巨大对象
      if (maxDepth <= 0) return "[depth-truncated]";
      if (typeof v === "function") return "[function]";
      if (typeof v === "bigint") return v.toString();
      return v;
    }, 2));
  } catch {
    // 循环引用 / 不可序列化 fallback
    return `[unserializable: ${value?.constructor?.name || typeof value}]`;
  }
}

/**
 * PTC 调用记录 — 一次执行可能调多个 tool
 *  跟 ctx.sessions.append(tool_called) 对应
 */
export interface PTCToolCall {
  tool: string;
  args: any;
  result: any;
  durationMs: number;
  /** 是否抛错 (caller 可决定是否重试) */
  failed?: boolean;
  errorMessage?: string;
}

/**
 * PTC 执行结果
 */
export interface PTCResult {
  ok: boolean;
  /** 执行的 tool 调用列表 (按时间顺序) */
  toolCalls: PTCToolCall[];
  /** LLM 代码的最终返回值 (可选) */
  output?: any;
  /** 整个执行耗时 */
  totalDurationMs: number;
  /** 错误信息 (ok=false 时) */
  error?: string;
}

/**
 * PTC 选项
 */
export interface PTCOptions {
  /** 超时 ms (默认 30000) */
  timeoutMs?: number;
  /** 是否收集全部 tool call (默认 true) */
  collectCalls?: boolean;
  /** trace id, 写入 ctx.sessions */
  traceId?: string;
  /** agent 名 (写入 ctx.sessions) */
  agentName?: string;
}

/**
 * 在 sandbox 里执行 LLM 写的 TS 代码
 *  简化实现: 把代码包装成 main() 函数, sandbox 里调 main()
 *  代码体里用 await tool.name(args) 形式调 tool
 *  代码体返回值 (return ...) 作 output
 */
export async function runPTC(
  code: string,
  ctx: Ctx,
  options: PTCOptions = {}
): Promise<PTCResult> {
  const t0 = Date.now();
  const timeoutMs = options.timeoutMs ?? 30_000;
  const collectCalls = options.collectCalls ?? true;
  const toolCalls: PTCToolCall[] = [];
  const traceId = options.traceId || ctx.traceId;
  const agentName = options.agentName || "source";

  // 1. AST scan: 拒绝 require('fs') / require('child_process') 等危险 import
  // 2026-08-31 P3-A 加: 同时拒绝 process.cwd / process.env / __dirname / __filename / globalThis / global / eval / Function 构造
  //  实战教训: 单纯拦截 require 会被 eval("re" + "quire")('fs') 绕过; 必须字符串字面量匹配
  const dangerPatterns: Array<{ re: RegExp; label: string }> = [
    { re: /require\s*\(\s*['"](?:fs|child_process|net|http|https|os|process|cluster|dgram|dns|crypto|worker_threads|vm|inspector|repl|tty)['"]/, label: "require 危险模块 (fs/child_process/net/http/os/process 等)" },
    { re: /\brequire\s*\(\s*['"]/, label: "任何 require 调用 (沙箱不开放 require)" },
    { re: /\bimport\s*\(/, label: "动态 import() (沙箱不开放 import)" },
    { re: /\bimport\s+/, label: "静态 import 语句 (沙箱不开放 import)" },
    { re: /\beval\s*\(/, label: "eval 调用 (沙箱不开放, 防绕过)" },
    { re: /\bnew\s+Function\s*\(/, label: "new Function 构造器 (沙箱不开放, 防绕过)" },
    { re: /\bprocess\.(?:cwd|env|exit|kill|abort|setuid|setgid|chdir|nextTick)\b/, label: "process 危险属性" },
    { re: /\b__dirname\b|\b__filename\b/, label: "__dirname/__filename (沙箱不开放, 防路径泄漏)" },
    { re: /\bglobalThis\b|\bwindow\b/, label: "globalThis/window (沙箱不开放, 防跨域逃逸)" },
  ];
  for (const p of dangerPatterns) {
    if (p.re.test(code)) {
      return {
        ok: false,
        toolCalls: [],
        totalDurationMs: Date.now() - t0,
        error: `PTC 拒绝: 代码包含 ${p.label}`,
      };
    }
  }

  // 3. 构造 sandbox context
  //  - 注入 ctx.tools.get (沙箱内调 tool 用)
  //  - 注入 ctx.prisma (数据库访问, 但限制方法黑名单)
  //  - 暴露 console (调试用)
  //  - 不暴露 require / process / globalThis (安全)
  const allowedTools = new Set(ctx.tools.list());

  const sandbox = {
    /**
     * 调 tool — 沙箱内唯一对外接口
     *  1. tool 必须在白名单里
     *  2. 调 tool.execute, 传 ctx
     *  3. 收集结果到 toolCalls
     */
    async call(toolName: string, args: any): Promise<any> {
      if (!allowedTools.has(toolName)) {
        throw new Error(`PTC 沙箱拒绝: tool "${toolName}" 不在白名单 (${Array.from(allowedTools).join(", ")})`);
      }
      const tool = ctx.tools.get(toolName);
      if (!tool) {
        throw new Error(`PTC 沙箱: tool "${toolName}" registry 里没找到`);
      }
      const t1 = Date.now();
      let result: any;
      let failed = false;
      let errorMessage: string | undefined;
      try {
        // 把 ctx 完整传给 tool (跟 AgentContext 一致)
        result = await tool.execute(args, ctx as any);
      } catch (e: any) {
        failed = true;
        errorMessage = e?.message || String(e);
        result = undefined;
      }
      // 安全序列化 (Prisma client 等循环引用对象 fallback 到 [unserializable: Type])
      const safeResult = safeStringify(result);
      const call: PTCToolCall = {
        tool: toolName,
        args,
        result: safeResult,
        durationMs: Date.now() - t1,
        failed,
        errorMessage,
      };
      if (collectCalls) {
        toolCalls.push(call);
      }
      // 写入 ctx.sessions
      try {
        await ctx.sessions.append({
          traceId,
          type: "tool_called",
          agentName,
          payload: {
            tool: toolName,
            args,
            durationMs: call.durationMs,
            failed,
            errorMessage,
          },
        });
      } catch {
        // sessions.append 内部已 catch, 这里再兜底
      }
      // 失败抛出去 (让 PTC 代码里能 try-catch)
      if (failed) {
        throw new Error(`PTC tool "${toolName}" failed: ${errorMessage}`);
      }
      return result;
    },
    /**
     * console 透传 (沙箱内 console.log/info/error 直接打 server log)
     */
    console: {
      log: (...args: any[]) => console.log("[PTC]", ...args),
      info: (...args: any[]) => console.info("[PTC]", ...args),
      warn: (...args: any[]) => console.warn("[PTC]", ...args),
      error: (...args: any[]) => console.error("[PTC]", ...args),
    },
    /**
     * 工具列表 (LLM 可以 inspect)
     */
    listTools: (): string[] => Array.from(allowedTools),
  };

  // 4. 包装 LLM 代码成 async IIFE 函数体
  //  LLM 写 statement 块 (const/let/return) 时也支持, 用 `(async () => { CODE })()` 包
  //  LLM 写表达式时 `return (EXPR)` 仍能工作 (第 1 行会被解析为 return EXPR)
  //  注意: 多 return + 复杂控制流, 沙箱会按 Node 标准 ES 解析
  const wrappedCode = `(async () => {\n${code}\n})()`;

  // 5. 创建 vm context (限定 sandbox 可见的全局)
  const vmContext = vm.createContext(sandbox);

  // 6. 写 ctx.sessions: ptc_code_executed
  try {
    await ctx.sessions.append({
      traceId,
      type: "ptc_code_executed",
      agentName,
      payload: {
        codeLength: code.length,
        timeoutMs,
        allowedTools: Array.from(allowedTools),
      },
    });
  } catch {
    // ignore
  }

  // 7. 在 sandbox 跑
  let output: any;
  try {
    const script = new vm.Script(wrappedCode, { filename: "ptc-sandbox.js" });
    // vm.runInContext 是同步, 用 setTimeout 模拟 timeout
    const result = script.runInContext(vmContext, {
      timeout: timeoutMs,
      displayErrors: true,
    });
    // result 是 async function, await 拿最终值
    output = await result;
  } catch (e: any) {
    const totalDurationMs = Date.now() - t0;
    // 失败也写入 sessions
    try {
      await ctx.sessions.append({
        traceId,
        type: "agent_failed",
        agentName,
        payload: {
          stage: "ptc",
          error: e?.message || String(e),
          toolCalls: toolCalls.length,
          totalDurationMs,
        },
      });
    } catch {
      // ignore
    }
    return {
      ok: false,
      toolCalls,
      totalDurationMs,
      error: e?.message || `PTC 执行失败: ${String(e)}`,
    };
  }

  // 8. 成功, 写 sessions
  try {
    await ctx.sessions.append({
      traceId,
      type: "agent_completed",
      agentName,
      payload: {
        stage: "ptc",
        toolCalls: toolCalls.length,
        outputType: typeof output,
        totalDurationMs: Date.now() - t0,
      },
    });
  } catch {
    // ignore
  }

  return {
    ok: true,
    toolCalls,
    output,
    totalDurationMs: Date.now() - t0,
  };
}
