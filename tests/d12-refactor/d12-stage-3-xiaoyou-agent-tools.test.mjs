// AI Hunter · D-12 refactor 阶段 3 续: xiaoyou/agent-tools.ts 拆 2 文件 e2e 测试 (2026-08-19)
//
// 范围: xiaoyou/agent-tools.ts 1331 行 拆 2 文件
//   - agent-tools.ts (主入口, ~60 行): re-export ALL_AGENT_TOOLS + setToolContext + getToolDisplayName
//   - agent-tools-defs.ts (~1290 行): 28 tool TypeBox schema + ALL_AGENT_TOOLS 数组
//
// 跑法: node tests/d12-refactor/d12-stage-3-xiaoyou-agent-tools.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + jiti 函数实测
//
// 覆盖 (10 case, 6 静态 + 4 jiti):
//   1.  静态: 2 文件全部存在 + 备份文件存在
//   2.  静态: 2 文件总行数 ≤ 1400 (跟原 1331 接近, 缩 -1% ~ +5%)
//   3.  静态: agent-tools.ts 主入口结构 (re-export ALL_AGENT_TOOLS + setToolContext + getToolDisplayName)
//   4.  静态: agent-tools-defs.ts 含 28 tool 定义 + ALL_AGENT_TOOLS (28 tool 1:1 对应)
//   5.  静态: 0 emoji + 2 个 importer 文件路径完全不变
//   6.  静态: 0 typecheck 错 (agent-tools + 2 个 importer)
//   7.  jiti: 2 文件全部能 jiti 加载
//   8.  jiti: ALL_AGENT_TOOLS 长度 === 28 + 28 tool name 全在
//   9.  jiti: setToolContext 注入到 globalThis.__xiaoyouToolCtx
//   10. jiti: 2 个 importer 文件 (chat/route + agent.ts) import 路径正确解析
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// 跟 D-12 阶段 3 + 阶段 3 续 (tools.ts 拆 3 文件) 节奏一致
//
// 维护者 8/19 14:00 拍板 AB (A=xiaoyou/tools 拆 3 文件 / B=简历脱敏 v0.4)
// 8/19 14:00-15:30 xiaoyou/tools.ts 拆 3 文件 (✅ 收工 23 commit)
// 8/19 15:30 继续 A 剩余: xiaoyou/agent-tools.ts 1331 行 拆 2 文件

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { createRequire } from "node:module";
const __require = createRequire(import.meta.url);
const __jitiPath = join(process.cwd(), "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti/lib/index.js");
const jitiFactory = __require(__jitiPath);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const jiti = jitiFactory(import.meta.url, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@/lib": join(ROOT, "src/lib") },
});

const TWO_FILES = [
  "src/lib/xiaoyou/agent-tools.ts",
  "src/lib/xiaoyou/agent-tools-defs.ts",
];

const BACKUP = "/tmp/xiaoyou-agent-tools-original.ts.bak";

const IMPORTERS = [
  "src/app/api/xiaoyou/chat/route.ts",
  // 2026-11-26: agent.ts 拆 3 文件后, 对 agent-tools 的 import 落在 agent-core.ts (不再在 agent.ts)
  "src/lib/xiaoyou/agent-core.ts",
];

// 28 tool function name (跟 ALL_AGENT_TOOLS 完全一致, 跟决策规划对应)
const EXPECTED_28_TOOLS = [
  // 4 基础
  "get_stage_advice",
  "list_calendar_events",
  "generate_followup_plan",
  "add_communication",
  // 7 飞书
  "xiaoyou_feishu_approval_list",
  "xiaoyou_feishu_approval_action",
  "xiaoyou_feishu_contact_resolve",
  "xiaoyou_feishu_task_create",
  "xiaoyou_feishu_task_update",
  "xiaoyou_feishu_task_list",
  "xiaoyou_feishu_task_complete",
  // 2 LLM 监控 (M2-4 Smart Failover, admin only, tools.ts 里没有)
  "xiaoyou_llm_status",
  "xiaoyou_llm_test",
  // 5 journal
  "xiaoyou_journal_create",
  "xiaoyou_journal_list",
  "xiaoyou_journal_get",
  "xiaoyou_journal_update",
  "xiaoyou_journal_delete",
  // 7 knowledge
  "xiaoyou_knowledge_create",
  "xiaoyou_knowledge_update",
  "xiaoyou_knowledge_delete",
  "xiaoyou_knowledge_list",
  "xiaoyou_knowledge_get",
  "xiaoyou_knowledge_search",
  "xiaoyou_knowledge_history",
  // 3 session
  "xiaoyou_session_create",
  "xiaoyou_session_list",
  "xiaoyou_session_archive",
];

