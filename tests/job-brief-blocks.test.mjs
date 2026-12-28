// 岗位摘要四段文本 ↔ 猎头 SOP 职位分析 回归测试 (2026-12-17)
//
// 钉住:
//   1) briefToBlocks 四段映射规则 (岗位职责 / 岗位要求 / 人才画像 / 备注)
//   2) blocksFilledCount / isBlocksEmpty / hasJobBriefBlocks / isSameBlocks
//   3) sanitizeJobBrief / parseJobBrief 保留 blocks, 30 字段清洗口径不变
//   4) emptyJobBrief → jobBriefFilledCount === 0 (blocks 不影响既有计数与 isJobBriefEmpty)
//   5) blocksToPromptText 四段标题; buildBlocksPrompt prompt 构造器 (不调真 LLM)
//   6) extractJobBriefFromBlocks 已导出
//
// 运行: node --test tests/job-brief-blocks.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./_jiti-helper.mjs";

const JB = await loadTsModule("src/lib/job-brief.ts");
const BB = await loadTsModule("src/lib/job-brief-blocks.ts");
const LLM = await loadTsModule("src/lib/job-brief-llm.ts");

const BRIEF_IN = {
  headcount: "1人",
  department: "总裁办",
  reportTo: "总裁",
  subordinates: "带 3-5 人",
  onboardTime: "1 个月内",
  workLocation: "广东佛山",
  vacancyReason: "新增",
  upwardPath: "总裁助理 / 副总裁",
  responsibilities: "组织年度战略目标和经营计划的制订与监督执行\n政府、协会等对接和接待工作",
  educationMin: "本科以上",
  major: "管理类优先",
  ageLimit: "35岁以内",
  genderPref: "",
  languageReq: "",
  experienceYears: "5年以上",
  industryBg: "制造业 / 门窗建材",
  certifications: "",
  professionalSkills: "政府、协会外联接待经验\n制度流程体系搭建与落地",
  competencies: ["成就导向", "影响力"],
  personality: "性格外向，作风严谨，有魄力",
  hardRequirements: "本科以上学历\n5 年以上中大型企业总裁办管理经验",
  redLines: "频繁跳槽",
  excludeCompanies: "房地产、保险",
  bonusPoints: "上市公司总裁办经验",
  softSkills: "组织协调沟通",
  targetCompanies: "皇派门窗、欧派家居、索菲亚",
  searchKeywords: "总裁办主任、总经办、行政总监",
  interviewQuestions: "过去主导过哪些制度流程落地？",
  candidateFocus: "看重稳定性与文字功底",
  salaryDetail: "月固定 3.5-5 万 × 13 薪，五险一金",
  industryAnalysis: "门窗建材行业头部企业，重视政府项目申报",
};

const SAMPLE_BLOCKS = {
  responsibilities: "负责年度经营计划编制\n负责制度流程搭建\n政府协会接待",
  requirements: "本科以上，5 年以上经验\n必备：政府外联、制度流程",
  profile: "目标公司：皇派门窗\n关键词：总裁办主任",
  notes: "1 人，汇报总裁，广东佛山",
};

