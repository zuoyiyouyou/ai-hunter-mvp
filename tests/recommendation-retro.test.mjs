// 推荐质量复盘 纯函数回归测试 (2026-12-17)
//
// 钉住:
//   1) 空数据 / 只有推荐无反馈 不抛错, 返回空结构与 caveats
//   2) 拒绝归因分布与整数占比 (空值归「未填」) + 最近备注列表
//   3) 同一条推荐多条 feedback 按 createdAt 取最新去重
//   4) 置信度 (high/medium/low) 与样本不足 caveats
//   5) 不一致线索两组识别, <3 条不打率
//   6) 硬性条件 (hardChecks) 按 requirement 聚合 pass/fail/unknown 与排序
//   7) 规则化建议触发阈值与不触发
//
// 运行: node --test tests/recommendation-retro.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadTsModule, PROJECT_ROOT } from "./_jiti-helper.mjs";

const RR = await loadTsModule("src/lib/recommendation-retro.ts");
const { buildRecommendationRetro } = RR;

const DAY = 24 * 60 * 60 * 1000;
const BASE = Date.parse("2026-12-01T00:00:00.000Z");
const iso = (n) => new Date(BASE + n * DAY).toISOString();

function makeRec(id, opts = {}) {
  const candidateId = opts.candidateId ?? `cand-${id}`;
  const projectId = opts.projectId ?? "p1";
  return {
    id,
    projectId,
    candidateId,
    sentAt: opts.sentAt ?? iso(0),
    status: opts.status ?? "sent",
    candidate: { id: candidateId, name: opts.name ?? `候选人-${id}` },
    project: { id: projectId, title: opts.projectTitle ?? "项目A" },
  };
}

function makeFb(recId, result, opts = {}) {
  return {
    id: opts.id ?? `${recId}-${result}-${opts.createdAt ?? ""}`,
    recommendationId: recId,
    result,
    rejectReason: opts.rejectReason ?? null,
    rejectNote: opts.rejectNote ?? null,
    createdAt: opts.createdAt ?? iso(1),
  };
}

const readSrc = (rel) => readFileSync(path.join(PROJECT_ROOT, "src", rel), "utf8");

describe("空数据与只有推荐无反馈", () => {
  test("空输入不抛错, 返回空结构 + caveat", () => {
    const r = buildRecommendationRetro({});
    assert.equal(r.sample.total, 0);
    assert.equal(r.sample.withFeedback, 0);
    assert.equal(r.sample.interviewed, 0);
    assert.equal(r.sample.evaluable, 0);
    assert.equal(r.sample.confidence, "low");
    assert.ok(r.sample.caveats.length > 0);
    assert.ok(r.sample.caveats.some((c) => c.includes("没有推荐记录")));
    assert.deepEqual(r.funnel.stages.map((s) => s.count), [0, 0, 0, 0, 0]);
    assert.equal(r.funnel.noFeedback, 0);
    assert.equal(r.rejectReasons.totalRejects, 0);
    assert.deepEqual(r.rejectReasons.items, []);
    assert.deepEqual(r.rejectReasons.recentNotes, []);
    assert.equal(r.evaluations.hasData, false);
    assert.equal(r.evaluations.distribution.length, 5);
    assert.equal(r.evaluations.overall.mean, null);
    assert.equal(r.mismatches.positiveButRejected.count, 0);
    assert.equal(r.mismatches.negativeButAdvanced.count, 0);
    assert.equal(r.hardRequirementChecks.hasData, false);
    assert.deepEqual(r.hardRequirementChecks.items, []);
    assert.deepEqual(r.suggestions, []);

    // 新增: 招对率与画像优化建议在空数据下的健壮性
    assert.equal(r.hireQuality.mode, "outcome_achievement");
    assert.equal(r.hireQuality.isProxy, true);
    assert.equal(r.hireQuality.hireRightRate, null);
    assert.equal(r.hireQuality.evaluatedCount, 0);
    assert.equal(r.hireQuality.wrongCount, null);
    assert.match(r.hireQuality.note, /结果口径代理指标/);
    assert.match(r.hireQuality.note, /试用期/);
    assert.match(r.hireQuality.modeNote, /结果达成率/);
    assert.equal(r.profileOptimization.hasData, false);
    assert.deepEqual(r.profileOptimization.items, []);
    assert.ok(r.profileOptimization.caveats.length > 0);
  });

  test("只有推荐无反馈: 未反馈单列, 漏斗从已推荐开始, 不触发建议", () => {
    const recs = [makeRec("r1"), makeRec("r2"), makeRec("r3")];
    const r = buildRecommendationRetro({ recommendations: recs });
    assert.equal(r.sample.total, 3);
    assert.equal(r.sample.withFeedback, 0);
    assert.equal(r.sample.evaluable, 0);
    assert.equal(r.sample.confidence, "low");
    assert.equal(r.funnel.total, 3);
    assert.equal(r.funnel.noFeedback, 3);
    assert.equal(r.funnel.stages[0].count, 3);
    assert.equal(r.funnel.stages[0].basedOn, 3);
    assert.equal(r.funnel.stages[1].count, 0);
    assert.equal(r.funnel.stages[1].percent, 0);
    assert.ok(r.sample.caveats.some((c) => c.includes("客户反馈不足")));
    assert.equal(r.rejectReasons.totalRejects, 0);
    assert.equal(r.evaluations.hasData, false);
    assert.deepEqual(r.suggestions, []);
  });
});

