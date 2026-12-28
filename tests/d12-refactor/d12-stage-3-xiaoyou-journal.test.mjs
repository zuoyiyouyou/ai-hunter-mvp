// AI Hunter · D-12 refactor 阶段 3 续: xiaoyou/journal.ts 拆 3 文件 e2e 测试 (2026-08-19)
//
// 范围: xiaoyou/journal.ts 722 行 拆 3 文件 (本 worker 负责 1/4)
//   - journal.ts (主入口, ~80 行): re-export 全部
//   - journal-types.ts (~150 行): 7 类型 + NOTE_CATEGORIES + 1 测试 helper
//   - journal-core.ts (~620 行): 5 tool 业务 + checkNoteEditPermission + callWebSearch
//
// 跑法: node tests/d12-refactor/d12-stage-3-xiaoyou-journal.test.mjs
// 不依赖 Next dev 启动, 纯静态文件验证
//
// 覆盖 (8 case, 全静态):
//   1.  静态: 3 文件全部存在 + 备份文件存在
//   2.  静态: 3 文件总行数 ≤ 1000 (跟原 722 接近, 增量 < 40%)
//   3.  静态: journal.ts 主入口结构 (re-export 全部, ≤ 80 行, 2 export block)
//   4.  静态: journal-types.ts 7 类型 (1 type alias + 6 interface, 精确匹配)
//   5.  静态: journal-core.ts 5 tool + 2 helper (checkNoteEditPermission + callWebSearch) 全部存在
//   6.  静态: 0 emoji + 1 个 importer (tools-handlers.ts) 路径完全不变
//   7.  静态: 备份文件行数 = 722 (跟原 journal.ts 一致) + size >= 20000 字节
//   8.  静态: D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + 5 tool 实际有 export
//
// 铁律引用:
//   D-101: node 22 ESM 不支持 tsconfig paths alias @/lib
//   D-108: .mjs 不支持 TS 类型注释
//   D-111: JSDoc `/**` 必须在同一注释块内闭合 `*/`, 不闭合会吞掉后面整段代码
//
// 维护者 8/19 16:52 拍板 A 路线 4 文件并行拆分 (本文件: journal, 同期并行: daily-report/weekly-report/notebook)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const THREE_FILES = [
  "src/lib/xiaoyou/journal.ts",
  "src/lib/xiaoyou/journal-types.ts",
  "src/lib/xiaoyou/journal-core.ts",
];

const BACKUP = "/tmp/xiaoyou-journal-original.ts.bak";

const IMPORTERS = [
  "src/lib/xiaoyou/tools-handlers.ts",
];

const EXPECTED_TYPE_EXPORTS = [
  "NoteCategory",
  "CreateNoteInput",
  "ListNotesFilter",
  "UpdateNotePatch",
  "NoteView",
  "WebSearchResult",
  "WebSearchMeta",
];

const EXPECTED_TOOL_EXPORTS = [
  "createNote",
  "listNotes",
  "getNote",
  "updateNote",
  "deleteNote",
];

const EXPECTED_HELPER_EXPORTS = [
  "checkNoteEditPermission",
  "callWebSearch",
  "NOTE_CATEGORIES",
  "_getWebSearchPathForTest",
];

// ============== 1. 静态 - 3 文件全部存在 ==============

describe("[1] 静态 - 3 文件全部存在 (D-12 阶段 3 续 xiaoyou/journal 拆分)", () => {
  test("3 个文件都存在 (journal.ts + journal-types.ts + journal-core.ts)", () => {
    for (const f of THREE_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-journal-original.ts.bak 存在", () => {
    assert.ok(existsSync(BACKUP), `${BACKUP} 不存在 (拆前必须备份)`);
  });
});

// ============== 2. 静态 - 总行数 <= 1000 ==============

describe("[2] 静态 - 3 文件总行数 ≤ 1000 (跟原 722 接近, 增量 < 40%)", () => {
  test("总行数 <= 1000 (722 → 1000 增量 39%)", () => {
    let total = 0;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      total += content.split("\n").length;
    }
    assert.ok(total > 700, `总行数 ${total} 应 > 700 (跟原 722 接近)`);
    assert.ok(total <= 1000, `总行数 ${total} 应 <= 1000 (增量 < 40%)`);
  });

  test("journal.ts 主入口 ≤ 80 行 (re-export 全部 + 注释)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 80, `journal.ts ${lines} 行 应 <= 80 (D-12 阶段 3 续计划 ~80 行)`);
  });

  test("journal-types.ts ≤ 180 行 (7 类型 + NOTE_CATEGORIES + 1 test helper)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 180, `journal-types.ts ${lines} 行 应 <= 180 (计划 ~150)`);
  });

  test("journal-core.ts ≤ 700 行 (5 tool + 2 helper + 8 内部 utility)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 700, `journal-core.ts ${lines} 行 应 <= 700 (计划 ~620)`);
  });
});

// ============== 3. 静态 - journal.ts 主入口结构 ==============