describe("job-brief-blocks 纯函数", () => {
  test("1) briefToBlocks 四段映射: 每个结构化字段落到对应段落, 空字段跳过", () => {
    const brief = JB.sanitizeJobBrief(BRIEF_IN);
    const blocks = BB.briefToBlocks(brief);

    // 岗位职责 ← responsibilities
    assert.ok(blocks.responsibilities.includes("主要职责："));
    assert.ok(blocks.responsibilities.includes("组织年度战略目标和经营计划的制订与监督执行"));
    assert.ok(blocks.responsibilities.includes("政府、协会等对接和接待工作"));
    assert.ok(!blocks.responsibilities.includes("学历要求"));
    assert.ok(!blocks.responsibilities.includes("招聘人数"));

    // 岗位要求 ← 硬性/技能/学历/经验/能力素质/性格/软性/红线/排除/加分
    assert.ok(blocks.requirements.includes("硬性要求："));
    assert.ok(blocks.requirements.includes("本科以上学历"));
    assert.ok(blocks.requirements.includes("专业技能/必备条件："));
    assert.ok(blocks.requirements.includes("政府、协会外联接待经验"));
    assert.ok(blocks.requirements.includes("学历要求：本科以上"));
    assert.ok(blocks.requirements.includes("年龄要求：35岁以内"));
    assert.ok(blocks.requirements.includes("经验年限：5年以上"));
    assert.ok(blocks.requirements.includes("行业背景：制造业 / 门窗建材"));
    assert.ok(blocks.requirements.includes("能力素质：成就导向、影响力"));
    assert.ok(blocks.requirements.includes("性格特征：性格外向，作风严谨，有魄力"));
    assert.ok(blocks.requirements.includes("不录用红线："));
    assert.ok(blocks.requirements.includes("频繁跳槽"));
    assert.ok(blocks.requirements.includes("排除行业/公司：房地产、保险"));
    assert.ok(blocks.requirements.includes("加分项："));
    assert.ok(blocks.requirements.includes("上市公司总裁办经验"));
    assert.ok(blocks.requirements.includes("软性要求：组织协调沟通"));

    // 人才画像 ← 目标公司/寻访关键词/期望人选/面试必问/上升通道
    assert.ok(blocks.profile.includes("目标公司："));
    assert.ok(blocks.profile.includes("皇派门窗、欧派家居、索菲亚"));
    assert.ok(blocks.profile.includes("寻访关键词："));
    assert.ok(blocks.profile.includes("总裁办主任、总经办、行政总监"));
    assert.ok(blocks.profile.includes("期望人选因素：看重稳定性与文字功底"));
    assert.ok(blocks.profile.includes("面试必问问题：过去主导过哪些制度流程落地？"));
    assert.ok(blocks.profile.includes("职业上升通道：总裁助理 / 副总裁"));

    // 备注 ← 人数/部门/汇报/下属/到岗/地点/空缺原因/薪酬/行业分析
    assert.ok(blocks.notes.includes("招聘人数：1人"));
    assert.ok(blocks.notes.includes("所属部门：总裁办"));
    assert.ok(blocks.notes.includes("汇报对象：总裁"));
    assert.ok(blocks.notes.includes("下属人数：带 3-5 人"));
    assert.ok(blocks.notes.includes("到岗时间：1 个月内"));
    assert.ok(blocks.notes.includes("工作地点：广东佛山"));
    assert.ok(blocks.notes.includes("空缺原因：新增"));
    assert.ok(blocks.notes.includes("薪酬福利：月固定 3.5-5 万 × 13 薪，五险一金"));
    assert.ok(blocks.notes.includes("行业与客户分析：门窗建材行业头部企业，重视政府项目申报"));

    // 空字段 (genderPref / languageReq / certifications) 不出现
    assert.ok(!blocks.requirements.includes("性别要求"));
    assert.ok(!blocks.requirements.includes("语言要求"));
    assert.ok(!blocks.requirements.includes("资格证书"));
  });

  test("2) blocksFilledCount / isBlocksEmpty: 按非空段落计数 (忽略首尾空白)", () => {
    const e = BB.emptyJobBriefBlocks();
    assert.equal(BB.isBlocksEmpty(e), true);
    assert.equal(BB.blocksFilledCount(e), 0);
    assert.equal(BB.isBlocksEmpty(null), true);
    assert.equal(BB.blocksFilledCount({ responsibilities: "职责", requirements: "   ", profile: "", notes: "" }), 1);
    assert.equal(BB.blocksFilledCount(SAMPLE_BLOCKS), 4);
    assert.equal(BB.isBlocksEmpty(SAMPLE_BLOCKS), false);
  });

  test("3) sanitizeJobBriefBlocks 清洗四段文本 (统一换行/截断/兜底)", () => {
    assert.deepEqual(BB.sanitizeJobBriefBlocks(null), BB.emptyJobBriefBlocks());
    const s = BB.sanitizeJobBriefBlocks({
      responsibilities: "  职责一\r\n职责二  ",
      requirements: undefined,
      profile: 123,
      notes: "  ",
      extra: "应丢弃",
    });
    assert.equal(s.responsibilities, "职责一\n职责二");
    assert.equal(s.requirements, "");
    assert.equal(s.profile, "123");
    assert.equal(s.notes, "");
    assert.equal("extra" in s, false);
  });

  test("4) emptyJobBrief → jobBriefFilledCount===0, isJobBriefEmpty 仍只看结构化字段", () => {
    const e = JB.emptyJobBrief();
    assert.equal(JB.jobBriefFilledCount(e), 0);
    assert.equal(JB.isJobBriefEmpty(e), true);
    assert.equal(JB.JOB_BRIEF_TEXT_KEYS.includes("blocks"), false, "blocks 不应进 JOB_BRIEF_TEXT_KEYS");

    // 只有 blocks 没有结构化字段: isJobBriefEmpty 仍 true, hasJobBriefBlocks 为 true
    const blocksOnly = JB.sanitizeJobBrief({ blocks: SAMPLE_BLOCKS });
    assert.equal(JB.isJobBriefEmpty(blocksOnly), true);
    assert.equal(JB.jobBriefFilledCount(blocksOnly), 0);
    assert.equal(BB.hasJobBriefBlocks(blocksOnly), true);
    assert.equal(BB.hasJobBriefBlocks(JB.emptyJobBrief()), false);
    assert.equal(BB.hasJobBriefBlocks(null), false);
  });

  test("5) sanitizeJobBrief / parseJobBrief 保留并清洗 blocks, 30 字段清洗口径不变", () => {
    const withBlocks = JB.sanitizeJobBrief({
      ...BRIEF_IN,
      blocks: { responsibilities: " 职责 ", requirements: "要求", profile: "", notes: "  备注\n第二行 " },
    });
    assert.equal(withBlocks.reportTo, "总裁");
    assert.deepEqual(withBlocks.competencies, ["成就导向", "影响力"]);
    assert.ok(withBlocks.blocks);
    assert.equal(withBlocks.blocks.responsibilities, "职责");
    assert.equal(withBlocks.blocks.requirements, "要求");
    assert.equal(withBlocks.blocks.profile, "");
    assert.equal(withBlocks.blocks.notes, "备注\n第二行");

    // 字符串来源 (DB JSON) 同样保留 blocks
    const parsed = JB.parseJobBrief(JSON.stringify(withBlocks));
    assert.ok(parsed.blocks);
    assert.equal(parsed.blocks.notes, "备注\n第二行");

    // blocks 全空时 sanitizeJobBrief 不写 blocks key (保持旧结构干净)
    const noBlocks = JB.sanitizeJobBrief({ ...BRIEF_IN, blocks: { responsibilities: "  ", requirements: "", profile: "", notes: "" } });
    assert.equal(noBlocks.blocks, undefined);

    // 不合法的 blocks 不炸
    const weird = JB.sanitizeJobBrief({ reportTo: "总裁", blocks: "not-an-object" });
    assert.equal(weird.blocks, undefined);
    assert.equal(weird.reportTo, "总裁");
  });

  test("6) mergeJobBriefKeepFilled 保留已有 blocks, 没有时补上提取结果的 blocks", () => {
    const cur = { ...JB.emptyJobBrief(), reportTo: "顾问手填", blocks: SAMPLE_BLOCKS };
    const inc = JB.sanitizeJobBrief({ ...BRIEF_IN, blocks: { responsibilities: "新职责", requirements: "", profile: "", notes: "" } });
    const { merged } = JB.mergeJobBriefKeepFilled(cur, inc);
    assert.equal(merged.reportTo, "顾问手填");
    assert.equal(merged.headcount, "1人");
    assert.deepEqual(merged.blocks, SAMPLE_BLOCKS, "不覆盖已有四段原文");

    const curNoBlocks = JB.emptyJobBrief();
    const r2 = JB.mergeJobBriefKeepFilled(curNoBlocks, inc);
    assert.equal(r2.merged.blocks.responsibilities, "新职责", "当前没有 blocks 时补上");
  });

  test("7) isSameBlocks 忽略首尾空白/换行差异", () => {
    assert.equal(BB.isSameBlocks(SAMPLE_BLOCKS, { ...SAMPLE_BLOCKS, responsibilities: `  ${SAMPLE_BLOCKS.responsibilities}  ` }), true);
    assert.equal(BB.isSameBlocks(SAMPLE_BLOCKS, { ...SAMPLE_BLOCKS, notes: "改过了" }), false);
    assert.equal(BB.isSameBlocks(BB.emptyJobBriefBlocks(), { responsibilities: " ", requirements: "", profile: "", notes: "" }), true);
  });

  test("8) blocksToPromptText 含四段标题, 每段截断", () => {
    const text = BB.blocksToPromptText(SAMPLE_BLOCKS);
    for (const title of ["【岗位职责】", "【岗位要求】", "【人才画像】", "【备注】"]) {
      assert.ok(text.includes(title), `prompt 文本应包含 ${title}`);
    }
    assert.ok(text.includes("负责年度经营计划编制"));
    assert.ok(text.includes("目标公司：皇派门窗"));

    const emptyText = BB.blocksToPromptText(BB.emptyJobBriefBlocks());
    for (const title of ["【岗位职责】", "【岗位要求】", "【人才画像】", "【备注】"]) {
      assert.ok(emptyText.includes(title), `空摘要也应包含标题 ${title}`);
    }

    const long = { responsibilities: "甲".repeat(50), requirements: "", profile: "", notes: "" };
    const clipped = BB.blocksToPromptText(long, 10);
    assert.ok(clipped.includes("甲".repeat(10)));
    assert.ok(!clipped.includes("甲".repeat(11)));
  });
});

