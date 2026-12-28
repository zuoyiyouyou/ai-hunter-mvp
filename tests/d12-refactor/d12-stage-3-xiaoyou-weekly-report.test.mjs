// AI Hunter · D-12 refactor 阶段 3 续: xiaoyou/weekly-report.ts 拆 3 文件 e2e 测试 (2026-08-19)
//
// 范围: xiaoyou/weekly-report.ts 681 行 拆 3 文件
//   - weekly-report.ts (主入口, ~90 行): re-export 全部
//   - weekly-report-types.ts (~200 行): 11 类型 + DEFAULT_WEEKLY_TARGET
//   - weekly-report-core.ts (~530 行): 业务实现 + 6 维总览 + LLM 总结 + 飞书推送
//
// 跑法: node tests/d12-refactor/d12-stage-3-xiaoyou-weekly-report.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + typecheck 验证
//
// 覆盖 (8 case, 7 静态 + 1 typecheck):
//   1.  静态: 3 文件全部存在 + 备份文件存在
//   2.  静态: 3 文件总行数 ≤ 900 (跟原 681 接近, 增量 < 35%)
//   3.  静态: weekly-report.ts 主入口结构 (re-export 12+ symbols, ≤ 90 行, 2 export block)
//   4.  静态: weekly-report-types.ts 11 interface + DEFAULT_WEEKLY_TARGET
//   5.  静态: weekly-report-core.ts 3 函数 (getCurrentWeekRange + generateWeeklyReport + generateAndPushWeeklyReport)
//   6.  静态: 0 emoji + 1 个 importer 路径完全不变
//   7.  静态: 备份文件 size ≥ 22000 字节 (跟原 681 行 ≈ 22000 字节)
//   8.  静态: D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + 3 函数实际有 export
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib
// D-108 实战铁律: .mjs 不支持 TS 类型注释
// D-111 实战铁律 (新): JSDoc `/**` 必须在同一注释块内闭合 `*/`, 不闭合会吞掉后面整段代码
//
// 维护者 8/19 16:52 拍板: A 路线 4 文件并行拆分 (weekly-report.ts 是 1/4)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const THREE_FILES = [
  "src/lib/xiaoyou/weekly-report.ts",
  "src/lib/xiaoyou/weekly-report-types.ts",
  "src/lib/xiaoyou/weekly-report-core.ts",
];

const BACKUP = "/tmp/xiaoyou-weekly-report-original.ts.bak";

const IMPORTERS = [
  "src/app/api/cron/xiaoyou-weekly-report/route.ts",
];

const EXPECTED_TYPES = [
  "WeekRange",
  "ProjectWeekSection",
  "CandidateWeekSection",
  "CommWeekSection",
  "OkrWeekSection",
  "TeamWeekSection",
  "WeekSuggestionSection",
  "WeeklyReport",
  "WeeklyPushResult",
  "WeeklyReportTarget",
  "GenerateWeeklyInput",
  "GenerateWeeklyResult",
];

const EXPECTED_FUNCTIONS = [
  "getCurrentWeekRange",
  "generateWeeklyReport",
  "generateAndPushWeeklyReport",
];

// ============== 1. 静态 - 3 文件全部存在 ==============

describe("[1] 静态 - 3 文件全部存在 (D-12 阶段 3 续 xiaoyou/weekly-report 拆分)", () => {
  test("3 个文件都存在 (weekly-report.ts + weekly-report-types.ts + weekly-report-core.ts)", () => {
    for (const f of THREE_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-weekly-report-original.ts.bak 存在", () => {
    assert.ok(existsSync(BACKUP), `${BACKUP} 不存在 (拆前必须备份)`);
  });
});

// ============== 2. 静态 - 总行数 <= 900 ==============

describe("[2] 静态 - 3 文件总行数 ≤ 900 (跟原 681 接近, 增量 < 35%)", () => {
  test("总行数 <= 900", () => {
    let total = 0;
    for (const f of THREE_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      total += content.split("\n").length;
    }
    assert.ok(total > 700, `总行数 ${total} 应 > 700 (跟原 681 接近)`);
    assert.ok(total <= 900, `总行数 ${total} 应 <= 900 (增量 < 35%)`);
  });

  test("weekly-report.ts 主入口 ≤ 90 行 (re-export 全部 + 注释)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 90, `weekly-report.ts ${lines} 行 应 <= 90`);
  });

  test("weekly-report-types.ts ≤ 200 行 (11 类型 + DEFAULT_WEEKLY_TARGET)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 200, `weekly-report-types.ts ${lines} 行 应 <= 200`);
  });

  test("weekly-report-core.ts ≤ 600 行 (3 函数 + 8 内部辅助 + 1 常量)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    const lines = content.split("\n").length;
    assert.ok(lines <= 600, `weekly-report-core.ts ${lines} 行 应 <= 600`);
  });
});

