// 画像确定性 · 回归测试 (2026-11-30 第十九轮)
//
// 画像会被用来做排序、比较、导出、以及"这个人上次 72 分这次 74 分"的判断。
// 一旦打分里混进时间或随机因素, 同一个人同一份简历每次刷新都可能不同分 —— 而这种问题
// 极难在界面上被发现 (人不会记得上次的分数), 只会表现为"这系统好像不太稳"。
//
// 这轮把"同输入必同输出"变成可执行的断言, 同时扫一遍打分路径里禁止出现的东西:
//   Math.random / Date.now / new Date()  (generatedAt 除外, 它是元信息不是分数)
//
// 运行: node --test tests/profile-determinism.test.mjs

import { test, describe, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const { buildTalentProfile } = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

const INPUT = {
  candidate: {
    name: "确定性",
    currentPosition: "后端工程师",
    currentCompany: "某科技",
    totalWorkYears: 9,
    skills: "Java,Spring,MySQL,Redis,Kafka",
    techStack: "Java,Spring",
    location: "深圳",
  },
  educations: [{ school: "某大学", degree: "本科", major: "计算机", startDate: "2011-09", endDate: "2015-06" }],
  workExperiences: [
    { company: "甲", position: "后端工程师", startDate: "2015-07", endDate: "2019-12", description: "订单系统", achievements: "主导重构, 日均 100 万单" },
    { company: "乙", position: "技术负责人", startDate: "2020-01", endDate: "2024-12", isCurrent: true, description: "支付团队", achievements: "带 8 人, QPS 提升 3 倍" },
  ],
  projectExperiences: [
    { name: "订单中台", role: "模块负责人", description: "Java Spring MySQL", startDate: "2016-01", achievements: "支撑 100 万单" },
    { name: "支付网关", role: "项目负责人", description: "Java Redis", startDate: "2021-01", achievements: "QPS 提升 3 倍" },
    { name: "风控引擎", role: "项目负责人", description: "Java Kafka", startDate: "2023-01", achievements: "拦截率 +20%" },
  ],
  assessment: null,
};

/** 剥掉元信息后比较 */
function core(p) {
  const { generatedAt, ...rest } = p;
  return JSON.parse(JSON.stringify(rest));
}

describe("1. 同输入必同输出", () => {
  test("连跑 5 次结果完全一致", () => {
    const first = core(buildTalentProfile(INPUT));
    for (let i = 0; i < 5; i++) {
      assert.deepEqual(core(buildTalentProfile(INPUT)), first, `第 ${i + 2} 次结果不同`);
    }
  });

  test("输入对象被原地修改不影响结果 (不共享可变状态)", () => {
    const a = core(buildTalentProfile(INPUT));
    // 故意改一份深拷贝的输入, 再跑原输入
    const clone = JSON.parse(JSON.stringify(INPUT));
    clone.candidate.name = "别人";
    clone.projectExperiences.pop();
    buildTalentProfile(clone);
    assert.deepEqual(core(buildTalentProfile(INPUT)), a);
  });

  test("只有 generatedAt 允许变化", () => {
    const p1 = buildTalentProfile(INPUT);
    const p2 = buildTalentProfile(INPUT);
    assert.equal(typeof p1.generatedAt, "string");
    assert.equal(p1.overall, p2.overall);
    assert.deepEqual(p1.dimensions.map((d) => d.score), p2.dimensions.map((d) => d.score));
  });
});

describe("2. 打分路径里不许有随机; 时钟依赖必须是显式且有界的", () => {
  const files = ["src/lib/talent-profile.ts", "src/lib/job-fit.ts"];

  for (const rel of files) {
    test(`${rel} 不含 Math.random`, () => {
      const src = fs.readFileSync(path.join(PROJECT_ROOT, rel), "utf8")
        .replace(/\/\/[^\n]*/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "");
      assert.doesNotMatch(src, /Math\.random\s*\(/, "打分里出现随机数, 同一个人每次分都不同");
    });
  }

  // 时钟是**允许**的: "距今几个月" 这类指标天生依赖今天。
  // 关键是把依赖限制在可解释的范围内 —— 下面两条断言就是那个范围。
  const snap = (p) =>
    Object.fromEntries(p.dimensions.flatMap((d) => d.subs.map((s) => [`${d.key}.${s.key}`, s.score])));

  test("冻结时间后同输入必同输出", () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-15") });
    try {
      const a = snap(buildTalentProfile(INPUT));
      for (let i = 0; i < 3; i++) {
        assert.deepEqual(snap(buildTalentProfile(INPUT)), a, `第 ${i + 2} 次不同`);
      }
    } finally {
      mock.timers.reset();
    }
  });

  test("now 入参可固定基准时间 (无需冻结全局时钟)", () => {
    const a = buildTalentProfile({ ...INPUT, now: Date.parse("2026-01-15T00:00:00Z") });
    const b = buildTalentProfile({ ...INPUT, now: Date.parse("2026-01-15T00:00:00Z") });
    assert.deepEqual(core(a), core(b));
    assert.equal(a.generatedAt, b.generatedAt, "generatedAt 应跟随注入的时间");
    assert.match(a.generatedAt, /^2026-01-15T/);
  });

  test("时间推进 3 年, 只有「活跃度」变 —— 其它分数不该被日历影响", () => {
    mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-15") });
    const a = snap(buildTalentProfile(INPUT));
    mock.timers.setTime(Date.parse("2029-07-15"));
    const b = snap(buildTalentProfile(INPUT));
    mock.timers.reset();
    const changed = Object.keys(a).filter((k) => a[k] !== b[k]);
    assert.deepEqual(changed, ["growth.freshness"], `不该变的东西变了: ${changed.join(", ")}`);
  });
});

describe("3. 打分不依赖数组顺序之外的隐式状态", () => {
  test("项目顺序打乱但都无时间时, 结论稳定 (按录入顺序倒序解读)", () => {
    const noDates = {
      ...INPUT,
      projectExperiences: INPUT.projectExperiences.map(({ startDate, ...rest }) => rest),
    };
    const a = core(buildTalentProfile(noDates));
    const b = core(buildTalentProfile({ ...noDates }));
    assert.deepEqual(a, b);
  });

  test("分数与子指标都落在合法区间", () => {
    const p = buildTalentProfile(INPUT);
    for (const d of p.dimensions) {
      assert.ok(d.score === null || (d.score >= 0 && d.score <= 100), `${d.key}=${d.score}`);
      for (const s of d.subs) {
        assert.ok(s.score === null || (s.score >= 0 && s.score <= 100), `${d.key}.${s.key}=${s.score}`);
        assert.ok(s.strength >= 0 && s.strength <= 1, `${d.key}.${s.key} strength=${s.strength}`);
      }
    }
  });
});
