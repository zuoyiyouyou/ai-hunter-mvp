// 面试评分接入画像 · 集成测试 (2026-11-30 第二十七轮)
//
// 锁住"软技能四项可以由面试评分供数"这条链路:
//   协作 / 抗压 / 创新 / 文化契合 此前全部靠简历关键词推断 (source=inferred, 强度 0.42~0.75),
//   有面试评分时应变成 measured (强度 0.95), 没有时应原样退回旧口径 —— 不能因为引了新输入
//   就把没面试数据的人的分数改掉。
//
// 运行: node --test tests/interview-score-integration.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

const NOW = new Date("2026-11-30T12:00:00+08:00");
const build = (input) => T.buildTalentProfile({ ...input, now: NOW });
const subOf = (p, dim, key) => p.dimensions.find((d) => d.key === dim)?.subs?.find((s) => s.key === key);

// 一份"有软技能关键词但没面试分"的最小简历
const RAW = "负责跨部门协作推动项目落地, 参与团队技术评审, 带过 3 人小组。";
const base = { candidate: { name: "测试", rawResumeText: RAW, softSkillsSignals: "协作、跨部门、团队" } };

describe("有面试评分时, 软技能四项走 measured", () => {
  const withInterview = build({
    ...base,
    interviewScores: [{ round: 2, interviewer: "张三", collaboration: 88, resilience: 72, innovation: 65, cultureFit: 90, note: "行为面试" }],
  });

  test("四项都来自面试, source = measured", () => {
    for (const [dim, key] of [["traits", "collaboration"], ["traits", "resilience"], ["traits", "innovation"], ["traits", "culture_fit"]]) {
      const s = subOf(withInterview, dim, key);
      assert.equal(s?.source, "measured", `${key} 应为 measured, 实际 ${s?.source}`);
    }
  });

  test("证据强度提到 0.95, 分数不再被收缩 (第三十四轮起只降权)", () => {
    const c = subOf(withInterview, "traits", "collaboration");
    assert.equal(c.strength, 0.95);
    assert.equal(c.raw, 88);
    assert.equal(c.score, 88, "score 应等于 raw; 强度只影响维度聚合权重");
  });

  test("证据里标注了轮次与面试官, 能被前端识别", () => {
    const c = subOf(withInterview, "traits", "collaboration");
    assert.match(c.evidence, /面试评分/);
    assert.match(c.evidence, /第 2 轮/);
    assert.match(c.evidence, /张三/);
  });
});

describe("没有面试评分时, 行为与旧版一致", () => {
  test("不传 interviewScores → 软技能不会变成 measured", () => {
    const p = build(base);
    const c = subOf(p, "traits", "collaboration");
    assert.notEqual(c?.source, "measured");
    assert.ok((c?.strength ?? 0) < 0.8, `无面试数据时强度不该是 0.95, 实际 ${c?.strength}`);
  });

  test("传空数组也等同于不传", () => {
    const a = build({ ...base, interviewScores: [] });
    const b = build(base);
    assert.equal(subOf(a, "traits", "collaboration")?.score, subOf(b, "traits", "collaboration")?.score);
  });

  test("四项全为 null 的一轮不算有效评分", () => {
    const p = build({ ...base, interviewScores: [{ round: 1, collaboration: null, resilience: null, innovation: null, cultureFit: null }] });
    assert.notEqual(subOf(p, "traits", "collaboration")?.source, "measured");
  });
});

describe("多轮面试的取值规则", () => {
  test("取轮次最高的一轮", () => {
    const p = build({
      ...base,
      interviewScores: [
        { round: 1, collaboration: 55 },
        { round: 3, collaboration: 92 },
        { round: 2, collaboration: 70 },
      ],
    });
    assert.equal(subOf(p, "traits", "collaboration")?.raw, 92);
  });

  test("轮次相同时取面试时间较新的一轮", () => {
    const p = build({
      ...base,
      interviewScores: [
        { round: 1, collaboration: 60, interviewedAt: "2026-10-01" },
        { round: 1, collaboration: 85, interviewedAt: "2026-11-20" },
      ],
    });
    assert.equal(subOf(p, "traits", "collaboration")?.raw, 85);
  });

  test("该轮只评了其中一项时, 其余项仍走简历推断 (不整轮丢弃)", () => {
    const p = build({ ...base, interviewScores: [{ round: 1, collaboration: 80 }] });
    assert.equal(subOf(p, "traits", "collaboration")?.source, "measured");
    assert.notEqual(subOf(p, "traits", "innovation")?.source, "measured");
  });
});

describe("面试评分不影响其他维度", () => {
  test("加面试分不改变基础条件/专业能力/成长潜力", () => {
    const a = build(base);
    const b = build({
      ...base,
      interviewScores: [{ round: 1, collaboration: 88, resilience: 72, innovation: 65, cultureFit: 90 }],
    });
    for (const d of ["foundation", "expertise", "growth"]) {
      assert.equal(
        a.dimensions.find((x) => x.key === d)?.score,
        b.dimensions.find((x) => x.key === d)?.score,
        `${d} 不该被面试分影响`
      );
    }
  });
});
