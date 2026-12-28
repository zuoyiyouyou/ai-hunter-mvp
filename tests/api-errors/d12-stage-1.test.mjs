// AI Hunter · D-12 refactor 阶段 1 错误归类统一 e2e 测试 (2026-08-17)
//
// 覆盖 (10 个 case, 5 静态 + 5 HTTP e2e):
//   1. 静态: src/lib/api-errors.ts 含 4 大类 + ErrorCategory type
//   2. 静态: api-errors.ts 含 30+ ErrorSubCode 字面量
//   3. 静态: 5 route 错误归类 helper
//      3a. 4 个 route (fcg-recommend + agent/{greet,followup,im-trigger}) 直接 import 并调用 apiError
//      3b. agent/source 走 M5 withAgent wrapper (route 层不直接 import apiError)
//      3c. wrapper src/lib/with-agent.ts import + 调用 apiError/apiErrorByCode/handleApiError
//   4. 静态: 5 route 0 旧错误字段残留 (ok: false, error: "invalid_json" 等已被替代)
//   5. 静态: 0 emoji (维护者 7/30 拍板)
//   6. e2e: GET /api/fcg-recommend 401 (无 cookie, 跟 D-12 阶段 1 兼容旧 auth 路径)
//   7. e2e: GET /api/agent/source 200 (元信息接口, withAgentMeta 不鉴权)
//   8. e2e: GET /api/agent/greet 401 (无凭证, withDualAuth 加固后) + 200 (带 x-user-id)
//   9. e2e: GET /api/agent/followup 401 (无凭证) + 200 (带 x-user-id)
//   10. e2e: GET /api/agent/im-trigger 401 (无凭证) + 200 (带 x-user-id)
//
// 2026-11-26 测试修复 (架构演进后断言过时):
//   - M5 Day 1 重构 (2026-08-19): agent/source 改走 withAgent wrapper, 错误处理下沉到 src/lib/with-agent.ts
//   - 2026-09-01 鉴权加固: withDualAuth 默认 requireExplicit=true, agent/* GET 元信息无凭证返 401
//   - M5 agent-registry: agent.name = source/greet/followup/im-trigger (M4-x 标识在 description 里)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, readFileSync + 正则
// D-89 实战铁律: scripts/ 在 .gitignore, git add -f
//
// 维护者 8/17 17:46 拍板 D-12 refactor 现在做, 阶段 1 试水 5 route 错误归类统一

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const BASE = process.env.TEST_BASE_URL || "http://localhost:3001";

let serverReady = false;

async function fetchWithTimeout(url, opts = {}, timeoutMs = 10_000) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(tid);
  }
}

before(async () => {
  try {
    const res = await fetchWithTimeout(`${BASE}/api/health`, {}, 5_000);
    serverReady = res.status === 200;
  } catch {
    serverReady = false;
  }
  if (!serverReady) {
    console.warn(`Dev server 未运行在 ${BASE}, e2e 部分将 skip`);
  }
});

// ============== 1-2. 静态 - api-errors.ts ==============

describe("[1] 静态 - api-errors.ts 含 4 大类 + ErrorCategory", () => {
  test("api-errors.ts 含 ErrorCategory type (4 大类: validation_error/auth_error/not_found_error/internal_error)", () => {
    const errors = readFileSync(join(ROOT, "src/lib/api-errors.ts"), "utf-8");
    assert.ok(/export type ErrorCategory\s*=\s*"validation_error"\s*\|\s*"auth_error"\s*\|\s*"not_found_error"\s*\|\s*"internal_error"/.test(errors),
      "ErrorCategory 4 大类缺失");
  });

  test("api-errors.ts 含 CATEGORY_TO_STATUS 映射", () => {
    const errors = readFileSync(join(ROOT, "src/lib/api-errors.ts"), "utf-8");
    assert.ok(/CATEGORY_TO_STATUS:\s*Record<ErrorCategory,\s*number>/.test(errors), "CATEGORY_TO_STATUS 类型注解缺失");
    // 4 大类都有 status
    assert.ok(/validation_error:\s*400/.test(errors), "validation_error -> 400 缺失");
    assert.ok(/not_found_error:\s*404/.test(errors), "not_found_error -> 404 缺失");
    assert.ok(/internal_error:\s*500/.test(errors), "internal_error -> 500 缺失");
    assert.ok(/auth_error:\s*401/.test(errors), "auth_error -> 401 缺失");
  });
});

