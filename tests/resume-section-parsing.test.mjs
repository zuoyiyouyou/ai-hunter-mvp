// 简历「工作经历 / 项目经历」结构化解析 · 回归测试 (2026-12-11)
//
// 锁的是批量导入改成 regex 优先之后暴露的三件事:
//
//   1) 项目经历以前写死 "[]" ⇒ 人才画像读的项目维度永远是 0,
//      而代码注释里那句「全库项目经历 teamSize 填充率 0%」就是这么来的。
//   2) 工作经历段只在遇到【xxx】形式的下个标题时才收尾 ⇒ 纯文本排版简历
//      (工作经历 / 项目经历 / 教育经历 各占一行) 的**项目与教育行被当成工作经历**,
//      工作子表里混进空行, 项目子表却是空的。
//   3) 公司名后缀正则的字符类含 "-"，会把 "- 至今 " 一起吃进公司名:
//      "2018.05 - 至今 科大讯飞股份有限公司 资深算法工程师"
//      → 公司名 "- 至今 科大讯飞股份"。
//
// 运行: node --test tests/resume-section-parsing.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const R = jiti(path.join(PROJECT_ROOT, "src/lib/resume-regex.ts"));

const RESUME = `姓名：周明远
性别：男
年龄：33
手机号：13900000041
邮箱：zhoumingyuan@example.com
现居城市：南京

工作经历
2018.05 - 至今 科大讯飞股份有限公司 资深算法工程师
负责智能客服与语音识别算法研发
2014.07 - 2018.04 华为技术有限公司 算法工程师
图像检索算法

项目经历
2021.03 - 2022.12 智能客服平台重构 项目负责人 团队规模 8人
主导对话理解模型从规则引擎切换到深度学习, 意图识别准确率从 72% 提升到 91%
2019.06 - 2020.12 图像检索平台性能优化 核心开发 团队规模 5人
通过向量检索重构, 单次查询耗时从 800ms 降到 90ms

教育经历
2010.09 - 2014.06 南京大学 计算机科学与技术 本科

技能
Python / C++ / PyTorch
`;

describe("工作经历段: 纯文本排版也要正确收尾", () => {
  test("只解析工作经历那两段, 项目/教育行不许混进来", () => {
    const rows = R.parseWorkExperiencesFromSection(RESUME);
    assert.equal(rows.length, 2, `应只有 2 段工作经历, 实际 ${rows.length}`);
    assert.equal(rows[0].company, "科大讯飞股份有限公司");
    assert.equal(rows[0].position, "资深算法工程师");
    assert.equal(rows[1].company, "华为技术有限公司", "公司名取全称, 不截短");
  });

  test("公司名不许带 '- 至今 ' 这种时间段前缀 (Bug 3)", () => {
    for (const row of R.parseWorkExperiencesFromSection(RESUME)) {
      assert.ok(!/至今|现在|^-\s/.test(row.company), `公司名带脏前缀: ${row.company}`);
    }
  });

  test("汇总字段取自最新一段, 且与子表一致", () => {
    const F = R.regexResultTo30Fields(R.parseResumeByRegex(RESUME), RESUME);
    const works = JSON.parse(F.workExperiences);
    assert.equal(F.currentCompany, works[0].company);
    assert.equal(F.currentPosition, works[0].position);
    assert.equal(F.currentCompany, "科大讯飞股份有限公司");
    assert.equal(F.currentPosition, "资深算法工程师");
  });
});

describe("项目经历段: 以前写死 []，现在要真解出来", () => {
  test("两段项目经历都能解出名字/角色/时间/团队规模", () => {
    const rows = R.parseProjectExperiencesFromSection(RESUME);
    assert.equal(rows.length, 2, `应解出 2 段项目经历, 实际 ${rows.length}`);
    assert.equal(rows[0].name, "智能客服平台重构");
    assert.equal(rows[0].role, "项目负责人");
    assert.equal(rows[0].start_date, "2021.03");
    assert.equal(rows[0].end_date, "2022.12");
    assert.equal(rows[0].team_size, 8, "团队规模 8 人要抽出来 (人才画像的团队管理维度靠它)");
    assert.equal(rows[1].name, "图像检索平台性能优化");
    assert.equal(rows[1].role, "核心开发");
    assert.equal(rows[1].team_size, 5);
  });

  test("描述正文要带上", () => {
    const rows = R.parseProjectExperiencesFromSection(RESUME);
    assert.match(rows[0].description, /意图识别准确率/);
  });

  test("30 字段里的 projectExperiences 不再是空数组", () => {
    const F = R.regexResultTo30Fields(R.parseResumeByRegex(RESUME), RESUME);
    const projects = JSON.parse(F.projectExperiences);
    assert.equal(projects.length, 2);
    assert.equal(projects[0].name, "智能客服平台重构");
    // 字段名要和子表映射对得上 (resume-sections.ts 的 toSectionRows)
    assert.ok("start_date" in projects[0] && "end_date" in projects[0]);
    assert.ok("team_size" in projects[0]);
  });

  test("竖线分隔的版式也能解", () => {
    const text = `姓名：测试
工作经历
2019.01 - 至今 某公司 工程师
做事情

项目经历
2020.01 - 2021.06 数据中台建设 | 负责人 | 12人
把数据链路打通
`;
    const rows = R.parseProjectExperiencesFromSection(text);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, "数据中台建设");
    assert.equal(rows[0].role, "负责人");
    assert.equal(rows[0].team_size, 12);
  });

  test("没有项目经历段 → 空数组, 不报错", () => {
    const text = `姓名：测试
工作经历
2019.01 - 至今 某公司 工程师
做事情
`;
    assert.deepEqual(R.parseProjectExperiencesFromSection(text), []);
  });
});