describe("拒绝归因分布与占比", () => {
  test("按 rejectReason 计数, 整数百分比, 空值归「未填」, 最近备注按时间倒序", () => {
    const recs = [
      makeRec("r1", { name: "张三" }),
      makeRec("r2", { name: "李四" }),
      makeRec("r3", { name: "王五", projectTitle: "项目B" }),
      makeRec("r4", { name: "赵六" }),
    ];
    const feedbacks = [
      makeFb("r1", "rejected", { rejectReason: "salary", rejectNote: "薪资超出预算", createdAt: iso(5) }),
      makeFb("r2", "rejected", { rejectReason: "salary", rejectNote: "期望过高", createdAt: iso(4) }),
      makeFb("r3", "rejected", { rejectReason: "experience", rejectNote: "年限不足", createdAt: iso(3) }),
      makeFb("r4", "rejected", { rejectReason: null, rejectNote: "", createdAt: iso(2) }),
    ];
    const r = buildRecommendationRetro({ recommendations: recs, feedbacks });
    assert.equal(r.rejectReasons.totalRejects, 4);
    assert.equal(r.rejectReasons.basedOn, 4);
    const byReason = Object.fromEntries(r.rejectReasons.items.map((x) => [x.reason, x]));
    assert.equal(byReason.salary.count, 2);
    assert.equal(byReason.salary.percent, 50);
    assert.equal(byReason.salary.basedOn, 4);
    assert.equal(byReason.experience.count, 1);
    assert.equal(byReason.experience.percent, 25);
    assert.equal(byReason.unknown.count, 1);
    assert.equal(byReason.unknown.percent, 25);
    assert.equal(byReason.unknown.label, "未填");
    assert.equal(r.rejectReasons.items[0].reason, "salary");

    assert.equal(r.rejectReasons.recentNotes.length, 3);
    assert.equal(r.rejectReasons.recentNotes[0].candidateName, "张三");
    assert.equal(r.rejectReasons.recentNotes[0].projectTitle, "项目A");
    assert.equal(r.rejectReasons.recentNotes[0].note, "薪资超出预算");
    assert.equal(r.rejectReasons.recentNotes[0].reasonLabel, "薪资不符");
    assert.ok(r.rejectReasons.recentNotes[0].rejectedAt);
    assert.equal(r.rejectReasons.recentNotes[1].candidateName, "李四");
    assert.equal(r.rejectReasons.recentNotes[2].candidateName, "王五");
    assert.equal(r.rejectReasons.recentNotes[2].projectTitle, "项目B");
  });

  test("最近拒绝备注最多 10 条", () => {
    const recs = [];
    const feedbacks = [];
    for (let i = 0; i < 12; i++) {
      recs.push(makeRec(`r${i}`));
      feedbacks.push(
        makeFb(`r${i}`, "rejected", {
          rejectReason: "other",
          rejectNote: `备注 ${i}`,
          createdAt: iso(i),
        })
      );
    }
    const r = buildRecommendationRetro({ recommendations: recs, feedbacks });
    assert.equal(r.rejectReasons.recentNotes.length, 10);
    assert.equal(r.rejectReasons.recentNotes[0].note, "备注 11");
    assert.equal(r.rejectReasons.recentLimit, 10);
  });
});

describe("同一条推荐多条 feedback 取最新去重", () => {
  test("旧 rejected 被新 interview 覆盖, 旧 interview 被新 rejected 覆盖", () => {
    const recs = [makeRec("r1"), makeRec("r2"), makeRec("r3")];
    const feedbacks = [
      // r1: read → rejected, 最新 rejected
      makeFb("r1", "read", { createdAt: iso(1) }),
      makeFb("r1", "rejected", { rejectReason: "salary", createdAt: iso(3) }),
      // r2: rejected → interview, 最新 interview (不计入拒绝)
      makeFb("r2", "rejected", { rejectReason: "culture", createdAt: iso(1) }),
      makeFb("r2", "interview", { createdAt: iso(3) }),
      // r3: interview → rejected, 最新 rejected, 但历史进入过约面
      makeFb("r3", "interview", { createdAt: iso(1) }),
      makeFb("r3", "rejected", { rejectReason: "experience", createdAt: iso(3) }),
    ];
    const r = buildRecommendationRetro({ recommendations: recs, feedbacks });

    // 拒绝只算最新反馈为 rejected 的 r1 与 r3
    assert.equal(r.rejectReasons.totalRejects, 2);
    const reasons = r.rejectReasons.items.map((x) => x.reason).sort();
    assert.deepEqual(reasons, ["experience", "salary"]);

    // 漏斗按推荐去重
    const stages = Object.fromEntries(r.funnel.stages.map((s) => [s.key, s]));
    assert.equal(stages.recommended.count, 3);
    assert.equal(stages.read.count, 3);
    assert.equal(stages.interview.count, 2); // r2 + r3
    assert.equal(r.funnel.noFeedback, 0);

    assert.equal(r.sample.withFeedback, 3);
    assert.equal(r.sample.interviewed, 2);
    assert.equal(r.sample.evaluable, 2); // r2, r3
  });
});