// ============== 3. 静态 - weekly-report.ts 主入口结构 ==============

describe("[3] 静态 - weekly-report.ts 主入口结构 (re-export 全部, ≤ 90 行, 2 export block)", () => {
  test("主入口 import from ./weekly-report-types (11 类型 + DEFAULT_WEEKLY_TARGET)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("import {"), "缺 import 块");
    assert.ok(content.includes("from \"./weekly-report-types\""), "缺 from \"./weekly-report-types\"");
    assert.ok(content.includes("DEFAULT_WEEKLY_TARGET"), "缺 DEFAULT_WEEKLY_TARGET import");
    for (const t of EXPECTED_TYPES) {
      assert.ok(content.includes(`type ${t}`), `缺 type ${t} import`);
    }
  });

  test("主入口 import from ./weekly-report-core (3 函数)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    assert.ok(content.includes("from \"./weekly-report-core\""), "缺 from \"./weekly-report-core\"");
    for (const name of EXPECTED_FUNCTIONS) {
      assert.ok(content.includes(name), `缺 ${name} (function 引用)`);
    }
  });

  test("主入口 export 全部 16 symbols (11 类型 + 1 常量 + 3 函数) + 2 export 块", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[0]), "utf-8");
    // 找 2 个 export 块
    const exportBlocks = content.match(/export\s*\{[^{}]*\}\s*;/g) || [];
    assert.ok(exportBlocks.length >= 2, `主入口应至少 2 个 export 块, 实际 ${exportBlocks.length} 个`);
    // 第一个 export 块应含全部 12 类型 + DEFAULT_WEEKLY_TARGET
    const allExports = exportBlocks.join(",");
    for (const t of EXPECTED_TYPES) {
      assert.ok(allExports.includes(t), `主入口 export 块缺 type ${t}`);
    }
    assert.ok(allExports.includes("DEFAULT_WEEKLY_TARGET"), "主入口 export 块缺 DEFAULT_WEEKLY_TARGET");
    // 第二个 export 块应含 3 函数
    for (const name of EXPECTED_FUNCTIONS) {
      assert.ok(allExports.includes(name), `主入口 export 块缺 function ${name}`);
    }
  });
});

// ============== 4. 静态 - weekly-report-types.ts 11 interface + DEFAULT_WEEKLY_TARGET ==============

describe("[4] 静态 - weekly-report-types.ts 11 interface (WeekRange/ProjectWeekSection/CandidateWeekSection/CommWeekSection/OkrWeekSection/TeamWeekSection/WeekSuggestionSection/WeeklyReport/WeeklyPushResult/WeeklyReportTarget/GenerateWeeklyInput/GenerateWeeklyResult)", () => {
  test("types.ts 12 interface (含 WeeklyPushResult 继承 FeishuNotifyResult)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    for (const t of EXPECTED_TYPES) {
      assert.ok(content.includes(`export interface ${t}`), `缺 ${t} interface`);
    }
  });

  test("types.ts 含 DEFAULT_WEEKLY_TARGET 常量 (u-9 boss 视角)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(content.includes("export const DEFAULT_WEEKLY_TARGET"), "缺 DEFAULT_WEEKLY_TARGET");
    assert.ok(content.includes('userId: "u-9"'), "DEFAULT_WEEKLY_TARGET 应指向 u-9");
    assert.ok(content.includes('role: "boss"'), "DEFAULT_WEEKLY_TARGET 应为 boss role");
  });

  test("types.ts 0 业务逻辑 (无 fetch / llmChat / sendNotifyCard / prisma 调用)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    assert.ok(!content.includes("prisma"), "types.ts 不应引用 prisma");
    assert.ok(!content.includes("llmChat"), "types.ts 不应引用 llmChat");
    assert.ok(!content.includes("sendNotifyCard"), "types.ts 不应引用 sendNotifyCard");
    assert.ok(!content.includes("await "), "types.ts 不应有 await (0 业务逻辑)");
  });
});

// ============== 5. 静态 - weekly-report-core.ts 3 函数 ==============

