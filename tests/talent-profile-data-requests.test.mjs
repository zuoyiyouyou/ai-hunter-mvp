// 补齐建议 (dataRequests) · 回归测试 (2026-11-30 第十六轮)
//
// 背景: 画像早就有 `gaps` —— 一个缺失子指标一行, 写着"基础条件·从业年限: 缺少工作经历起止时间"。
// 这对写代码的人有用, 对 HR 没用:
//
//   一个候选人可能同时缺 学历层次 / 从业年限 / 行业连续性, 而这三项其实只需要**补一栏**。
//   照着 gaps 逐条去补, HR 会以为要动三个地方; 实际上打开"工作经历"把起止时间填上, 三条一起解。
//
// 这轮加 `dataRequests`: 按"要补哪一栏"聚合, 带解锁项数与权重和, 按收益排序。
// 与 gaps 的分工: gaps 说"缺什么", dataRequests 说"该动哪一栏"。
//
// 运行: node --test tests/talent-profile-data-requests.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const { buildTalentProfile, SUB_FIELD_MAP } = T;

const FULL = {
  candidate: {
    name: "完整候选人",
    currentPosition: "后端工程师",
    currentCompany: "某科技",
    totalWorkYears: 10,
    skills: "Java,Spring,MySQL,Redis",
    techStack: "Java,Spring,MySQL",
    location: "深圳",
  },
  educations: [{ school: "某大学", degree: "本科", major: "计算机科学与技术", startDate: "2010-09", endDate: "2014-06" }],
  workExperiences: [
    {
      company: "甲公司",
      position: "后端工程师",
      startDate: "2014-07",
      endDate: "2019-06",
      description: "负责订单系统开发",
      achievements: "主导订单中台重构, 支撑日均 100 万单",
    },
    {
      company: "乙公司",
      position: "技术负责人",
      startDate: "2019-07",
      endDate: "2024-12",
      isCurrent: true,
      description: "负责支付团队",
      achievements: "带 8 人团队完成支付网关迁移, QPS 提升 3 倍",
    },
  ],
  projectExperiences: [
    { name: "订单中台", role: "模块负责人", description: "使用 Java Spring MySQL 开发", startDate: "2015-01", achievements: "支撑日均 100 万单" },
    { name: "支付网关", role: "项目负责人", description: "使用 Java Redis 开发", startDate: "2020-01", achievements: "QPS 提升 3 倍" },
    { name: "风控引擎", role: "项目负责人", description: "使用 Java Kafka 开发", startDate: "2022-01", achievements: "拦截率提升 20%" },
  ],
  assessment: null,
};

const EMPTY = { candidate: { name: "空候选人" }, educations: [], workExperiences: [], projectExperiences: [], assessment: null };

// 半张表: 有学历和技能, 没有工作经历与项目 —— 维度部分有分、部分全空
const MID = {
  candidate: { name: "半张表", currentPosition: "后端工程师", totalWorkYears: 6, skills: "Java,Spring,MySQL", location: "深圳" },
  educations: [{ school: "某大学", degree: "本科", major: "计算机" }],
  workExperiences: [],
  projectExperiences: [],
  assessment: null,
};

describe("1. 缺口聚合成「该补哪一栏」", () => {
  test("空输入 → 有补齐建议, 且每条都指向具体录入项", () => {
    const p = buildTalentProfile(EMPTY);
    assert.ok(Array.isArray(p.dataRequests) && p.dataRequests.length > 0);
    for (const r of p.dataRequests) {
      assert.ok(r.field && r.field !== "其他资料", `出现了未登记的录入项: ${r.field}`);
      assert.ok(r.missing.length > 0, "每条建议至少要解锁一项");
      assert.ok(r.hint, `缺 hint: ${r.field}`);
    }
  });

  test("多个子指标同属一栏 → 合成一条, 不是三条", () => {
    const p = buildTalentProfile(MID);
    const work = p.dataRequests.find((r) => r.field.includes("工作经历"));
    assert.ok(work, "应有工作经历类的补齐建议");
    assert.deepEqual(work.subKeys.slice().sort(), ["freshness", "industry_continuity", "stability"]);
    // gaps 那一侧只会冒出"行业连续性缺行业经历描述"一条, 另外两项藏在"维度无可用数据"里
    const gapLines = p.gaps.filter((g) => /从业年限|职业稳定性|行业连续性|活跃度/.test(g));
    assert.ok(gapLines.length < work.subKeys.length, `聚合后应比 gaps 的子指标行更少: ${gapLines.join(" | ")}`);
  });

  test("解锁项数与权重和自洽", () => {
    const p = buildTalentProfile(EMPTY);
    for (const r of p.dataRequests) {
      assert.equal(r.missing.length, r.subKeys.length);
      assert.ok(r.weight > 0, `${r.field} 权重应为正`);
      assert.ok(r.weight <= 1.01, `${r.field} 权重和不应超过 1: ${r.weight}`);
    }
  });

  test("按权重降序排列", () => {
    const p = buildTalentProfile(EMPTY);
    const ws = p.dataRequests.map((r) => r.weight);
    for (let i = 1; i < ws.length; i++) assert.ok(ws[i - 1] >= ws[i], `排序错: ${ws.join(",")}`);
  });
});

