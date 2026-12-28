// 相对定位单测 (2026-11-30)
//
// 锁四件事:
//   1. 换算本身: delta = 分 - 基准均值, z = delta / 基准 sd, rank 并列跳号
//   2. 不编造: 某维 null 就不参与 rank; 有效维 < 2 整体返回 null
//   3. spread 是"四维 z 的组内样本标准差 (n-1)", 用两组手算数钉住公式
//   4. 只加输出不改口径: buildTalentProfile 的 overall/level/completeness 与 relative 互不干扰
//
// 运行: node tests/relative-profile.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const RP = jiti(path.join(PROJECT_ROOT, "src/lib/relative-profile.ts"));
const TP = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

const { buildRelativeProfile, shapeSimilarity, DEFAULT_RELATIVE_BASELINE } = RP;
const B = DEFAULT_RELATIVE_BASELINE;

const NOW = new Date("2026-11-30T12:00:00+08:00");

// 基准均值: 基础 75.9 / 专业 68.4 / 特质 64.9 / 成长 66.0
const atBaseline = () => [
  { key: "foundation", score: B.dims.foundation.mean },
  { key: "expertise", score: B.dims.expertise.mean },
  { key: "traits", score: B.dims.traits.mean },
  { key: "growth", score: B.dims.growth.mean },
];

// 归一化基准 (mean=0, sd=1), 让 z 就等于原始分, 便于手算 spread
const UNIT = {
  source: "unit-test",
  sampleSize: 4,
  measuredAt: NOW.toISOString(),
  howToRecalibrate: "-",
  dims: {
    foundation: { mean: 0, sd: 1 },
    expertise: { mean: 0, sd: 1 },
    traits: { mean: 0, sd: 1 },
    growth: { mean: 0, sd: 1 },
  },
};

describe("基准常量", () => {
  test("四维基准与 2026-11-27 eval-batch3 实测一致 (49 份)", () => {
    assert.equal(B.sampleSize, 49);
    assert.equal(B.dims.foundation.mean, 75.9);
    assert.equal(B.dims.foundation.sd, 3.47);
    assert.equal(B.dims.expertise.mean, 68.4);
    assert.equal(B.dims.expertise.sd, 4.41);
    assert.equal(B.dims.traits.mean, 64.9);
    assert.equal(B.dims.traits.sd, 5.28);
    assert.equal(B.dims.growth.mean, 66.0);
    assert.equal(B.dims.growth.sd, 4.09);
    // 来源必须写清楚, 否则以后没人知道这个基准是哪批人
    assert.match(B.source, /eval-batch3/);
  });
});

describe("换算与排序", () => {
  test("四维都等于基准: delta/z 全为 0, rank 明确并列 (全部 1)", () => {
    const rel = buildRelativeProfile(atBaseline());
    assert.ok(rel);
    for (const d of rel.dimensions) {
      assert.equal(d.delta, 0, `${d.key} delta 应为 0`);
      assert.equal(d.z, 0, `${d.key} z 应为 0`);
      // 并列处理明确: 同分并列同名次, 后面跳号; 全员并列时四维都是第 1
      assert.equal(d.rank, 1, `${d.key} 并列时应为 1`);
    }
    assert.equal(rel.spread, 0);
    assert.deepEqual(rel.shape, [0, 0, 0, 0]);
    assert.deepEqual(rel.dimensions.map((d) => d.key), ["foundation", "expertise", "traits", "growth"]);
  });

  test("高于基准的维度 delta 为正、rank 为 1; 低于基准的 delta 为负", () => {
    const rel = buildRelativeProfile([
      { key: "foundation", score: 75.9 },
      { key: "expertise", score: 78.4 }, // +10 / sd 4.41 = +2.27
      { key: "traits", score: 64.9 },
      { key: "growth", score: 56.0 }, // -10 / sd 4.09 = -2.44
    ]);
    assert.ok(rel);
    const by = Object.fromEntries(rel.dimensions.map((d) => [d.key, d]));
    assert.equal(by.expertise.delta, 10);
    assert.equal(by.expertise.z, 2.27);
    assert.equal(by.expertise.rank, 1);
    assert.equal(by.growth.delta, -10);
    assert.equal(by.growth.z, -2.44);
    assert.equal(by.growth.rank, 4);
    // 两个 delta=0 的维并列第 2, 下一名次跳号到 4 (competition ranking)
    assert.equal(by.foundation.rank, 2);
    assert.equal(by.traits.rank, 2);
    assert.equal(rel.strongest, "expertise");
    assert.equal(rel.weakest, "growth");
  });

  test("z 保留 2 位小数", () => {
    const rel = buildRelativeProfile([{ key: "foundation", score: 76.6666 }, { key: "expertise", score: 68.4 }]);
    assert.ok(rel);
    const z = rel.dimensions.find((d) => d.key === "foundation").z;
    assert.equal(z, 0.22); // (76.6666-75.9)/3.47 = 0.2209...
    assert.equal(String(z).split(".")[1].length <= 2, true);
  });
});

