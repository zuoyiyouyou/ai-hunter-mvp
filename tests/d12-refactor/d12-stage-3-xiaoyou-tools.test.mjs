// AI Hunter · D-12 refactor 阶段 3 续: xiaoyou/tools.ts 拆 3 文件 e2e 测试 (2026-08-19)
//
// 范围: xiaoyou/tools.ts 2136 行 拆 3 文件
//   - tools.ts (主入口, re-export + executeTool + getToolDisplayName, ~125 行)
//   - tools-types.ts (types + 26 tool schema + ALL_TOOLS + TOOL_NAMES, ~675 行)
//   - tools-handlers.ts (26 handler + 2 classify + 2 鉴权 + TOOL_HANDLERS, ~1099 行)
//
// 跑法: node tests/d12-refactor/d12-stage-3-xiaoyou-tools.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + jiti 函数实测
//
// 覆盖 (12 case, 8 静态 + 4 jiti):
//   1.  静态: 3 文件全部存在
//   2.  静态: 3 文件总行数 ≤ 2100 (跟原 2136 接近, 缩 -2% ~ +0%)
//   3.  静态: tools.ts 主入口 import + re-export 全部
//   4.  静态: tools-types.ts 含 ToolDefinition + ToolResult + ToolContext + 26 tool schema + ALL_TOOLS + TOOL_NAMES
//   5.  静态: tools-handlers.ts 含 26 handler + 2 classify + 2 鉴权 + TOOL_HANDLERS
//   6.  静态: 0 emoji (维护者 7/30 拍板)
//   7.  静态: 5 个 import tools.ts 的文件 0 新错
//   8.  静态: 备份文件 /tmp/xiaoyou-tools-original.ts.bak 存在
//   9.  jiti: 3 文件全部能 jiti 加载 (无 syntax error, 0 LLM 调用)
//   10. jiti: ALL_TOOLS 含 26 tool function name
//   11. jiti: TOOL_HANDLERS 含 26 tool handler 路由
//   12. jiti: executeTool unknown_tool 路由 + args JSON parse 错误处理
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// 跟 D-12 阶段 3 post-hire e2e 节奏一致
//
// 维护者 8/19 13:50 拍板 AB (D-12 阶段 3 续 + 简历脱敏 v0.4)
// 8/19 14:00 开 xiaoyou/tools.ts 拆分, 跟 post-hire.ts 5 文件拆节奏一致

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

const THREE_FILES = [
  "src/lib/xiaoyou/tools.ts",
  "src/lib/xiaoyou/tools-types.ts",
  "src/lib/xiaoyou/tools-handlers.ts",
];

const BACKUP = "/tmp/xiaoyou-tools-original.ts.bak";

const IMPORTERS = [
  "src/lib/xiaoyou/tool-wrapper.ts",
  // 2026-11-26: D-12 之后 xiaoyou 又拆了两次, 对 "./tools" 的 import 随之搬家 ——
  //   agent.ts          → agent-core.ts            (agent.ts 拆 3 文件)
  //   knowledge-base.ts → knowledge-base-handlers.ts (knowledge-base.ts 拆 types+handlers)
  //   journal.ts        → journal-core.ts          (journal.ts 拆 types+core)
  // 名单按"当前真实 import ./tools 的文件"维护, 否则拆分后会逐个失效。
  "src/lib/xiaoyou/agent-core.ts",
  "src/lib/xiaoyou/session.ts",
  "src/lib/xiaoyou/knowledge-base-handlers.ts",
  "src/lib/xiaoyou/journal-core.ts",
];

// 26 tool function name (跟 ALL_TOOLS 完全一致, 跟决策规划对应)
const EXPECTED_TOOLS = [
  "get_stage_advice",
  "list_calendar_events",
  "generate_followup_plan",
  "add_communication",
  // 5 journal
  "xiaoyou_journal_create",
  "xiaoyou_journal_list",
  "xiaoyou_journal_get",
  "xiaoyou_journal_update",
  "xiaoyou_journal_delete",
  // 7 knowledge
  "xiaoyou_knowledge_create",
  "xiaoyou_knowledge_update",
  "xiaoyou_knowledge_list",
  "xiaoyou_knowledge_get",
  "xiaoyou_knowledge_search",
  "xiaoyou_knowledge_delete",
  "xiaoyou_knowledge_history",
  // 7 feishu
  "xiaoyou_feishu_approval_list",
  "xiaoyou_feishu_approval_action",
  "xiaoyou_feishu_contact_resolve",
  "xiaoyou_feishu_task_create",
  "xiaoyou_feishu_task_update",
  "xiaoyou_feishu_task_list",
  "xiaoyou_feishu_task_complete",
  // 3 session
  "xiaoyou_session_create",
  "xiaoyou_session_list",
  "xiaoyou_session_archive",
  // 1 mmx search (2026-11-26 新增)
  "xiaoyou_mmx_search",
];

