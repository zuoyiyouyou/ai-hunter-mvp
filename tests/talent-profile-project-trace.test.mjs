// 可溯源项目数 · 回归测试 (2026-11-28)
//
// 锁一个真实数据问题: 同一份简历(批次 3 的 44_王磊刚)一次抽出 0 个项目、一次抽出 8 个,
// 而项目实操是分段阈值打分(2→64, 4→72, 6→78), 0 与 8 差 24 分 —— 同一个候选人两次入库
// 会得到两个不同的项目分。同时模型会把一段工作描述归纳成原文里并不存在的项目名。
//
// 所以画像改为只数"项目名能在原文里找到"的项目。这里同时锁住两个兜底:
// 原文为空/过短时必须保持原行为, 否则所有历史记录会集体掉到地板分。
//
// 运行: node --test tests/talent-profile-project-trace.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

const LONG_TEXT = "工作经历".repeat(60); // 240 字, 超过 200 字门槛

describe("可溯源项目数", () => {
  test("原文里都找得到 → 全算", () => {
    const projects = [{ name: "交易中台" }, { name: "支付网关" }];
    const raw = `${LONG_TEXT} 主导交易中台建设; 负责支付网关重构`;
    assert.equal(T.countTraceableProjects(projects, raw), 2);
  });

  test("原文里找不到的编造名不计入", () => {
    const projects = [{ name: "交易中台" }, { name: "图形填充与绘图手势识别" }];
    const raw = `${LONG_TEXT} 主导交易中台建设`;
    assert.equal(T.countTraceableProjects(projects, raw), 1);
  });

  test("「XX项目」与「XX」视为同一个", () => {
    const projects = [{ name: "桥梁运维项目" }, { name: "项目可编辑吊顶" }];
    const raw = `${LONG_TEXT} 负责桥梁运维、可编辑吊顶参数化`;
    assert.equal(T.countTraceableProjects(projects, raw), 2);
  });

  test("标点与大小写不影响判定", () => {
    const projects = [{ name: "Mini-CAD 平台" }];
    const raw = `${LONG_TEXT} 参与 minicad 平台研发`;
    assert.equal(T.countTraceableProjects(projects, raw), 1);
  });

  test("没有项目名的不计入", () => {
    const projects = [{ name: "" }, { name: null }, { name: "交易中台" }];
    const raw = `${LONG_TEXT} 主导交易中台`;
    assert.equal(T.countTraceableProjects(projects, raw), 1);
  });

  test("一两个字的项目名不做惩罚 (如「快压」「看图」)" , () => {
    const projects = [{ name: "快压" }, { name: "看图" }];
    // 原文里其实有, 但即使检索不到也不该判死 —— 短名无法可靠核对
    assert.equal(T.countTraceableProjects(projects, LONG_TEXT), 2);
  });

  test("兜底: 原文为空 → 保持原行为, 返回全部条数", () => {
    const projects = [{ name: "交易中台" }, { name: "支付网关" }];
    assert.equal(T.countTraceableProjects(projects, ""), 2);
    assert.equal(T.countTraceableProjects(projects, null), 2);
    assert.equal(T.countTraceableProjects(projects, undefined), 2);
  });

  test("兜底: 原文过短 → 不够核对, 不筛", () => {
    const projects = [{ name: "交易中台" }];
    assert.equal(T.countTraceableProjects(projects, "简短原文"), 1);
  });

  test("空项目列表 → 0", () => {
    assert.equal(T.countTraceableProjects([], LONG_TEXT), 0);
    assert.equal(T.countTraceableProjects(null, LONG_TEXT), 0);
    assert.equal(T.countTraceableProjects(undefined, LONG_TEXT), 0);
  });
});

describe("项目实操维度打分", () => {
  const base = {
    candidate: {
      name: "测试",
      currentPosition: "后端工程师",
      totalWorkYears: 6,
      skills: "Java,MySQL,Redis",
    },
    educations: [{ school: "某大学", degree: "本科", major: "计算机", schoolTier: "211" }],
    workExperiences: [
      { company: "A 公司", position: "后端工程师", startDate: "2019-01", endDate: null },
    ],
  };

  const findSub = (p, key) => {
    const d = p.dimensions.find((x) => x.key === "expertise");
    return d?.subs?.find((s) => s.key === key);
  };

  test("项目全可溯源 vs 全不可溯源, 分数必须不同", () => {
    const traceable = T.buildTalentProfile({
      ...base,
      candidate: { ...base.candidate, rawResumeText: `${LONG_TEXT} 主导交易中台与支付网关建设` },
      projectExperiences: [
        { name: "交易中台", achievements: "支撑 5000 QPS, 延迟降低 35%" },
        { name: "支付网关", achievements: "成功率提升 20%" },
        { name: "风控引擎", achievements: "拦截率提升 30%" },
        { name: "对账系统", achievements: "差错率下降 80%" },
      ],
    });
    const fabricated = T.buildTalentProfile({
      ...base,
      candidate: { ...base.candidate, rawResumeText: `${LONG_TEXT} 只有一段工作描述, 没有项目名` },
      projectExperiences: [
        { name: "交易中台", achievements: "支撑 5000 QPS, 延迟降低 35%" },
        { name: "支付网关", achievements: "成功率提升 20%" },
        { name: "风控引擎", achievements: "拦截率提升 30%" },
        { name: "对账系统", achievements: "差错率下降 80%" },
      ],
    });
    const a = findSub(traceable, "project_practice");
    const b = findSub(fabricated, "project_practice");
    assert.notEqual(a.raw, null);
    assert.notEqual(b.raw, null);
    assert.ok(a.raw > b.raw, `可溯源 (${a.raw}) 应高于不可溯源 (${b.raw})`);
  });

  test("原文为空时分数不受影响 (历史记录不能因为没原文就掉分)", () => {
    const withEmptyRaw = T.buildTalentProfile({
      ...base,
      candidate: { ...base.candidate, rawResumeText: "" },
      projectExperiences: [
        { name: "交易中台", achievements: "支撑 5000 QPS, 延迟降低 35%" },
        { name: "支付网关", achievements: "成功率提升 20%" },
      ],
    });
    const s = findSub(withEmptyRaw, "project_practice");
    assert.notEqual(s.raw, null);
    assert.ok(s.raw >= 64, `两个项目应至少拿到 64 分档, 实际 ${s.raw} (${s.evidence})`);
  });
});