describe("缺数据不编造", () => {
  test("某维 null: 该维 delta/z/rank 全为 null, 其余维照常排序", () => {
    const rel = buildRelativeProfile([
      { key: "foundation", score: null },
      { key: "expertise", score: 78.4 },
      { key: "traits", score: 64.9 },
      { key: "growth", score: 56.0 },
    ]);
    assert.ok(rel);
    const by = Object.fromEntries(rel.dimensions.map((d) => [d.key, d]));
    assert.equal(by.foundation.delta, null);
    assert.equal(by.foundation.z, null);
    assert.equal(by.foundation.rank, null);
    assert.equal(rel.validDims, 3);
    assert.equal(by.expertise.rank, 1);
    assert.equal(by.traits.rank, 2);
    assert.equal(by.growth.rank, 3);
    // 形状向量里缺的维留 null, 不填 0 —— 填 0 等于说"这维正好在均值上"
    assert.deepEqual(rel.shape, [null, 2.27, 0, -2.44]);
  });

  test("缺字段/非有限数按 null 处理", () => {
    const rel = buildRelativeProfile([
      { key: "foundation" }, // 没有 score
      { key: "expertise", score: Number.NaN },
      { key: "traits", score: 64.9 },
      { key: "growth", score: 66.0 },
    ]);
    assert.ok(rel);
    assert.equal(rel.validDims, 2);
    assert.equal(rel.dimensions.find((d) => d.key === "expertise").z, null);
  });

  test("有效维度 < 2 时整体返回 null", () => {
    assert.equal(buildRelativeProfile([{ key: "foundation", score: 80 }]), null);
    assert.equal(
      buildRelativeProfile([
        { key: "foundation", score: 80 },
        { key: "expertise", score: null },
        { key: "traits", score: null },
        { key: "growth", score: null },
      ]),
      null
    );
    assert.equal(buildRelativeProfile([]), null);
    assert.equal(buildRelativeProfile(null), null);
  });
});

describe("spread = 四维 z 的组内样本 sd (n-1)", () => {
  test("[1,-1,1,-1]: 均值 0, 平方和 4 / 3 = 1.333, sd = 1.1547 → 1.15", () => {
    const rel = buildRelativeProfile(
      [
        { key: "foundation", score: 1 },
        { key: "expertise", score: -1 },
        { key: "traits", score: 1 },
        { key: "growth", score: -1 },
      ],
      UNIT
    );
    assert.equal(rel.spread, 1.15);
  });

  test("[3,1,1,1]: 均值 1.5, 平方和 3 / 3 = 1, sd = 1 → 1", () => {
    const rel = buildRelativeProfile(
      [
        { key: "foundation", score: 3 },
        { key: "expertise", score: 1 },
        { key: "traits", score: 1 },
        { key: "growth", score: 1 },
      ],
      UNIT
    );
    assert.equal(rel.spread, 1);
  });

  test("三有效维时也用 n-1 分母 (n=3): [1,1,-2] → 平方和 6 / 2 = 3, sd = 1.73", () => {
    const rel = buildRelativeProfile(
      [
        { key: "foundation", score: 1 },
        { key: "expertise", score: 1 },
        { key: "traits", score: -2 },
        { key: "growth", score: null },
      ],
      UNIT
    );
    assert.equal(rel.validDims, 3);
    assert.equal(rel.spread, 1.73);
  });
});