describe("[3] 静态 - journal.ts 主入口结构 (re-export 全部, 2 export block)", () => {
  test("主入口 import from ./journal-types (7 类型 + NOTE_CATEGORIES + 1 test helper)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("import {"), "缺 import 块");
    assert.ok(content.includes("from \"./journal-types\""), "缺 from \"./journal-types\"");
    assert.ok(content.includes("NOTE_CATEGORIES"), "缺 NOTE_CATEGORIES import");
    assert.ok(content.includes("_getWebSearchPathForTest"), "缺 _getWebSearchPathForTest import");
    for (const t of EXPECTED_TYPE_EXPORTS) {
      assert.ok(content.includes(`type ${t}`), `缺 type ${t} import`);
    }
  });

  test("主入口 import from ./journal-core (5 tool + 2 helper)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("from \"./journal-core\""), "缺 from \"./journal-core\"");
    for (const name of [...EXPECTED_TOOL_EXPORTS, ...EXPECTED_HELPER_EXPORTS.slice(0, 2)]) {
      assert.ok(content.includes(name), `缺 ${name} (core 引用)`);
    }
  });

  test("主入口 export 全部 16 symbols (7 类型 + 1 常量 + 1 helper + 5 tool + 2 helper) - 2 export block", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    // 找 2 个 export 块
    const exportBlocks = content.match(/export\s*\{[^{}]*\}\s*;/g) || [];
    assert.ok(exportBlocks.length >= 2, `主入口应至少 2 个 export 块, 实际 ${exportBlocks.length} 个`);

    // 类型层 export 块 (第 1 个) 应含 7 类型 + NOTE_CATEGORIES + _getWebSearchPathForTest
    const typeBlock = exportBlocks[0];
    for (const t of EXPECTED_TYPE_EXPORTS) {
      assert.ok(typeBlock.includes(`type ${t}`), `类型层 export 块缺 type ${t}`);
    }
    assert.ok(typeBlock.includes("NOTE_CATEGORIES"), "类型层 export 块缺 NOTE_CATEGORIES");
    assert.ok(typeBlock.includes("_getWebSearchPathForTest"), "类型层 export 块缺 _getWebSearchPathForTest");

    // 业务层 export 块 (第 2 个) 应含 5 tool + 2 helper
    const businessBlock = exportBlocks[1];
    for (const name of [...EXPECTED_TOOL_EXPORTS, ...EXPECTED_HELPER_EXPORTS.slice(0, 2)]) {
      assert.ok(businessBlock.includes(name), `业务层 export 块缺 ${name}`);
    }
  });
});

// ============== 4. 静态 - journal-types.ts 7 类型 + NOTE_CATEGORIES ==============

describe("[4] 静态 - journal-types.ts 7 类型 (1 type alias + 6 interface) + NOTE_CATEGORIES + test helper", () => {
  test("types.ts 含 7 类型 (NoteCategory type alias + CreateNoteInput/ListNotesFilter/UpdateNotePatch/NoteView/WebSearchResult/WebSearchMeta interface)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    // 1 type alias: NoteCategory
    assert.ok(content.includes("export type NoteCategory"), "缺 NoteCategory type alias");
    // 6 interface
    for (const iface of ["CreateNoteInput", "ListNotesFilter", "UpdateNotePatch", "NoteView", "WebSearchResult", "WebSearchMeta"]) {
      assert.ok(content.includes(`export interface ${iface}`), `缺 ${iface} interface`);
    }
  });

  test("types.ts 含 NOTE_CATEGORIES 常量 (6 种分类)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export const NOTE_CATEGORIES"), "缺 NOTE_CATEGORIES");
    for (const cat of ["candidate", "project", "market", "interview", "followup", "general"]) {
      assert.ok(content.includes(`"${cat}"`), `NOTE_CATEGORIES 缺 ${cat} 分类`);
    }
  });

  test("types.ts 含 _getWebSearchPathForTest test helper (D-12 阶段 3 续要求)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export function _getWebSearchPathForTest"), "缺 _getWebSearchPathForTest");
  });
});

// ============== 5. 静态 - journal-core.ts 5 tool + 2 helper ==============

