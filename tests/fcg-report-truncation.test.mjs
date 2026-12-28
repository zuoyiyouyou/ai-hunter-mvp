// AI Hunter · FCG 推荐报告截断 / 坏缓存修复回归测试 (2026-12-18)
//
// 起因 (生产实证):
//   新页面 /fcg-recommend/new 生成报告失败:
//     `生成失败 · LLM 输出不是合法 JSON: {"basicInfo": {"name": "张金盼", ... "selfEvalua`
//   - 09:02 调用 completionTokens=6000 正好撞上 maxTokens=6000 → 输出截断;
//   - 09:05 调用 completionTokens=5961 (模型多写一个顶层 "}"), JSON 非法;
//   - 09:04 调用 90s 超时 (默认 timeout);
//   - 更糟的是旧代码把原始 LLM 文本直接当缓存值落盘, 坏 JSON 被缓存 24h, 重试一直命中失败。
//
// 本文件锁:
//   1) 预算: maxTokens 提到 12000 (重试 16000), 显式 timeout (首次 120s / 重试 150s),
//      总预算 ≤ 170s, 留在 route maxDuration=180s 内;
//   2) 缓存污染: JSON 解析 + validateSections 在 produce 内, 失败 throw ⇒ withLlmCache 不落盘;
//      读取缓存值后同样校验, 坏条目忽略并重调 LLM; 缓存版本 bump 到 v3;
//   3) 解析健壮性: 直接 parse 失败时兜底截取第一个 { 到最后一个 }, 不做截断 JSON 补全;
//   4) 解析/校验失败 (json_parse_failed/schema_invalid) 以 16000 + noCache 重试一次。
//
// 运行: node --test tests/fcg-report-truncation.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const require = createRequire(import.meta.url);

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, "src", rel), "utf8");

const FCG = "lib/fcg-recommend.ts";
const CACHE = "lib/llm-cache.ts";

describe("FCG 推荐报告: maxTokens / timeout 预算 (2026-12-18)", () => {
  test("1) maxTokens >= 12000 (重试 16000) 且不再用 6000", () => {
    const src = read(FCG);
    const m = src.match(/export const FCG_REPORT_MAX_TOKENS\s*=\s*([\d_]+)/);
    assert.ok(m, "缺 FCG_REPORT_MAX_TOKENS 常量");
    const maxTokens = Number(m[1].replace(/_/g, ""));
    assert.ok(maxTokens >= 12000, `maxTokens 应 >= 12000, 实际 ${maxTokens}`);
    assert.ok(maxTokens <= 16000, `maxTokens 不应超过 16000, 实际 ${maxTokens}`);

    const rm = src.match(/export const FCG_REPORT_RETRY_MAX_TOKENS\s*=\s*([\d_]+)/);
    assert.ok(rm, "缺 FCG_REPORT_RETRY_MAX_TOKENS 常量");
    const retryTokens = Number(rm[1].replace(/_/g, ""));
    assert.ok(retryTokens >= maxTokens && retryTokens <= 16000, `重试 maxTokens 应 >= ${maxTokens} 且 <= 16000, 实际 ${retryTokens}`);

    assert.ok(!/maxTokens:\s*6000\b/.test(src), "不应再出现 maxTokens: 6000");
    // llmChat 调用显式传 maxTokens 和 timeout 变量
    assert.ok(/maxTokens,\s*\n\s*timeout,/.test(src), "llmChat 调用应显式传 maxTokens + timeout");
  });

  test("2) 显式 timeout: 首次 >= 120s, 重试 >= 150s, 总预算留在 maxDuration 180s 内", () => {
    const src = read(FCG);
    const getNum = (name) => {
      const m = src.match(new RegExp(`export const ${name}\\s*=\\s*([\\d_]+)`));
      assert.ok(m, `缺 ${name} 常量`);
      return Number(m[1].replace(/_/g, ""));
    };
    const first = getNum("FCG_REPORT_TIMEOUT_MS");
    const retry = getNum("FCG_REPORT_RETRY_TIMEOUT_MS");
    const total = getNum("FCG_REPORT_TOTAL_BUDGET_MS");
    const minRetry = getNum("FCG_REPORT_MIN_RETRY_MS");
    assert.ok(first >= 120_000, `首次 timeout 应 >= 120000ms, 实际 ${first}`);
    assert.ok(retry >= 150_000, `重试 timeout 应 >= 150000ms, 实际 ${retry}`);
    assert.ok(total <= 170_000, `LLM 总预算应 <= 170000ms (route maxDuration=180s), 实际 ${total}`);
    assert.ok(minRetry > 0 && minRetry < total, "MIN_RETRY 应在 (0, total) 内");

    // route 的 maxDuration 仍是 180s
    const route = read("app/api/fcg-recommend/route.ts");
    assert.ok(/export const maxDuration\s*=\s*180/.test(route), "route maxDuration 应为 180");
    // 每次 timeout 都受剩余总预算钳制
    assert.ok(src.includes("Math.min("), "timeout 应按剩余预算钳制");
    assert.ok(src.includes("FCG_REPORT_TOTAL_BUDGET_MS - (Date.now() - t0)"), "应按已耗时计算剩余预算");
  });
});