// ============== 1. 静态 - 3 文件全部存在 ==============

describe("[1] 静态 - 3 文件全部存在 (D-12 阶段 3 续 xiaoyou/tools 拆分)", () => {
  test("3 个文件都存在 (tools.ts + tools-types.ts + tools-handlers.ts)", () => {
    for (const f of THREE_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-tools-original.ts.bak 存在", () => {
    assert.ok(existsSync(BACKUP), `${BACKUP} 不存在 (拆前必须备份)`);
  });
});

// ============== 2. 静态 - 总行数 <= 2100 ==============

describe("[2] 静态 - 3 文件总行数 ≤ 2100 (跟原 2136 接近, 缩 -2% ~ +0%)", () => {
  test("总行数 <= 2100", () => {
    let total = 0;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      total += content.split("\n").length;
    }
    assert.ok(total > 1700, `总行数 ${total} 应 > 1700 (拆分后略缩)`);
    assert.ok(total <= 2100, `总行数 ${total} 应 <= 2100 (跟原 2136 接近, 增量 < 0%)`);
  });

  test("tools.ts 主入口 ≤ 150 行 (re-export + executeTool + getToolDisplayName)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 150, `tools.ts ${lines} 行 应 <= 150`);
  });

  test("tools-types.ts ≤ 750 行 (types + tool schema + ALL_TOOLS + TOOL_NAMES)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    const lines = content.split("\n").length;
    // 2026-11-26: 原上限 700 是按 26 tool schema 定的, 加了 xiaoyou_mmx_search 后实际 710 行,
    // 而该文件自己的头注释就写着 "~960 行" ⇒ 上限随 tool 数量演进调整, 仍远低于原设计量级。
    assert.ok(lines <= 750, `tools-types.ts ${lines} 行 应 <= 750`);
  });

  test("tools-handlers.ts ≤ 1150 行 (26 handler + 2 classify + 2 鉴权 + TOOL_HANDLERS)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 1150, `tools-handlers.ts ${lines} 行 应 <= 1150`);
  });
});

// ============== 3. 静态 - tools.ts 主入口结构 ==============

describe("[3] 静态 - tools.ts 主入口结构 (re-export + executeTool + getToolDisplayName)", () => {
  test("主入口 import 从 tools-types (ToolDefinition + ToolResult + ToolContext + ALL_TOOLS + TOOL_NAMES)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("from \"./tools-types\""), "缺少 import from \"./tools-types\"");
    assert.ok(content.includes("ToolDefinition"), "缺 ToolDefinition");
    assert.ok(content.includes("ToolResult"), "缺 ToolResult");
    assert.ok(content.includes("ToolContext"), "缺 ToolContext");
    assert.ok(content.includes("ALL_TOOLS"), "缺 ALL_TOOLS");
    assert.ok(content.includes("TOOL_NAMES"), "缺 TOOL_NAMES");
  });

  test("主入口 import 从 tools-handlers (TOOL_HANDLERS + 2 鉴权)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("from \"./tools-handlers\""), "缺少 import from \"./tools-handlers\"");
    assert.ok(content.includes("TOOL_HANDLERS"), "缺 TOOL_HANDLERS");
    assert.ok(content.includes("isUserAuthorizedForCandidate"), "缺 isUserAuthorizedForCandidate");
    assert.ok(content.includes("isUserAuthorizedForProject"), "缺 isUserAuthorizedForProject");
  });

  test("主入口 export executeTool + getToolDisplayName", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("export async function executeTool"), "缺 export executeTool");
    assert.ok(content.includes("export function getToolDisplayName"), "缺 export getToolDisplayName");
  });
});

// ============== 4. 静态 - tools-types.ts 26 tool schema + ALL_TOOLS ==============

