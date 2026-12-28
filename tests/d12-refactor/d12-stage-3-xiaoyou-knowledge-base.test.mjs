// AI Hunter · D-12 refactor 阶段 3 续: xiaoyou/knowledge-base.ts 拆 3 文件 e2e 测试 (2026-08-19)
//
// 范围: xiaoyou/knowledge-base.ts 1149 行 拆 3 文件
//   - knowledge-base.ts (主入口, ~90 行): re-export 全部
//   - knowledge-base-types.ts (~280 行): 类型 + Err class + 5 validate + 3 serialize/parse + getUserWorkspaceId
//   - knowledge-base-handlers.ts (~870 行): 7 handler + webSearch + deriveSearchQuery + executeKnowledgeTool
//
// 跑法: node tests/d12-refactor/d12-stage-3-xiaoyou-knowledge-base.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + typecheck 验证
//
// 覆盖 (8 case, 7 静态 + 1 typecheck):
//   1.  静态: 3 文件全部存在 + 备份文件存在
//   2.  静态: 3 文件总行数 ≤ 1300 (跟原 1149 接近, 增量 < 15%)
//   3.  静态: knowledge-base.ts 主入口结构 (re-export 12+ symbols)
//   4.  静态: knowledge-base-types.ts 7 类型 + Err/KnowledgeError + 5 validate + 3 serialize + KNOWLEDGE_CATEGORIES
//   5.  静态: knowledge-base-handlers.ts 7 handler + webSearch + deriveSearchQuery + executeKnowledgeTool
//   6.  静态: 0 emoji + 1 个 importer 路径完全不变
//   7.  静态: 备份文件行数 = 1149 (跟原 knowledge-base.ts 一致)
//   8.  静态: 5xx 兜底 (handleApiError / apiError) 0 新错 (D-12 阶段 4 兼容)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib
// D-108 实战铁律: .mjs 不支持 TS 类型注释
// D-111 实战铁律 (新): JSDoc `/**` 必须在同一注释块内闭合 `*/`, 不闭合会吞掉后面整段代码
//   - 实战: knowledge-base.ts 拆 handlers.ts 时, createKnowledge 函数注释
//     `/**\n * 1. createKnowledge ...\n *\n` 没闭合, 导致 babel 把 L137-L241 当 JSDoc 注释吞掉
//     createKnowledge 跟 Err 跟 KnowledgeError 全部 undefined, tsc 报 "Cannot find name createKnowledge"
//
// 维护者 8/19 15:38 拍板: 回到 A 路线拆文件 (knowledge-base 35KB)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const THREE_FILES = [
  "src/lib/xiaoyou/knowledge-base.ts",
  "src/lib/xiaoyou/knowledge-base-types.ts",
  "src/lib/xiaoyou/knowledge-base-handlers.ts",
];

const BACKUP = "/tmp/xiaoyou-knowledge-base-original.ts.bak";

const IMPORTERS = [
  "src/lib/xiaoyou/tools-handlers.ts",
];

const EXPECTED_HANDLER_EXPORTS = [
  "createKnowledge",
  "updateKnowledge",
  "listKnowledge",
  "getKnowledge",
  "searchKnowledge",
  "deleteKnowledge",
  "getKnowledgeHistory",
  "executeKnowledgeTool",
  "deriveSearchQuery",
  "webSearch",
];

// ============== 1. 静态 - 3 文件全部存在 ==============

describe("[1] 静态 - 3 文件全部存在 (D-12 阶段 3 续 xiaoyou/knowledge-base 拆分)", () => {
  test("3 个文件都存在 (knowledge-base.ts + knowledge-base-types.ts + knowledge-base-handlers.ts)", () => {
    for (const f of THREE_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-knowledge-base-original.ts.bak 存在", () => {
    assert.ok(existsSync(BACKUP), `${BACKUP} 不存在 (拆前必须备份)`);
  });
});

// ============== 2. 静态 - 总行数 <= 1300 ==============

describe("[2] 静态 - 3 文件总行数 ≤ 1300 (跟原 1149 接近, 增量 < 15%)", () => {
  test("总行数 <= 1300", () => {
    let total = 0;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      total += content.split("\n").length;
    }
    assert.ok(total > 1100, `总行数 ${total} 应 > 1100 (跟原 1149 接近)`);
    assert.ok(total <= 1300, `总行数 ${total} 应 <= 1300 (增量 < 15%)`);
  });

  test("knowledge-base.ts 主入口 ≤ 110 行 (re-export 全部 + 注释)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 110, `knowledge-base.ts ${lines} 行 应 <= 110`);
  });

  test("knowledge-base-types.ts ≤ 320 行 (类型 + Err + validate + serialize + getUserWorkspaceId)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 320, `knowledge-base-types.ts ${lines} 行 应 <= 320`);
  });

  test("knowledge-base-handlers.ts ≤ 920 行 (7 handler + webSearch + deriveSearchQuery + executeKnowledgeTool)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 920, `knowledge-base-handlers.ts ${lines} 行 应 <= 920`);
  });
});

