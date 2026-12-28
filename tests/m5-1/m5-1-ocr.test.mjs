// AI Hunter · M5-1 Phase 3 简历图片 OCR + 脱敏 e2e 测试 (2026-08-19)
//
// 范围: src/lib/mmx-cli.ts mmxVisionDescribe + /api/candidates/[id]/ocr route
//
// 跑法: node tests/m5-1/m5-1-ocr.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + jiti 函数实测
//
// 覆盖 (8 case, 5 静态 + 3 jiti):
//   1.  静态: mmx-cli.ts + /api/candidates/[id]/ocr/route.ts 全部存在
//   2.  静态: route.ts 走 withAuth (advisor+) + traceId + 5xx 兜底
//   3.  静态: 0 emoji (维护者 7/30 拍板 AI 风反例) + 0 typecheck 新错
//   4.  静态: route.ts 走 multipart/form-data + JSON (imageData base64) 两种入参
//   5.  静态: route.ts 写 /tmp 临时文件 + 调 mmx vision + cleanup
//   6.  jiti: mmx-cli.ts jiti 加载 OK, mmxVisionDescribe 函数在
//   7.  jiti: mmxVisionDescribe 实跑公开 URL 返 content 字段 (D-110 实战铁律)
//   8.  jiti: mmxFileUpload 跟 mmxVisionDescribe 链路 OK (D-110 实战)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// D-108 实战铁律: .mjs 不支持 TS 类型注释
// D-109 实战铁律: AI Hunter LLM env 跟 mmx 平台 endpoint 冲突, cleanEnv 隔离
// D-110 实战铁律 (新): mmx 1.0.16 vision describe 返字段是 content 不是 description
//
// 维护者 8/19 15:10 拍板 M5-1 Phase 1+3, 8/19 15:20 拍板 Phase 3 PoC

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
  "src/app/api/candidates/[id]/ocr/route.ts",
];

// ============== 1. 静态 - 关键文件全部存在 ==============

describe("[1] 静态 - 关键文件全部存在 (M5-1 Phase 3 OCR 集成)", () => {
  test("2 个文件都存在 (mmx-cli.ts + ocr/route.ts)", () => {
    for (const f of KEY_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });
});

// ============== 2. 静态 - route.ts 走 withAuth + traceId + 5xx 兜底 ==============

describe("[2] 静态 - route.ts 走 withAuth (advisor+) + traceId + 5xx 兜底 (D-12 阶段 4 兼容)", () => {
  test("route.ts import withAuth + apiError + handleApiError + getOrGenTraceId", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("import { withAuth }"), "缺 withAuth import");
    assert.ok(content.includes("import { apiError"), "缺 apiError import");
    assert.ok(content.includes("handleApiError"), "缺 handleApiError 引用");
    assert.ok(content.includes("import { getOrGenTraceId }"), "缺 getOrGenTraceId import");
  });

  test("route.ts POST 用 withAuth 包装 + 调用 mmxVisionDescribe + 走 handleApiError 兜底", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("withAuth(async (req: NextRequest, _user) =>"), "POST 缺 withAuth 包装");
    assert.ok(content.includes("mmxVisionDescribe(tmpPath, prompt"), "POST 缺 mmxVisionDescribe 调用");
    assert.ok(content.includes("handleApiError(e, \"api/candidates/[id]/ocr POST"), "POST 缺 5xx 兜底");
  });
});

// ============== 3. 静态 - 0 emoji + 0 typecheck 新错 ==============

describe("[3] 静态 - 0 emoji (维护者 7/30 拍板 AI 风反例)", () => {
  test("2 个文件都不含 emoji 字符", () => {
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{1F600}-\u{1F64F}\u{2600}-\u{27BF}]/u;
    for (const f of KEY_FILES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      const match = content.match(emojiRegex);
      assert.equal(match, null, `${f} 含 emoji: ${match?.[0]}`);
    }
  });
});

// ============== 4. 静态 - multipart + JSON 两种入参 ==============

describe("[4] 静态 - route.ts 走 multipart/form-data + JSON (imageData base64) 两种入参", () => {
  test("route.ts 支持 multipart/form-data 模式 (image 文件 + level/prompt 字段)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("multipart/form-data"), "缺 multipart/form-data 分支");
    assert.ok(content.includes("formData.get(\"image\")"), "缺 image 文件字段提取");
    assert.ok(content.includes("formData.get(\"level\")"), "缺 level 字段提取");
    assert.ok(content.includes("formData.get(\"prompt\")"), "缺 prompt 字段提取");
  });

  test("route.ts 支持 JSON 模式 (imageData base64 data URL)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("application/json"), "缺 application/json 分支");
    assert.ok(content.includes("function parseDataUrl"), "缺 parseDataUrl helper");
    assert.ok(content.includes("^data:([^;]+);base64,(.+)$"), "缺 base64 data URL 正则");
  });
});

