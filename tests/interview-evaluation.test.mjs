// 面试纪要 AI 评估 回归测试 (2026-12-17)
//
// 钉住:
//   1) 归一化: 分数夹取 0-100 / 非法 recommendation 按综合分兜底 / 空字段过滤
//   2) 软技能四项: 只认 softScores 或维度里的同名项, 没证据的不凑数
//   3) Prompt: 有 jobBrief 时逐条列出硬性条件/红线/维度; 无 jobBrief 退回 JD;
//      每次都明确"纪要没提到填 unknown / null, 禁止猜测" + 固定四项软技能名
//   4) 写入画像的 note 带证据原话
//   5) 静态断言: 评估只写 InterviewEvaluation, 确认后才写 InterviewScore(source=ai);
//      详情页挂上了面板; 评分历史标出 AI 来源
//
// 运行: node --test tests/interview-evaluation.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const E = jiti(path.join(PROJECT_ROOT, "src/lib/interview-evaluation.ts"));
const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const BRIEF = {
  hardRequirements: "统招本科以上学历\n5年以上制造业总裁办经验\n英语可作为工作语言",
  redLines: "频繁跳槽（3段均不足1年）\n学历造假",
  professionalSkills: "制度流程体系搭建\n政府外联接待\n大型会议组织",
  competencies: ["组织协调"],
  softSkills: "作风严谨\n抗压能力强",
  educationMin: "本科",
  experienceYears: "5年以上",
};

describe("normalizeInterviewEvaluation", () => {
  test("分数夹取 0-100 并取整, 非数字变 null", () => {
    const r = E.normalizeInterviewEvaluation({
      overallScore: 120.6,
      dimensions: [{ label: "专业深度", score: "88.4" }, { label: "空分", score: "abc" }],
      softScores: { collaboration: -5, resilience: 60.2, innovation: null, cultureFit: "x" },
    });
    assert.equal(r.overallScore, 100);
    assert.equal(r.dimensions[0].score, 88);
    assert.equal(r.dimensions[1].score, null);
    assert.equal(r.softScores.collaboration, 0);
    assert.equal(r.softScores.resilience, 60);
    assert.equal(r.softScores.innovation, null);
    assert.equal(r.softScores.cultureFit, null);
  });

  test("非法 recommendation: 有综合分按档兜底, 无综合分返 null", () => {
    const a = E.normalizeInterviewEvaluation({ recommendation: "hire!!", overallScore: 78 });
    assert.equal(a.recommendation, "yes");
    const b = E.normalizeInterviewEvaluation({ recommendation: "hire!!", overallScore: null });
    assert.equal(b.recommendation, null);
    const c = E.normalizeInterviewEvaluation({ recommendation: "strong-yes", overallScore: 40 });
    assert.equal(c.recommendation, "strong-yes");
  });

  test("硬性条件状态归一: 中文/大小写都认, 其余 unknown; 空 requirement 过滤", () => {
    const r = E.normalizeInterviewEvaluation({
      hardChecks: [
        { requirement: "本科", status: "通过", evidence: "统招本科" },
        { requirement: "英语", status: "FAIL", evidence: "" },
        { requirement: "年龄", status: "???" },
        { requirement: "", status: "pass" },
      ],
      redLines: [{ line: "频繁跳槽", hit: "true", evidence: "两年换三份" }, { line: "" }],
    });
    assert.equal(r.hardChecks.length, 3);
    assert.deepEqual(r.hardChecks.map((h) => h.status), ["pass", "fail", "unknown"]);
    assert.equal(r.redLines.length, 1);
    assert.equal(r.redLines[0].hit, true);
  });

  test("软技能可从 dimensions 同名项兜底, 没证据的不填", () => {
    const r = E.normalizeInterviewEvaluation({
      softScores: { collaboration: 80 },
      dimensions: [
        { key: "resilience", label: "抗压能力", score: 75, evidence: "被拒后调整很快" },
        { key: "other", label: "专业", score: 90 },
      ],
    });
    assert.equal(r.softScores.collaboration, 80);
    assert.equal(r.softScores.resilience, 75);
    assert.equal(r.softScores.innovation, null);
    assert.equal(r.softScores.cultureFit, null);
    assert.equal(E.evaluableSoftScoreCount(r), 2);
  });

  test("空/垃圾输入不抛错, 返回空结构", () => {
    const r = E.normalizeInterviewEvaluation(null);
    assert.equal(r.overallScore, null);
    assert.equal(r.recommendation, null);
    assert.deepEqual(r.hardChecks, []);
    assert.deepEqual(r.dimensions, []);
    assert.equal(E.hasUsableEvaluation(r), false);
  });

  test("hasUsableEvaluation: 有综合分/硬性判定/维度分/长摘要之一即可用", () => {
    assert.equal(E.hasUsableEvaluation(E.normalizeInterviewEvaluation({ overallScore: 70 })), true);
    assert.equal(
      E.hasUsableEvaluation(E.normalizeInterviewEvaluation({ hardChecks: [{ requirement: "本科", status: "unknown" }] })),
      true
    );
    assert.equal(E.hasUsableEvaluation(E.normalizeInterviewEvaluation({ dimensions: [{ label: "x", score: 60 }] })), true);
    assert.equal(E.hasUsableEvaluation(E.normalizeInterviewEvaluation({ summary: "候选人表达清晰, 但硬性条件未确认" })), true);
    assert.equal(E.hasUsableEvaluation(E.normalizeInterviewEvaluation({ summary: "短" })), false);
  });
});