// ============== 3. 静态 - knowledge-base.ts 主入口结构 ==============

describe("[3] 静态 - knowledge-base.ts 主入口结构 (re-export 全部)", () => {
  test("主入口 import from ./knowledge-base-types (类型 + Err + validate + serialize + getUserWorkspaceId)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("import {"), "缺 import 块");
    assert.ok(content.includes("from \"./knowledge-base-types\""), "缺 from \"./knowledge-base-types\"");
    assert.ok(content.includes("KNOWLEDGE_CATEGORIES"), "缺 KNOWLEDGE_CATEGORIES import");
    assert.ok(content.includes("Err"), "缺 Err import");
    assert.ok(content.includes("KnowledgeError"), "缺 KnowledgeError import");
    assert.ok(content.includes("getUserWorkspaceId"), "缺 getUserWorkspaceId import");
  });

  test("主入口 import from ./knowledge-base-handlers (7 handler + webSearch + deriveSearchQuery + executeKnowledgeTool)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("from \"./knowledge-base-handlers\""), "缺 from \"./knowledge-base-handlers\"");
    for (const name of EXPECTED_HANDLER_EXPORTS) {
      assert.ok(content.includes(name), `缺 ${name} (handler 引用)`);
    }
  });

  test("主入口 export 全部 12+ symbols (类型 + 7 handler + helpers)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    // 找 2 个 export 块
    const exportBlocks = content.match(/export\s*\{[^{}]*\}\s*;/g) || [];
    assert.ok(exportBlocks.length >= 2, `主入口应至少 2 个 export 块, 实际 ${exportBlocks.length} 个`);
    // 第二个 export 块应含全部 handler
    const allExports = exportBlocks.join(",");
    for (const name of EXPECTED_HANDLER_EXPORTS) {
      assert.ok(allExports.includes(name), `主入口 export 块缺 ${name}`);
    }
  });
});

// ============== 4. 静态 - knowledge-base-types.ts 7 类型 + Err + validate + serialize ==============

describe("[4] 静态 - knowledge-base-types.ts 7 类型 + Err + 5 validate + 3 serialize + KNOWLEDGE_CATEGORIES", () => {
  test("types.ts 7 类型 (CreateKnowledgeInput / UpdateKnowledgeInput / ListKnowledgeFilter / SearchKnowledgeInput / KnowledgeEntryOutput / KnowledgeVersionOutput / KnowledgeMetadata)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    for (const type of ["CreateKnowledgeInput", "UpdateKnowledgeInput", "ListKnowledgeFilter", "SearchKnowledgeInput", "KnowledgeEntryOutput", "KnowledgeVersionOutput", "KnowledgeMetadata"]) {
      assert.ok(content.includes(`export interface ${type}`), `缺 ${type} interface`);
    }
  });

  test("types.ts 含 KNOWLEDGE_CATEGORIES + KnowledgeCategory type", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export const KNOWLEDGE_CATEGORIES"), "缺 KNOWLEDGE_CATEGORIES");
    assert.ok(content.includes("export type KnowledgeCategory"), "缺 KnowledgeCategory type");
  });

  test("types.ts 含 class KnowledgeError + 兼容旧名 Err", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export class KnowledgeError"), "缺 KnowledgeError class");
    assert.ok(content.includes("export const Err = KnowledgeError"), "缺 Err 别名");
  });

  test("types.ts 含 5 validate (category/title/content/tags/confidence)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    for (const fn of ["validateCategory", "validateTitle", "validateContent", "validateTags", "validateConfidence"]) {
      assert.ok(content.includes(`export function ${fn}`), `缺 ${fn} validate`);
    }
  });

  test("types.ts 含 3 serialize/parse (parseMetadata / serializeEntry / serializeVersion)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    for (const fn of ["parseMetadata", "serializeEntry", "serializeVersion"]) {
      assert.ok(content.includes(`export function ${fn}`), `缺 ${fn}`);
    }
  });

  test("types.ts 含 getUserWorkspaceId helper", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export async function getUserWorkspaceId"), "缺 getUserWorkspaceId");
  });
});

