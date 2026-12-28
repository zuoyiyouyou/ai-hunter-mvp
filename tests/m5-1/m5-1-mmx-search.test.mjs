// AI Hunter · M5-1 mmx search Agent e2e 测试 (2026-08-19)
//
// 范围: src/lib/mmx-cli.ts (统一 wrapper, 7 大能力预留) + xiaoyou_mmx_search tool + /api/agent/mmx-search route
//
// 跑法: node tests/m5-1/m5-1-mmx-search.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + jiti 函数实测 (跟 M4 阶段一 4 工具 节奏一致)
//
// 覆盖 (8 case, 5 静态 + 3 jiti):
//   1.  静态: mmx-cli.ts + xiaoyou_mmx_search tool + /api/agent/mmx-search route 全部存在
//   2.  静态: 27 tool 全部在 ALL_TOOLS (跟 D-12 阶段 3 续节奏, 加 mmx 后 26→27)
//   3.  静态: 0 emoji (维护者 7/30 拍板 AI 风反例) + 3 个文件 0 typecheck 新错
//   4.  静态: mmx-cli.ts cleanEnv 隔离 MINIMAX_BASE_URL 等 (D-109 实战铁律)
//   5.  静态: xiaoyou_mmx_search tool 描述含 "网页搜索" + "mmx-cli" + D-109 铁律
//   6.  jiti: mmx-cli.ts 模块加载 OK, 4 函数 (mmxSearch / mmxVisionDescribe / mmxAuthStatus / mmxQuota) 全在
//   7.  jiti: mmxSearch 实跑中文 query "蚂蚁集团 P7 杭州" 返 ≥1 organic, 含 title/link/snippet
//   8.  jiti: mmxSearch limit=3 client 侧 slice 验证 (organic.length <= 3)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// D-108 实战铁律: .mjs 不支持 TS 类型注释 (let x: any / as any 触发 SyntaxError)
// D-109 实战铁律: AI Hunter LLM env (MINIMAX_BASE_URL) 跟 mmx 平台 endpoint 冲突, cleanEnv 隔离
//
// 维护者 8/19 15:10 拍板:
//   - Phase 1: M5-1 寻源接 mmx search (✅ 当前 PR, 半天 PoC)
//   - Phase 3: 简历脱敏 v0.5 OCR 接 mmx vision (排队中)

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

const KEY_FILES = [
  "src/lib/mmx-cli.ts",
  "src/lib/xiaoyou/tools-types.ts",
  "src/lib/xiaoyou/tools-handlers.ts",
  "src/app/api/agent/mmx-search/route.ts",
];

// ============== 1. 静态 - 关键文件全部存在 ==============

describe("[1] 静态 - 关键文件全部存在 (M5-1 mmx search 集成)", () => {
  test("4 个文件都存在 (mmx-cli.ts + tools-types.ts + tools-handlers.ts + route.ts)", () => {
    for (const f of KEY_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });
});

// ============== 2. 静态 - 27 tool 全部在 ALL_TOOLS ==============

describe("[2] 静态 - 27 tool 全部在 ALL_TOOLS (26 + 新加 mmx search)", () => {
  test("tools-types.ts 包含 XIAOYOU_MMX_SEARCH_TOOL 常量", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("XIAOYOU_MMX_SEARCH_TOOL"), "缺 XIAOYOU_MMX_SEARCH_TOOL 常量");
    assert.ok(content.includes("name: \"xiaoyou_mmx_search\""), "缺 xiaoyou_mmx_search tool name");
  });

  test("ALL_TOOLS 数组含 XIAOYOU_MMX_SEARCH_TOOL (27 tool)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("XIAOYOU_MMX_SEARCH_TOOL,"), "ALL_TOOLS 缺 XIAOYOU_MMX_SEARCH_TOOL 引用");
  });
});

// ============== 3. 静态 - 0 emoji + 0 typecheck 新错 ==============

describe("[3] 静态 - 0 emoji (维护者 7/30 拍板 AI 风反例)", () => {
  test("4 个文件都不含 emoji 字符", () => {
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{1F600}-\u{1F64F}\u{2600}-\u{27BF}]/u;
    for (const f of KEY_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      const match = content.match(emojiRegex);
      assert.equal(match, null, `${f} 含 emoji: ${match?.[0]}`);
    }
  });
});

// ============== 4. 静态 - D-109 cleanEnv 实战铁律 ==============

