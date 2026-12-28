// 画像输入健康度 · 回归测试 (2026-11-30 第十八轮)
//
// 起因: 第十六轮量出生产库 38 个候选人**全部**判 NA 级。但"全部 NA"这个结论指导不了动作:
//   是没录数据? 还是录了解析不出来? 还是口径太严?
// 三者的处理动作完全不同 —— 混在一起看, 就会一直去调公式, 而问题其实在录入。
//
// 这块只统计"输入齐不齐"(有原文/工作经历/项目/学历), 不跑画像、不算分。
// 成本考虑: 全库跑 buildTalentProfile 要读 4 张表并计算, 首页每次打开都跑不现实;
// 4 条 count 就能拿到这四个覆盖率。
//
// 运行: node --test tests/profile-coverage.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const M = jiti(path.join(PROJECT_ROOT, "src/lib/server/profile-coverage.ts"));
const { summarizeCoverage, COVERAGE_LOW, COVERAGE_GOOD } = M;

const base = { total: 100, withRawText: 100, withWork: 100, withProject: 100, withEdu: 100 };

describe("1. 结论要能分辨三种情况", () => {
  test("没有候选人 → 直接说无需评估, 不给短板", () => {
    const r = summarizeCoverage({ total: 0, withRawText: 0, withWork: 0, withProject: 0, withEdu: 0 });
    assert.equal(r.total, 0);
    assert.equal(r.weakSpot, null);
    assert.match(r.verdict, /暂无候选人/);
  });

  test("输入齐全 → 指向'查解析与口径', 而不是让人去补录", () => {
    const r = summarizeCoverage(base);
    assert.equal(r.weakSpot, null);
    assert.match(r.verdict, /解析与口径/);
    assert.match(r.verdict, /不是补录问题/, "齐全时要明确排除'补录'这个动作");
  });

  test("多栏偏低 → 明确指出是输入问题, 调公式没用", () => {
    // 原文齐全 (能重新解析), 另外三栏基本没录
    const r = summarizeCoverage({ total: 38, withRawText: 38, withWork: 3, withProject: 1, withEdu: 0 });
    assert.match(r.verdict, /3 栏覆盖率不足一半/);
    assert.match(r.verdict, /输入/);
    assert.ok(r.weakSpot);
  });

  test("只有一栏偏低 → 点名那一栏并给百分比", () => {
    const r = summarizeCoverage({ ...base, withProject: 20 });
    assert.equal(r.weakSpot, "项目经历");
    assert.match(r.verdict, /项目经历/);
    assert.match(r.verdict, /20%/);
  });
});

describe("2. 数值边界", () => {
  test("covered 不会超过 total (脏数据不产生 >100% 的进度条)", () => {
    const r = summarizeCoverage({ total: 10, withRawText: 99, withWork: -5, withProject: 10, withEdu: 10 });
    const raw = r.rows.find((x) => x.key === "rawText");
    const work = r.rows.find((x) => x.key === "work");
    assert.equal(raw.covered, 10);
    assert.equal(raw.ratio, 1);
    assert.equal(work.covered, 0);
    assert.equal(work.ratio, 0);
  });

  test("ratio 恒在 0~1 之间", () => {
    for (const t of [0, 1, 7, 1000]) {
      const r = summarizeCoverage({ total: t, withRawText: t, withWork: 0, withProject: t * 2, withEdu: -3 });
      for (const row of r.rows) {
        assert.ok(row.ratio >= 0 && row.ratio <= 1, `${t}: ${row.key} ratio=${row.ratio}`);
      }
    }
  });

  test("四行顺序固定, 标签可读", () => {
    const r = summarizeCoverage(base);
    assert.deepEqual(r.rows.map((x) => x.key), ["rawText", "work", "project", "edu"]);
    assert.deepEqual(r.rows.map((x) => x.label), ["简历原文", "工作经历", "项目经历", "学历信息"]);
  });

  test("并列最短板时优先指向简历原文 (有原文才能重新解析)", () => {
    const r = summarizeCoverage({ total: 10, withRawText: 0, withWork: 0, withProject: 10, withEdu: 10 });
    assert.equal(r.weakSpot, "简历原文");
  });
});

describe("3. 阈值常量", () => {
  test("低/好阈值互不重叠且合理", () => {
    assert.ok(COVERAGE_LOW > 0 && COVERAGE_LOW < COVERAGE_GOOD);
    assert.ok(COVERAGE_GOOD <= 1);
  });

  test("刚好卡在阈值上按'达标'算 (>= 判定)", () => {
    const r = summarizeCoverage({
      total: 100,
      withRawText: COVERAGE_GOOD * 100,
      withWork: COVERAGE_GOOD * 100,
      withProject: COVERAGE_GOOD * 100,
      withEdu: COVERAGE_GOOD * 100,
    });
    assert.equal(r.weakSpot, null, "等于阈值应视为达标");
  });
});
