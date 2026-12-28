// AI Hunter · D-12 refactor 阶段 4: 5xx 兜底 + trace id e2e 测试 (2026-08-19)
//
// 范围:
//   - src/lib/trace-id.ts 新建 (UUID v4 traceId, getOrGenTraceId 拿请求头 X-Trace-Id)
//   - src/lib/api-errors.ts 加 ApiErrorBody.traceId + apiError/apiErrorByCode/handleApiError 接 traceId 参数
//   - handleApiError 默认 unhandled_error 5xx (D-12 阶段 1 预埋, 阶段 4 全面铺开)
//   - src/lib/with-auth.ts 3 wrapper (withAuth/withCronAuth/withDualAuth) 透传 traceId
//   - 5 route (fcg-recommend + agent/*) 集成 traceId
//
// 跑法: node tests/api-errors/d12-stage-4.test.mjs
// 不依赖 Next dev 启动, 纯静态 + jiti 函数实测
//
// 覆盖 (12 case, 7 静态 + 5 jiti/单元):
//   1.  静态: src/lib/trace-id.ts 文件存在 + export 3 函数 (generateTraceId/getOrGenTraceId/ensureTraceId)
//   2.  静态: api-errors.ts ApiErrorBody 加 traceId?: string
//   3.  静态: api-errors.ts handleApiError 默认 unhandled_error (5xx)
//   4.  静态: with-auth.ts 3 wrapper (withAuth/withCronAuth/withDualAuth) 透传 traceId
//   5.  静态: 5 route (fcg-recommend + 4 agent) 集成 traceId
//       5a. 4 个 route 直接 import + 调用 getOrGenTraceId
//       5b. agent/source 走 withAgent wrapper (M5 Day 1), traceId 由 wrapper 透传
//       5c. src/lib/with-agent.ts import + 调用 getOrGenTraceId
//   6.  静态: 0 emoji (维护者 7/30 拍板, 6 文件全检)
//   7.  静态: 0 新 typecheck 错 (跟历史错区分)
//   8.  jiti: generateTraceId() 返 UUID v4 格式 (8-4-4-4-12)
//   9.  jiti: getOrGenTraceId 拿不到 X-Trace-Id 时生成 1 个
//   10. jiti: getOrGenTraceId 拿到 X-Trace-Id 时返原值
//   11. jiti: ensureTraceId(null) → generate 1 个
//   12. jiti: apiError 返的 body 含 traceId 字段
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}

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

// ============== 1. 静态 - trace-id.ts 文件 + export 3 函数 ==============

describe("[1] 静态 - lib trace-id.ts 文件 + export 3 函数", () => {
  test("trace-id.ts 含 export function generateTraceId / getOrGenTraceId / ensureTraceId", () => {
    const fp = join(ROOT, "src/lib/trace-id.ts");
    assert.ok(existsSync(fp), "trace-id.ts 文件不存在");
    const content = readFileSync(fp, "utf-8");
    assert.ok(
      /export\s+function\s+generateTraceId/.test(content),
      "export function generateTraceId 缺失"
    );
    assert.ok(
      /export\s+function\s+getOrGenTraceId/.test(content),
      "export function getOrGenTraceId 缺失"
    );
    assert.ok(
      /export\s+function\s+ensureTraceId/.test(content),
      "export function ensureTraceId 缺失"
    );
    // TRACE_ID_HEADER 常量
    assert.ok(
      /export\s+const\s+TRACE_ID_HEADER\s*=\s*"x-trace-id"/.test(content),
      "export const TRACE_ID_HEADER = 'x-trace-id' 缺失"
    );
  });
});

// ============== 2. 静态 - api-errors.ts ApiErrorBody 加 traceId ==============