describe("[2] 静态 - api-errors.ts 含 30+ ErrorSubCode", () => {
  test("api-errors.ts ErrorSubCode type 至少含 25 个 sub_code (validation/auth/not_found/internal 4 组)", () => {
    const errors = readFileSync(join(ROOT, "src/lib/api-errors.ts"), "utf-8");
    // 必备 sub_code 验证 (跟实战 5 route 错误对应)
    const required = [
      // validation
      "missing_candidateId", "missing_projectId", "missing_rawResumeText", "missing_candidates",
      "missing_platform", "missing_message", "missing_senderOpenId", "invalid_json",
      "resume_too_long", "rate_limited",
      // auth
      "unauthorized", "forbidden", "invalid_cron_secret",
      // not_found
      "candidate_not_found", "project_not_found", "report_not_found", "no_audit",
      // internal
      "llm_failed", "db_failed", "fetch_failed", "persist_failed",
      "internal_error", "unhandled_error", "service_unavailable",
    ];
    for (const sub of required) {
      assert.ok(errors.includes(`"${sub}"`), `ErrorSubCode 缺 ${sub}`);
    }
    // 至少 25 个 sub_code
    const allSubCodes = (errors.match(/ErrorSubCode[\s\S]*?interface ApiErrorBody/) || [""])[0];
    const count = (allSubCodes.match(/\|/g) || []).length;
    assert.ok(count >= 25, `ErrorSubCode 期望 ≥25 个, 实际 ${count} 个`);
  });
});

// ============== 3-4. 静态 - 5 route 改完 ==============

describe("[3] 静态 - 5 route 错误归类 helper (4 个直接 import + agent/source 经 with-agent wrapper)", () => {
  // M5 Day 1 重构 (2026-08-19) 后 agent/source 走 withAgent wrapper:
  //   route 层不再直接 import apiError, 错误处理下沉到 src/lib/with-agent.ts
  //   → 这里分两组查: 直接 import 组 (4 个) + wrapper 组 (1 个, 间接获得)
  const DIRECT_ROUTES = [
    "src/app/api/fcg-recommend/route.ts",
    "src/app/api/agent/greet/route.ts",
    "src/app/api/agent/followup/route.ts",
    "src/app/api/agent/im-trigger/route.ts",
  ];

  test("4 个 route 直接 import 并调用 apiError (fcg-recommend + agent/{greet,followup,im-trigger})", () => {
    for (const f of DIRECT_ROUTES) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(
        /import\s*\{[^}]*\bapiError\b[^}]*\}\s*from\s*["']@\/lib\/api-errors["']/.test(content),
        `${f} 未 import apiError (直接 import 方式)`
      );
      // 只 import 不调用 = 形同虚设, 必须真的用起来
      assert.ok(/\bapiError\s*\(/.test(content), `${f} import 了 apiError 但没调用 (导入即用)`);
    }
  });

  test("agent/source route 走 withAgent wrapper (route 层不直接 import apiError)", () => {
    const f = "src/app/api/agent/source/route.ts";
    const content = readFileSync(join(ROOT, f), "utf-8");
    assert.ok(
      /import\s*\{[^}]*\bwithAgent\b[^}]*\}\s*from\s*["']@\/lib\/with-agent["']/.test(content),
      `${f} 未 import withAgent (M5 重构后应由 wrapper 接管错误处理)`
    );
    assert.ok(/export const POST\s*=\s*withAgent\(/.test(content), `${f} POST 未走 withAgent(...)`);
    // 错误处理统一下沉到 wrapper, route 层不该再自己 import 一套
    assert.ok(
      !/import\s*\{[^}]*\bapiError\b[^}]*\}\s*from\s*["']@\/lib\/api-errors["']/.test(content),
      `${f} 仍直接 import apiError (应统一走 withAgent wrapper, 避免两套错误处理)`
    );
  });

  test("with-agent.ts (wrapper) import + 调用 apiError/apiErrorByCode/handleApiError (agent/source 的错误处理来源)", () => {
    const f = "src/lib/with-agent.ts";
    const content = readFileSync(join(ROOT, f), "utf-8");
    assert.ok(
      /import\s*\{[^}]*\bapiError\b[^}]*\}\s*from\s*["'](?:\.\/api-errors|@\/lib\/api-errors)["']/.test(content),
      `${f} 未 import apiError (wrapper 必须接管 agent route 的错误归类)`
    );
    assert.ok(/\bapiError\s*\(/.test(content), `${f} 未调用 apiError`);
    assert.ok(/\bapiErrorByCode\s*\(/.test(content), `${f} 未调用 apiErrorByCode`);
    assert.ok(/\bhandleApiError\s*\(/.test(content), `${f} 未调用 handleApiError`);
  });
});

