// 维度聚合口径 · 回归测试 (2026-11-30 第三十四轮)
//
// 这一轮改的是"子指标怎么合成维度分", 不是任何一个指标的打分逻辑。
//
// 旧写法: 子指标分 = 60 + (原始分-60) × 证据强度, 维度分 = 加权平均
//   → 等价于 维度分 = 60 + (加权原始均值 - 60) × 平均强度
//   → 四维标准差被整体乘上约 0.71 (实测 expertise 6.27→4.42, traits 7.63→5.28)
//   即"人跟人的真实差距"在最后一步被丢掉三成, 这才是「千人一面」的真正来源。
//
// 新写法: 子指标分 = 原始分 (不收缩), 维度分 = Σ(原始分 × 权重 × 强度) / Σ(权重 × 强度)
//   → 弱证据仍然算得少 (权重打折), 但不再把所有人往虚构的中点 60 拉。
//
// 运行: node --test tests/talent-profile-aggregation.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const NOW = new Date("2026-11-30T12:00:00+08:00");
const build = (input) => T.buildTalentProfile({ ...input, now: NOW });

const BASE = {
  candidate: {
    name: "张三",
    rawResumeText: "负责支付清结算系统与风控规则引擎的设计与交付, 覆盖交易、清结算、风控全链路, 日均 200 万笔。",
    skills: "Java, Spring Boot, MySQL, Redis, Kafka",
    yearsOfExperience: 8,
  },
  educations: [{ degree: "本科", school: "深圳大学", major: "计算机科学与技术", startDate: "2012-09", endDate: "2016-06" }],
  workExperiences: [
    { company: "腾讯科技", title: "高级后端工程师", startDate: "2016-07", endDate: "2021-06", description: "负责支付系统" },
    { company: "字节跳动", title: "后端技术专家", startDate: "2021-07", endDate: "2025-06", description: "负责清结算" },
  ],
  projectExperiences: [
    { name: "支付清结算系统", role: "项目负责人", startDate: "2017-01", endDate: "2019-12", achievements: "日均 200 万笔" },
    { name: "风控规则引擎", role: "模块负责人", startDate: "2020-01", endDate: "2022-12", achievements: "规则命中率 92%" },
    { name: "清结算对账", role: "技术负责人", startDate: "2023-01", endDate: "2025-01", achievements: "差错率降至 0.01%" },
  ],
};

describe("1. 子指标分不再向 60 收缩", () => {
  test("score 恒等于 raw (强度只影响权重, 不改写分数)", () => {
    const p = build(BASE);
    const subs = p.dimensions.flatMap((d) => d.subs).filter((s) => s.score !== null);
    assert.ok(subs.length >= 10, `样本子指标太少: ${subs.length}`);
    for (const s of subs) {
      assert.equal(s.score, s.raw, `${s.key} 的 score(${s.score}) 应等于 raw(${s.raw})`);
    }
  });

  test("低强度子指标: 分数不被改写, 只体现为 strength", () => {
    const p = build(BASE);
    const weak = p.dimensions.flatMap((d) => d.subs).filter((s) => s.score !== null && s.strength < 0.7);
    assert.ok(weak.length > 0, "样本里应存在弱证据子指标");
    for (const s of weak) {
      // 旧口径下这里会是 60 + (raw-60)*strength, 明显小于 raw
      assert.equal(s.score, s.raw);
      assert.ok(s.strength >= 0 && s.strength < 0.7);
    }
  });
});

describe("2. 维度分 = 按 权重×强度 加权的原始分", () => {
  test("四个维度都满足公式 (数值可复算)", () => {
    const p = build(BASE);
    let checked = 0;
    for (const d of p.dimensions) {
      if (d.score === null) continue;
      const used = d.subs.filter((s) => s.raw !== null);
      const w = used.reduce((a, s) => a + s.weight * Math.max(0.05, s.strength), 0);
      const expect = Math.round(used.reduce((a, s) => a + s.raw * s.weight * Math.max(0.05, s.strength), 0) / w);
      assert.equal(d.score, Math.min(100, Math.max(0, expect)), `${d.key} 维度分与公式不符`);
      checked++;
    }
    assert.ok(checked >= 3, `可复算的维度太少: ${checked}`);
  });

  test("换一所学校/一个学历, 维度分跟着动 (不再被折价吞掉)", () => {
    // 学历与院校是 measured 通路, 强度 1.0 —— 差异必须完整落到维度分上
    const low = build({ ...BASE, educations: [{ degree: "大专", school: "某职业技术学院", major: "市场营销", startDate: "2012-09", endDate: "2015-06" }] });
    const high = build(BASE);
    const f = (p) => p.dimensions.find((d) => d.key === "foundation").score;
    const a = f(low);
    const b = f(high);
    assert.ok(b !== null && a !== null);
    assert.ok(b - a >= 6, `本科 vs 大专营销 应至少拉开 6 分, 实际 ${a} → ${b}`);
  });
});

describe("3. 区分度不得回退 (四维标准差)", () => {
  const sd = (a) => {
    const m = a.reduce((x, y) => x + y, 0) / a.length;
    return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
  };
  test("角色全程「参与」vs 逐级「负责/主导」, expertise 应有明显差距", () => {
    // 项目角色是 measured 通路 (强度随命中数递增, 上限 0.75-0.8)。
    // 旧口径下这段差距会被整体乘 0.71 压平; 现在必须留住。
    const junior = build({
      ...BASE,
      projectExperiences: BASE.projectExperiences.map((p) => ({ ...p, role: "参与开发", achievements: "参与需求评审" })),
    });
    const senior = build(BASE);
    const g = (p) => p.dimensions.find((d) => d.key === "expertise").score;
    assert.ok(g(senior) - g(junior) >= 4, `主导 vs 参与 应拉开 ≥4 分, 实际 ${g(junior)} → ${g(senior)}`);
  });

  test("四维分不是同一个数 (维度之间还在区分不同的事)", () => {
    const p = build(BASE);
    const vals = p.dimensions.map((d) => d.score).filter((v) => typeof v === "number");
    assert.ok(sd(vals) > 2, `四维分过于接近, sd=${sd(vals).toFixed(2)}: ${vals.join("/")}`);
  });
});