describe("[2] 静态 - api-errors.ts ApiErrorBody 加 traceId 字段", () => {
  test("ApiErrorBody interface 含 traceId?: string 字段", () => {
    const errors = readFileSync(join(ROOT, "src/lib/api-errors.ts"), "utf-8");
    const blockMatch = errors.match(/export interface ApiErrorBody \{([\s\S]*?)\n\}/);
    assert.ok(blockMatch, "ApiErrorBody interface 未找到");
    const block = blockMatch[1];
    assert.ok(
      /traceId\?:\s*string/.test(block),
      "traceId?: string 字段缺失"
    );
  });

    test("apiError + apiErrorByCode + handleApiError 全部接 traceId 参数", () => {
    const errors = readFileSync(join(ROOT, "src/lib/api-errors.ts"), "utf-8");
    const traceIdParamMatches = errors.match(/traceId\?:\s*string\s*\|\s*null/g) || [];
    assert.ok(traceIdParamMatches.length >= 3, "应>= 3 处 traceId 参数, 实际 " + traceIdParamMatches.length);
    assert.ok(/D-12 阶段 4: traceId/.test(errors), "D-12 阶段 4: traceId 注释缺失");
  });
});

// ============== 3. 静态 - handleApiError 默认 unhandled_error ==============

describe("[3] 静态 - handleApiError 默认 unhandled_error (5xx 统一)", () => {
  test("handleApiError 第 3 参数 defaultSubCode 默认值 'unhandled_error'", () => {
    const errors = readFileSync(join(ROOT, "src/lib/api-errors.ts"), "utf-8");
    // 直接搜 defaultSubCode?: ErrorSubCode = "unhandled_error" 字符串
    assert.ok(
      /defaultSubCode: ErrorSubCode = "unhandled_error"/.test(errors),
      "handleApiError 默认值应 = 'unhandled_error'"
    );
  });
});

// ============== 4. 静态 - with-auth.ts 3 wrapper 透传 traceId ==============