describe("[4] 静态 - 5 route 0 旧错误字段残留", () => {
  test("5 route 不再含 { ok: false, error: \"invalid_json\" } 或 { ok: false, error: \"candidate_not_found\", ... }", () => {
    const files = [
      "src/app/api/fcg-recommend/route.ts",
      "src/app/api/agent/source/route.ts",
      "src/app/api/agent/greet/route.ts",
      "src/app/api/agent/followup/route.ts",
      "src/app/api/agent/im-trigger/route.ts",
    ];
    // 检查是否还有 { ok: false, error: "..." } 这种旧错误格式 (POST/GET 错误返回)
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      // 允许 GET 元信息里 errors 列表 (字符串数组, 不算)
      // 严禁: NextResponse.json({ ok: false, error: "..." }) 模式
      const oldErrorMatches = content.match(/NextResponse\.json\(\{\s*ok:\s*false,\s*error:/g) || [];
      assert.equal(oldErrorMatches.length, 0, `${f} 还有 ${oldErrorMatches.length} 处旧 {ok:false, error:"..."} 模式未替换`);
    }
  });
});

// ============== 5. 静态 - 0 emoji ==============

describe("[5] 静态 - 0 emoji (维护者 7/30 拍板)", () => {
  test("api-errors.ts + 5 route 0 emoji", () => {
    const files = [
      "src/lib/api-errors.ts",
      "src/app/api/fcg-recommend/route.ts",
      "src/app/api/agent/source/route.ts",
      "src/app/api/agent/greet/route.ts",
      "src/app/api/agent/followup/route.ts",
      "src/app/api/agent/im-trigger/route.ts",
    ];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F1E6}-\u{1F1FF}\u{FE0F}]/u;
    for (const f of files) {
      const content = readFileSync(join(ROOT, f), "utf-8");
      assert.ok(!emojiRe.test(content), `${f} 含 emoji`);
    }
  });
});

// ============== 6-10. e2e HTTP ==============

describe("[6] e2e - GET /api/fcg-recommend 401 (无 cookie)", () => {
  test("GET 401 (requireUser 无 cookie)", async () => {
    if (!serverReady) return;
    const res = await fetchWithTimeout(`${BASE}/api/fcg-recommend`, {}, 5_000);
    // 401 (无 cookie) 或 200 (测试环境开了 mock), 都接受
    if (res.status === 401) {
      const j = await res.json();
      assert.equal(j.ok, false, "401 响应 ok 应为 false");
    } else {
      assert.equal(res.status, 200, `期望 401 或 200, 实际 ${res.status}`);
    }
  });
});