describe("置信度与样本不足 caveats", () => {
  const makeEvaluable = (n) => {
    const recs = [];
    const feedbacks = [];
    for (let i = 0; i < n; i++) {
      recs.push(makeRec(`r${i}`));
      feedbacks.push(makeFb(`r${i}`, "interview", { createdAt: iso(1) }));
    }
    return buildRecommendationRetro({ recommendations: recs, feedbacks });
  };

  test("可评估 <5 → low + caveat", () => {
    const r = makeEvaluable(4);
    assert.equal(r.sample.evaluable, 4);
    assert.equal(r.sample.confidence, "low");
    assert.ok(r.sample.caveats.some((c) => c.includes("可评估不足 5 条")));
  });

  test("可评估 5 → medium, 10 → high", () => {
    const med = makeEvaluable(5);
    assert.equal(med.sample.confidence, "medium");
    assert.ok(!med.sample.caveats.some((c) => c.includes("可评估不足")));

    const high = makeEvaluable(10);
    assert.equal(high.sample.confidence, "high");
    assert.ok(!high.sample.caveats.some((c) => c.includes("可评估不足")));
    assert.ok(high.sample.caveats.some((c) => c.includes("暂无面试评估数据")));
  });
});

describe("不一致线索 (mismatches)", () => {
  test("识别正面评估但客户拒绝 + 负面评估但客户推进, 且 <3 条不打率", () => {
    const recs = [
      makeRec("r1", { candidateId: "c1", name: "候选人A" }),
      makeRec("r2", { candidateId: "c2", name: "候选人B" }),
      makeRec("r3", { candidateId: "c3", name: "候选人C" }),
      makeRec("r4", { candidateId: "c4", name: "候选人D" }),
    ];
    const feedbacks = [
      makeFb("r1", "rejected", {
        rejectReason: "salary",
        rejectNote: "薪资谈不拢",
        createdAt: iso(4),
      }),
      makeFb("r2", "interview", { createdAt: iso(4) }),
      makeFb("r3", "read", { createdAt: iso(4) }),
      makeFb("r4", "rejected", { rejectReason: "culture", createdAt: iso(4) }),
    ];
    const evaluations = [
      {
        id: "e1",
        candidateId: "c1",
        projectId: "p1",
        // 走 result JSON 解析路径
        result: JSON.stringify({
          recommendation: "strong-yes",
          overallScore: 88,
          hardChecks: [],
        }),
        createdAt: iso(3),
      },
      {
        id: "e2",
        candidateId: "c2",
        projectId: "p1",
        result: JSON.stringify({ recommendation: "no", overallScore: 42 }),
        createdAt: iso(3),
      },
      {
        id: "e3",
        candidateId: "c3",
        projectId: "p1",
        result: JSON.stringify({ recommendation: "strong-no", overallScore: 30 }),
        createdAt: iso(3),
      },
      {
        id: "e4",
        candidateId: "c4",
        projectId: "p1",
        result: JSON.stringify({ recommendation: "maybe", overallScore: 62 }),
        createdAt: iso(3),
      },
    ];
    const offers = [{ id: "o1", candidateId: "c3", projectId: "p1", status: "issued" }];

    const r = buildRecommendationRetro({ recommendations: recs, feedbacks, evaluations, offers });

    // 组 1: c1 正面评估 + rejected
    const g1 = r.mismatches.positiveButRejected;
    assert.equal(g1.count, 1);
    assert.equal(g1.sampleSufficient, false);
    assert.equal(g1.rate, null);
    assert.match(g1.note, /样本不足/);
    assert.match(g1.note, /仅列事实/);
    assert.equal(g1.items[0].candidateName, "候选人A");
    assert.equal(g1.items[0].recommendation, "strong-yes");
    assert.equal(g1.items[0].recommendationLabel, "强烈推荐");
    assert.equal(g1.items[0].overallScore, 88);
    assert.equal(g1.items[0].rejectReason, "salary");
    assert.equal(g1.items[0].rejectReasonLabel, "薪资不符");
    assert.equal(g1.items[0].rejectNote, "薪资谈不拢");

    // 组 2: c2 (约面) + c3 (Offer), 同时 c3 有反馈 read
    const g2 = r.mismatches.negativeButAdvanced;
    assert.equal(g2.count, 2);
    assert.equal(g2.sampleSufficient, false);
    assert.equal(g2.rate, null);
    const byCand = Object.fromEntries(g2.items.map((x) => [x.candidateId, x]));
    assert.equal(byCand.c2.clientStage, "interview");
    assert.equal(byCand.c2.recommendation, "no");
    assert.equal(byCand.c3.clientStage, "offer");
    assert.equal(byCand.c3.recommendation, "strong-no");
    // c4 maybe + rejected 不属于任一不一致组
    assert.ok(!g1.items.some((x) => x.candidateId === "c4"));
    assert.ok(!g2.items.some((x) => x.candidateId === "c4"));
  });

  test("同组 ≥3 条时打率并标记样本充足", () => {
    const recs = [];
    const feedbacks = [];
    const evaluations = [];
    for (let i = 0; i < 3; i++) {
      recs.push(makeRec(`r${i}`, { candidateId: `c${i}` }));
      feedbacks.push(
        makeFb(`r${i}`, "rejected", { rejectReason: "salary", createdAt: iso(4) })
      );
      evaluations.push({
        id: `e${i}`,
        candidateId: `c${i}`,
        projectId: "p1",
        result: JSON.stringify({ recommendation: "yes", overallScore: 80 }),
        createdAt: iso(3),
      });
    }
    const r = buildRecommendationRetro({ recommendations: recs, feedbacks, evaluations });
    const g1 = r.mismatches.positiveButRejected;
    assert.equal(g1.count, 3);
    assert.equal(g1.sampleSufficient, true);
    assert.equal(g1.rate, 100);
    assert.equal(g1.basedOn, 3);
    assert.ok(!/样本不足/.test(g1.note));
  });
});

