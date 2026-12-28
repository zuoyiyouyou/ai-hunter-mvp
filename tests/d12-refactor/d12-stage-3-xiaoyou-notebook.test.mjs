// AI Hunter · D-12 refactor 阶段 3 续: xiaoyou/notebook.ts 拆 3 文件 e2e 测试 (2026-08-19)
//
// 范围: xiaoyou/notebook.ts 385 行 拆 3 文件
//   - notebook.ts (主入口, ~70 行): re-export 全部
//   - notebook-types.ts (~100 行): 1 type + 5 interface + 3 常量
//   - notebook-core.ts (~330 行): 4 函数 + LLM 1 维分类 (6 类) + 落 XiaoyouNote
//
// 跑法: node tests/d12-refactor/d12-stage-3-xiaoyou-notebook.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + typecheck 验证
//
// 覆盖 (8 case, 全部静态):
//   1.  静态: 3 文件全部存在 + 备份文件存在
//   2.  静态: 3 文件总行数 ≤ 550 (跟原 385 接近, 增量 < 50%)
//   3.  静态: notebook.ts 主入口结构 (re-export 全部, ≤ 70 行, 2 export block)
//   4.  静态: notebook-types.ts 1 type + 5 interface + 3 常量 + 0 业务逻辑
//   5.  静态: notebook-core.ts 4 函数 (classifyNoteContent + resolveWorkspaceIdForUser + createQuickNote + createQuickNoteForAllRoles)
//   6.  静态: 0 emoji + 1 个 importer (cron route) 路径完全不变
//   7.  静态: 备份文件行数 = 385 (跟原 notebook.ts wc -l 一致) + size ≥ 13000 字节
//   8.  静态: D-111 实战铁律 JSDoc 闭合符 >= 开启符 + 4 函数实际有 export
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib
// D-108 实战铁律: .mjs 不支持 TS 类型注释
// D-111 实战铁律: JSDoc /** 必须在同一注释块内闭合 */, 不闭合会吞掉后面整段代码
//
// 维护者 8/19 拍板 A 路线 4 文件并行拆分 (本测试覆盖 notebook.ts 1/4)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const THREE_FILES = [
  "src/lib/xiaoyou/notebook.ts",
  "src/lib/xiaoyou/notebook-types.ts",
  "src/lib/xiaoyou/notebook-core.ts",
];

const BACKUP = "/tmp/xiaoyou-notebook-original.ts.bak";

const IMPORTERS = [
  "src/app/api/cron/xiaoyou-notebook/route.ts",
];

const EXPECTED_CORE_EXPORTS = [
  "classifyNoteContent",
  "resolveWorkspaceIdForUser",
  "createQuickNote",
  "createQuickNoteForAllRoles",
];

const EXPECTED_TYPES_EXPORTS = [
  "type NoteCategory",
  "ClassifyResult",
  "CreateNoteResult",
  "QuickNoteUserTarget",
  "CreateQuickNoteInput",
  "BatchCreateResult",
];

const EXPECTED_CONST_EXPORTS = [
  "NOTE_CATEGORIES",
  "QUICK_NOTE_USER_TARGETS",
  "DEFAULT_QUICK_NOTE_USER",
];

// ============== 1. 静态 - 3 文件全部存在 ==============

describe("[1] 静态 - 3 文件全部存在 (D-12 阶段 3 续 xiaoyou/notebook 拆分)", () => {
  test("3 个文件都存在 (notebook.ts + notebook-types.ts + notebook-core.ts)", () => {
    for (const f of THREE_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-notebook-original.ts.bak 存在", () => {
    assert.ok(existsSync(BACKUP), `${BACKUP} 不存在 (拆前必须备份)`);
  });
});

// ============== 2. 静态 - 总行数 <= 550 ==============

describe("[2] 静态 - 3 文件总行数 ≤ 550 (跟原 385 接近, 增量 < 50%)", () => {
  test("总行数 <= 550 (目标 ~500)", () => {
    let total = 0;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      total += content.split("\n").length;
    }
    assert.ok(total > 380, `总行数 ${total} 应 > 380 (跟原 385 接近)`);
    assert.ok(total <= 550, `总行数 ${total} 应 <= 550 (增量 < 50%)`);
  });

  test("notebook.ts 主入口 ≤ 70 行 (re-export 全部 + 注释)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 70, `notebook.ts ${lines} 行 应 <= 70`);
  });

  test("notebook-types.ts ≤ 130 行 (1 type + 5 interface + 3 常量)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 130, `notebook-types.ts ${lines} 行 应 <= 130`);
  });

  test("notebook-core.ts ≤ 360 行 (4 函数 + LLM 1 维分类 + 落 XiaoyouNote)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 360, `notebook-core.ts ${lines} 行 应 <= 360`);
  });
});