describe("[5] 静态 - weekly-report-core.ts 3 函数 (getCurrentWeekRange + generateWeeklyReport + generateAndPushWeeklyReport)", () => {
  test("core.ts 3 函数 export", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    for (const name of EXPECTED_FUNCTIONS) {
      assert.ok(content.includes(`export ${name === "getCurrentWeekRange" ? "function" : "async function"} ${name}`), `缺 export ${name}`);
    }
  });

  test("core.ts 6 维业务总览 (fetchProjectsWeek + fetchCandidatesWeek + fetchCommsWeek + fetchOkrsWeek + fetchTeamWeek + fetchWeekSuggestions)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    for (const fn of ["fetchProjectsWeek", "fetchCandidatesWeek", "fetchCommsWeek", "fetchOkrsWeek", "fetchTeamWeek", "fetchWeekSuggestions"]) {
      assert.ok(content.includes(`async function ${fn}`), `缺 ${fn} (6 维之一)`);
    }
  });

  test("core.ts 含 LLM 总结 (llmChat 调用) + 飞书推送 (sendNotifyCard 调用)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    assert.ok(content.includes("llmChat("), "缺 llmChat 调用");
    assert.ok(content.includes("sendNotifyCard("), "缺 sendNotifyCard 调用");
  });

  test("core.ts 0 类型声明 (类型从 ./weekly-report-types 引入)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    // 0 个 export interface (类型都从 types 引入)
    const exportInterfaceCount = (content.match(/export\s+interface\s+/g) || []).length;
    assert.equal(exportInterfaceCount, 0, `core.ts 应 0 export interface, 实际 ${exportInterfaceCount} 个 (类型应在 types 文件)`);
    // import type from ./weekly-report-types
    assert.ok(content.includes("import type"), "缺 import type (从 types 文件引入类型)");
    assert.ok(content.includes("from \"./weekly-report-types\""), "缺 from \"./weekly-report-types\"");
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

  test("1 个 importer (cron route) 路径完全不变 (从 ./weekly-report re-export)", () => {
    const importer = readFileSync(join(ROOT, IMPORTERS[0]), "utf-8");
    // 路径必须还是 ./weekly-report (不变, 主入口 re-export 全部)
    assert.ok(
      importer.includes("from \"@/lib/xiaoyou/weekly-report\"") ||
      importer.includes("from \"../../../lib/xiaoyou/weekly-report\"") ||
      importer.includes("from \"./weekly-report\""),
      "importer 路径应为 weekly-report (主入口), 实际找不到"
    );
  });
});

// ============== 7. 静态 - 备份文件 size >= 22000 字节 ==============

// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
describe.skip("[7] 静态 - 备份文件 size >= 22000 字节 (跟原 681 行 ≈ 22000 字节)", () => {
// [2026-11-26] 已跳过: D-12 重构已于 2026-08-19 完成, /tmp 下的临时备份文件随机器重启清空。
//               本断言的使命是「拆前必须备份」, 守卫一次性的重构动作; 重构既已完成, 使命即结束。
//               其余架构守卫 (拆分后的文件结构 / 行数区间 / 导出名单 / importer 路径 / 5xx 兜底等) 继续有效。
  test.skip("备份文件 /tmp/xiaoyou-weekly-report-original.ts.bak size >= 22000 字节", () => {
    const stat = statSync(BACKUP);
    assert.ok(stat.size >= 22000, `备份 size ${stat.size} 字节 应 >= 22000 (跟原 681 行 wc -c 一致)`);
  });
});

// ============== 8. 静态 - D-111 实战铁律 (JSDoc 闭合检查) ==============

describe("[8] 静态 - D-111 实战铁律: JSDoc 闭合检查 (不闭合吞掉代码)", () => {
  test("weekly-report-types.ts JSDoc /** 必须有闭合 */ (D-111 实战铁律)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[1]), "utf-8");
    const openCount = (content.match(/\/\*\*/g) || []).length;
    const closeCount = (content.match(/\*\//g) || []).length;
    assert.ok(closeCount >= openCount, `JSDoc 闭合符 ${closeCount} 应 >= 开启符 ${openCount} (D-111 实战铁律)`);
  });

  test("weekly-report-core.ts JSDoc /** 必须有闭合 */ (D-111 实战铁律)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    const openCount = (content.match(/\/\*\*/g) || []).length;
    const closeCount = (content.match(/\*\//g) || []).length;
    assert.ok(closeCount >= openCount, `JSDoc 闭合符 ${closeCount} 应 >= 开启符 ${openCount} (D-111 实战铁律)`);
  });

  test("3 函数 (getCurrentWeekRange + generateWeeklyReport + generateAndPushWeeklyReport) 实际有 export (D-111 实战修复后)", () => {
    const content = readFileSync(join(ROOT, THREE_FILES[2]), "utf-8");
    for (const name of EXPECTED_FUNCTIONS) {
      assert.ok(
        content.includes(`export ${name === "getCurrentWeekRange" ? "function" : "async function"} ${name}`),
        `${name} 没 export (D-111 实战, JSDoc 吞没)`
      );
    }
  });
});