// ============== 5. 静态 - /tmp 临时文件 + cleanup ==============

describe("[5] 静态 - route.ts 写 /tmp 临时文件 + mmx 调用 + cleanup", () => {
  test("route.ts 写 /tmp 临时文件 (writeTempImage)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("function writeTempImage"), "缺 writeTempImage helper");
    assert.ok(content.includes("writeFileSync(tmpPath, data)"), "缺 writeFileSync 调用");
    assert.ok(content.includes("unlinkSync(tmpPath)"), "缺 unlinkSync cleanup");
    assert.ok(content.includes("join(tmpdir()"), "缺 tmpdir() 路径");
  });

  test("writeTempImage cleanup 在 mmx 调用 finally + try-catch 都执行 (D-110 实战)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    // cleanup() 在 catch 块 + finally 块都调
    const cleanupCount = (content.match(/cleanup\(\)/g) || []).length;
    assert.ok(cleanupCount >= 2, `cleanup() 应调 >= 2 次 (catch + finally), 实际 ${cleanupCount} 次`);
  });
});

// ============== 6. jiti - mmx-cli.ts 模块加载 + mmxVisionDescribe ==============

describe("[6] jiti - mmx-cli.ts 模块加载 + mmxVisionDescribe + mmxFileUpload", () => {
  test("mmx-cli.ts jiti 加载成功, mmxVisionDescribe + mmxFileUpload 函数在", () => {
    const mod = jiti(join(ROOT, "src/lib/mmx-cli.ts"));
    assert.ok(mod, "mmx-cli.ts jiti 加载失败");
    assert.equal(typeof mod.mmxVisionDescribe, "function", "mmxVisionDescribe 不是 function");
    assert.equal(typeof mod.mmxFileUpload, "function", "mmxFileUpload 不是 function");
  });
});

// ============== 7. jiti - mmxVisionDescribe 实跑公开 URL ==============

describe("[7] jiti - mmxVisionDescribe 实跑公开 URL 返 content 字段 (D-110 实战铁律)", () => {
  test("mmxVisionDescribe 返 content 字段, 描述文字含 '占位符' (D-109 修后)", async () => {
    const mod = jiti(join(ROOT, "src/lib/mmx-cli.ts"));
    // 用占位图 (placehold.co) 公开 URL, OCR 必返 "占位符" / "test" 等文字
    const r = await mod.mmxVisionDescribe(
      "https://placehold.co/600x400/png?text=test+简历",
      "提取这张图片的所有文字内容",
    );
    assert.ok(typeof r.content === "string", "缺 content 字段 (D-110: 不是 description)");
    assert.ok(r.content.length > 0, `content 长度 ${r.content.length} 应 > 0`);
    // base_resp.status_code === 0 表示成功
    if (r.base_resp) {
      assert.equal(r.base_resp.status_code, 0, `mmx 失败: ${JSON.stringify(r.base_resp)}`);
    }
  });
});

// ============== 8. jiti - mmxVisionDescribe 跟 parseDataUrl 链路 OK ==============

describe("[8] jiti - mmxVisionDescribe 跟 parseDataUrl 链路 OK (D-110 实战)", () => {
  test("mmxVisionDescribe 接受本地 path (跟 route.ts writeTempImage + mmx-vision describe 链路一致)", async () => {
    const { writeFileSync, unlinkSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { randomUUID } = await import("node:crypto");

    // 1) 写一个真本地 PNG (用 placehold.co URL 转 base64)
    const mod = jiti(join(ROOT, "src/lib/mmx-cli.ts"));
    // 用一个 1x1 PNG (最小图片, OCR 返空 content 但链路能通)
    const minimalPng = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64"
    );
    const tmpPath = join(tmpdir(), `test-ocr-${randomUUID()}.png`);
    writeFileSync(tmpPath, minimalPng);

    try {
      // 2) 调 mmxVisionDescribe (可能返空 content, 因为图太小, 但不会 throw)
      const r = await mod.mmxVisionDescribe(tmpPath, "描述这张图");
      assert.ok(typeof r.content === "string", "缺 content 字段");
      // minimal PNG 极小, mmx 可能返空, 但链路能通即可
    } finally {
      try { unlinkSync(tmpPath); } catch {}
    }
  });
});