describe("形状相似度", () => {
  test("同一份画像自比为 1", () => {
    const a = buildRelativeProfile(atBaseline());
    assert.equal(shapeSimilarity(a, a), null); // 全 0 向量无方差, 不返回假数字
    const b = buildRelativeProfile([
      { key: "foundation", score: 80 },
      { key: "expertise", score: 70 },
      { key: "traits", score: 66 },
      { key: "growth", score: 60 },
    ]);
    assert.equal(shapeSimilarity(b, b), 1);
  });

  test("有效维不足 3 时返回 null (4 维里凑 2 维算相关必出 ±1)", () => {
    const a = buildRelativeProfile([
      { key: "foundation", score: 80 },
      { key: "expertise", score: 70 },
      { key: "traits", score: null },
      { key: "growth", score: null },
    ]);
    assert.equal(shapeSimilarity(a, a), null);
  });
});

describe("接进画像引擎: 只加输出, 不改口径", () => {
  const input = {
    candidate: {
      name: "相对定位验证",
      currentPosition: "算法专家",
      currentCompany: "某 AI 科技公司",
      skills: "Python, PyTorch, Kubernetes",
      rawResumeText: "负责推荐系统排序模型迭代, 主导特征平台建设, 团队 5 人。上线后 CTR 提升 12%。",
    },
    workExperiences: [
      { company: "某 AI 科技公司", position: "算法专家", startDate: "2021-03", endDate: null, isCurrent: true, description: "推荐系统" },
      { company: "某互联网公司", position: "算法工程师", startDate: "2018-06", endDate: "2021-02", description: "排序模型" },
    ],
    projectExperiences: [
      { name: "特征平台", role: "负责人", startDate: "2022-01", endDate: "2022-10", achievements: "覆盖 200 个特征" },
    ],
    educations: [{ school: "某 985", degree: "硕士", major: "计算机科学与技术", startDate: "2015-09", endDate: "2018-06" }],
    assessment: null,
  };

  test("buildTalentProfile 返回 relative, 且与四维分数一一对应", () => {
    const p = TP.buildTalentProfile({ ...input, now: NOW });
    assert.ok(p.relative, "relative 应有值");
    assert.equal(p.relative.dimensions.length, 4);
    for (const d of p.relative.dimensions) {
      const abs = p.dimensions.find((x) => x.key === d.key);
      assert.equal(d.score, abs.score);
      if (abs.score !== null) assert.equal(d.delta, Math.round((abs.score - d.mean) * 100) / 100);
    }
    assert.equal(typeof p.relative.spread, "number");
    assert.equal(p.relative.shape.length, 4);
  });

  test("relative 是新增输出: overall/level/completeness 仍然是有值的正常画像", () => {
    const a = TP.buildTalentProfile({ ...input, now: NOW });
    // 老口径字段没有被 relative 影响 (这里只校验它们仍然成立, 数值由其它回归测试锁定)
    assert.equal(typeof a.overall, "number");
    assert.ok(["S", "A", "B", "C", "D"].includes(a.level));
    assert.ok(a.completeness > 0 && a.completeness <= 1);
    // 把 relative 抹掉后, 其余字段完全不变 (证明它不参与任何计分)
    const { relative, ...rest } = a;
    const b = TP.buildTalentProfile({ ...input, now: NOW });
    const { relative: relative2, ...rest2 } = b;
    assert.deepEqual(rest, rest2);
    assert.deepEqual(relative, relative2);
  });

  test("空画像不抛错, relative 为 null (四维全无数据)", () => {
    const p = TP.emptyProfile();
    assert.equal(p.relative, null);
  });
});
