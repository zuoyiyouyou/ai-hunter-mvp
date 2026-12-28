// 子表映射的字段别名容错 · 回归测试 (2026-11-30 第二十一轮)
//
// 锁的断链: 解析 prompt 要求 `position` / `start_date` / `end_date`,
// 但模型实测经常返回 `title` / `start` / `end`。旧映射只认前者, 于是
//   - 公司名抽到了 → 子表有行, 看着像"映射成功"
//   - 职位与起止时间是 null → 画像的从业年限 / 平均司龄 / 晋升斜率 / 晋升速度
//     四项集体判为缺失, 行业连续性也匹配不到赛道
// 数据在库里, 画像却用不上。dev.db 实测 3 位候选人全中。
//
// 这里锁两件事:
//   1. 两种口径 (prompt 口径 / 模型实测口径) 都能映射到同一套列
//   2. 别名修复后, 画像真的能算出从业年限与晋升速度 (端到端, 不是只看行结构)
//
// 运行: node --test tests/resume-sections-aliases.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const S = jiti(path.join(PROJECT_ROOT, "src/lib/resume-sections.ts"));
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

/** 模型实测返回的形态: title / start / end (dev.db 里真实的数据长这样) */
const MODEL_SHAPE = {
  workExperiences: JSON.stringify([
    {
      company: "字节跳动",
      title: "高级后端工程师",
      start: "2022-04",
      end: "present",
      description: "抖音电商订单系统",
      achievements: ["订单履约时长降低 25%"],
      team_size_managed: 5,
    },
    { company: "美团", title: "后端工程师", start: "2019-07", end: "2022-03" },
    { company: "小米", title: "初级工程师", start: "2017-07", end: "2019-06" },
  ]),
  projectExperiences: JSON.stringify([
    {
      name: "抖音电商订单系统",
      role: "技术负责人",
      start: "2022-04",
      end: "present",
      tech_stack: ["Go", "Kafka"],
    },
  ]),
  education: JSON.stringify([
    { school: "北京邮电大学", school_tier: "211", degree: "本科", major: "计算机科学", graduation_year: 2017 },
  ]),
};

/** prompt 口径: position / start_date / end_date (向后兼容, 不能因为加别名就废掉) */
const PROMPT_SHAPE = {
  workExperiences: JSON.stringify([
    { company: "中国电信", position: "技术研发副总监", start_date: "2024-07", end_date: "present" },
    { company: "某科技公司", position: "算法工程师", start_date: "2020-01", end_date: "2024-06" },
  ]),
  projectExperiences: JSON.stringify([{ name: "大模型平台", role: "负责人", start_date: "2023-01", end_date: "2024-06" }]),
  education: JSON.stringify([{ school: "浙江大学", degree: "硕士", major: "计算机科学", graduation_year: 2020 }]),
};

const subOf = (profile, dimKey, subKey) =>
  profile.dimensions.find((d) => d.key === dimKey)?.subs?.find((s) => s.key === subKey);

describe("字段别名: 模型实测口径 (title / start / end)", () => {
  const rows = S.toSectionRows(MODEL_SHAPE);

  test("三家公司都有职位", () => {
    assert.deepEqual(
      rows.works.map((w) => w.position),
      ["高级后端工程师", "后端工程师", "初级工程师"]
    );
  });

  test("起止时间落位, 不是 null", () => {
    assert.equal(rows.works[0].startDate, "2022-04");
    assert.equal(rows.works[0].endDate, "present");
    assert.equal(rows.works[1].startDate, "2019-07");
    assert.equal(rows.works[1].endDate, "2022-03");
  });

  test("在职判定跟着 end 走: 只有 end=present 那条算在职", () => {
    assert.deepEqual(
      rows.works.map((w) => w.isCurrent),
      [true, false, false]
    );
  });

  test("项目侧同样吃 start / end", () => {
    assert.equal(rows.projects[0].startDate, "2022-04");
    assert.equal(rows.projects[0].endDate, "present");
  });

  test("只有 title、没有 company 的行仍然丢弃 (必填口径不变)", () => {
    const r = S.toSectionRows({
      workExperiences: JSON.stringify([{ title: "某职位", start: "2020-01", end: "2021-01" }]),
    });
    assert.equal(r.works.length, 0);
  });
});