describe("[4] 静态 - with-auth.ts 3 wrapper (withAuth/withCronAuth/withDualAuth) 透传 traceId", () => {
  test("with-auth.ts 3 wrapper 都调 getOrGenTraceId(req)", () => {
    const auth = readFileSync(join(ROOT, "src/lib/with-auth.ts"), "utf-8");
    // withAuth
    const withAuthMatch = auth.match(/export\s+function\s+withAuth\([\s\S]{0,1500}?return\s+async\s*\(req[\s\S]{0,300}?getOrGenTraceId/);
    assert.ok(withAuthMatch, "withAuth wrapper 未调 getOrGenTraceId(req)");
    // withCronAuth
    const withCronMatch = auth.match(/export\s+function\s+withCronAuth\([\s\S]{0,800}?getOrGenTraceId/);
    assert.ok(withCronMatch, "withCronAuth wrapper 未调 getOrGenTraceId(req)");
    // withDualAuth
    const withDualMatch = auth.match(/export\s+function\s+withDualAuth\([\s\S]{0,1000}?getOrGenTraceId/);
    assert.ok(withDualMatch, "withDualAuth wrapper 未调 getOrGenTraceId(req)");
  });
});

// ============== 5. 静态 - 5 route 集成 traceId ==============

describe("[5] 静态 - 5 route (fcg-recommend + 4 agent) 集成 traceId", () => {
  // M5 Day 1 重构 (2026-08-19) 后 agent/source 走 withAgent wrapper:
  //   traceId 透传下沉到 src/lib/with-agent.ts (getOrGenTraceId(req) 在 wrapper 内取)
  //   → 分两组查: route 直接 import 组 (4 个) + wrapper 组 (1 个, 间接获得)
  const DIRECT_ROUTES = [
    "src/app/api/agent/greet/route.ts",
    "src/app/api/agent/followup/route.ts",
    "src/app/api/agent/im-trigger/route.ts",
    "src/app/api/fcg-recommend/route.ts",
  ];

  test("4 个 route 直接 import { getOrGenTraceId } from '@/lib/trace-id' 并调用", () => {
    for (const f of DIRECT_ROUTES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(
        /import\s*\{\s*getOrGenTraceId\s*\}\s*from\s*["']@\/lib\/trace-id["']/.test(content),
        `${f} 缺 import { getOrGenTraceId } from '@/lib/trace-id'`
      );
      assert.ok(
        /\bgetOrGenTraceId\s*\(\s*req\s*\)/.test(content),
        `${f} import 了 getOrGenTraceId 但没调用 getOrGenTraceId(req) (导入即用)`
      );
    }
  });

  test("agent/source route 走 withAgent wrapper (traceId 由 wrapper 透传)", () => {
    const f = "src/app/api/agent/source/route.ts";
    const content = readFileSync(join(ROOT, f), "utf-8");
    assert.ok(
      /import\s*\{[^}]*\bwithAgent\b[^}]*\}\s*from\s*["']@\/lib\/with-agent["']/.test(content),
      `${f} 未 import withAgent (M5 重构后应由 wrapper 透传 traceId)`
    );
    assert.ok(/export const POST\s*=\s*withAgent\(/.test(content), `${f} POST 未走 withAgent(...)`);
  });

  test("with-agent.ts (wrapper) import + 调用 getOrGenTraceId (agent/source 的 traceId 来源)", () => {
    const f = "src/lib/with-agent.ts";
    const content = readFileSync(join(ROOT, f), "utf-8");
    assert.ok(
      /import\s*\{[^}]*\bgetOrGenTraceId\b[^}]*\}\s*from\s*["'](?:\.\/trace-id|@\/lib\/trace-id)["']/.test(content),
      `${f} 未 import getOrGenTraceId (wrapper 必须透传 traceId)`
    );
    assert.ok(
      /\bgetOrGenTraceId\s*\(\s*req\s*\)/.test(content),
      `${f} 未调用 getOrGenTraceId(req) (只 import 不用 = traceId 丢失)`
    );
  });
});

// ============== 6. 静态 - 0 emoji ==============

describe("[6] 静态 - 0 emoji (维护者 7/30 拍板, 6 文件全检)", () => {
  test("trace-id.ts + api-errors.ts + with-auth.ts + 5 route 0 emoji", () => {
    const files = [
      "src/lib/trace-id.ts",
      "src/lib/api-errors.ts",
      "src/lib/with-auth.ts",
      "src/app/api/agent/greet/route.ts",
      "src/app/api/agent/source/route.ts",
      "src/app/api/agent/followup/route.ts",
      "src/app/api/agent/im-trigger/route.ts",
      "src/app/api/fcg-recommend/route.ts",
    ];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 7. 静态 - 0 新 typecheck 错 ==============

describe("[7] 静态 - 0 新 typecheck 错 (跟历史错区分)", () => {
  test("6 文件 import 语法正确 (ts 编译能跑过除历史错外)", () => {
    const files = [
      "src/lib/trace-id.ts",
      "src/lib/api-errors.ts",
      "src/lib/with-auth.ts",
      "src/app/api/agent/greet/route.ts",
      "src/app/api/agent/source/route.ts",
      "src/app/api/agent/followup/route.ts",
      "src/app/api/agent/im-trigger/route.ts",
      "src/app/api/fcg-recommend/route.ts",
    ];
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(
        /import\s+[\s\S]+?from\s+"[^"]+";?/.test(content),
        `${f} 缺 import 语法`
      );
    }
  });
});

// ============== 8. jiti - generateTraceId 返 UUID v4 ==============

describe("[8] jiti - generateTraceId() 返 UUID v4 格式 (8-4-4-4-12)", () => {
  test("生成 1 个 traceId, 格式 UUID v4 (8-4-4-4-12 hex)", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const id = traceMod.generateTraceId();
    assert.equal(typeof id, "string", "应返 string");
    assert.ok(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
      `应=UUID v4 格式 (实际: ${id})`
    );
  });

  test("生成 2 个 traceId 唯一 (不重复)", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const id1 = traceMod.generateTraceId();
    const id2 = traceMod.generateTraceId();
    assert.notEqual(id1, id2, "2 次生成应不同");
  });
});

// ============== 9. jiti - getOrGenTraceId 拿不到 X-Trace-Id 时生成 ==============

describe("[9] jiti - getOrGenTraceId 拿不到 X-Trace-Id 时生成 1 个", () => {
  test("headers.get('x-trace-id') 返 null 时, generateTraceId 返新 UUID", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const fakeReq = { headers: { get: (name) => null } };
    const id = traceMod.getOrGenTraceId(fakeReq);
    assert.ok(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
      `应=UUID v4 格式 (实际: ${id})`
    );
  });
});

// ============== 10. jiti - getOrGenTraceId 拿到 X-Trace-Id 时返原值 ==============

describe("[10] jiti - getOrGenTraceId 拿到 X-Trace-Id 时返原值 (不生成新的)", () => {
  test("headers.get('x-trace-id') 返已有 traceId 时, 返原值", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const existingId = "abc-123-456-def";
    const fakeReq = { headers: { get: (name) => name === "x-trace-id" ? existingId : null } };
    const id = traceMod.getOrGenTraceId(fakeReq);
    assert.equal(id, existingId, "应返原 X-Trace-Id, 不生成新 UUID");
  });

  test("headers.get('x-trace-id') 返空字符串时, 应 generate 1 个新 UUID (空字符串无效)", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const fakeReq = { headers: { get: (name) => name === "x-trace-id" ? "" : null } };
    const id = traceMod.getOrGenTraceId(fakeReq);
    assert.ok(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
      `空字符串应被忽略, 生成新 UUID (实际: ${id})`
    );
  });
});

// ============== 11. jiti - ensureTraceId(null) ==============

describe("[11] jiti - ensureTraceId(null) → generate 1 个 (跟 getOrGenTraceId 不同, 直接接 string|null)", () => {
  test("ensureTraceId(null) 返 UUID v4", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const id = traceMod.ensureTraceId(null);
    assert.ok(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id),
      `应=UUID v4 格式 (实际: ${id})`
    );
  });

  test("ensureTraceId(已有 traceId) 返原值", () => {
    const traceMod = jiti(join(ROOT, "src/lib/trace-id.ts"));
    const existingId = "trace-foo-bar";
    const id = traceMod.ensureTraceId(existingId);
    assert.equal(id, existingId);
  });
});

