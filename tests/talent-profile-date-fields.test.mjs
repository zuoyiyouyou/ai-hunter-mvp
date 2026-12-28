// 工作经历时间字段 · 回归测试 (2026-12-01 第四十五轮)
//
// 两个真 bug, 都属于"数据对不上", 不是打分口径问题:
//
// 1) 字段命名错位
//    parseResumeFromInput 的 prompt 要求 LLM 输出 `start_date` / `end_date` (snake_case),
//    而画像只读 `startDate` / `endDate` (camelCase)。
//    → 所有 AI 解析进来的简历, 在画像里**没有一段经历有时间**,
//      职业稳定性 / 活跃度 / 晋升速度三个子指标永远判缺失。
//    第 4 批 60 份跨行业简历实测: 这三项命中率都是 0%。
//
// 2) "至今" 用了墙钟
//    parseFlexDate("至今") 返回 new Date(), 而画像支持传 `now` 把基准时间钉住。
//    体检基准时间固定在 2026-11-30, 真实时钟走到 12-01 之后,
//    在职的那一段就被算成"结束时间在未来", 月差为负 → 判 null → 活跃度集体失效。
//    第 3 批 49 份: 11-30 有分 49, 12-01 只剩 16。
//
// 运行: node --test tests/talent-profile-date-fields.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const NOW = new Date("2026-11-30T12:00:00+08:00");

const subOf = (profile, dimKey, subKey) => {
  const d = profile.dimensions.find((x) => x.key === dimKey);
  return (d?.subs || []).find((s) => s.key === subKey) ?? null;
};

// 两段经历: 一段已结束, 一段在职 ("至今")。同一份数据, 只改字段命名。
const camelWorks = [
  {
    company: "深信服科技",
    position: "高级后端工程师",
    startDate: "2018-03",
    endDate: "2022-06",
    isCurrent: false,
    description: "负责安全网关的规则引擎, 主导重构后 QPS 从 3 千提升到 2 万。",
    achievements: ["重构规则引擎, 支撑 QPS 提升 6 倍"],
  },
  {
    company: "腾讯",
    position: "技术经理",
    startDate: "2022-07",
    endDate: "至今",
    isCurrent: true,
    description: "带 8 人团队, 负责支付风控链路稳定性。",
    achievements: ["线上故障率下降 40%"],
  },
];

const snakeWorks = camelWorks.map((w) => ({
  company: w.company,
  position: w.position,
  start_date: w.startDate,
  end_date: w.endDate,
  team_size_managed: 8,
  description: w.description,
  achievements: w.achievements,
}));

const inputOf = (works) => ({
  candidate: {
    name: "测试候选人",
    rawResumeText: works.map((w) => `${w.company} ${w.position} ${w.description}`).join("\n"),
    skills: "Java, MySQL, Redis, Kafka",
    yearsOfExperience: 9,
  },
  educations: [{ school: "华南理工大学", major: "计算机科学与技术", degree: "本科", graduationYear: 2018, level: "本科" }],
  workExperiences: works,
  projectExperiences: [],
});

describe("工作经历时间字段兼容", () => {
  test("camelCase 数据: 稳定性/活跃度/晋升 都有分", () => {
    const p = T.buildTalentProfile({ ...inputOf(camelWorks), now: NOW });
    for (const [dim, key] of [["traits", "stability"], ["growth", "freshness"], ["growth", "promotion"]]) {
      const s = subOf(p, dim, key);
      assert.ok(s, `${dim}.${key} 应存在`);
      assert.equal(typeof s.raw, "number", `${dim}.${key} 应有分, 实际 ${s.status}`);
    }
  });

  test("snake_case 数据 (解析器真实输出): 三项同样有分", () => {
    const p = T.buildTalentProfile({ ...inputOf(snakeWorks), now: NOW });
    for (const [dim, key] of [["traits", "stability"], ["growth", "freshness"], ["growth", "promotion"]]) {
      const s = subOf(p, dim, key);
      assert.equal(typeof s.raw, "number", `${dim}.${key} 在 snake_case 下必须有分, 实际 ${s.status}`);
    }
  });

  test("两种写法得到完全相同的画像分 (字段名不该影响结论)", () => {
    const a = T.buildTalentProfile({ ...inputOf(camelWorks), now: NOW });
    const b = T.buildTalentProfile({ ...inputOf(snakeWorks), now: NOW });
    assert.equal(b.overall, a.overall);
    for (const d of ["foundation", "expertise", "traits", "growth"]) {
      assert.equal(
        b.dimensions.find((x) => x.key === d).score,
        a.dimensions.find((x) => x.key === d).score,
        `维度 ${d} 分应一致`
      );
    }
  });
});

describe("“至今”必须落在基准时间上, 不能落在墙钟上", () => {
  test("基准时间早于墙钟时, 在职段的活跃度仍然有效", () => {
    const p = T.buildTalentProfile({ ...inputOf(camelWorks), now: NOW });
    const fresh = subOf(p, "growth", "freshness");
    assert.equal(typeof fresh.raw, "number", "活跃度不该因基准时间与墙钟不一致而判缺失");
    // 在职 = 距今 0 个月 → 顶格 (该项按设计封顶 82, 不给"在职"白送高分)
    assert.ok(fresh.raw >= 80, `在职活跃度应顶格, 实际 ${fresh.raw}`);
  });

  test("parseFlexDate 支持显式 ref", () => {
    const ref = new Date("2025-06-15T00:00:00+08:00");
    const d = T.parseFlexDate("至今", ref);
    assert.equal(d.getTime(), ref.getTime());
    assert.equal(T.parseFlexDate("present", ref).getTime(), ref.getTime());
    // 不传 ref 时保持旧行为 (墙钟), 向后兼容
    assert.ok(Math.abs(T.parseFlexDate("至今").getTime() - Date.now()) < 5000);
  });

  test("司龄/空窗计算同样使用基准时间 (稳定性不因时间漂移而波动)", () => {
    const p1 = T.buildTalentProfile({ ...inputOf(camelWorks), now: new Date("2026-11-30T12:00:00+08:00") });
    const p2 = T.buildTalentProfile({ ...inputOf(camelWorks), now: new Date("2026-12-15T12:00:00+08:00") });
    const s1 = subOf(p1, "traits", "stability").raw;
    const s2 = subOf(p2, "traits", "stability").raw;
    // 半个月的时间差不该改变"平均司龄"的结论
    assert.equal(s2, s1, "同一份简历在不同基准时间下的稳定性分应保持一致");
  });
});
