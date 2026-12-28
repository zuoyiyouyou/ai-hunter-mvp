// 主表/子表一致性判定的单元测试 (2026-11-30 第二十一轮)
//
// 这个判定决定了"哪些候选人值得回填"。判错的两种后果都很糟:
//   漏判 → 断链永远修不到 (画像一直空着, 没人知道)
//   误判 → 把子表里的人工数据覆盖掉 (比空着更糟)
//
// 所以单独锁住: rawCount 的五种输入形态、五种状态、以及"可重建列表"的口径。
//
// 运行: node --test tests/sections-consistency.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const LIB = path.join(PROJECT_ROOT, "scripts/lib/sections-consistency.mjs");

const { rawCount, classifyConsistency, needsAction } = await import(LIB);

describe("rawCount: 主表原值 → 条数", () => {
  test("null / undefined / 空串 → 0", () => {
    assert.equal(rawCount(null), 0);
    assert.equal(rawCount(undefined), 0);
    assert.equal(rawCount(""), 0);
    assert.equal(rawCount("   "), 0);
  });

  test("空数组 / 空对象 / 字符串 null → 0 (不能当成有内容)", () => {
    assert.equal(rawCount("[]"), 0);
    assert.equal(rawCount("{}"), 0);
    assert.equal(rawCount("null"), 0);
    assert.equal(rawCount("  []  "), 0);
  });

  test("JSON 数组 → 元素个数", () => {
    assert.equal(rawCount(JSON.stringify([{ company: "A" }, { company: "B" }])), 2);
    assert.equal(rawCount("[]"), 0);
    assert.equal(rawCount(JSON.stringify([1, 2, 3])), 3);
  });

  test("已经是数组 (未经序列化) → 元素个数", () => {
    assert.equal(rawCount([{ a: 1 }, { a: 2 }]), 2);
  });

  test("JSON 对象 → 键数", () => {
    assert.equal(rawCount(JSON.stringify({ total_years: 2, max_team_size: 5 })), 2);
  });

  test("自由文本 → -1 (有内容但数不出条数)", () => {
    assert.equal(rawCount("清华大学 本科"), -1);
    assert.equal(rawCount("2015-2019 某公司 工程师"), -1);
  });
});

describe("classifyConsistency: 五种状态", () => {
  const T = (works, projects, educations) => ({ works, projects, educations });
  const RAW = (work, project, edu) => ({ rawWork: work, rawProject: project, rawEdu: edu });
  const json2 = JSON.stringify([{}, {}]);

  test("empty: 两边都空", () => {
    const v = classifyConsistency(RAW(null, null, null), T(0, 0, 0));
    assert.equal(v.state, "empty");
    assert.deepEqual(v.fixable, []);
  });

  test("raw-only: 主表有、子表空 → 可重建", () => {
    const v = classifyConsistency(RAW(json2, null, null), T(0, 0, 0));
    assert.equal(v.state, "raw-only");
    assert.deepEqual(v.fixable, ["work"]);
  });

  test("raw-only 也覆盖自由文本 (子表空)", () => {
    const v = classifyConsistency(RAW(null, null, "清华大学 本科"), T(0, 0, 0));
    assert.equal(v.state, "raw-only");
    assert.deepEqual(v.unreadable, ["edu"]);
    // 关键: 自由文本必须进 fixable, 否则教育子表永远补不上
    assert.deepEqual(v.fixable, ["edu"]);
  });

  test("table-only: 只有子表有 (手工编辑口径) → 不动", () => {
    const v = classifyConsistency(RAW(null, null, null), T(0, 0, 1));
    assert.equal(v.state, "table-only");
    assert.deepEqual(v.fixable, []);
    assert.equal(needsAction(v.state), false);
  });

  test("ok: 两边都有且条数一致", () => {
    const v = classifyConsistency(RAW(json2, json2, json2), T(2, 2, 2));
    assert.equal(v.state, "ok");
    assert.deepEqual(v.fixable, []);
  });

  test("count-mismatch: 条数不一致 → 不动, 交人工", () => {
    const v = classifyConsistency(RAW(json2, null, null), T(3, 0, 0));
    assert.equal(v.state, "count-mismatch");
    assert.deepEqual(v.mismatch, ["work"]);
    assert.deepEqual(v.fixable, [], "条数不一致时绝不能自动重建, 分不出哪份新");
    assert.equal(needsAction(v.state), true);
  });
});

describe("混合情形", () => {
  const T = (works, projects, educations) => ({ works, projects, educations });
  const RAW = (work, project, edu) => ({ rawWork: work, rawProject: project, rawEdu: edu });

  test("只有教育缺, 其它两段正常 → fixable 只含 edu (不碰已有数据)", () => {
    const two = JSON.stringify([{}, {}]);
    const v = classifyConsistency(RAW(two, two, two), T(2, 2, 0));
    assert.equal(v.state, "raw-only");
    assert.deepEqual(v.fixable, ["edu"]);
  });

  test("三段都缺 → fixable 三段全含", () => {
    const two = JSON.stringify([{}, {}]);
    const v = classifyConsistency(RAW(two, two, two), T(0, 0, 0));
    assert.deepEqual(v.fixable.sort(), ["edu", "project", "work"]);
  });

  test("一段 mismatch + 一段 raw-only → 判 raw-only, 但 fixable 只含可重建的那段", () => {
    const two = JSON.stringify([{}, {}]);
    const v = classifyConsistency(RAW(two, two, null), T(3, 0, 0));
    // 优先级: raw-only 高于 count-mismatch —— 因为"能自动修的那段"可以先修,
    // 而 mismatch 那段仍会单独报给人工, 不会被自动覆盖。
    assert.equal(v.state, "raw-only");
    assert.deepEqual(v.fixable, ["project"], "只补项目, 不动条数不一致的工作经历");
    assert.deepEqual(v.mismatch, ["work"]);
  });

  test("两段已一致、一段有内容但子表空 → 只补空的那段", () => {
    const two = JSON.stringify([{}, {}]);
    const v = classifyConsistency(RAW(two, two, two), T(2, 0, 2));
    assert.equal(v.state, "raw-only");
    assert.deepEqual(v.fixable, ["project"]);
  });
});