describe("[4] 静态 - tools-types.ts 26 tool schema + ALL_TOOLS + TOOL_NAMES", () => {
  test("types.ts 含 ToolDefinition / ToolResult / ToolContext 类型定义", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export interface ToolDefinition"), "缺 ToolDefinition interface");
    assert.ok(content.includes("export type ToolResult"), "缺 ToolResult type");
    assert.ok(content.includes("export interface ToolContext"), "缺 ToolContext interface");
  });

  test("types.ts 含 export const ALL_TOOLS + TOOL_NAMES", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export const ALL_TOOLS"), "缺 ALL_TOOLS");
    assert.ok(content.includes("export const TOOL_NAMES"), "缺 TOOL_NAMES");
  });

  test("types.ts 含全部 tool schema 常量 (4 + 5 + 7 + 7 + 3 + 1 mmx)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    // 4 基础
    assert.ok(content.includes("GET_STAGE_ADVICE_TOOL"), "缺 GET_STAGE_ADVICE_TOOL");
    assert.ok(content.includes("LIST_CALENDAR_EVENTS_TOOL"), "缺 LIST_CALENDAR_EVENTS_TOOL");
    assert.ok(content.includes("GENERATE_FOLLOWUP_PLAN_TOOL"), "缺 GENERATE_FOLLOWUP_PLAN_TOOL");
    assert.ok(content.includes("ADD_COMMUNICATION_TOOL"), "缺 ADD_COMMUNICATION_TOOL");
    // 5 journal
    assert.ok(content.includes("XIAOYOU_JOURNAL_CREATE_TOOL"), "缺 XIAOYOU_JOURNAL_CREATE_TOOL");
    assert.ok(content.includes("XIAOYOU_JOURNAL_UPDATE_TOOL"), "缺 XIAOYOU_JOURNAL_UPDATE_TOOL");
    assert.ok(content.includes("XIAOYOU_JOURNAL_DELETE_TOOL"), "缺 XIAOYOU_JOURNAL_DELETE_TOOL");
    // 7 knowledge
    assert.ok(content.includes("XIAOYOU_KNOWLEDGE_CREATE_TOOL"), "缺 XIAOYOU_KNOWLEDGE_CREATE_TOOL");
    assert.ok(content.includes("XIAOYOU_KNOWLEDGE_HISTORY_TOOL"), "缺 XIAOYOU_KNOWLEDGE_HISTORY_TOOL");
    // 7 feishu
    assert.ok(content.includes("XIAOYOU_FEISHU_APPROVAL_LIST_TOOL"), "缺 XIAOYOU_FEISHU_APPROVAL_LIST_TOOL");
    assert.ok(content.includes("XIAOYOU_FEISHU_TASK_COMPLETE_TOOL"), "缺 XIAOYOU_FEISHU_TASK_COMPLETE_TOOL");
    // 3 session
    assert.ok(content.includes("XIAOYOU_SESSION_CREATE_TOOL"), "缺 XIAOYOU_SESSION_CREATE_TOOL");
    assert.ok(content.includes("XIAOYOU_SESSION_ARCHIVE_TOOL"), "缺 XIAOYOU_SESSION_ARCHIVE_TOOL");
    // 1 mmx search (2026-11-26 新增)
    assert.ok(content.includes("XIAOYOU_MMX_SEARCH_TOOL"), "缺 XIAOYOU_MMX_SEARCH_TOOL");
  });
});

// ============== 5. 静态 - tools-handlers.ts 26 handler + 2 classify + 2 鉴权 + TOOL_HANDLERS ==============

describe("[5] 静态 - tools-handlers.ts 26 handler + 2 classify + 2 鉴权 + TOOL_HANDLERS", () => {
  test("handlers.ts 含 2 鉴权 helper (isUserAuthorizedForCandidate + isUserAuthorizedForProject)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("export async function isUserAuthorizedForCandidate"), "缺 isUserAuthorizedForCandidate");
    assert.ok(content.includes("export async function isUserAuthorizedForProject"), "缺 isUserAuthorizedForProject");
  });

  test("handlers.ts 含全部 handle 函数 (跟 tool 1:1 对应)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    // 26 handle 函数
    for (const name of [
      "handleJournalCreate", "handleJournalList", "handleJournalGet", "handleJournalUpdate", "handleJournalDelete",
      "handleSessionCreate", "handleSessionList", "handleSessionArchive",
      "handleGetStageAdvice", "handleListCalendarEvents", "handleGenerateFollowupPlan", "handleAddCommunication",
      "handleFeishuApprovalList", "handleFeishuApprovalAction", "handleFeishuContactResolve",
      "handleFeishuTaskCreate", "handleFeishuTaskUpdate", "handleFeishuTaskList", "handleFeishuTaskComplete",
      "handleMmxSearch",
    ]) {
      assert.ok(content.includes(`async function ${name}`), `缺 ${name}`);
    }
  });

  test("handlers.ts 含 2 classify helper (classifyJournalError + classifySessionError)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("function classifyJournalError"), "缺 classifyJournalError");
    assert.ok(content.includes("function classifySessionError"), "缺 classifySessionError");
  });

  test("handlers.ts 含 export const TOOL_HANDLERS 路由表", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("export const TOOL_HANDLERS"), "缺 TOOL_HANDLERS 路由表");
    // 7 knowledge 走 executeKnowledgeTool 路由
    assert.ok(content.includes("executeKnowledgeTool(\"xiaoyou_knowledge_create\""), "缺 knowledge 路由到 executeKnowledgeTool");
  });
});