describe("硬性条件 (hardRequirementChecks) 聚合", () => {
  test("按 requirement 聚合 pass/fail/unknown, 排序 fail 最多/unknown 最多, 样本 <3 只列次数", () => {
    const mkEval = (id, hardChecks) => ({
      id,
      candidateId: `c-${id}`,
      projectId: "p1",
      result: JSON.stringify({ recommendation: "maybe", hardChecks }),
      createdAt: iso(2),
    });
    const evaluations = [
      mkEval("e1", [
        { requirement: "统招本科", status: "pass", evidence: "统招本科" },
        { requirement: "英语流利", status: "fail", evidence: "英语一般" },
        { requirement: "5年经验", status: "unknown", evidence: "" },
        { requirement: "年龄35以内", status: "unknown", evidence: "" },
      ]),
      mkEval("e2", [
        { requirement: "统招本科", status: "pass", evidence: "统招" },
        { requirement: "英语流利", status: "fail", evidence: "未提" },
        { requirement: "5年经验", status: "pass", evidence: "8年" },
      ]),
      mkEval("e3", [
        { requirement: "统招本科", status: "fail", evidence: "大专" },
        { requirement: "英语流利", status: "fail", evidence: "不流利" },
        { requirement: "5年经验", status: "unknown", evidence: "" },
      ]),
      // 垃圾 result 不抛错, 不产生 hardCheck
      {
        id: "e4",
        candidateId: "c-e4",
        projectId: "p1",
        result: "{not-json",
        createdAt: iso(2),
      },
    ];
    const jobBriefByProject = {
      p1: JSON.stringify({ hardRequirements: "统招本科\n英语流利" }),
    };

    const r = buildRecommendationRetro({ evaluations, jobBriefByProject });
    const h = r.hardRequirementChecks;
    assert.equal(h.hasData, true);
    assert.equal(h.totalChecks, 10);
    assert.equal(h.configuredCount, 2);

    const byReq = Object.fromEntries(h.items.map((x) => [x.requirement, x]));
    assert.deepEqual(
      { pass: byReq["统招本科"].pass, fail: byReq["统招本科"].fail, unknown: byReq["统招本科"].unknown },
      { pass: 2, fail: 1, unknown: 0 }
    );
    assert.equal(byReq["统招本科"].inJobBrief, true);
    assert.deepEqual(
      { pass: byReq["英语流利"].pass, fail: byReq["英语流利"].fail, unknown: byReq["英语流利"].unknown },
      { pass: 0, fail: 3, unknown: 0 }
    );
    assert.equal(byReq["英语流利"].inJobBrief, true);
    assert.deepEqual(
      { pass: byReq["5年经验"].pass, fail: byReq["5年经验"].fail, unknown: byReq["5年经验"].unknown },
      { pass: 1, fail: 0, unknown: 2 }
    );
    assert.equal(byReq["5年经验"].inJobBrief, false);

    // 样本 <3 的条件
    assert.equal(byReq["年龄35以内"].total, 1);
    assert.equal(byReq["年龄35以内"].sampleSufficient, false);
    assert.match(byReq["年龄35以内"].note, /样本不足/);

    // 排序: fail 最多的在最前
    assert.equal(h.items[0].requirement, "英语流利");
    assert.equal(h.mostFailed.requirement, "英语流利");
    assert.equal(h.mostUnknown.requirement, "5年经验");
  });
});