describe("2. 已填的栏不再出现在建议里", () => {
  test("完整候选人 → 补齐建议显著变少", () => {
    const empty = buildTalentProfile(EMPTY);
    const full = buildTalentProfile(FULL);
    assert.ok(full.dataRequests.length < empty.dataRequests.length, "填全后建议应减少");
    // 学历已填 → 不应再要求补学历
    assert.ok(!full.dataRequests.some((r) => r.field.includes("学历")), "学历已填却仍在建议里");
  });

  test("可选子指标缺失不算缺口 (初级候选人不该被要求补管理幅度)", () => {
    const p = buildTalentProfile(FULL);
    const mgmt = p.dimensions
      .flatMap((d) => d.subs)
      .find((s) => s.key === "management");
    if (mgmt && mgmt.score === null) {
      assert.ok(!p.dataRequests.some((r) => r.subKeys.includes("management")), "可选子指标不应进补齐建议");
    }
  });
});

describe("3. 与 gaps / nextActions 的分工", () => {
  test("nextActions 第一条是可执行的补录动作", () => {
    const p = buildTalentProfile(EMPTY);
    assert.match(p.nextActions[0], /^先补「.+」: 可解锁 /);
    // 且指向的就是权重最高的那一栏
    assert.ok(p.nextActions[0].includes(p.dataRequests[0].field));
  });

  test("维度整块缺失时 gaps 只说「无可用数据」, dataRequests 仍给到子指标级", () => {
    const p = buildTalentProfile(EMPTY);
    // gaps 在这一侧是粗的
    assert.ok(p.gaps.includes("职业特质无可用数据"), `缺维度级提示: ${p.gaps.join(" | ")}`);
    // requests 在这一侧反而更具体: 告诉你要补面试评估, 能解锁哪三项
    const soft = p.dataRequests.find((r) => r.field.includes("面试评估"));
    assert.ok(soft, "应有面试评估类建议");
    assert.ok(soft.missing.length >= 2, `应列出具体子指标, 实际 ${soft.missing.join("/")}`);
    assert.ok(p.dataRequests.every((r) => !r.field.includes("·")), "dataRequests 里应是录入项, 不是子指标");
  });
});

describe("4. 映射完备性 (新增子指标必须登记)", () => {
  test("跑遍所有维度, 出现的每个子指标都在 SUB_FIELD_MAP 里", () => {
    const cases = [EMPTY, FULL, { ...EMPTY, candidate: { name: "x", currentPosition: "产品经理", totalWorkYears: 3 } }];
    const seen = new Set();
    const unmapped = new Set();
    for (const c of cases) {
      const p = buildTalentProfile(c);
      for (const d of p.dimensions) {
        for (const s of d.subs) {
          seen.add(s.key);
          if (!SUB_FIELD_MAP[s.key]) unmapped.add(`${s.key}(${s.label})`);
        }
      }
    }
    assert.ok(seen.size >= 15, `应覆盖 15+ 子指标, 实际 ${seen.size}`);
    assert.deepEqual([...unmapped], [], `这些子指标没有登记该补哪一栏: ${[...unmapped].join(", ")}`);
  });

  test("映射表里的录入项都是可执行的中文名", () => {
    for (const [k, v] of Object.entries(SUB_FIELD_MAP)) {
      assert.ok(v.field.length >= 2, `${k} 的录入项名太短`);
      assert.ok(v.hint.length >= 6, `${k} 缺少说明`);
      assert.match(v.field, /[\u4e00-\u9fff]/, `${k} 的录入项应为中文`);
    }
  });
});