// ============== 6. 静态 - 0 emoji + 0 风格 ==============

describe("[6] 静态 - 0 emoji (维护者 7/30 拍板 AI 风反例)", () => {
  test("3 文件都不含 emoji 字符", () => {
    // 排除中文字符 (\u4e00-\u9fff)
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{1F600}-\u{1F64F}\u{2600}-\u{27BF}]/u;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      const match = content.match(emojiRegex);
      assert.equal(match, null, `${f} 含 emoji: ${match?.[0]}`);
    }
  });
});

// ============== 7. 静态 - 5 个 importer 文件 0 typecheck 错 ==============

describe("[7] 静态 - 5 个 importer 文件 0 typecheck 错 (向后兼容验证)", () => {
  test("5 个 importer 文件全部存在 + 含 from \"./tools\"", () => {
    for (const f of IMPORTERS) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      // 2026-11-26: agent.ts 拆 3 文件后, 对 "./tools" 的 import 落在 agent-core.ts (不再在 agent.ts)
      const importsTools =
        content.includes("from \"./tools\"") || content.includes("from \"./tools.ts\"");
      assert.ok(importsTools, `${f} 缺 from "./tools"`);
    }
  });
});

// ============== 8. jiti - 3 文件能加载 ==============

describe("[8] jiti - 3 文件全部能 jiti 加载 (无 syntax error, 0 LLM 调用)", () => {
  test("tools.ts 主入口 jiti 加载成功", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    assert.ok(mod, "tools.ts jiti 加载失败");
    assert.equal(typeof mod.executeTool, "function", "executeTool 不是 function");
    assert.equal(typeof mod.getToolDisplayName, "function", "getToolDisplayName 不是 function");
    assert.equal(typeof mod.ALL_TOOLS, "object", "ALL_TOOLS 不是 object");
    assert.equal(typeof mod.TOOL_HANDLERS, "object", "TOOL_HANDLERS 不是 object");
  });

  test("tools-types.ts jiti 加载成功", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools-types.ts"));
    assert.ok(mod, "tools-types.ts jiti 加载失败");
    assert.equal(typeof mod.ALL_TOOLS, "object", "ALL_TOOLS 不是 object");
  });

  test("tools-handlers.ts jiti 加载成功", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools-handlers.ts"));
    assert.ok(mod, "tools-handlers.ts jiti 加载失败");
    assert.equal(typeof mod.TOOL_HANDLERS, "object", "TOOL_HANDLERS 不是 object");
    assert.equal(typeof mod.isUserAuthorizedForCandidate, "function", "isUserAuthorizedForCandidate 不是 function");
    assert.equal(typeof mod.isUserAuthorizedForProject, "function", "isUserAuthorizedForProject 不是 function");
  });
});

// ============== 9. jiti - ALL_TOOLS 含 26 tool function name ==============

describe("[9] jiti - ALL_TOOLS 含 26 tool function name (跟决策规划完全一致)", () => {
  test("ALL_TOOLS 长度 === EXPECTED_TOOLS.length (当前 27)", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    assert.equal(mod.ALL_TOOLS.length, EXPECTED_TOOLS.length, `ALL_TOOLS 长度 ${mod.ALL_TOOLS.length} 应 === ${EXPECTED_TOOLS.length}`);
  });

  test("全部 tool function name 都在 ALL_TOOLS", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    const names = mod.ALL_TOOLS.map((t) => t.function.name);
    for (const expected of EXPECTED_TOOLS) {
      assert.ok(names.includes(expected), `ALL_TOOLS 缺 ${expected}`);
    }
  });

  test("TOOL_NAMES 长度 === ALL_TOOLS + 跟 ALL_TOOLS 一一对应", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    assert.equal(mod.TOOL_NAMES.length, mod.ALL_TOOLS.length, `TOOL_NAMES 长度 ${mod.TOOL_NAMES.length} 应 === ALL_TOOLS 长度 ${mod.ALL_TOOLS.length}`);
    const allNames = mod.ALL_TOOLS.map((t) => t.function.name);
    for (const name of mod.TOOL_NAMES) {
      assert.ok(allNames.includes(name), `TOOL_NAMES 含 ALL_TOOLS 缺的 ${name}`);
    }
  });
});