describe("buildBlocksPrompt / extractJobBriefFromBlocks", () => {
  test("9) buildBlocksPrompt 拼进四段摘要、岗位名称、字段要求与 JSON Schema", () => {
    const prompt = LLM.buildBlocksPrompt({
      blocks: SAMPLE_BLOCKS,
      projectTitle: "总裁办主任",
      clientName: "皇派门窗",
      existing: { reportTo: "总裁", blocks: SAMPLE_BLOCKS },
    });
    assert.ok(prompt.includes("岗位名称: 总裁办主任"));
    assert.ok(prompt.includes("客户公司: 皇派门窗"));
    for (const title of ["【岗位职责】", "【岗位要求】", "【人才画像】", "【备注】"]) {
      assert.ok(prompt.includes(title), `buildBlocksPrompt 应含 ${title}`);
    }
    assert.ok(prompt.includes("负责年度经营计划编制"));
    assert.ok(prompt.includes("禁止推测编造"));
    assert.ok(prompt.includes("【输出 JSON Schema】"));
    assert.ok(prompt.includes('"responsibilities"'));
    assert.ok(prompt.includes('"competencies"'));
    assert.ok(prompt.includes("【顾问已填内容（供参考, 提取时不要与之矛盾）】"));
    assert.ok(prompt.includes("总裁"));
    // 不应把 blocks 原文在「已填内容」里重复塞一遍
    assert.equal((prompt.match(/【备注】/g) || []).length, 1);
    assert.ok(!prompt.includes('"blocks"'));
  });

  test("10) buildBlocksPrompt 无 existing 时不出现「顾问已填内容」; 每段截断 4000", () => {
    const prompt = LLM.buildBlocksPrompt({
      blocks: { responsibilities: "甲".repeat(5000), requirements: "", profile: "", notes: "" },
    });
    assert.ok(!prompt.includes("【顾问已填内容"));
    assert.ok(prompt.includes("甲".repeat(4000)));
    assert.ok(!prompt.includes("甲".repeat(4001)));
  });

  test("11) extractJobBriefFromBlocks 已导出为函数", () => {
    assert.equal(typeof LLM.extractJobBriefFromBlocks, "function");
    assert.equal(typeof LLM.extractJobBriefFromJd, "function");
  });
});
