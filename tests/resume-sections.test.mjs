// 解析结果落子表 · 回归测试 (2026-11-28)
//
// 锁一个断链: 自动导入只写 Candidate 主表的 JSON 字段, 从不写 WorkExperience /
// ProjectExperience / Education 三张子表; 而四维画像是从子表读数据的。
// 结果是每个自动入库的候选人在教育/工作/项目三个维度上都是空的
// (生产库实测三张子表 0 行)。
//
// 这里锁两件事:
//   1. 蛇形解析输出能正确映射成子表行 (含数组拍平、在职判定、必填缺失丢弃)
//   2. 画像引擎拿到这些行之后能真的算出分数 (不是空维度)
//
// 运行: node --test tests/resume-sections.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const S = jiti(path.join(PROJECT_ROOT, "src/lib/resume-sections.ts"));
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

const parsed = {
  workExperiences: JSON.stringify([
    {
      company: "中国电信",
      position: "技术研发副总监",
      start_date: "2024-07",
      end_date: "present",
      description: "负责大模型算法研发与团队建设",
      achievements: ["吞吐提升30%", "显存降低50%"],
      team_size_managed: 7,
    },
    {
      company: "某科技公司",
      position: "算法工程师",
      start_date: "2020-01",
      end_date: "2024-06",
      achievements: ["召回率提升 12%"],
    },
    { company: "", position: "空公司应被丢弃", start_date: "2019-01" },
  ]),
  projectExperiences: JSON.stringify([
    {
      name: "情报分析工具",
      role: "算法负责人",
      start_date: "2025-05",
      end_date: "2025-11",
      tech_stack: ["LangChain", "NebulaGraph"],
      achievements: ["准召率超过90%"],
    },
    { name: "", role: "无名项目应被丢弃" },
  ]),
  education: JSON.stringify([
    { school: "香港理工大学", school_tier: "海外", degree: "硕士", major: "Information System", graduation_year: 2024 },
    { school: "", degree: "学历缺失应被丢弃" },
  ]),
};

describe("解析结果 → 子表行", () => {
  test("工作经历: 必填缺失的行被丢弃", () => {
    const rows = S.toSectionRows(parsed);
    assert.equal(rows.works.length, 2, "空公司名的行必须丢弃");
    assert.equal(rows.projects.length, 1, "空项目名的行必须丢弃");
    assert.equal(rows.educations.length, 1, "空学校的行必须丢弃");
  });

  test("数组字段拍平成文本 (审计侧按文本读, 存 JSON 串会把括号引号读进去)", () => {
    const rows = S.toSectionRows(parsed);
    assert.equal(rows.works[0].achievements, "吞吐提升30%\n显存降低50%");
    assert.equal(rows.projects[0].techStack, "LangChain,NebulaGraph");
    assert.equal(rows.projects[0].achievements, "准召率超过90%");
  });

  test("结束时间为 present / 空 → 在职", () => {
    const rows = S.toSectionRows(parsed);
    assert.equal(rows.works[0].isCurrent, true, "present 应判定为在职");
    assert.equal(rows.works[1].isCurrent, false);
    assert.equal(S.isOngoingEnd(null), true);
    assert.equal(S.isOngoingEnd("至今"), true);
    assert.equal(S.isOngoingEnd("2024-06"), false);
  });

  test("order 按数组顺序, 公司名与时间原样保留", () => {
    const rows = S.toSectionRows(parsed);
    assert.equal(rows.works[0].order, 0);
    assert.equal(rows.works[1].order, 1);
    assert.equal(rows.works[0].company, "中国电信");
    assert.equal(rows.works[0].startDate, "2024-07");
  });

  test("学历只给毕业年份时写进 endDate", () => {
    const rows = S.toSectionRows(parsed);
    assert.equal(rows.educations[0].endDate, "2024");
    assert.equal(rows.educations[0].schoolTier, "海外");
  });

  test("输入是数组也能吃 (不只有 JSON 字符串)", () => {
    const rows = S.toSectionRows({ workExperiences: [{ company: "A 公司" }] });
    assert.equal(rows.works.length, 1);
    assert.equal(rows.works[0].company, "A 公司");
  });

  test("坏 JSON / 空输入不炸", () => {
    const rows = S.toSectionRows({ workExperiences: "{不是json", projectExperiences: null, education: undefined });
    assert.equal(rows.works.length, 0);
    assert.equal(rows.projects.length, 0);
    assert.equal(rows.educations.length, 0);
  });
});