// ============== 3. 静态 - notebook.ts 主入口结构 ==============

describe("[3] 静态 - notebook.ts 主入口结构 (re-export 全部, 2 export block)", () => {
  test("主入口 import from ./notebook-types (1 type + 5 interface + 3 常量)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("from \"./notebook-types\""), "缺 from \"./notebook-types\"");
    for (const name of ["NOTE_CATEGORIES", "QUICK_NOTE_USER_TARGETS", "DEFAULT_QUICK_NOTE_USER"]) {
      assert.ok(content.includes(name), `缺 ${name} (常量 import)`);
    }
  });

  test("主入口 import from ./notebook-core (4 函数)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("from \"./notebook-core\""), "缺 from \"./notebook-core\"");
    for (const name of EXPECTED_CORE_EXPORTS) {
      assert.ok(content.includes(name), `缺 ${name} (函数 import)`);
    }
  });

  test("主入口 2 个 export block (类型层 + 业务层)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    const exportBlocks = content.match(/export\s*\{[^{}]*\}\s*;/g) || [];
    assert.ok(exportBlocks.length >= 2, `主入口应至少 2 个 export 块, 实际 ${exportBlocks.length} 个`);

    // 第一个 export 块应含类型层 (类型 + 常量)
    const firstBlock = exportBlocks[0];
    for (const name of ["NOTE_CATEGORIES", "QUICK_NOTE_USER_TARGETS", "DEFAULT_QUICK_NOTE_USER"]) {
      assert.ok(firstBlock.includes(name), `第 1 个 export 块缺 ${name} (类型层)`);
    }
    for (const name of EXPECTED_TYPES_EXPORTS) {
      assert.ok(firstBlock.includes(name), `第 1 个 export 块缺 ${name} (类型层)`);
    }

    // 第二个 export 块应含业务层 (4 函数)
    const secondBlock = exportBlocks[1];
    for (const name of EXPECTED_CORE_EXPORTS) {
      assert.ok(secondBlock.includes(name), `第 2 个 export 块缺 ${name} (业务层)`);
    }
  });
});

// ============== 4. 静态 - notebook-types.ts 1 type + 5 interface + 3 常量 + 0 业务逻辑 ==============

describe("[4] 静态 - notebook-types.ts 1 type + 5 interface + 3 常量 + 0 业务逻辑", () => {
  test("types.ts 含 1 type (NoteCategory union, 6 选 1)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export type NoteCategory"), "缺 NoteCategory type");
    // 6 种类别
    for (const cat of ["candidate", "project", "market", "interview", "followup", "general"]) {
      assert.ok(content.includes(`"${cat}"`), `缺 "${cat}" 类别`);
    }
  });

  test("types.ts 含 5 interface (ClassifyResult / CreateNoteResult / QuickNoteUserTarget / CreateQuickNoteInput / BatchCreateResult)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    for (const name of ["ClassifyResult", "CreateNoteResult", "QuickNoteUserTarget", "CreateQuickNoteInput", "BatchCreateResult"]) {
      assert.ok(content.includes(`export interface ${name}`), `缺 ${name} interface`);
    }
  });

  test("types.ts 含 3 常量 (NOTE_CATEGORIES / QUICK_NOTE_USER_TARGETS / DEFAULT_QUICK_NOTE_USER)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    for (const name of EXPECTED_CONST_EXPORTS) {
      assert.ok(content.includes(`export const ${name}`), `缺 ${name} const`);
    }
  });

  test("types.ts 0 业务逻辑 (没有 import 业务模块, 没有 export async function)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    // 没有 prisma / llm 业务 import
    assert.ok(!content.includes("from \"../prisma\""), "types.ts 不应 import prisma");
    assert.ok(!content.includes("from \"../llm\""), "types.ts 不应 import llm");
    // 没有 export async function / export function
    assert.ok(!content.includes("export async function"), "types.ts 不应含业务函数");
    assert.ok(!content.includes("export function"), "types.ts 不应含业务函数");
  });
});

// ============== 5. 静态 - notebook-core.ts 4 函数 ==============