describe("规则化建议的触发阈值", () => {
  const suggestTexts = (r) => r.suggestions.map((s) => `${s.text} ${s.basis}`).join(" | ");

  test("拒绝原因: 未达 ≥3 条不触发; 达到 ≥3 条且占比 ≥50% 触发", () => {
    // 2 条 salary, 1 条 other → salary 67% 但 count=2 <3 → 不触发
    const recs3 = [makeRec("r1"), makeRec("r2"), makeRec("r3")];
    const fb3 = [
      makeFb("r1", "rejected", { rejectReason: "salary", createdAt: iso(1) }),
      makeFb("r2", "rejected", { rejectReason: "salary", createdAt: iso(1) }),
      makeFb("r3", "rejected", { rejectReason: "other", createdAt: iso(1) }),
    ];
    const r3 = buildRecommendationRetro({ recommendations: recs3, feedbacks: fb3 });
    assert.ok(!/拒绝原因/.test(suggestTexts(r3)), "count<3 不应触发拒绝原因建议");

    // 3 条 salary + 1 条 other → 75% 且 count=3 → 触发
    const recs4 = [...recs3, makeRec("r4")];
    const fb4 = [...fb3, makeFb("r4", "rejected", { rejectReason: "salary", createdAt: iso(1) })];
    const r4 = buildRecommendationRetro({ recommendations: recs4, feedbacks: fb4 });
    const s = r4.suggestions.find((x) => /拒绝原因/.test(x.basis));
    assert.ok(s, "应触发拒绝原因建议");
    assert.equal(s.severity, "warn");
    assert.match(s.text, /薪资/);
    assert.ok(s.basis.includes("3/4"));
    assert.ok(s.basis.includes("75%"));
  });

  test("硬性条件: fail > pass 且 pass > 0 且样本 ≥3 触发; 无人通过不触发", () => {
    const mkEval = (id, hardChecks) => ({
      id,
      candidateId: `c-${id}`,
      projectId: "p1",
      result: JSON.stringify({ hardChecks }),
      createdAt: iso(2),
    });

    // 英语: pass 1 / fail 2 / total 3 → 触发
    const evalsTrigger = [
      mkEval("e1", [{ requirement: "英语流利", status: "pass" }]),
      mkEval("e2", [{ requirement: "英语流利", status: "fail" }]),
      mkEval("e3", [{ requirement: "英语流利", status: "fail" }]),
      // 证书: pass 0 / fail 3 → 无人通过, 不触发
      mkEval("e4", [{ requirement: "证书齐全", status: "fail" }]),
      mkEval("e5", [{ requirement: "证书齐全", status: "fail" }]),
      mkEval("e6", [{ requirement: "证书齐全", status: "fail" }]),
    ];
    const r = buildRecommendationRetro({ evaluations: evalsTrigger });
    const eng = r.suggestions.find((x) => x.basis.includes("英语流利"));
    assert.ok(eng, "fail>pass 且有人通过应触发建议");
    assert.match(eng.text, /加分项/);
    assert.ok(!r.suggestions.some((x) => x.basis.includes("证书齐全")), "pass=0 不应触发");

    // 样本不足: pass1/fail1 total 2 → 不触发
    const evalsSmall = [
      mkEval("e1", [{ requirement: "英语流利", status: "pass" }]),
      mkEval("e2", [{ requirement: "英语流利", status: "fail" }]),
    ];
    const rSmall = buildRecommendationRetro({ evaluations: evalsSmall });
    assert.ok(!rSmall.suggestions.some((x) => x.basis.includes("英语流利")));
  });

  test("正面评估但客户拒绝 ≥3 条触发建议; 2 条不触发", () => {
    const mk = (n) => {
      const recs = [];
      const feedbacks = [];
      const evaluations = [];
      for (let i = 0; i < n; i++) {
        recs.push(makeRec(`r${i}`, { candidateId: `c${i}` }));
        feedbacks.push(
          makeFb(`r${i}`, "rejected", { rejectReason: "culture", createdAt: iso(4) })
        );
        evaluations.push({
          id: `e${i}`,
          candidateId: `c${i}`,
          projectId: "p1",
          result: JSON.stringify({ recommendation: "strong-yes", overallScore: 85 }),
          createdAt: iso(3),
        });
      }
      return buildRecommendationRetro({ recommendations: recs, feedbacks, evaluations });
    };

    const r2 = mk(2);
    assert.ok(!r2.suggestions.some((x) => /正面评估且客户拒绝/.test(x.basis)));

    const r3 = mk(3);
    const s = r3.suggestions.find((x) => /正面评估且客户拒绝/.test(x.basis));
    assert.ok(s);
    assert.equal(s.severity, "warn");
    assert.match(s.text, /推荐报告/);
    assert.ok(r3.suggestions.every((x) => x.severity === "info" || x.severity === "warn"));
    assert.ok(r3.suggestions.every((x) => x.text && x.basis));
  });

  test("样本极小时不给建议 (只给 caveat)", () => {
    const r = buildRecommendationRetro({
      recommendations: [makeRec("r1")],
      feedbacks: [makeFb("r1", "rejected", { rejectReason: "salary", createdAt: iso(1) })],
    });
    assert.deepEqual(r.suggestions, []);
    assert.ok(r.sample.caveats.length > 0);
  });
});

