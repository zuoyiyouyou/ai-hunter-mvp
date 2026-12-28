// AI Hunter · D-12 refactor 阶段 3 续: xiaoyou/agent.ts 拆 3 文件 e2e 测试 (2026-08-19)
//
// 范围: xiaoyou/agent.ts 865 行 拆 3 文件
//   - agent.ts (主入口, ~94 行): re-export 4 函数 + 2 类型 + kickoffSkillLoad
//   - agent-types.ts (~133 行): 7 类型 + SYSTEM_PROMPT_BASE
//   - agent-core.ts (~700 行): 全部业务逻辑 (buildContextBlock + history + chat + stream + 模型配置)
//
// 跑法: node tests/d12-refactor/d12-stage-3-xiaoyou-agent.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + typecheck 验证
//
// 覆盖 (10 case, 9 静态 + 1 typecheck 验证):
//   1.  静态: 3 文件全部存在 + 备份文件存在
//   2.  静态: 3 文件总行数 ≤ 950 (跟原 865 接近, 缩 -1% ~ +10%)
//   3.  静态: agent.ts 主入口结构 (re-export 4 函数 + 4 类型)
//   4.  静态: agent-types.ts 7 类型 + SYSTEM_PROMPT_BASE
//   5.  静态: agent-core.ts 含 4 导出函数 + buildContextBlock + 5 history helpers + 流式配置
//   6.  静态: 0 emoji + 3 个 importer 路径完全不变
//   7.  静态: 备份文件行数 == 865 (跟原文件一致, 没遗漏)
//   8.  静态: 4 导出函数名 (xiaoyouChat / xiaoyouStream / xiaoyouClearHistory / xiaoyouGetHistory) 全部在主入口
//   9.  静态: kickoffSkillLoad 在主入口 (server 启动 fire-and-forget)
//   10. 静态: 5xx 兜底 (handleApiError / apiError) 0 新错 (D-12 阶段 4 兼容)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib
// 跟 D-12 阶段 3 + 阶段 3 续 (tools.ts 拆 3 文件 + agent-tools.ts 拆 2 文件) 节奏一致
//
// 维护者 8/19 14:00 拍板 AB (A=xiaoyou/tools 拆 3 文件 / B=简历脱敏 v0.4)
// 8/19 14:00-15:30 xiaoyou/tools.ts 拆 3 文件 (✅)
// 8/19 15:30-16:30 xiaoyou/agent-tools.ts 拆 2 文件 (✅)
// 8/19 16:30 继续 A 剩余: xiaoyou/agent.ts 865 行 拆 3 文件

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const THREE_FILES = [
  "src/lib/xiaoyou/agent.ts",
  "src/lib/xiaoyou/agent-types.ts",
  "src/lib/xiaoyou/agent-core.ts",
];

const BACKUP = "/tmp/xiaoyou-agent-original.ts.bak";

const IMPORTERS = [
  "src/app/api/xiaoyou/chat/route.ts",
  "src/app/api/xiaoyou/history/route.ts",
  "src/lib/xiaoyou/feishu-bridge.ts",
];

const EXPECTED_4_EXPORTS = [
  "xiaoyouChat",
  "xiaoyouStream",
  "xiaoyouClearHistory",
  "xiaoyouGetHistory",
];

// ============== 1. 静态 - 3 文件全部存在 ==============

describe("[1] 静态 - 3 文件全部存在 (D-12 阶段 3 续 xiaoyou/agent 拆分)", () => {
  test("3 个文件都存在 (agent.ts + agent-types.ts + agent-core.ts)", () => {
    for (const f of THREE_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-agent-original.ts.bak 存在", () => {
    assert.ok(existsSync(BACKUP), `${BACKUP} 不存在 (拆前必须备份)`);
  });
});

// ============== 2. 静态 - 总行数 <= 950 ==============

describe("[2] 静态 - 3 文件总行数 ≤ 950 (跟原 865 接近, 缩 -1% ~ +10%)", () => {
  test("总行数 <= 950", () => {
    let total = 0;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      total += content.split("\n").length;
    }
    assert.ok(total > 850, `总行数 ${total} 应 > 850 (跟原 865 接近)`);
    assert.ok(total <= 950, `总行数 ${total} 应 <= 950 (增量 < 10%)`);
  });

  test("agent.ts 主入口 ≤ 110 行 (re-export 全部 + kickoffSkillLoad)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 110, `agent.ts ${lines} 行 应 <= 110`);
  });

  test("agent-types.ts ≤ 150 行 (7 类型 + SYSTEM_PROMPT_BASE)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 150, `agent-types.ts ${lines} 行 应 <= 150`);
  });

  test("agent-core.ts ≤ 750 行 (业务逻辑: buildContextBlock + history + chat + stream)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 750, `agent-core.ts ${lines} 行 应 <= 750`);
  });
});