// ============== 10. jiti - TOOL_HANDLERS 26 个 handler 路由 ==============

describe("[10] jiti - TOOL_HANDLERS 含 26 tool handler 路由", () => {
  test("TOOL_HANDLERS 含全部 tool handler", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    for (const name of EXPECTED_TOOLS) {
      assert.equal(typeof mod.TOOL_HANDLERS[name], "function", `TOOL_HANDLERS[${name}] 不是 function`);
    }
  });

  test("TOOL_HANDLERS 长度 === EXPECTED_TOOLS.length (与 ALL_TOOLS 1:1)", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    assert.equal(Object.keys(mod.TOOL_HANDLERS).length, EXPECTED_TOOLS.length, `TOOL_HANDLERS keys 长度 ${Object.keys(mod.TOOL_HANDLERS).length} 应 === ${EXPECTED_TOOLS.length}`);
  });
});

// ============== 11. jiti - executeTool 路由测试 ==============

describe("[11] jiti - executeTool 路由测试 (unknown_tool + args JSON parse)", () => {
  test("executeTool 未知 tool 返 unknown_tool (不抛错)", async () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    const result = await mod.executeTool("unknown_tool_xxx", {}, { user: { id: "u-1", role: "admin" } });
    assert.equal(result.ok, false, "unknown tool 应返 ok:false");
    assert.equal(result.error, "unknown_tool", "error 应为 unknown_tool");
    assert.ok(result.message.includes("未知 tool"), "message 应含 '未知 tool'");
  });

  test("executeTool 字符串 args JSON 解析失败返 invalid_args_json", async () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    // 用 list_calendar_events 测 (不真调, 只测 args 解析)
    const result = await mod.executeTool("list_calendar_events", "{invalid json", { user: { id: "u-1", role: "admin" } });
    assert.equal(result.ok, false, "invalid JSON 应返 ok:false");
    assert.equal(result.error, "invalid_args_json", `error 应为 invalid_args_json, 实际 ${result.error}`);
  });

  test("executeTool 字符串 args JSON 解析成功 (走 handler, 但 handler 内部 missing_args)", async () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    // list_calendar_events 缺 start/end 必填 → handler 返 missing_args (不真调 listCalendarEvents)
    const result = await mod.executeTool("list_calendar_events", "{}", { user: { id: "u-1", role: "admin" } });
    assert.equal(result.ok, false, "缺必填应返 ok:false");
    assert.equal(result.error, "missing_args", `error 应为 missing_args, 实际 ${result.error}`);
  });
});

// ============== 12. jiti - getToolDisplayName 26 中文名映射 ==============

describe("[12] jiti - getToolDisplayName 26 tool 中文名映射", () => {
  test("getToolDisplayName 返 26 tool 中文名 (不返 toolName 原值)", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    // 4 基础
    assert.equal(mod.getToolDisplayName("get_stage_advice"), "stage 推进建议");
    assert.equal(mod.getToolDisplayName("list_calendar_events"), "飞书日历查询");
    assert.equal(mod.getToolDisplayName("generate_followup_plan"), "入职回访计划");
    assert.equal(mod.getToolDisplayName("add_communication"), "加沟通记录");
    // 5 journal
    assert.equal(mod.getToolDisplayName("xiaoyou_journal_create"), "创建随手记");
    assert.equal(mod.getToolDisplayName("xiaoyou_journal_delete"), "删随手记");
    // 3 session
    assert.equal(mod.getToolDisplayName("xiaoyou_session_archive"), "归档会话");
    // 7 feishu
    assert.equal(mod.getToolDisplayName("xiaoyou_feishu_task_complete"), "飞书任务完成");
    // 7 knowledge
    assert.equal(mod.getToolDisplayName("xiaoyou_knowledge_history"), "知识历史");
  });

  test("getToolDisplayName 未知 tool 返 toolName 原值 (fallback)", () => {
    const mod = jiti(join(ROOT, "src/lib/xiaoyou/tools.ts"));
    assert.equal(mod.getToolDisplayName("unknown_tool_xxx"), "unknown_tool_xxx", "未知 tool 应原值返回");
  });
});