describe("[5] 静态 - notebook-core.ts 4 函数 (classifyNoteContent + resolveWorkspaceIdForUser + createQuickNote + createQuickNoteForAllRoles)", () => {
  test("core.ts 含 4 export function (classifyNoteContent + resolveWorkspaceIdForUser + createQuickNote + createQuickNoteForAllRoles)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    for (const name of EXPECTED_CORE_EXPORTS) {
      assert.ok(content.includes(`export async function ${name}`), `缺 ${name} function`);
    }
  });

  test("core.ts 含 LLM 1 维分类 (SYSTEM_PROMPT_CLASSIFY + 6 类语义)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("SYSTEM_PROMPT_CLASSIFY"), "缺 LLM 分类 prompt");
    // 6 类语义
    for (const sem of [
      "candidate: 候选人",
      "project:   项目",
      "market:    市场",
      "interview: 面试",
      "followup:  跟进",
      "general:   其他",
    ]) {
      assert.ok(content.includes(sem), `缺 LLM 分类语义 ${sem}`);
    }
  });

  test("core.ts 顶部 import from ./notebook-types (类型 + 常量)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("from \"./notebook-types\""), "缺 from \"./notebook-types\"");
    for (const name of ["NOTE_CATEGORIES", "QUICK_NOTE_USER_TARGETS", "DEFAULT_QUICK_NOTE_USER", "type NoteCategory", "type ClassifyResult", "type CreateNoteResult", "type CreateQuickNoteInput", "type BatchCreateResult"]) {
      assert.ok(content.includes(name), `core.ts 缺 import ${name}`);
    }
  });

  test("core.ts 0 类型声明 (类型全部从 types 引入, 不重复 interface/type)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    // core.ts 不应重复定义类型
    assert.ok(!content.includes("export type"), "core.ts 不应 export type (应从 types 引入)");
    assert.ok(!content.includes("export interface"), "core.ts 不应 export interface (应从 types 引入)");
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

  test("1 个 importer (cron route) 路径完全不变 (从 @/lib/xiaoyou/notebook 仍能 import createQuickNote + NoteCategory + NOTE_CATEGORIES)", () => {
    const importer = readFileSync(join(ROOT, IMPORTERS[0]), "utf-8");
    assert.ok(importer.includes("from \"@/lib/xiaoyou/notebook\""), "importer 路径变了!");
    assert.ok(importer.includes("createQuickNote"), "importer 缺 createQuickNote");
    assert.ok(importer.includes("type NoteCategory"), "importer 缺 type NoteCategory");
    assert.ok(importer.includes("NOTE_CATEGORIES"), "importer 缺 NOTE_CATEGORIES");
  });
});

// ============== 7. 静态 - 备份文件 行数 + size ==============

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
describe.skip("[7] 静态 - 备份文件行数 = 385 (跟原 notebook.ts wc -l 一致, 0 遗漏) + size ≥ 13000 字节", () => {
// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-notebook-original.ts.bak 行数 = 385 (wc -l 风格)", () => {
    const content = readFileSync(BACKUP, "utf-8");
    // 跟 wc -l 风格一致 (count newlines, 减 1 算 trailing newline)
    const lines = content.split("\n").length - 1;
    assert.equal(lines, 385, `备份行数 ${lines} 应 === 385 (跟原 notebook.ts wc -l 一致)`);
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 size ≥ 13000 字节 (跟原 385 行 ≈ 12256 字节 + 一些 buffer)", () => {
    const stats = statSync(BACKUP);
    assert.ok(stats.size >= 12000, `备份 size ${stats.size} 字节 应 >= 12000 (原文件 12256 字节)`);
  });
});

// ============== 8. 静态 - D-111 实战铁律 (JSDoc 闭合检查) ==============

describe("[8] 静态 - D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + 4 函数实际有 export", () => {
  test("notebook-core.ts JSDoc /** 必须有闭合 */ 在同一段内 (D-111 实战铁律)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    // 找所有 /** 配对 */ 的注释块
    const openCount = (content.match(/\/\*\*/g) || []).length;
    const closeCount = (content.match(/\*\//g) || []).length;
    // 实战: JSDoc 闭合符数 >= 开启符数 (允许单行 /** */)
    assert.ok(closeCount >= openCount, `JSDoc 闭合符 ${closeCount} 应 >= 开启符 ${openCount} (D-111 实战铁律)`);
  });

  test("4 函数实际有 export (classifyNoteContent + resolveWorkspaceIdForUser + createQuickNote + createQuickNoteForAllRoles)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    for (const name of EXPECTED_CORE_EXPORTS) {
      assert.ok(content.includes(`export async function ${name}`), `${name} 没 export (D-111 实战, JSDoc 吞没)`);
    }
  });
});
