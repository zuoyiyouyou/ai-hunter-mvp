// 正则简历解析 · 现公司没识别 / 「YYYY.至今」期间 / 行内【N年】回归 (2026-12-18)
//
// 起因 (维护者): 批量导入后 冷梅钦 公司显示「—」只有职位「总经理」。
// 用真实原文复现, 三个正则 bug 叠在一起:
//   1) extractSectionByTitle 把行内时长标记「【3年】」当成下一段标题 →
//      工作经历段被截成只剩「2023.12-2026.至今」⇒ 整段公司/职位全丢;
//   2) WORK_PERIOD_SRC 不认「2023.12-2026.至今」, 把 "2026" 的前两位当月份 ⇒
//      endDate 变成 "2023.20";
//   3) 段修好后, 正文描述里的「2025年开拓门店数量62家」又被宽松年份匹配当成一条经历。
//
// 运行: node --test tests/resume-company-regex.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const RR = jiti(path.join(PROJECT_ROOT, "src/lib/resume-regex.ts"));

const RESUME = [
  "冷梅钦",
  "求职意向：总经理",
  "年龄：32岁  电话：13900000036",
  "工作经历",
  "2023.12-2026.至今【3年】佛山市乐从供销集团集团助理总经理",
  "新形势下以节约成本、提升效率、优化步骤、拓宽渠道四个维度作为集团整体的核心目标。",
  "完成4大项目渠道布局、分管集团整体年度完成销售业绩新增13.2亿元，2025年开拓门店数量62家。",
  "2022.12-2023.12【1年】佛山市乐从供销集团新零售事业部总经理",
  "工作概况：经历从0筹建规划到增量“过亿”发展，2023年整体营收达1.5亿元。",
  "2020.12-2022.12【2年】佛山市乐从供销集团投资创新中心、营销创新中心总监",
  "2019.04-2020.12【2年】佛山市乐从供销集团总裁助理、文旅副总经理",
  "项目经历",
  "2021.03-2022.12 智能客服平台重构 项目负责人",
].join("\n");

describe("正则解析 · 公司识别与期间格式 (2026-12-18)", () => {
  test("1) 「2023.12-2026.至今」应解析为 2023.12 → 至今, 不能把 2026 当月份", () => {
    const p = RR.parsePeriodText("2023.12-2026.至今【3年】佛山市乐从供销集团集团助理总经理");
    assert.deepEqual(p, { startDate: "2023.12", endDate: "至今" });
  });

  test("2) 其它期间写法保持不变", () => {
    assert.deepEqual(RR.parsePeriodText("2020.05-2026.03 深圳某某有限公司 产品经理"), {
      startDate: "2020.05",
      endDate: "2026.03",
    });
    assert.deepEqual(RR.parsePeriodText("2026.6-至今 重庆建桥科技有限公司"), {
      startDate: "2026.06",
      endDate: "至今",
    });
    assert.deepEqual(RR.parsePeriodText("2025年3月-9月 某某公司 实习生"), {
      startDate: "2025.03",
      endDate: "2025.09",
    });
  });

  test("3) 行内【N年】不再截断工作经历段, 整段公司与职位都能拆出来", () => {
    const works = RR.parseWorkExperiencesFromSection(RESUME);
    assert.equal(works.length, 4, `应为 4 段真实工作经历, 实际: ${JSON.stringify(works.map((w) => [w.startDate, w.endDate, w.company, w.position]))}`);
    assert.deepEqual(
      { s: works[0].startDate, e: works[0].endDate, c: works[0].company, p: works[0].position },
      { s: "2023.12", e: "至今", c: "佛山市乐从供销集团", p: "集团助理总经理" },
    );
    assert.equal(works[1].company, "佛山市乐从供销集团");
    assert.equal(works[1].position, "新零售事业部总经理");
    assert.equal(works[2].position, "投资创新中心、营销创新中心总监");
    assert.equal(works[3].position, "总裁助理、文旅副总经理");
    // 正文描述里的年份不能被当成新经历
    assert.ok(!works.some((w) => w.startDate === "2025" || w.startDate === "2022"), "正文里的 2025/2022 不应冒出经历");
    assert.ok(works[0].description.includes("2025年开拓门店数量62家"), "该行应留在第一段的描述里");
    // 项目经历段没被工作经历吞掉
    assert.ok(!works.some((w) => (w.company + w.position).includes("智能客服平台重构")), "项目经历不应被收进工作经历");
  });

  test("4) 30 字段里的现公司/现职位来自最新一段经历", () => {
    const r = RR.parseResumeByRegex(RESUME);
    const f = RR.regexResultTo30Fields(r, RESUME);
    assert.equal(f.currentCompany, "佛山市乐从供销集团");
    assert.equal(f.currentPosition, "集团助理总经理");
    const works = JSON.parse(f.workExperiences || "[]");
    assert.equal(works.length, 4);
  });

  test("5) 行首【工作经历】/【项目经历】段标题仍正常切段", () => {
    const text = "【工作经历】\n2020.01-2021.01 某某科技有限公司 软件工程师\n【项目经历】\n2020.01-2020.06 某平台项目 负责人";
    const works = RR.parseWorkExperiencesFromSection(text);
    assert.equal(works.length, 1, "工作经历段不应把项目经历收进来");
    assert.equal(works[0].company, "某某科技有限公司");
  });
});