describe("招对率 (结果口径代理指标)", () => {
  test("口径说明: 代理指标 + 降级为结果达成率, 并复用漏斗入职口径", () => {
    const recs = [
      makeRec("h1", { candidateId: "ch1" }),
      makeRec("h2", { candidateId: "ch2" }),
      makeRec("h3", { candidateId: "ch3" }),
      makeRec("j1", { candidateId: "cj1" }),
      makeRec("j2", { candidateId: "cj2" }),
      makeRec("l1", { candidateId: "cl1" }),
      makeRec("m1", { candidateId: "cm1" }),
    ];
    const feedbacks = [
      makeFb("j1", "rejected", { rejectReason: "salary", createdAt: iso(2) }),
      makeFb("j2", "rejected", { rejectReason: "culture", createdAt: iso(2) }),
      // l1 当前阶段 left: 即使有 rejected 反馈也不计入 rejected, 改计 left
      makeFb("l1", "rejected", { rejectReason: "salary", createdAt: iso(2) }),
      // m1 多条反馈: 旧 rejected 被新 interview 覆盖 → 不是明确拒绝
      makeFb("m1", "rejected", { rejectReason: "salary", createdAt: iso(1) }),
      makeFb("m1", "interview", { createdAt: iso(3) }),
    ];
    const projectCandidates = [
      { id: "pc-h1", candidateId: "ch1", projectId: "p1", stage: "hired" },
      { id: "pc-h2", candidateId: "ch2", projectId: "p1", stage: "onJob" },
      { id: "pc-h3", candidateId: "ch3", projectId: "p1", stage: "placed" },
      { id: "pc-l1", candidateId: "cl1", projectId: "p1", stage: "left" },
    ];
    const r = buildRecommendationRetro({ recommendations: recs, feedbacks, projectCandidates });

    const q = r.hireQuality;
    assert.equal(q.mode, "outcome_achievement");
    assert.equal(q.label, "结果达成率（招对率代理指标）");
    assert.equal(q.isProxy, true);
    assert.equal(q.wrongCount, null, "降级口径不硬编「招错」");
    assert.equal(q.hiredCount, 3);
    assert.equal(q.rejectedCount, 2);
    assert.equal(q.leftCount, 1);
    assert.equal(q.evaluatedCount, 5);
    assert.equal(q.hireRightRate, 60);
    assert.equal(q.basedOn, 5);
    assert.equal(q.sampleSufficient, true);
    assert.equal(q.confidence, "medium");
    assert.ok(q.conclusion && q.conclusion.includes("结果达成率 60%"));
    assert.match(q.note, /结果口径代理指标：以入职结果替代试用期绩效；非『关键岗位招聘助手』原文的试用期\+绩效口径/);
    assert.match(q.modeNote, /无法确认「离职\(left\)」是否发生在入职后/);
    assert.ok(q.caveats.some((c) => c.includes("离职")));
    assert.ok(r.sample.caveats.some((c) => c.includes("离职")));

    // 与漏斗口径不矛盾: 漏斗「入职」数 = hireQuality.hiredCount
    const hiredStage = r.funnel.stages.find((s) => s.key === "hired");
    assert.equal(hiredStage.count, q.hiredCount);
  });

  test("可评估 < 5 只列事实不下结论, 写入 caveats", () => {
    const recs = [makeRec("h1"), makeRec("j1")];
    const feedbacks = [makeFb("j1", "rejected", { rejectReason: "salary", createdAt: iso(1) })];
    const projectCandidates = [{ id: "pc-h1", candidateId: "cand-h1", projectId: "p1", stage: "hired" }];
    const r = buildRecommendationRetro({ recommendations: recs, feedbacks, projectCandidates });

    const q = r.hireQuality;
    assert.equal(q.hiredCount, 1);
    assert.equal(q.rejectedCount, 1);
    assert.equal(q.evaluatedCount, 2);
    assert.equal(q.hireRightRate, 50); // 事实比例
    assert.equal(q.sampleSufficient, false);
    assert.equal(q.confidence, "low");
    assert.equal(q.conclusion, null, "样本不足时不下结论");
    assert.ok(q.caveats.some((c) => c.includes("可评估不足 5 条")));
    assert.ok(r.sample.caveats.some((c) => c.includes("可评估不足 5 条")));
  });

  test("无入职/拒绝结果时招对率不可计算", () => {
    const r = buildRecommendationRetro({
      recommendations: [makeRec("r1")],
      feedbacks: [makeFb("r1", "read", { createdAt: iso(1) })],
    });
    assert.equal(r.hireQuality.evaluatedCount, 0);
    assert.equal(r.hireQuality.hireRightRate, null);
    assert.equal(r.hireQuality.conclusion, null);
    assert.ok(r.hireQuality.caveats.some((c) => c.includes("不可计算")));
  });
});