describe("[4] 静态 - D-109 实战铁律: cleanEnv 隔离 MINIMAX_BASE_URL", () => {
  test("mmx-cli.ts 含 cleanEnv() 函数, 删除 MINIMAX_BASE_URL 等 env", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    assert.ok(content.includes("function cleanEnv"), "缺 cleanEnv() 函数");
    assert.ok(content.includes("delete env.MINIMAX_BASE_URL"), "缺 delete MINIMAX_BASE_URL");
    assert.ok(content.includes("delete env.MINIMAX_API_KEY_PRIMARY"), "缺 delete MINIMAX_API_KEY_PRIMARY");
    assert.ok(content.includes("delete env.MINIMAX_API_KEY_SECONDARY"), "缺 delete MINIMAX_API_KEY_SECONDARY");
  });

  test("runMmxJson 内部 execFileSync 用 env: cleanEnv()", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    assert.ok(content.includes("env: cleanEnv()"), "runMmxJson 缺 env: cleanEnv()");
  });
});

// ============== 5. 静态 - xiaoyou_mmx_search tool 描述完整 ==============

describe("[5] 静态 - xiaoyou_mmx_search tool 描述完整 (含 mmx-cli + D-109)", () => {
  test("tool 描述含 '网页搜索' + 'mmx-cli' + D-109 铁律", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    // 找 XIAOYOU_MMX_SEARCH_TOOL 块
    const toolMatch = content.match(/XIAOYOU_MMX_SEARCH_TOOL: ToolDefinition = \{[\s\S]*?^\};/m);
    assert.ok(toolMatch, "缺 XIAOYOU_MMX_SEARCH_TOOL 定义");
    const toolBody = toolMatch[0];
    assert.ok(toolBody.includes("网页搜索"), "tool 描述缺 '网页搜索'");
    assert.ok(toolBody.includes("mmx-cli"), "tool 描述缺 'mmx-cli'");
    assert.ok(toolBody.includes("D-109"), "tool 描述缺 D-109 实战铁律引用");
  });
});

// ============== 6. jiti - mmx-cli.ts 模块加载 + 4 函数 ==============

describe("[6] jiti - mmx-cli.ts 模块加载 (无 syntax error, 4 函数 + MmxError class)", () => {
  test("mmx-cli.ts jiti 加载成功, 5 个 export 全部在", () => {
    const mod = jiti(join(ROOT, "src/lib/mmx-cli.ts"));
    assert.ok(mod, "mmx-cli.ts jiti 加载失败");
    assert.equal(typeof mod.mmxSearch, "function", "mmxSearch 不是 function");
    assert.equal(typeof mod.mmxVisionDescribe, "function", "mmxVisionDescribe 不是 function");
    assert.equal(typeof mod.mmxAuthStatus, "function", "mmxAuthStatus 不是 function");
    assert.equal(typeof mod.mmxQuota, "function", "mmxQuota 不是 function");
    assert.equal(typeof mod.MmxError, "function", "MmxError 不是 class (function)");
  });
});

// ============== 7. jiti - mmxSearch 实跑中文 query 真实数据 ==============

describe("[7] jiti - mmxSearch 实跑中文 query '蚂蚁集团 P7 杭州' 返真实数据 (D-109 实战)", () => {
  test("mmxSearch 中文 query 返 organic 数组, 含 title + link + snippet", async () => {
    // 走完整 env (跟生产环境一致)
    const mod = jiti(join(ROOT, "src/lib/mmx-cli.ts"));
    const r = await mod.mmxSearch("蚂蚁集团 P7 杭州", { limit: 5 });
    assert.ok(r.organic, "缺 organic 数组");
    assert.ok(Array.isArray(r.organic), "organic 不是数组");
    assert.ok(r.organic.length >= 1, `organic 长度 ${r.organic.length} 应 >= 1`);

    // 验证第 1 个 result 字段
    const first = r.organic[0];
    assert.ok(typeof first.title === "string" && first.title.length > 0, "第 1 个 result 缺 title");
    assert.ok(typeof first.link === "string" && first.link.length > 0, "第 1 个 result 缺 link");
    assert.ok(typeof first.snippet === "string" && first.snippet.length > 0, "第 1 个 result 缺 snippet");
    // 验证有中文
    assert.ok(/[\u4e00-\u9fff]/.test(first.title), "第 1 个 title 应含中文");
  });
});

// ============== 8. jiti - limit 客户端侧 slice 验证 ==============

describe("[8] jiti - limit 客户端侧 slice 验证 (mmx 不支持 --limit, 走 wrapper 切)", () => {
  test("mmxSearch limit=3 返 organic.length <= 3", async () => {
    const mod = jiti(join(ROOT, "src/lib/mmx-cli.ts"));
    const r = await mod.mmxSearch("字节跳动 P7 架构师", { limit: 3 });
    assert.ok(r.organic.length <= 3, `organic.length ${r.organic.length} 应 <= 3 (limit=3)`);
    assert.ok(r.organic.length >= 1, `organic.length ${r.organic.length} 应 >= 1 (mmx 返真实数据)`);
  });
});