// ============== 1. 静态 - 2 文件全部存在 ==============

describe("[1] 静态 - 2 文件全部存在 (D-12 阶段 3 续 xiaoyou/agent-tools 拆分)", () => {
  test("2 个文件都存在 (agent-tools.ts + agent-tools-defs.ts)", () => {
    for (const f of TWO_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-agent-tools-original.ts.bak 存在", () => {
    assert.ok(existsSync(BACKUP), `${BACKUP} 不存在 (拆前必须备份)`);
  });
});

// ============== 2. 静态 - 总行数 <= 1400 ==============

describe("[2] 静态 - 2 文件总行数 ≤ 1400 (跟原 1331 接近, 缩 -1% ~ +5%)", () => {
  test("总行数 <= 1400", () => {
    let total = 0;
    for (const f of TWO_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      total += content.split("\n").length;
    }
    assert.ok(total > 1300, `总行数 ${total} 应 > 1300 (跟原 1331 接近)`);
    assert.ok(total <= 1400, `总行数 ${total} 应 <= 1400 (增量 < 6%)`);
  });

  test("agent-tools.ts 主入口 ≤ 100 行 (re-export + setToolContext + getToolDisplayName)", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[0]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 100, `agent-tools.ts ${lines} 行 应 <= 100`);
  });

  test("agent-tools-defs.ts ≤ 1330 行 (28 tool TypeBox defs + ALL_AGENT_TOOLS)", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[1]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 1330, `agent-tools-defs.ts ${lines} 行 应 <= 1330`);
  });
});

// ============== 3. 静态 - agent-tools.ts 主入口结构 ==============

describe("[3] 静态 - agent-tools.ts 主入口结构 (re-export + setToolContext)", () => {
  test("主入口 re-export ALL_AGENT_TOOLS from agent-tools-defs", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[0]), "utf-8");
    assert.ok(content.includes("export { ALL_AGENT_TOOLS } from \"./agent-tools-defs.ts\""), "缺 re-export ALL_AGENT_TOOLS");
  });

  test("主入口 re-export getToolDisplayName from tools", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[0]), "utf-8");
    assert.ok(content.includes("export { getToolDisplayName } from \"./tools.ts\""), "缺 re-export getToolDisplayName");
  });

  test("主入口 export setToolContext (ToolContext 注入函数)", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[0]), "utf-8");
    assert.ok(content.includes("export function setToolContext"), "缺 export setToolContext");
    assert.ok(content.includes("__xiaoyouToolCtx"), "缺 __xiaoyouToolCtx 注入");
  });

  test("主入口 import type ToolContext from tool-wrapper", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[0]), "utf-8");
    assert.ok(content.includes("import type { ToolContext } from \"./tool-wrapper.ts\""), "缺 import type ToolContext from tool-wrapper");
  });
});

// ============== 4. 静态 - agent-tools-defs.ts 28 tool + ALL_AGENT_TOOLS ==============

