// 画像基线护栏 · 自身测试 (2026-11-30 第二十四轮)
//
// 一个"防回归"的护栏如果自己没测试, 它可能永远返回"通过"而没人发现 ——
// 那比没有护栏更危险 (给人虚假的安全感)。
// 这里用构造出来的"塌方快照"验证: 该拦的必须拦住, 该放的必须放行。

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const LIB = path.join(PROJECT_ROOT, "scripts/lib/profile-metrics.mjs");
const { compareSnapshots } = await import(LIB);

/** 一份"健康"的快照作为基线 */
const health = () => ({
  n: 49,
  dims: {
    foundation: { n: 47, mean: 77.8, sd: 3.68, min: 71, max: 86 },
    expertise: { n: 49, mean: 69.6, sd: 4.88, min: 58, max: 80 },
    traits: { n: 49, mean: 63.5, sd: 4.69, min: 53, max: 72 },
    growth: { n: 48, mean: 63.6, sd: 3.99, min: 55, max: 71 },
  },
  overall: { n: 49, mean: 69.08, sd: 3.19 },
  levels: { A: 13, B: 36 },
  subs: {
    project_practice: { n: 49, mean: 78, sd: 11.3 },
    resilience: { n: 28, mean: 70.6, sd: 7.2 },
    innovation: { n: 49, mean: 66.1, sd: 12.3 },
  },
  maxSubCorr: { pair: "project_practice|promotion", r: 0.45 },
});

describe("护栏: 该放行的放行", () => {
  test("与基线一致 → 无失败", () => {
    const { failures } = compareSnapshots(health(), health());
    assert.deepEqual(failures, []);
  });

  test("小抖动 (标准差略降 0.3、均值漂 0.5) → 只提醒不算失败", () => {
    const cur = health();
    cur.dims.expertise.sd = 4.55;
    cur.overall.mean = 69.5;
    const { failures, warns } = compareSnapshots(health(), cur);
    assert.deepEqual(failures, []);
    assert.ok(warns.length >= 1, "略降应进提醒");
  });

  test("新增子指标 → 不算回归", () => {
    const cur = health();
    cur.subs.new_metric = { n: 40, mean: 60, sd: 8 };
    const { failures } = compareSnapshots(health(), cur);
    assert.deepEqual(failures, []);
  });
});

describe("护栏: 该拦的拦住", () => {
  test("维度标准差塌方 (4.88 → 3.5) → 失败", () => {
    const cur = health();
    cur.dims.expertise.sd = 3.5;
    const { failures } = compareSnapshots(health(), cur);
    assert.ok(failures.some((f) => /专业能力.*标准差/.test(f)), failures.join("; "));
  });

  test("能算出分的人数减少 → 失败", () => {
    const cur = health();
    cur.overall.n = 45;
    const { failures } = compareSnapshots(health(), cur);
    assert.ok(failures.some((f) => /人数/.test(f)), failures.join("; "));
  });

  test("综合分均值大幅漂移 (69.1 → 72) → 失败", () => {
    const cur = health();
    cur.overall.mean = 72;
    const { failures } = compareSnapshots(health(), cur);
    assert.ok(failures.some((f) => /均值漂移/.test(f)), failures.join("; "));
  });

  test("新增重复计分 (相关 0.45 → 0.72) → 失败", () => {
    const cur = health();
    cur.maxSubCorr = { pair: "a|b", r: 0.72 };
    const { failures } = compareSnapshots(health(), cur);
    assert.ok(failures.some((f) => /相关/.test(f)), failures.join("; "));
  });

  test("子指标召回倒退 (抗压 28 → 20) → 失败", () => {
    const cur = health();
    cur.subs.resilience.n = 20;
    const { failures } = compareSnapshots(health(), cur);
    assert.ok(failures.some((f) => /resilience/.test(f)), failures.join("; "));
  });

  test("子指标召回小幅波动 (28 → 27) → 放行", () => {
    const cur = health();
    cur.subs.resilience.n = 27;
    const { failures } = compareSnapshots(health(), cur);
    assert.deepEqual(failures, []);
  });

  test("等级分布剧变 (A 13 → 3) → 失败", () => {
    const cur = health();
    cur.levels = { A: 3, B: 46 };
    const { failures } = compareSnapshots(health(), cur);
    assert.ok(failures.some((f) => /等级 A/.test(f)), failures.join("; "));
  });

  test("基线缺失 → 失败而不是静默通过", () => {
    const { failures } = compareSnapshots(null, health());
    assert.ok(failures.length > 0);
  });
});