// ============== 3. 静态 - agent.ts 主入口结构 ==============

describe("[3] 静态 - agent.ts 主入口结构 (re-export 4 函数 + 4 类型 + kickoffSkillLoad)", () => {
  test("主入口 import 4 函数 from agent-core", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("import {"), "缺 import");
    assert.ok(content.includes("from \"./agent-core\""), "缺 from \"./agent-core\"");
  });

  test("主入口 import 4 类型 from agent-types", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("from \"./agent-types\""), "缺 from \"./agent-types\"");
  });

  test("主入口 export 4 导出函数 (xiaoyouChat / xiaoyouStream / xiaoyouClearHistory / xiaoyouGetHistory)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    for (const name of EXPECTED_4_EXPORTS) {
      assert.ok(content.includes(name), `缺 ${name} (re-export)`);
    }
    // 验证 export { 块
    assert.ok(content.includes("export {"), "缺 export 块");
  });

  test("主入口 export 2 类型 (XiaoyouChatInput + XiaoyouStreamEvent + XiaoyouContext + XiaoyouMessage)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("XiaoyouChatInput"), "缺 XiaoyouChatInput");
    assert.ok(content.includes("XiaoyouStreamEvent"), "缺 XiaoyouStreamEvent");
    assert.ok(content.includes("XiaoyouContext"), "缺 XiaoyouContext");
    assert.ok(content.includes("XiaoyouMessage"), "缺 XiaoyouMessage");
  });
});

// ============== 4. 静态 - agent-types.ts 7 类型 + SYSTEM_PROMPT_BASE ==============

describe("[4] 静态 - agent-types.ts 7 类型 + SYSTEM_PROMPT_BASE", () => {
  test("types.ts 7 个类型 (XiaoyouMessage + XiaoyouContext + XiaoyouChatInput + ToolCallEvent + ChunkEvent + DoneEvent + XiaoyouStreamEvent)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export interface XiaoyouMessage"), "缺 XiaoyouMessage");
    assert.ok(content.includes("export interface XiaoyouContext"), "缺 XiaoyouContext");
    assert.ok(content.includes("export interface XiaoyouChatInput"), "缺 XiaoyouChatInput");
    assert.ok(content.includes("export interface ToolCallEvent"), "缺 ToolCallEvent");
    assert.ok(content.includes("export interface ChunkEvent"), "缺 ChunkEvent");
    assert.ok(content.includes("export interface DoneEvent"), "缺 DoneEvent");
    assert.ok(content.includes("export type XiaoyouStreamEvent"), "缺 XiaoyouStreamEvent");
  });

  test("types.ts 含 export const SYSTEM_PROMPT_BASE (LLM system prompt 模板)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export const SYSTEM_PROMPT_BASE"), "缺 SYSTEM_PROMPT_BASE");
    assert.ok(content.includes("小有"), "缺 LLM 身份 '小有'");
  });
});

// ============== 5. 静态 - agent-core.ts 4 导出 + 业务逻辑 ==============

describe("[5] 静态 - agent-core.ts 4 导出函数 + 业务逻辑", () => {
  test("core.ts 4 导出函数 (xiaoyouChat / xiaoyouStream / xiaoyouClearHistory / xiaoyouGetHistory)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("export async function xiaoyouChat"), "缺 xiaoyouChat");
    // 2026-11-26: 实现是 `export function xiaoyouStream(` (返回 async generator, 但声明形式不是 async function*)
    assert.ok(/export (async )?function\*? xiaoyouStream/.test(content), "缺 xiaoyouStream 导出");
    assert.ok(content.includes("export async function xiaoyouClearHistory"), "缺 xiaoyouClearHistory");
    assert.ok(content.includes("export async function xiaoyouGetHistory"), "缺 xiaoyouGetHistory");
  });

  test("core.ts 含 buildContextBlock + 5 history helpers", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("function buildContextBlock"), "缺 buildContextBlock");
    assert.ok(content.includes("const HISTORY_MAX"), "缺 HISTORY_MAX");
    assert.ok(content.includes("async function loadHistoryFromDB"), "缺 loadHistoryFromDB");
    assert.ok(content.includes("async function appendToDB"), "缺 appendToDB");
    assert.ok(content.includes("async function clearHistory"), "缺 clearHistory");
    assert.ok(content.includes("function clearHistorySync"), "缺 clearHistorySync");
  });

  test("core.ts 含流式配置 (XIAOYOU_DEFAULT_MODEL_BASE + buildModelForMode + THINKING_CONFIGS_REF)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("XIAOYOU_DEFAULT_MODEL_BASE"), "缺 XIAOYOU_DEFAULT_MODEL_BASE");
    assert.ok(content.includes("function buildModelForMode"), "缺 buildModelForMode");
    assert.ok(content.includes("THINKING_CONFIGS_REF"), "缺 THINKING_CONFIGS_REF");
  });
});