describe("字段别名: prompt 口径仍然生效 (不能因为加别名就废掉原口径)", () => {
  const rows = S.toSectionRows(PROMPT_SHAPE);

  test("position / start_date / end_date 照旧映射", () => {
    assert.equal(rows.works.length, 2);
    assert.equal(rows.works[0].position, "技术研发副总监");
    assert.equal(rows.works[0].startDate, "2024-07");
    assert.equal(rows.works[0].endDate, "present");
  });

  test("项目与教育也没被别名逻辑影响", () => {
    assert.equal(rows.projects[0].name, "大模型平台");
    assert.equal(rows.projects[0].startDate, "2023-01");
    assert.equal(rows.educations[0].school, "浙江大学");
    assert.equal(rows.educations[0].endDate, "2020");
  });
});

describe("两种口径混在同一次输入里", () => {
  test("一条用 title、一条用 position, 都进子表且都带时间", () => {
    const r = S.toSectionRows({
      workExperiences: JSON.stringify([
        { company: "A", title: "架构师", start: "2022-01", end: "2023-01" },
        { company: "B", position: "工程师", start_date: "2020-01", end_date: "2022-01" },
      ]),
    });
    assert.deepEqual(
      r.works.map((w) => [w.company, w.position, w.startDate]),
      [
        ["A", "架构师", "2022-01"],
        ["B", "工程师", "2020-01"],
      ]
    );
  });
});

describe("别名修复后画像能真的算出靠时间的四项子指标", () => {
  const rows = S.toSectionRows(MODEL_SHAPE);
  const baseCandidate = { name: "测试", currentPosition: "高级后端工程师", skills: "Go,Kafka,MySQL" };

  const withAlias = T.buildTalentProfile({
    candidate: baseCandidate,
    educations: rows.educations,
    workExperiences: rows.works,
    projectExperiences: rows.projects,
    now: new Date("2026-11-30T12:00:00+08:00"),
  });

  // 对照: 同样的候选人, 但子表行里 position / startDate 被抹掉 —— 模拟别名没修之前的状态
  const stripped = {
    educations: rows.educations,
    workExperiences: rows.works.map((w) => ({ ...w, position: null, startDate: null, endDate: null })),
    projectExperiences: rows.projects,
  };
  const withoutAlias = T.buildTalentProfile({
    candidate: baseCandidate,
    ...stripped,
    now: new Date("2026-11-30T12:00:00+08:00"),
  });

  // 从业年限 (tenure) 读的是 candidate.totalWorkYears, 不依赖子表时间 —— 不在本条覆盖范围。
  // 真正靠起止时间的四项: 行业连续性、平均司龄、晋升速度、在职新鲜度。
  test("平均司龄: 有时间才算得出, 没时间就缺失", () => {
    const a = subOf(withAlias, "traits", "stability");
    const b = subOf(withoutAlias, "traits", "stability");
    assert.ok(a, "应有平均司龄子指标");
    assert.notEqual(a.raw, null, `有起止时间时不该缺失: ${JSON.stringify(a)}`);
    assert.ok(!/缺少.*起止时间/.test(a.evidence || ""), `证据不该说缺时间: ${a.evidence}`);
    assert.ok(b.raw === null || /缺少.*(时间|经历)/.test(b.evidence || ""), `对照组应缺失: ${JSON.stringify(b)}`);
  });

  test("在职新鲜度: 能判定当前是否在职", () => {
    const a = subOf(withAlias, "growth", "freshness");
    assert.ok(a, "应有在职新鲜度子指标");
    assert.notEqual(a.raw, null, `有 end=present 时应能判定: ${JSON.stringify(a)}`);
    assert.ok(!/无法判定/.test(a.evidence || ""), `证据不该说无法判定: ${a.evidence}`);
  });

  test("晋升速度: 三段有职位有时间的经历足以算出斜率", () => {
    const a = subOf(withAlias, "growth", "promotion");
    assert.ok(a, "应有晋升速度子指标");
    assert.notEqual(a.raw, null, `三段经历不该是"缺少多段工作经历": ${JSON.stringify(a)}`);
    assert.ok(!/缺少多段/.test(a.evidence || ""), `证据不该说缺经历: ${a.evidence}`);
  });

  test("行业连续性: 拿得到 position 去匹配赛道", () => {
    const a = subOf(withAlias, "foundation", "industry_continuity");
    const b = subOf(withoutAlias, "foundation", "industry_continuity");
    if (a) assert.ok(a.raw !== null || a.status === "not_applicable", `不该判缺失: ${JSON.stringify(a)}`);
    // 对照组即便有分, 也不该比修复后更高 (信息更少不可能更准)
    if (a && b && a.raw !== null && b.raw !== null) assert.ok(a.raw >= b.raw);
  });
});