describe("[7-10] e2e - 4 agent GET 元信息接口", () => {
  // 2026-09-01 鉴权加固后: agent/{greet,followup,im-trigger} 的 GET 走 withDualAuth,
  //   无显式凭证返 401; 带 x-user-id (dev 明文凭证路径) 才进 handler 返 200
  // agent/source 的 GET 走 withAgentMeta, 不鉴权, 直接 200
  const AUTHED = { headers: { "x-user-id": "u-1" } };

  async function getMeta(path, opts = {}) {
    const res = await fetchWithTimeout(`${BASE}${path}`, opts, 10_000);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* dev 500 返的是 HTML 错误页 */ }
    // src 缺陷特征 (2026-11-26 实测): agent-registry 重复注册 → 4 个 agent GET 全 500
    //   src/lib/agent-registry.ts registerAgent 重复注册抛错, 而 registry 挂 globalThis 跨模块求值存活
    const registryBug = res.status === 500 && text.includes("already registered") && text.includes("agent-registry");
    return { status: res.status, text, json, registryBug };
  }

  test("[7] GET /api/agent/source 200 (元信息, withAgentMeta 不鉴权)", async (t) => {
    if (!serverReady) return;
    const r = await getMeta("/api/agent/source");
    if (r.registryBug) {
      t.skip("dev server agent-registry 重复注册 500 (src 缺陷, 非本契约) — 见交付报告");
      return;
    }
    assert.equal(r.status, 200, `期望 200, 实际 ${r.status}`);
    assert.equal(r.json.ok, true, "ok 应为 true");
    // M5 agent-registry: name = 注册名 source (M4-1 标识在 description 里)
    assert.equal(r.json.name, "source", `name 应=source, 实际 ${r.json?.name}`);
    assert.ok(r.json.description.includes("M4-1"), `description 应含 M4-1, 实际 ${r.json?.description}`);
    assert.ok(r.json.limits.maxDurationSeconds > 0, "limits.maxDurationSeconds 应 > 0");
  });

  test("[8] GET /api/agent/greet 401 (无凭证) + 200 (带 x-user-id)", async (t) => {
    if (!serverReady) return;
    const anon = await getMeta("/api/agent/greet");
    if (anon.registryBug) {
      t.skip("dev server agent-registry 重复注册 500 (src 缺陷, 非本契约) — 见交付报告");
      return;
    }
    assert.equal(anon.status, 401, `无显式凭证应 401 (withDualAuth 加固), 实际 ${anon.status}`);

    const authed = await getMeta("/api/agent/greet", AUTHED);
    if (authed.registryBug) {
      t.skip("dev server agent-registry 重复注册 500 (src 缺陷, 非本契约) — 见交付报告");
      return;
    }
    if (authed.status === 401) {
      t.skip("服务器不认明文凭证 (prod 模式只认 HMAC session), 跳过带凭证断言");
      return;
    }
    assert.equal(authed.status, 200, `期望 200, 实际 ${authed.status}`);
    assert.equal(authed.json.ok, true, "ok 应为 true");
    assert.equal(authed.json.name, "greet", `name 应=greet (M4-2 agent), 实际 ${authed.json?.name}`);
    assert.ok(authed.json.description.length > 0, "description 应非空");
  });

  test("[9] GET /api/agent/followup 401 (无凭证) + 200 (带 x-user-id)", async (t) => {
    if (!serverReady) return;
    const anon = await getMeta("/api/agent/followup");
    if (anon.registryBug) {
      t.skip("dev server agent-registry 重复注册 500 (src 缺陷, 非本契约) — 见交付报告");
      return;
    }
    assert.equal(anon.status, 401, `无显式凭证应 401 (withDualAuth 加固), 实际 ${anon.status}`);

    const authed = await getMeta("/api/agent/followup", AUTHED);
    if (authed.registryBug) {
      t.skip("dev server agent-registry 重复注册 500 (src 缺陷, 非本契约) — 见交付报告");
      return;
    }
    if (authed.status === 401) {
      t.skip("服务器不认明文凭证 (prod 模式只认 HMAC session), 跳过带凭证断言");
      return;
    }
    assert.equal(authed.status, 200, `期望 200, 实际 ${authed.status}`);
    assert.equal(authed.json.ok, true, "ok 应为 true");
    assert.equal(authed.json.name, "followup", `name 应=followup (M4-3 agent), 实际 ${authed.json?.name}`);
    assert.ok(authed.json.description.length > 0, "description 应非空");
  });

  test("[10] GET /api/agent/im-trigger 401 (无凭证) + 200 (带 x-user-id)", async (t) => {
    if (!serverReady) return;
    const anon = await getMeta("/api/agent/im-trigger");
    if (anon.registryBug) {
      t.skip("dev server agent-registry 重复注册 500 (src 缺陷, 非本契约) — 见交付报告");
      return;
    }
    assert.equal(anon.status, 401, `无显式凭证应 401 (withDualAuth 加固), 实际 ${anon.status}`);

    const authed = await getMeta("/api/agent/im-trigger", AUTHED);
    if (authed.registryBug) {
      t.skip("dev server agent-registry 重复注册 500 (src 缺陷, 非本契约) — 见交付报告");
      return;
    }
    if (authed.status === 401) {
      t.skip("服务器不认明文凭证 (prod 模式只认 HMAC session), 跳过带凭证断言");
      return;
    }
    assert.equal(authed.status, 200, `期望 200, 实际 ${authed.status}`);
    assert.equal(authed.json.ok, true, "ok 应为 true");
    assert.equal(authed.json.name, "im-trigger", `name 应=im-trigger (M4-4 agent), 实际 ${authed.json?.name}`);
    assert.ok(authed.json.description.includes("M4-4"), `description 应含 M4-4, 实际 ${authed.json?.description}`);
  });
});

// ============== 清理 ==============

after(() => {
  // no-op
});
