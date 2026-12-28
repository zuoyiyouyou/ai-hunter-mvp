// 入库字段归一 · 防"整批丢数据"回归 (2026-11-29 第八轮)
//
// 这一组测试守的是一个**曾经让全库数据失真**的坑:
// /api/extension/ingest 的三个创建分支都把 techStack / projectExperiences / managementExp /
// industryExp 等十几个字段硬编码成 null 或 ""，而"拖拽导入简历"正是走这个接口入库。
// 结果是解析器抽到的项目经历和技术栈在最后一步被整批丢掉 ——
// 全库只剩 1 条项目经历、techStack 只有 9% 有值、四维画像大面积"数据不足"。
//
// 运行: node --test tests/ingest-fields.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const IF = jiti(path.join(PROJECT_ROOT, "src/lib/ingest-fields.ts"));
const { multiValue, jsonValue, resumeTextFor, skillsToString, workExpToString, richFields } = IF;

describe("1. richFields 不许把解析产物写死成空", () => {
  // 一份"解析器真实会产出"的入参
  const parsed = {
    name: "张三",
    skills: ["C++", "OpenCASCADE", "Qt"],
    techStack: "C++,OpenCASCADE,Qt",
    projectExperiences: JSON.stringify([
      { name: "三维内核", role: "负责人", tech_stack: ["C++"], team_size: 10 },
    ]),
    education: JSON.stringify([{ school: "某大学", degree: "本科" }]),
    managementExp: JSON.stringify({ total_years: 3, max_team_size: 12 }),
    careerTimeline: JSON.stringify([{ date: "2020-01", event: "入职", type: "join" }]),
    careerGaps: "[]",
    industryExp: JSON.stringify({ 工业软件: 8 }),
    companyTierHistory: JSON.stringify(["大厂"]),
    businessFocus: JSON.stringify(["toB"]),
    softSkillsSignals: JSON.stringify(["跨部门推动"]),
    potentialSignals: JSON.stringify(["两年升两级"]),
    redFlagSignals: "[]",
  };

  test("十个富字段全部有值, 一个都不能是空", () => {
    const f = richFields(parsed);
    for (const [k, v] of Object.entries(f)) {
      assert.ok(v !== null && v !== undefined && v !== "", `字段 ${k} 被丢掉了 (值 ${JSON.stringify(v)})`);
    }
  });

  test("可空列在缺值时给 null, 不强制空串", () => {
    const f = richFields({});
    assert.equal(f.techStack, null);
    assert.equal(f.projectExperiences, null);
    assert.equal(f.managementExp, null);
    assert.equal(f.careerTimeline, null);
    assert.equal(f.careerGaps, null);
  });

  test("必填 String 列在缺值时给空串 (否则 prisma 报约束错)", () => {
    const f = richFields({});
    for (const k of [
      "industryExp",
      "companyTierHistory",
      "businessFocus",
      "softSkillsSignals",
      "potentialSignals",
      "redFlagSignals",
    ]) {
      assert.equal(f[k], "", `${k} 应为空串`);
    }
  });

  test("字符串形态原样保留, 数组/对象形态转成 JSON 串", () => {
    assert.equal(richFields({ managementExp: '{"a":1}' }).managementExp, '{"a":1}');
    assert.equal(richFields({ managementExp: { a: 1 } }).managementExp, '{"a":1}');
    assert.equal(richFields({ techStack: ["A", "B"] }).techStack, "A,B");
  });
});

describe("2. resumeTextFor 优先真实原文, 不当 JSON 搬运工", () => {
  test("有 rawResumeText 就用它", () => {
    assert.equal(resumeTextFor({ rawResumeText: "简历正文", rawText: "旧的" }), "简历正文");
  });

  test("没有 rawResumeText 时用 rawText", () => {
    assert.equal(resumeTextFor({ rawText: "拖拽进来的文本" }), "拖拽进来的文本");
  });

  test("两者都没有才退回序列化, 且不是空串", () => {
    const r = resumeTextFor({ name: "张三", skills: ["A"] });
    assert.ok(r.includes("张三"), `兜底序列化应包含内容, 实际 ${r}`);
  });

  test("空白原文视同没有", () => {
    assert.equal(resumeTextFor({ rawResumeText: "   ", rawText: "真原文" }), "真原文");
  });
});

describe("3. 其它归一", () => {
  test("multiValue: 数组→逗号串, 字符串原样, 空→空串", () => {
    assert.equal(multiValue(["a", "b"]), "a,b");
    assert.equal(multiValue("a,b"), "a,b");
    assert.equal(multiValue(null), "");
    assert.equal(multiValue(undefined), "");
  });

  test("skillsToString 与 multiValue 同口径", () => {
    assert.equal(skillsToString(["C++", "Qt"]), "C++,Qt");
    assert.equal(skillsToString("C++,Qt"), "C++,Qt");
    assert.equal(skillsToString(undefined), "");
  });

  test("workExpToString: 数组→JSON, 字符串原样, 空→null", () => {
    assert.equal(workExpToString([{ company: "X" }]), '[{"company":"X"}]');
    assert.equal(workExpToString('[{"company":"Y"}]'), '[{"company":"Y"}]');
    assert.equal(workExpToString(null), null);
  });

  test("jsonValue 遇到不可序列化对象不抛异常", () => {
    const circular = {};
    circular.self = circular;
    assert.doesNotThrow(() => jsonValue(circular));
  });
});