describe("子表数据喂进画像后能算出分", () => {
  const rows = S.toSectionRows(parsed);

  test("教育维度: 有学校/学位/层次时不应为空", () => {
    const p = T.buildTalentProfile({
      candidate: { name: "测试", totalWorkYears: 6, currentPosition: "算法工程师", skills: "Python,LLM" },
      educations: rows.educations,
      workExperiences: rows.works,
      projectExperiences: rows.projects,
    });
    const foundation = p.dimensions.find((d) => d.key === "foundation");
    assert.ok(foundation, "应有基础维度");
    assert.notEqual(foundation.score, null, `基础维度不应为 null (完整度 ${p.completeness})`);
  });

  test("项目实操: 有子表项目时应给出 measurable 证据, 而不是未录入", () => {
    const p = T.buildTalentProfile({
      candidate: { name: "测试", totalWorkYears: 6, currentPosition: "算法工程师", skills: "Python,LLM" },
      educations: rows.educations,
      workExperiences: rows.works,
      projectExperiences: rows.projects,
    });
    const expertise = p.dimensions.find((d) => d.key === "expertise");
    const sub = expertise?.subs?.find((s) => s.key === "project_practice");
    assert.ok(sub, "应有项目实操子指标");
    assert.notEqual(sub.raw, null, "项目实操不应为空");
    assert.ok(!/未录入/.test(sub.evidence || ""), `证据文本不该是"未录入": ${sub.evidence}`);
  });

  test("对照: 子表为空时项目实操确实拿不到分 (证明这个修复有实际作用)", () => {
    const p = T.buildTalentProfile({
      candidate: { name: "测试", totalWorkYears: 6, currentPosition: "算法工程师", skills: "Python,LLM" },
      educations: [],
      workExperiences: [],
      projectExperiences: [],
    });
    const expertise = p.dimensions.find((d) => d.key === "expertise");
    const sub = expertise?.subs?.find((s) => s.key === "project_practice");
    // 空输入时要么 null 要么走 missing 分支, 总之不能是 measured
    assert.ok(sub.raw === null || sub.evidence.includes("未录入"), `空输入时不应有实测分: ${JSON.stringify(sub)}`);
  });
});

describe("自由文本教育经历兜底 (第十二轮)", () => {
  const toSectionRows = S.toSectionRows;
  // 格式普查发现库里存在 education = "清华大学 本科" 这种早期手工录入形态。
  // parseJsonArray 解不出数组 → 教育子表空 → 画像的学历/院校两个子指标恒为"数据不足"。

  test('"清华大学 本科" 能抽出学校与学位', () => {
    const rows = toSectionRows({ education: "清华大学 本科" });
    assert.equal(rows.educations.length, 1);
    assert.equal(rows.educations[0].school, "清华大学");
    assert.equal(rows.educations[0].degree, "本科");
    // 不是 AI 结构化抽出来的, 标记为 false, 供下游区分证据强度
    assert.equal(rows.educations[0].aiExtracted, false);
  });

  test("带毕业年份的自由文本能带上年份", () => {
    const rows = toSectionRows({ education: "华中科技大学 硕士 计算机 2019" });
    assert.equal(rows.educations[0].school, "华中科技大学");
    assert.equal(rows.educations[0].degree, "硕士");
    assert.equal(rows.educations[0].endDate, "2019");
  });

  test("分号分隔的多段教育各自成行", () => {
    const rows = toSectionRows({ education: "某学院；某大学 本科" });
    assert.equal(rows.educations.length, 2);
  });

  test("JSON 数组仍然走原路, 不触发兜底", () => {
    const rows = toSectionRows({ education: '[{"school":"清华大学","degree":"本科"}]' });
    assert.equal(rows.educations.length, 1);
    assert.equal(rows.educations[0].aiExtracted, true);
  });

  test("空串/空数组不产出任何行", () => {
    assert.equal(toSectionRows({ education: "" }).educations.length, 0);
    assert.equal(toSectionRows({ education: "[]" }).educations.length, 0);
    assert.equal(toSectionRows({}).educations.length, 0);
  });
});