describe("FCG 推荐报告: 缓存污染修复 (2026-12-18)", () => {
  test("3) 解析 + validateSections 在 produce 内, 失败 throw 不落缓存", () => {
    const src = read(FCG);
    const produceIdx = src.indexOf("produce: async () =>");
    assert.ok(produceIdx !== -1, "缺 produce: async () =>");
    const produceBlock = src.slice(produceIdx, src.indexOf("});", produceIdx));
    const parseIdx = produceBlock.indexOf("parseFcgReportJson(raw)");
    const validateIdx = produceBlock.indexOf("validateSections(parsedReport.value)");
    assert.ok(parseIdx !== -1, "produce 内应调用 parseFcgReportJson");
    assert.ok(validateIdx > parseIdx, "produce 内应在解析之后调用 validateSections");
    assert.ok(produceBlock.includes('throw buildFcgOutputError("json_parse_failed"'), "解析失败应 throw");
    assert.ok(produceBlock.includes('throw buildFcgOutputError("schema_invalid"'), "校验失败应 throw");
    assert.ok(produceBlock.includes("return validated.sections!"), "produce 只返回通过校验的 sections");

    // withLlmCache 只在 produce resolve 后写缓存; throw 时 finally 清理 inflight
    const cacheSrc = read(CACHE);
    const pIdx = cacheSrc.indexOf("const p = (async () => {");
    const pBlock = cacheSrc.slice(pIdx, cacheSrc.indexOf("})();", pIdx));
    assert.ok(pBlock.indexOf("await opts.produce()") < pBlock.indexOf("writeCache("), "writeCache 必须在 produce 成功之后");
    assert.ok(cacheSrc.includes("only 缓存成功结果") || cacheSrc.includes("只缓存成功结果"), "llm-cache 应保持只缓存成功结果的语义");
    assert.ok(/finally\s*\{\s*inflight\.delete\(key\)/.test(cacheSrc), "produce throw 时 finally 应清理 inflight");
  });

  test("4) 缓存值读取后同样校验; 坏缓存忽略并重调 LLM; 版本 bump 到 v3", () => {
    const src = read(FCG);
    assert.ok(src.includes('GLLOE_REPORT_CACHE_VERSION = "v3"'), "缓存版本应 bump 到 v3 (缓存值格式变更 + 作废旧坏条目)");
    assert.ok(src.includes("isValidCachedSections(cached.value)"), "读缓存后必须校验缓存值");
    const badCacheIdx = src.indexOf("if (!isValidCachedSections(cached.value))");
    const badCacheBlock = src.slice(badCacheIdx, badCacheIdx + 400);
    assert.ok(badCacheBlock.includes("continue;"), "坏缓存应忽略并进入重试 (noCache)");
    // 重试时 noCache=true (跳过读缓存), 成功后覆盖写回同一 key
    assert.ok(src.includes("noCache: isRetry ? true : input.noCache === true"), "重试必须跳过读缓存");
    assert.ok(src.includes("export function isValidCachedSections"), "应导出 isValidCachedSections 便于校验");
  });

  test("5) 解析/校验失败 (json_parse_failed / schema_invalid) 重试一次 (16000 + noCache)", () => {
    const src = read(FCG);
    assert.ok(/for \(let attempt = 1; attempt <= 2; attempt\+\+\)/.test(src), "最多 2 次尝试");
    assert.ok(src.includes('code === "json_parse_failed" || code === "schema_invalid"'), "应识别可重试的解析/校验错误");
    assert.ok(src.includes("if (!isRetry) continue;"), "首次失败应 continue 重试, 重试后不再重试");
    assert.ok(src.includes("const maxTokens = isRetry ? FCG_REPORT_RETRY_MAX_TOKENS : FCG_REPORT_MAX_TOKENS"), "首次/重试使用不同 maxTokens");
  });
});

describe("FCG 推荐报告: 防御性 JSON 提取 + 纯函数行为", () => {
  test("6) 源码含「第一个 { 到最后一个 }」兜底提取, 且不做截断补全", () => {
    const src = read(FCG);
    assert.ok(src.includes('text.indexOf("{")'), "应有第一个 { 的定位");
    assert.ok(src.includes('text.lastIndexOf("}")'), "应有最后一个 } 的定位");
    assert.ok(src.includes("text.slice(start, end + 1)"), "应截取 { 到 } 再试 JSON.parse");
    assert.ok(src.includes("不做任何「截断 JSON 自动补全」"), "注释应写明不做截断补全");
    assert.ok(src.includes("export function parseFcgReportJson"), "应导出 parseFcgReportJson");
  });

  test("7) parseFcgReportJson / isValidCachedSections 真跑 (不调 LLM)", () => {
    const jiti = getJiti();
    const mod = jiti(path.join(PROJECT_ROOT, "src", FCG));

    // 直接合法 JSON
    const okDirect = mod.parseFcgReportJson('{"a":1}');
    assert.deepEqual(okDirect, { ok: true, value: { a: 1 } });
    // 前后有多余解释文字 → 兜底截取第一个 { 到最后一个 }
    const okWrapped = mod.parseFcgReportJson('说明文字\n{"a": {"b": 2}}\n以上');
    assert.equal(okWrapped.ok, true);
    assert.deepEqual(okWrapped.value, { a: { b: 2 } });
    // 截断 JSON (生产 09:02 案例) → 必须失败, 不凭空补全
    const truncated = mod.parseFcgReportJson('{"basicInfo":{"name":"张金盼"},"selfEvaluation":"a');
    assert.equal(truncated.ok, false, "截断 JSON 不应被补全");
    assert.ok(truncated.message.includes("LLM 输出不是合法 JSON"), "应保持旧错误文案前缀");
    // 多写一个顶层 } (生产 09:05 案例) → 同样失败 (交给重试)
    const extraBrace = mod.parseFcgReportJson('{"basicInfo":{"name":"张金盼"}}}');
    assert.equal(extraBrace.ok, false, "多写顶层 } 应判非法 JSON");
    // 空输出
    assert.equal(mod.parseFcgReportJson("").ok, false);

    // 缓存值校验: 旧格式字符串 / 非法对象都不算有效; 完整 7 段对象才算
    assert.equal(mod.isValidCachedSections('{"basicInfo":{"name":"x"}}'), false, "旧的原始字符串缓存不可直接返回");
    assert.equal(mod.isValidCachedSections({ basicInfo: { name: "x" } }), false, "缺段的缓存对象应被拒绝");
    assert.equal(mod.isValidCachedSections(null), false);
    const validSections = {
      basicInfo: { name: "张金盼" },
      selfEvaluation: "ok",
      education: [],
      salary: {},
      workExperience: [],
      projects: [],
      aiRecommendation: { strengths: [], concerns: [], overallScore: 80, recommendation: "recommend", confidence: 0.8, keyPoints: [] },
    };
    assert.equal(mod.isValidCachedSections(validSections), true, "通过 validateSections 的对象才有效");
  });

  test("8) withLlmCache: produce throw 不写缓存, 成功后正常落盘 (真跑临时缓存目录)", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "aihunter-llm-cache-test-"));
    const prevDir = process.env.LLM_CACHE_DIR;
    process.env.LLM_CACHE_DIR = tmpDir;
    const prevDisabled = process.env.LLM_CACHE_DISABLED;
    delete process.env.LLM_CACHE_DISABLED;
    try {
      // 独立 jiti 实例 + requireCache:false: llm-cache.ts 在模块加载时读取 LLM_CACHE_DIR,
      //   不能复用上面 getJiti() 已加载过的实例 (会把测试数据写进仓库 .cache/llm)。
      const jitiFactory = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"));
      const isolatedJiti = jitiFactory(PROJECT_ROOT, {
        interopDefault: true,
        esmResolve: true,
        cache: false,
        requireCache: false,
        alias: { "@": path.join(PROJECT_ROOT, "src") },
      });
      const cacheMod = isolatedJiti(path.join(PROJECT_ROOT, "src", CACHE));
      const opts = {
        namespace: "fcg-report-test",
        version: "v-test",
        model: "test-model",
        keyParts: ["a", "b"],
        ttlMs: 60_000,
      };
      // produce throw (模拟非法 JSON) → 不落盘 + inflight 清理 (可再次调用)
      await assert.rejects(
        () => cacheMod.withLlmCache({ ...opts, produce: async () => { throw new Error("bad json"); } }),
        /bad json/,
      );
      assert.equal(readdirSync(tmpDir).filter((f) => f.endsWith(".json")).length, 0, "produce throw 不应写入缓存");

      // 成功后写入; 再调用命中缓存不再执行 produce
      let calls = 0;
      const first = await cacheMod.withLlmCache({ ...opts, produce: async () => { calls++; return { ok: true }; } });
      assert.equal(first.cached, false);
      assert.deepEqual(first.value, { ok: true });
      assert.equal(readdirSync(tmpDir).filter((f) => f.endsWith(".json")).length, 1, "成功结果应落盘");
      const second = await cacheMod.withLlmCache({ ...opts, produce: async () => { calls++; return { ok: false }; } });
      assert.equal(second.cached, true);
      assert.equal(calls, 1, "命中缓存不应再调 produce");

      // noCache 跳过读缓存并覆盖写回
      const third = await cacheMod.withLlmCache({ ...opts, noCache: true, produce: async () => { calls++; return { ok: "retry" }; } });
      assert.equal(third.cached, false);
      assert.deepEqual(third.value, { ok: "retry" });
      assert.equal(calls, 2);
      const fourth = await cacheMod.withLlmCache({ ...opts, produce: async () => { calls++; return { ok: "never" }; } });
      assert.equal(fourth.cached, true);
      assert.deepEqual(fourth.value, { ok: "retry" }, "noCache 重试成功后应覆盖旧缓存");
    } finally {
      if (prevDir === undefined) delete process.env.LLM_CACHE_DIR;
      else process.env.LLM_CACHE_DIR = prevDir;
      if (prevDisabled === undefined) delete process.env.LLM_CACHE_DISABLED;
      else process.env.LLM_CACHE_DISABLED = prevDisabled;
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