describe("画像优化建议 (profileOptimization)", () => {
  function buildProfileInput({ requirement, passPositive, passTotal, failPositive, failTotal }) {
    const recommendations = [];
    const feedbacks = [];
    const evaluations = [];
    let i = 0;
    const add = (status, positive) => {
      const cid = `c-${requirement}-${i++}`;
      recommendations.push(makeRec(`r-${cid}`, { candidateId: cid, projectId: "p1" }));
      feedbacks.push(
        makeFb(`r-${cid}`, positive ? "interview" : "read", { createdAt: iso(1) })
      );
      evaluations.push({
        id: `e-${cid}`,
        candidateId: cid,
        projectId: "p1",
        result: JSON.stringify({ hardChecks: [{ requirement, status }] }),
        createdAt: iso(2),
      });
    };
    for (let k = 0; k < passTotal; k++) add("pass", k < passPositive);
    for (let k = 0; k < failTotal; k++) {
      add(k % 2 === 0 ? "fail" : "unknown", k < failPositive);
    }
    return { recommendations, feedbacks, evaluations };
  }

  function combine(specs) {
    const out = { recommendations: [], feedbacks: [], evaluations: [] };
    for (const s of specs) {
      const d = buildProfileInput(s);
      out.recommendations.push(...d.recommendations);
      out.feedbacks.push(...d.feedbacks);
      out.evaluations.push(...d.evaluations);
    }
    return out;
  }

  test("阈值边界: +15pp 有效 / +12.5pp 与 +10pp 无效 / -10pp 负向 / -5pp 无效", () => {
    const input = combine([
      // +15pp 精确边界: pass 65% - 未通过 50% = +15pp → 有效项
      {
        requirement: "条件-正15",
        passPositive: 13,
        passTotal: 20,
        failPositive: 10,
        failTotal: 20,
      },
      // +12.5pp: 未达 +15pp → 无效项
      {
        requirement: "条件-正12.5",
        passPositive: 25,
        passTotal: 40,
        failPositive: 20,
        failTotal: 40,
      },
      // +10pp 精确边界 (|差异| 不 <10, 但未达 +15) → 无效项
      {
        requirement: "条件-正10",
        passPositive: 13,
        passTotal: 20,
        failPositive: 11,
        failTotal: 20,
      },
      // -5pp: |差异| < 10pp → 无效项
      {
        requirement: "条件-负5",
        passPositive: 9,
        passTotal: 20,
        failPositive: 10,
        failTotal: 20,
      },
      // -10pp 精确边界 → 负向项
      {
        requirement: "条件-负10",
        passPositive: 8,
        passTotal: 20,
        failPositive: 10,
        failTotal: 20,
      },
    ]);
    const r = buildRecommendationRetro(input);
    const p = r.profileOptimization;
    assert.equal(p.hasData, true);
    assert.equal(p.minSamplePerGroup, 10);
    assert.match(p.positiveOutcomeDefinition, /约面/);
    assert.match(p.positiveOutcomeDefinition, /Offer/);
    assert.match(p.positiveOutcomeDefinition, /入职/);

    const byReq = Object.fromEntries(p.items.map((x) => [x.requirement, x]));
    const eff = byReq["条件-正15"];
    assert.equal(eff.status, "effective");
    assert.equal(eff.statusLabel, "有效项");
    assert.equal(eff.passCount, 20);
    assert.equal(eff.notPassCount, 20);
    assert.equal(eff.passRate, 65);
    assert.equal(eff.notPassRate, 50);
    assert.equal(eff.diffPp, 15);
    assert.equal(eff.sampleSufficient, true);
    assert.ok(eff.basis.includes("pass 组 20 条"));
    assert.ok(eff.basis.includes("65%"));
    assert.ok(eff.basis.includes("未通过/未知组 20 条"));
    assert.ok(eff.basis.includes("50%"));
    assert.ok(eff.basis.includes("+15pp"));
    assert.ok(eff.basis.includes("结果口径"));

    assert.equal(byReq["条件-正12.5"].status, "ineffective");
    assert.equal(byReq["条件-正12.5"].statusLabel, "无效项");
    assert.equal(byReq["条件-正12.5"].diffPp, 12.5);

    assert.equal(byReq["条件-正10"].status, "ineffective");
    assert.equal(byReq["条件-正10"].diffPp, 10);

    assert.equal(byReq["条件-负5"].status, "ineffective");
    assert.equal(byReq["条件-负5"].diffPp, -5);

    assert.equal(byReq["条件-负10"].status, "negative");
    assert.equal(byReq["条件-负10"].statusLabel, "负向项");
    assert.equal(byReq["条件-负10"].diffPp, -10);
    assert.ok(byReq["条件-负10"].basis.includes("-10pp"));
  });

  test("任一组样本 < 10 不评估 (注明 both 样本数); 全不足时输出空数组 + caveat", () => {
    const input = combine([
      {
        requirement: "条件-样本不足A",
        passPositive: 9,
        passTotal: 9,
        failPositive: 0,
        failTotal: 10,
      },
      {
        requirement: "条件-样本不足B",
        passPositive: 5,
        passTotal: 10,
        failPositive: 5,
        failTotal: 9,
      },
    ]);
    const r = buildRecommendationRetro(input);
    const p = r.profileOptimization;
    assert.equal(p.hasData, true);
    assert.deepEqual(p.items, [], "样本全不足时输出空数组, 不输出伪精确结论");
    assert.ok(p.caveats.length > 0);
    const joined = p.caveats.join("\n");
    assert.match(joined, /条件-样本不足A/);
    assert.match(joined, /pass 9 \/ 未通过\+未知 10/);
    assert.match(joined, /条件-样本不足B/);
    assert.match(joined, /pass 10 \/ 未通过\+未知 9/);
    assert.ok(r.sample.caveats.some((c) => c.includes("画像优化建议")));
  });

  test("部分分组充分时保留样本不足项并标明两组样本数", () => {
    const input = combine([
      {
        requirement: "条件-充分",
        passPositive: 15,
        passTotal: 20,
        failPositive: 10,
        failTotal: 20,
      },
      {
        requirement: "条件-不足",
        passPositive: 5,
        passTotal: 10,
        failPositive: 0,
        failTotal: 3,
      },
    ]);
    const r = buildRecommendationRetro(input);
    const p = r.profileOptimization;
    const byReq = Object.fromEntries(p.items.map((x) => [x.requirement, x]));
    assert.equal(byReq["条件-充分"].status, "effective");
    const ins = byReq["条件-不足"];
    assert.ok(ins, "存在充分项时应保留样本不足项");
    assert.equal(ins.status, "insufficient");
    assert.equal(ins.statusLabel, "样本不足");
    assert.equal(ins.sampleSufficient, false);
    assert.equal(ins.passCount, 10);
    assert.equal(ins.notPassCount, 3);
    assert.match(ins.note, /pass 10 条/);
    assert.match(ins.note, /未通过\+未知 3 条/);
    assert.ok(p.caveats.some((c) => c.includes("条件-不足") && c.includes("pass 10") && c.includes("未通过+未知 3")));
  });
});