describe("buildInterviewEvaluationPrompt", () => {
  test("有 jobBrief: 逐条列出硬性条件/红线/维度 + 固定四项软技能名", () => {
    const p = E.buildInterviewEvaluationPrompt({
      candidate: { name: "张三", currentCompany: "某制造", totalWorkYears: 8, rawResumeText: "简历正文XYZ" },
      project: { title: "总裁办主任", clientName: "FCG 客户", jobBrief: BRIEF },
      round: 2,
      notes: "问：政府接待经验？答：负责过三年省级接待，每年 20 场。",
    });
    assert.match(p, /总裁办主任/);
    assert.match(p, /H1\. 统招本科以上学历/);
    assert.match(p, /H3\. 英语可作为工作语言/);
    assert.match(p, /R1\. 频繁跳槽/);
    assert.match(p, /制度流程体系搭建/);
    assert.match(p, /collaboration = 协作能力/);
    assert.match(p, /cultureFit = 文化契合/);
    assert.match(p, /第 2 轮/);
    assert.match(p, /唯一事实来源/);
    assert.match(p, /严禁猜/);
    assert.match(p, /负责过三年省级接待/);
  });

  test("无 jobBrief: 退回 JD 原文, 硬性条件为空数组", () => {
    const p = E.buildInterviewEvaluationPrompt({
      candidate: { name: "李四" },
      project: { title: "产品总监", jdText: "要求 10 年以上 B 端产品经验" },
      round: 1,
      notes: "面试纪要内容足够长的一段描述测试。",
    });
    assert.match(p, /产品总监/);
    assert.match(p, /10 年以上 B 端产品经验/);
    assert.match(p, /无硬性条件 → 返回空数组/);
    assert.match(p, /无红线 → 返回空数组/);
  });

  test("超长纪要与简历被截断, 不撑爆 prompt", () => {
    const p = E.buildInterviewEvaluationPrompt({
      candidate: { name: "王五", rawResumeText: "A".repeat(5000) },
      round: 1,
      notes: "B".repeat(12000),
    });
    assert.ok(p.length < 20000);
    assert.ok(!p.includes("A".repeat(3000)));
    assert.ok(!p.includes("B".repeat(9000)));
  });
});

describe("写入画像的字段与依据", () => {
  test("toInterviewScoreFields 未评项为 null, 不凑数", () => {
    const r = E.normalizeInterviewEvaluation({ softScores: { collaboration: 85, resilience: 70, innovation: null, cultureFit: null } });
    const f = E.toInterviewScoreFields(r);
    assert.deepEqual(f, { collaboration: 85, resilience: 70, innovation: null, cultureFit: null });
  });

  test("buildInterviewScoreNote 带摘要与每项证据原话", () => {
    const r = E.normalizeInterviewEvaluation({
      overallScore: 82,
      summary: "专业扎实, 政府资源匹配。",
      softScores: { collaboration: 85 },
      dimensions: [{ key: "collaboration", label: "协作能力", score: 85, evidence: "主动推动三方对齐" }],
      strengths: ["政府接待经验足"],
      concerns: ["英语待确认"],
    });
    const note = E.buildInterviewScoreNote(r);
    assert.match(note, /专业扎实/);
    assert.match(note, /协作能力 85: 主动推动三方对齐/);
    assert.ok(note.length <= 1500);
  });

  test("validateNotes 与 normalizeRound", () => {
    assert.equal(E.validateNotes("太短").ok, false);
    assert.equal(E.validateNotes("这是一段足够长的面试纪要内容").ok, true);
    assert.equal(E.normalizeRound("abc"), 1);
    assert.equal(E.normalizeRound(999), 99);
    assert.equal(E.normalizeRound(2.4), 2);
  });
});

describe("静态断言: 闭环接线", () => {
  const createRoute = read("app/api/candidates/[id]/interview-evaluations/route.ts");
  const applyRoute = read("app/api/candidates/[id]/interview-evaluations/[eid]/route.ts");
  const panel = read("app/advisor/candidates/[id]/InterviewEvaluationPanel.tsx");
  const page = read("app/advisor/candidates/[id]/page.tsx");
  const scorePanel = read("app/advisor/candidates/[id]/InterviewScorePanel.tsx");

  test("生成评估只写 InterviewEvaluation, 不直接写 InterviewScore", () => {
    assert.match(createRoute, /interviewEvaluation\.create/);
    assert.ok(!/interviewScore\.create|interviewScore\.update/.test(createRoute), "生成接口不应直接写 InterviewScore");
    assert.match(createRoute, /evaluateInterview/);
  });

  test("确认写入接口: 同轮冲突默认 409, overwrite 才覆盖, 写 source=ai", () => {
    assert.match(applyRoute, /duplicate_round/);
    assert.match(applyRoute, /overwrite/);
    assert.match(applyRoute, /source: "ai"/);
    assert.match(applyRoute, /appliedScoreId/);
  });

  test("详情页挂载面板, 面板有确认写入交互", () => {
    assert.match(page, /InterviewEvaluationPanel/);
    assert.match(page, /section-interview-evaluation/);
    assert.match(panel, /确认写入面试分项评分/);
    assert.match(panel, /覆盖这一轮/);
    assert.match(panel, /interview-evaluations/);
  });

  test("面试分项评分历史标出 AI 来源", () => {
    assert.match(scorePanel, /source/);
    assert.match(scorePanel, /AI 评估/);
  });
});