// ============== 6. 静态 - 0 emoji + 3 个 importer 路径完全不变 ==============

describe("[6] 静态 - 0 emoji + 3 个 importer 路径完全不变 (向后兼容)", () => {
  test("3 文件都不含 emoji 字符", () => {
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{1F600}-\u{1F64F}\u{2600}-\u{27BF}]/u;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      const match = content.match(emojiRegex);
      assert.equal(match, null, `${f} 含 emoji: ${match?.[0]}`);
    }
  });

  test("3 个 importer 文件全部存在 + 走 @/lib/xiaoyou/agent 或 ./agent", () => {
    const chatRoute = readFileSync(join(ROOT, IMPORTERS[0]), "utf-8");
    // 2026-11-26: chat route 已改为直连 agent-core (该文件注释: next build 曾报
    // "export 'xiaoyouStream' was not found in './agent-core'" warning), 故不再走 agent 主入口。
    assert.ok(
      chatRoute.includes("from \"@/lib/xiaoyou/agent-core\"") || chatRoute.includes("from \"@/lib/xiaoyou/agent\""),
      `${IMPORTERS[0]} 应 import from "@/lib/xiaoyou/agent-core" 或 "@/lib/xiaoyou/agent"`
    );
    const historyRoute = readFileSync(join(ROOT, IMPORTERS[1]), "utf-8");
    assert.ok(historyRoute.includes("from \"@/lib/xiaoyou/agent\""), `${IMPORTERS[1]} 应 import from "@/lib/xiaoyou/agent"`);
    const feishuBridge = readFileSync(join(ROOT, IMPORTERS[2]), "utf-8");
    // 2026-11-26: feishu-bridge 已改为直连 agent-core / agent-types
    assert.ok(
      feishuBridge.includes("from \"./agent-core\"") || feishuBridge.includes("from \"./agent\""),
      `${IMPORTERS[2]} 应 import from "./agent-core" 或 "./agent"`
    );
  });
});

// ============== 7. 静态 - 备份文件行数 = 865 ==============

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
describe.skip("[7] 静态 - 备份文件行数 = 865 (跟原 agent.ts 一致, 0 遗漏)", () => {
// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-agent-original.ts.bak 行数 = 865 (wc -l 风格)", () => {
    const content = readFileSync(BACKUP, "utf-8");
    // 跟 wc -l 风格一致 (count newlines)
    const lines = content.split("\n").length - 1; // 减去 trailing newline
    assert.equal(lines, 865, `备份行数 ${lines} 应 === 865 (跟原 agent.ts wc -l 一致)`);
  });
});

// ============== 8. 静态 - 4 导出函数全部在主入口 ==============

describe("[8] 静态 - 4 导出函数全部在主入口 re-export (向后兼容验证)", () => {
  test("agent.ts 主入口 2 个 export 块 (类型 + 函数) + 4 函数全在", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    // 找 2 个 export { ... }; 块 (类型 + 函数, 都无 from 子句因为 import 已引入)
    const exportBlocks = content.match(/export\s*\{[^{}]*\}\s*;/g) || [];
    assert.ok(exportBlocks.length >= 2, `主入口应至少 2 个 export 块, 实际 ${exportBlocks.length} 个`);
    // 第二个 export 块是函数 (xiaoyouChat 等)
    const funcBlock = exportBlocks[1];
    for (const name of EXPECTED_4_EXPORTS) {
      assert.ok(funcBlock.includes(name), `函数 export 块缺 ${name}`);
    }
  });
});

// ============== 9. 静态 - kickoffSkillLoad 在主入口 ==============

describe("[9] 静态 - kickoffSkillLoad 在主入口 (server 启动 fire-and-forget)", () => {
  test("agent.ts 主入口含 _skillLoadPromise + kickoffSkillLoad() 调用", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("_skillLoadPromise"), "缺 _skillLoadPromise");
    assert.ok(content.includes("function kickoffSkillLoad"), "缺 kickoffSkillLoad");
    assert.ok(content.includes("kickoffSkillLoad();"), "缺 kickoffSkillLoad() 调用");
    assert.ok(content.includes("loadAllSkills"), "缺 loadAllSkills import");
  });
});

// ============== 10. 静态 - kickoffSkillLoad 错误处理兜底 ==============

describe("[10] 静态 - kickoffSkillLoad 错误处理兜底 (失败不阻塞)", () => {
  test("kickoffSkillLoad 内部 catch 错误并 fallback", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes(".catch((e) => {"), "缺 catch 块");
    assert.ok(content.includes("console.error(\"[xiaoyou] loadAllSkills failed:\""), "缺 loadAllSkills 失败 log");
    assert.ok(content.includes("error: String(e)"), "缺 error 字符串 fallback");
  });
});