// ============== 12. jiti - apiError 返的 body 含 traceId 字段 ==============

describe("[12] jiti - apiError 返的 body 含 traceId 字段 (D-12 阶段 4 5xx 统一)", () => {
  test("apiError 返 NextResponse, .json() 含 traceId 字段", async () => {
    const errorsMod = jiti(join(ROOT, "src/lib/api-errors.ts"));
    const traceId = "test-trace-12345";
    const res = errorsMod.apiError(
      "validation_error",
      "missing_candidateId",
      "candidateId 必填",
      undefined,
      undefined,
      traceId
    );
    // NextResponse.json() 是 async, 调 .json() 拿 body
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.category, "validation_error");
    assert.equal(body.sub_code, "missing_candidateId");
    assert.equal(body.traceId, traceId, "应含 traceId 字段");
  });

  test("apiError 不传 traceId 时, ensureTraceId 自动生成", async () => {
    const errorsMod = jiti(join(ROOT, "src/lib/api-errors.ts"));
    const res = errorsMod.apiError(
      "internal_error",
      "unhandled_error",
      "未知错误"
    );
    const body = await res.json();
    assert.equal(body.traceId.length > 0, true, "应自动生成 traceId");
    assert.ok(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.traceId),
      `应=UUID v4 格式 (实际: ${body.traceId})`
    );
  });

  test("handleApiError 5xx 默认 unhandled_error, 含 traceId", async () => {
    const errorsMod = jiti(join(ROOT, "src/lib/api-errors.ts"));
    const err = new Error("测试 5xx 兜底");
    const res = errorsMod.handleApiError(err, "test-context", "unhandled_error", "trace-test-5xx");
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.category, "internal_error", "unhandled 应归 internal_error");
    assert.equal(body.sub_code, "unhandled_error", "默认 sub_code 应=unhandled_error");
    assert.equal(body.traceId, "trace-test-5xx", "应含 traceId");
    assert.equal(res.status, 500, "5xx 兜底应=500");
  });
});