describe("[4] 静态 - agent-tools-defs.ts 28 tool 定义 + ALL_AGENT_TOOLS", () => {
  test("defs.ts import TypeBox + AgentTool 类型 + tool-wrapper", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[1]), "utf-8");
    assert.ok(content.includes("import { Type } from \"typebox\""), "缺 import Type from typebox");
    assert.ok(content.includes("import type { AgentTool } from \"@earendil-works/pi-agent-core\""), "缺 import AgentTool");
    assert.ok(content.includes("import { executeToolSafe"), "缺 import executeToolSafe from tool-wrapper");
    assert.ok(content.includes("type ToolContext"), "缺 type ToolContext");
  });

  test("defs.ts 含 28 tool 定义 + ALL_AGENT_TOOLS 数组", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[1]), "utf-8");
    // 4 基础
    assert.ok(content.includes("const getStageAdviceTool: AgentTool"), "缺 getStageAdviceTool");
    assert.ok(content.includes("const addCommunicationTool: AgentTool"), "缺 addCommunicationTool");
    // 7 飞书
    assert.ok(content.includes("const xiaoyouFeishuTaskCompleteTool: AgentTool"), "缺 xiaoyouFeishuTaskCompleteTool");
    // 2 LLM 监控 (M2-4 Smart Failover, admin only)
    assert.ok(content.includes("const xiaoyouLlmStatusTool: AgentTool"), "缺 xiaoyouLlmStatusTool (M2-4 admin only)");
    assert.ok(content.includes("const xiaoyouLlmTestTool: AgentTool"), "缺 xiaoyouLlmTestTool (M2-4 admin only)");
    // 5 journal
    assert.ok(content.includes("const xiaoyouJournalCreateTool: AgentTool"), "缺 xiaoyouJournalCreateTool");
    // 7 knowledge
    assert.ok(content.includes("const xiaoyouKnowledgeHistoryTool: AgentTool"), "缺 xiaoyouKnowledgeHistoryTool");
    // 3 session
    assert.ok(content.includes("const xiaoyouSessionArchiveTool: AgentTool"), "缺 xiaoyouSessionArchiveTool");
    // ALL_AGENT_TOOLS
    assert.ok(content.includes("export const ALL_AGENT_TOOLS: AgentTool[]"), "缺 ALL_AGENT_TOOLS 数组");
  });

  test("defs.ts 含 toolResultToAgent (SafeToolResult → AgentToolResult)", () => {
    const content = readFileSync(join(ROOT, TWO_FILES[1]), "utf-8");
    assert.ok(content.includes("function toolResultToAgent"), "缺 toolResultToAgent helper");
    assert.ok(content.includes("SafeToolResult"), "缺 SafeToolResult 引用");
    assert.ok(content.includes("retryable: result.retryable"), "缺 retryable 字段");
  });
});

// ============== 5. 静态 - 0 emoji + 2 个 importer 路径完全不变 ==============

describe("[5] 静态 - 0 emoji + 2 个 importer 路径完全不变 (向后兼容)", () => {
  test("2 文件都不含 emoji 字符", () => {
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{1F600}-\u{1F64F}\u{2600}-\u{27BF}]/u;
    for (const f of TWO_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      const match = content.match(emojiRegex);
      assert.equal(match, null, `${f} 含 emoji: ${match?.[0]}`);
    }
  });

  test("2 个 importer 文件全部存在 + 走 @/lib/xiaoyou/agent-tools 或 ./agent-tools", () => {
    const chatRoute = readFileSync(join(ROOT, IMPORTERS[0]), "utf-8");
    assert.ok(chatRoute.includes("from \"@/lib/xiaoyou/agent-tools\""), `${IMPORTERS[0]} 应 import from "@/lib/xiaoyou/agent-tools"`);
    const agentTs = readFileSync(join(ROOT, IMPORTERS[1]), "utf-8");
    assert.ok(agentTs.includes("from \"./agent-tools.ts\""), `${IMPORTERS[1]} 应 import from "./agent-tools.ts"`);
  });
});

// ============== 6. jiti - 2 文件能加载 ==============

describe("[6] jiti - 2 文件全部能 jiti 加载 (无 syntax error, 0 LLM 调用)", () => {
  test("agent-tools.ts 主入口 jiti 加载成功", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    assert.ok(mod, "agent-tools.ts jiti 加载失败");
    assert.equal(typeof mod.ALL_AGENT_TOOLS, "object", "ALL_AGENT_TOOLS 不是 object");
    assert.equal(typeof mod.setToolContext, "function", "setToolContext 不是 function");
    assert.equal(typeof mod.getToolDisplayName, "function", "getToolDisplayName 不是 function (透传失败)");
  });

  test("agent-tools-defs.ts jiti 加载成功", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/agent-tools-defs.ts"));
    assert.ok(mod, "agent-tools-defs.ts jiti 加载失败");
    assert.equal(typeof mod.ALL_AGENT_TOOLS, "object", "ALL_AGENT_TOOLS 不是 object");
  });
});

// ============== 7. jiti - ALL_AGENT_TOOLS 28 tool name ==============