describe("[5] 静态 - journal-core.ts 5 tool + 2 helper (checkNoteEditPermission + callWebSearch)", () => {
  test("core.ts 含 5 tool export (createNote / listNotes / getNote / updateNote / deleteNote)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    for (const name of EXPECTED_TOOL_EXPORTS) {
      assert.ok(content.includes(`export async function ${name}`), `缺 ${name} tool export`);
    }
  });

  test("core.ts 含 2 helper export (checkNoteEditPermission + callWebSearch)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("export async function checkNoteEditPermission"), "缺 checkNoteEditPermission");
    assert.ok(content.includes("export async function callWebSearch"), "缺 callWebSearch");
  });

  test("core.ts import 类型从 ./journal-types (NOTE_CATEGORIES + 4 input/view type + WebSearchResult + _getWebSearchPathForTest)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("from \"./journal-types\""), "缺 from \"./journal-types\"");
    assert.ok(content.includes("NOTE_CATEGORIES"), "缺 NOTE_CATEGORIES import");
    assert.ok(content.includes("type CreateNoteInput"), "缺 CreateNoteInput type import");
    assert.ok(content.includes("type ListNotesFilter"), "缺 ListNotesFilter type import");
    assert.ok(content.includes("type NoteView"), "缺 NoteView type import");
    assert.ok(content.includes("type UpdateNotePatch"), "缺 UpdateNotePatch type import");
    assert.ok(content.includes("type WebSearchResult"), "缺 WebSearchResult type import");
    assert.ok(content.includes("_getWebSearchPathForTest"), "缺 _getWebSearchPathForTest import (callWebSearch 用)");
  });

  test("core.ts 0 业务 type 声明 (类型全从 types 引入, 防止重复声明)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    // 不应该有 export type / export interface
    assert.ok(!content.includes("export type "), "core.ts 不应有 export type (应 import from types)");
    assert.ok(!content.includes("export interface "), "core.ts 不应有 export interface (应 import from types)");
  });
});

// ============== 6. 静态 - 0 emoji + 1 个 importer 路径完全不变 ==============

describe("[6] 静态 - 0 emoji (维护者 7/30 拍板 AI 风反例) + 1 个 importer 路径完全不变", () => {
  test("3 文件都不含 emoji 字符", () => {
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{1F600}-\u{1F64F}\u{2600}-\u{27BF}]/u;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      const match = content.match(emojiRegex);
      assert.equal(match, null, `${f} 含 emoji: ${match?.[0]}`);
    }
  });

  test("1 个 importer (tools-handlers.ts) 路径完全不变 (从 ./journal re-export 5 tool + 3 type)", () => {
    const importer = readFileSync(join(ROOT, IMPORTERS[0]), "utf-8");
    assert.ok(importer.includes("from \"./journal\""), "tools-handlers.ts 路径变了! 应仍为 from \"./journal\"");
    // 验证 5 tool + 3 type 还在
    for (const name of ["createNote", "listNotes", "getNote", "updateNote", "deleteNote", "CreateNoteInput", "ListNotesFilter", "UpdateNotePatch"]) {
      assert.ok(importer.includes(name), `tools-handlers.ts 缺 ${name} (5 tool + 3 type)`);
    }
  });
});

// ============== 7. 静态 - 备份文件行数 = 722 + size >= 20000 ==============

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
describe.skip("[7] 静态 - 备份文件行数 = 722 (跟原 journal.ts 一致, 0 遗漏) + size >= 20000 字节", () => {
// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-journal-original.ts.bak 行数 = 722 (wc -l 风格)", () => {
    const content = readFileSync(BACKUP, "utf-8");
    // 跟 wc -l 风格一致 (count newlines, 减 1 算 trailing newline)
    const lines = content.split("\n").length - 1;
    assert.equal(lines, 722, `备份行数 ${lines} 应 === 722 (跟原 journal.ts wc -l 一致)`);
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 size >= 20000 字节 (原 22938 字节)", () => {
    const stats = statSync(BACKUP);
    assert.ok(stats.size >= 20000, `备份 size ${stats.size} 字节 应 >= 20000 (原 22938 字节)`);
  });
});

// ============== 8. 静态 - D-111 实战铁律 (JSDoc 闭合检查) ==============

describe("[8] 静态 - D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + 5 tool 实际有 export", () => {
  test("journal-core.ts JSDoc /** 必须有闭合 */ 在同一段内 (D-111 实战)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    // 找所有 /** ... 配对 */ 的注释块
    const openCount = (content.match(/\/\*\*/g) || []).length;
    const closeCount = (content.match(/\*\//g) || []).length;
    // 实战: JSDoc 闭合符数 >= 开启符数 (允许单行 /** */)
    assert.ok(closeCount >= openCount, `JSDoc 闭合符 ${closeCount} 应 >= 开启符 ${openCount} (D-111 实战铁律)`);
  });

  test("journal.ts 主入口 JSDoc /** 也必须闭合 (D-111 实战)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    const openCount = (content.match(/\/\*\*/g) || []).length;
    const closeCount = (content.match(/\*\//g) || []).length;
    assert.ok(closeCount >= openCount, `journal.ts JSDoc 闭合符 ${closeCount} 应 >= 开启符 ${openCount} (D-111 实战铁律)`);
  });

  test("journal-types.ts JSDoc /** 也必须闭合 (D-111 实战)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    const openCount = (content.match(/\/\*\*/g) || []).length;
    const closeCount = (content.match(/\*\//g) || []).length;
    assert.ok(closeCount >= openCount, `journal-types.ts JSDoc 闭合符 ${closeCount} 应 >= 开启符 ${openCount} (D-111 实战铁律)`);
  });

  test("5 tool 实际有 export (D-111 实战修复后, 防 JSDoc 吞没)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    for (const name of EXPECTED_TOOL_EXPORTS) {
      assert.ok(content.includes(`export async function ${name}`), `${name} 没 export (D-111 实战, JSDoc 吞没)`);
    }
  });
});