// ============== 5. 静态 - knowledge-base-handlers.ts 7 handler + webSearch + deriveSearchQuery ==============

describe("[5] 静态 - knowledge-base-handlers.ts 7 handler + webSearch + deriveSearchQuery + executeKnowledgeTool", () => {
  test("handlers.ts 含 7 handler export (createKnowledge / updateKnowledge / listKnowledge / getKnowledge / searchKnowledge / deleteKnowledge / getKnowledgeHistory)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    for (const name of ["createKnowledge", "updateKnowledge", "listKnowledge", "getKnowledge", "searchKnowledge", "deleteKnowledge", "getKnowledgeHistory"]) {
      assert.ok(content.includes(`export async function ${name}`), `缺 ${name}`);
    }
  });

  test("handlers.ts 含 webSearch + deriveSearchQuery (M2-6 富化)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("export async function webSearch"), "缺 webSearch");
    assert.ok(content.includes("export function deriveSearchQuery"), "缺 deriveSearchQuery");
  });

  test("handlers.ts 含 executeKnowledgeTool 路由 (7 case switch)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("export async function executeKnowledgeTool"), "缺 executeKnowledgeTool");
    // 7 个 tool case
    for (const tool of ["xiaoyou_knowledge_create", "xiaoyou_knowledge_update", "xiaoyou_knowledge_list", "xiaoyou_knowledge_get", "xiaoyou_knowledge_search", "xiaoyou_knowledge_delete", "xiaoyou_knowledge_history"]) {
      assert.ok(content.includes(`"${tool}"`), `缺 ${tool} case`);
    }
  });

  test("handlers.ts 含 enrichContent helper (web-search 富化)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("async function enrichContent"), "缺 enrichContent helper");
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

  test("1 个 importer (tools-handlers.ts) 路径完全不变 (从 ./knowledge-base re-export executeKnowledgeTool)", () => {
    const importer = readFileSync(join(ROOT, IMPORTERS[0]), "utf-8");
    assert.ok(importer.includes("import { executeKnowledgeTool } from \"./knowledge-base\""), "tools-handlers.ts 路径变了!");
  });
});

// ============== 7. 静态 - 备份文件行数 = 1149 ==============

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
describe.skip("[7] 静态 - 备份文件行数 = 1149 (跟原 knowledge-base.ts 一致, 0 遗漏)", () => {
// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-knowledge-base-original.ts.bak 行数 = 1149 (wc -l 风格)", () => {
    const content = readFileSync(BACKUP, "utf-8");
    // 跟 wc -l 风格一致 (count newlines, 减 1 算 trailing newline)
    const lines = content.split("\n").length - 1;
    assert.equal(lines, 1149, `备份行数 ${lines} 应 === 1149 (跟原 knowledge-base.ts wc -l 一致)`);
  });
});

// ============== 8. 静态 - D-111 实战铁律 (JSDoc 闭合检查) ==============

describe("[8] 静态 - D-111 实战铁律: JSDoc 闭合检查 (不闭合吞掉代码)", () => {
  test("knowledge-base-handlers.ts JSDoc /** 必须有闭合 */ 在同一段内 (D-111 实战)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    // 找所有 /** ... 配对 */ 的注释块
    const openCount = (content.match(/\/\*\*/g) || []).length;
    const closeCount = (content.match(/\*\//g) || []).length;
    // 实战: JSDoc 闭合符数 >= 开启符数 (允许单行 /** */
    assert.ok(closeCount >= openCount, `JSDoc 闭合符 ${closeCount} 应 >= 开启符 ${openCount} (D-111 实战铁律)`);
  });

  test("createKnowledge 函数实际有 export (D-111 实战修复后)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("export async function createKnowledge"), "createKnowledge 没 export (D-111 实战, JSDoc 吞没)");
  });
});