describe("[7] jiti - ALL_AGENT_TOOLS 含 28 tool name (跟决策规划完全一致)", () => {
  test("ALL_AGENT_TOOLS 长度 === 28", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    assert.equal(mod.ALL_AGENT_TOOLS.length, 28, `ALL_AGENT_TOOLS 长度 ${mod.ALL_AGENT_TOOLS.length} 应 === 28`);
  });

  test("28 tool function name 全部在 ALL_AGENT_TOOLS", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    const names = mod.ALL_AGENT_TOOLS.map((t) => t.name);
    for (const expected of EXPECTED_28_TOOLS) {
      assert.ok(names.includes(expected), `ALL_AGENT_TOOLS 缺 ${expected}`);
    }
  });

  test("28 tool 全部是 TypeBox AgentTool (有 name + label + description + parameters)", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    for (const tool of mod.ALL_AGENT_TOOLS) {
      assert.equal(typeof tool.name, "string", `tool ${tool.name} 缺 name`);
      assert.equal(typeof tool.label, "string", `tool ${tool.name} 缺 label`);
      assert.equal(typeof tool.description, "string", `tool ${tool.name} 缺 description`);
      assert.ok(tool.parameters, `tool ${tool.name} 缺 parameters (TypeBox)`);
    }
  });
});

// ============== 8. jiti - setToolContext 注入到 globalThis ==============

describe("[8] jiti - setToolContext 注入到 globalThis.__xiaoyouToolCtx", () => {
  test("setToolContext 注入 ctx 到 globalThis.__xiaoyouToolCtx", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    const testCtx = { user: { id: "u-1", role: "admin" }, candidateId: "c-test" };
    mod.setToolContext(testCtx);
    const globalCtx = globalThis.__xiaoyouToolCtx;
    assert.deepEqual(globalCtx, testCtx, "__xiaoyouToolCtx 应等于注入的 ctx");
    // 清理
    delete globalThis.__xiaoyouToolCtx;
  });
});

// ============== 9. jiti - getToolDisplayName 透传 (跟 tools.ts 一致) ==============

describe("[9] jiti - getToolDisplayName 透传验证 (跟 tools.ts 完全一致)", () => {
  test("getToolDisplayName 26 tool 中文名映射 (跟 tools.ts 一致)", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    // 跟 tools.ts 一样 (4 基础 + 5 journal + 3 session + 7 knowledge + 7 feishu = 26)
    assert.equal(mod.getToolDisplayName("get_stage_advice"), "stage 推进建议");
    assert.equal(mod.getToolDisplayName("add_communication"), "加沟通记录");
    assert.equal(mod.getToolDisplayName("xiaoyou_journal_create"), "创建随手记");
    assert.equal(mod.getToolDisplayName("xiaoyou_session_archive"), "归档会话");
    assert.equal(mod.getToolDisplayName("xiaoyou_knowledge_history"), "知识历史");
    assert.equal(mod.getToolDisplayName("xiaoyou_feishu_task_complete"), "飞书任务完成");
  });

  test("getToolDisplayName 跟 tools.ts 主入口返完全相同结果 (透传验证)", () => {
    const modAgent = jiti(join(ROOT, "src/lib/xiaoyou/agent-tools.ts"));
    const modTools = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    for (const name of EXPECTED_28_TOOLS.slice(0, 26)) { // 前 26 个跟 tools.ts 重叠
      const r1 = modAgent.getToolDisplayName(name);
      const r2 = modTools.getToolDisplayName(name);
      assert.equal(r1, r2, `getToolDisplayName('${name}') 透传不一致: agent=${r1} tools=${r2}`);
    }
  });
});

// ============== 10. jiti - 2 个 importer 文件 路径解析正确 ==============

describe("[10] jiti - 2 个 importer 文件能正常 jiti 加载 (向后兼容验证)", () => {
  test("src/lib/xiaoyou/agent.ts 能 jiti 加载 (import ALL_AGENT_TOOLS + setToolContext)", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/agent.ts"));
    assert.ok(mod, "agent.ts jiti 加载失败 (向后兼容破坏!)");
  });

  test("2 个 importer 路径完全不变 (跟原文件 grep 一致)", () => {
    // 跟 grep "from ['\"]@/lib/xiaoyou/agent-tools['\"]" 一致
    const chatRoute = readFileSync(join(ROOT, IMPORTERS[0]), "utf-8");
    assert.ok(chatRoute.includes("from \"@/lib/xiaoyou/agent-tools\""), "chat/route.ts 路径变了!");
    const agentTs = readFileSync(join(ROOT, IMPORTERS[1]), "utf-8");
    assert.ok(agentTs.includes("from \"./agent-tools.ts\""), "agent.ts 路径变了!");
  });
});
