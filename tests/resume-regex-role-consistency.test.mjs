// 简历「现公司 / 现职位」与工作经历子表对齐 · 回归测试 (2026-12-11)
//
// 锁的是批量导入改走 regex 优先之后暴露的口径分裂:
//
//   1) 原来的「现职位」是行启发式 —— 「哪一行含职位关键词且不超过 20 字就算」。
//      很容易抓到描述句。实测「2019.04 - 至今 阿里巴巴集团 高级前端工程师」这份简历,
//      启发式给出的是「主导活动页与运营平台的开发, 页面性能优化」(第二段工作的描述)。
//   2) 「现公司」同理 —— TOP_COMPANIES 词典里「阿里」排在「阿里巴巴」前面,
//      于是「阿里巴巴集团」被截成「阿里」。
//   3) 更要紧的是**内部不一致**: 工作经历子表存的是「阿里巴巴 / 高级前端工程师」,
//      候选人卡片顶上却写着「阿里 / 主导活动页与运营平台的开发」。
//      同一份数据两套说法, 顾问没法信。
//
// 现在汇总字段统一以**结构化工作经历里的最新一段**为准 (解析不出来才回退旧启发式)。
//
// 运行: node --test tests/resume-regex-role-consistency.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const R = jiti(path.join(PROJECT_ROOT, "src/lib/resume-regex.ts"));
const P = jiti(path.join(PROJECT_ROOT, "src/lib/resume-postprocess.ts"));

const RESUME_A = `姓名：李思远
性别：男
年龄：31
手机号：13900000003
邮箱：lisiyuan@example.com
现居城市：杭州

工作经历
2019.04 - 至今 阿里巴巴集团 高级前端工程师
负责中台业务的前端架构与组件库建设
2016.07 - 2019.03 网易游戏 前端开发工程师
主导活动页与运营平台的开发，页面性能优化

教育经历
2012.09 - 2016.06 浙江大学 计算机科学与技术 本科
`;

const RESUME_B = `张启明 | 男 | 35岁 | 高级Java工程师
手机: 13900000002
邮箱: zhangqm@example.com
所在城市: 深圳

【工作经历】
2017.05 - 至今 腾讯科技（深圳）有限公司 高级Java工程师
微服务网关与高并发交易系统研发
2013.07 - 2017.04 华为技术有限公司 Java工程师
通信网管平台后端开发

【教育背景】
硕士 华南理工大学 计算机技术
`;

describe("现公司 / 现职位 与工作经历子表对齐", () => {
  test("A: 取最新一段, 不取描述句, 公司名取全称", () => {
    const F = R.regexResultTo30Fields(R.parseResumeByRegex(RESUME_A), RESUME_A);
    // 2026-12-11: 期望值从「阿里巴巴」改成「阿里巴巴集团」——
    //   公司名现在取**最靠右的完整后缀**, 全称比截短更准 (列表里也显示全称,
    //   和其他来源的候选人一致)。断言锁的是"别抓错", 不是"必须截短"。
    assert.equal(F.currentCompany, "阿里巴巴集团");
    assert.equal(F.currentPosition, "高级前端工程师", "现职位不该是工作描述句");
  });

  test("B: 取最近在职的那一段 (腾讯, 不是更早的华为)", () => {
    const F = R.regexResultTo30Fields(R.parseResumeByRegex(RESUME_B), RESUME_B);
    assert.equal(F.currentCompany, "腾讯科技（深圳）有限公司", "应取最近那家, 且是全称");
    assert.equal(F.currentPosition, "高级Java工程师");
  });

  test("汇总字段与工作经历子表的第一段必须一致 (内部一致性)", () => {
    for (const text of [RESUME_A, RESUME_B]) {
      const F = R.regexResultTo30Fields(R.parseResumeByRegex(text), text);
      const works = JSON.parse(F.workExperiences).filter((w) => w && w.company);
      assert.ok(works.length > 0, "应该有工作经历");
      assert.equal(F.currentCompany, works[0].company, "现公司应与工作经历首段一致");
      assert.equal(F.currentPosition, works[0].position, "现职位应与工作经历首段一致");
    }
  });
});

describe("pickLatestWorkSegment: 非标准日期也能排出先后", () => {
  test("2019.04 这种 Date.parse 会 NaN 的格式", () => {
    const seg = P.pickLatestWorkSegment([
      { company: "A", position: "p1", start_date: "2016.07", end_date: "2019.03" },
      { company: "B", position: "p2", start_date: "2019.04", end_date: "至今" },
    ]);
    assert.equal(seg?.company, "B", "应该选开始时间更晚的那段");
  });

  test("没有公司名的段会被排除 (教育经历行不该被选中)", () => {
    const seg = P.pickLatestWorkSegment([
      { company: "", position: "", start_date: "2012.09", end_date: "2016.06" },
      { company: "阿里巴巴", position: "高级前端工程师", start_date: "2019.04", end_date: "至今" },
    ]);
    assert.equal(seg?.company, "阿里巴巴");
  });
});