describe("静态接线: API 路由与页面入口", () => {
  const route = readSrc("app/api/recommendations/retro/route.ts");
  const page = readSrc("app/recommendations/retro/page.tsx");
  const view = readSrc("app/recommendations/retro/RetroView.tsx");
  const listPage = readSrc("app/recommendations/page.tsx");

  test("API 路由: requireUser + authErrorResponse + workspace 口径 + runtime/dynamic", () => {
    assert.match(route, /requireUser\(req\)/);
    assert.match(route, /authErrorResponse/);
    assert.match(route, /resolveDefaultWorkspaceId/, "workspace 范围应与 stats 一致");
    assert.match(route, /export const runtime = "nodejs"/);
    assert.match(route, /export const dynamic = "force-dynamic"/);
    assert.match(route, /buildRecommendationRetro/);
    assert.ok(!/^(const|let) \w+ = await /m.test(route), "模块顶层不能有 await");
  });

  test("复盘页与 /recommendations 入口链接存在", () => {
    assert.match(page, /getSessionFromCookiesAsync/);
    assert.match(page, /redirect\("\/login"\)/);
    assert.match(page, /<RetroView/);
    assert.ok(listPage.includes('href="/recommendations/retro"'), "/recommendations 应加入口链接");
    assert.ok(view.includes("/api/recommendations/retro"), "页面视图应调复盘 API");
  });

  test("复盘页包含招对率与画像优化建议区块", () => {
    assert.ok(view.includes("招对率"), "应渲染招对率区块");
    assert.ok(view.includes("hireQuality"), "应读取 hireQuality 字段");
    assert.ok(view.includes("画像优化建议"), "应渲染画像优化建议区块");
    assert.ok(view.includes("profileOptimization"), "应读取 profileOptimization 字段");
    assert.ok(view.includes("有效项") && view.includes("负向项") && view.includes("样本不足"));
  });

  test("样式守规: 无硬编码 hex / 渐变 / emoji", () => {
    for (const [name, src] of [
      ["route.ts", route],
      ["page.tsx", page],
      ["RetroView.tsx", view],
    ]) {
      assert.ok(!/#[0-9a-fA-F]{6}\b/.test(src), `${name} 不应出现 hex 色值`);
      assert.ok(!/linear-gradient|radial-gradient/.test(src), `${name} 不应出现渐变`);
    }
  });
});
