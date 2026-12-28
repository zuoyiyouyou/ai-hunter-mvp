// 履历空窗期进画像 · 回归测试 (2026-11-29 第十一轮)
//
// 背景: `Candidate.careerGaps` 这一列解析器一直在产出, 但**全链路没有消费方** ——
// 只有入职后的跟进 prompt 里当文本拼了一下, 人才画像的"红线检查"完全没读它。
// 于是"这人 2021 年空了 8 个月"这种事, 在画像上完全看不出来。
//
// 这轮的做法不是直接采信 LLM 给的 careerGaps, 而是**从工作经历时间线自己算**:
//   相邻两段的 (上一段结束 → 下一段开始) ≥ 3 个月即计为一段空窗。
// LLM 版本用来做交叉校验 (两边不一致时提示人工核对)。
//
// 运行: node --test tests/career-gap-profile.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const { buildTalentProfile } = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

/** 造一个只有工作经历的最小候选人 */
function profile(works, extra = {}) {
  return buildTalentProfile({
    candidate: { name: "测试", totalWorkYears: 10, ...extra },
    educations: [],
    workExperiences: works.map((w) => ({
      company: w.company || "某公司",
      position: w.position || "工程师",
      startDate: w.startDate,
      endDate: w.endDate,
      isCurrent: !!w.isCurrent,
      description: w.description || "负责某系统开发",
      achievements: w.achievements || "",
    })),
    projectExperiences: [],
    assessment: null,
  });
}

function stabilityOf(p) {
  return p.dimensions.find((d) => d.key === "traits")?.subs.find((s) => s.key === "stability");
}

describe("1. 空窗从时间线算出来, 不是信 LLM", () => {
  test("两段之间空 8 个月 → 记为 1 段空窗, 扣 4 分", () => {
    const p = profile([
      { startDate: "2015-01", endDate: "2020-01" }, // 5 年
      { startDate: "2020-09", endDate: "2024-01", isCurrent: true }, // 前面空 8 个月
    ]);
    const s = stabilityOf(p);
    assert.match(s.evidence, /空窗 1 段合计 8 个月/);
    assert.match(s.evidence, /最长 8 个月, 扣 4 分/);
  });

  test("无缝衔接 → 明确写「无 ≥3 个月空窗」, 不扣分", () => {
    const p = profile([
      { startDate: "2015-01", endDate: "2020-01" },
      { startDate: "2020-01", endDate: "2024-01", isCurrent: true },
    ]);
    const s = stabilityOf(p);
    assert.match(s.evidence, /无 ≥3 个月空窗/);
    assert.doesNotMatch(s.evidence, /扣 \d+ 分/);
  });

  test("间隔 2 个月不算空窗 (入职离职的时间差)", () => {
    const p = profile([
      { startDate: "2015-01", endDate: "2020-01" },
      { startDate: "2020-03", endDate: "2024-01", isCurrent: true },
    ]);
    assert.match(stabilityOf(p).evidence, /无 ≥3 个月空窗/);
  });

  test("同样平均司龄, 有空窗的稳定性分数更低", () => {
    const seamless = profile([
      { startDate: "2016-01", endDate: "2020-01" },
      { startDate: "2020-01", endDate: "2024-01", isCurrent: true },
    ]);
    const gapped = profile([
      { startDate: "2016-01", endDate: "2019-05" },
      { startDate: "2020-09", endDate: "2024-01", isCurrent: true },
    ]);
    assert.ok(
      stabilityOf(gapped).score < stabilityOf(seamless).score,
      `有空窗应更低: ${stabilityOf(gapped).score} vs ${stabilityOf(seamless).score}`
    );
  });

  test("多段空窗 + 最长超过 1 年 → 扣到上限 12 分", () => {
    const p = profile([
      { startDate: "2010-01", endDate: "2013-01" },
      { startDate: "2016-01", endDate: "2018-01" }, // 空 36 个月
      { startDate: "2019-01", endDate: "2024-01", isCurrent: true }, // 空 12 个月
    ]);
    const s = stabilityOf(p);
    assert.match(s.evidence, /空窗 2 段合计 48 个月/);
    assert.match(s.evidence, /扣 12 分/);
  });

  test("只有一段经历 → 没有可比的相邻段, 不谈空窗", () => {
    const p = profile([{ startDate: "2015-01", endDate: "2024-01", isCurrent: true }]);
    const s = stabilityOf(p);
    assert.doesNotMatch(s.evidence, /空窗/);
    // 单段经历的老规则仍生效
    assert.match(s.evidence, /仅 1 段经历/);
  });

  test("上一段结束时间缺失 → 不拿它算空窗 (不知道就是不知道)", () => {
    const p = profile([
      { startDate: "2015-01", endDate: null }, // 结束时间缺失
      { startDate: "2020-01", endDate: "2024-01", isCurrent: true },
    ]);
    const s = stabilityOf(p);
    assert.doesNotMatch(s.evidence, /空窗 1 段/);
  });

  test("经历重叠 (下一段开始早于上段结束) 不算空窗", () => {
    const p = profile([
      { startDate: "2015-01", endDate: "2021-01" },
      { startDate: "2020-01", endDate: "2024-01", isCurrent: true },
    ]);
    assert.match(stabilityOf(p).evidence, /无 ≥3 个月空窗/);
  });
});

describe("2. 空窗要出现在风险清单里", () => {
  test("空窗合计 ≥6 个月 → risks 有明确一条", () => {
    const p = profile([
      { startDate: "2015-01", endDate: "2020-01" },
      { startDate: "2021-03", endDate: "2024-01", isCurrent: true }, // 空 14 个月
    ]);
    const hit = p.risks.find((r) => /履历空窗/.test(r));
    assert.ok(hit, `risks 里没有空窗: ${JSON.stringify(p.risks)}`);
    assert.match(hit, /合计 14 个月/);
    assert.match(hit, /需核实原因/);
  });

  test("空窗 <6 个月 → 不占用风险位 (只在证据里提)", () => {
    const p = profile([
      { startDate: "2015-01", endDate: "2020-01" },
      { startDate: "2020-05", endDate: "2024-01", isCurrent: true }, // 空 4 个月
    ]);
    assert.equal(p.risks.filter((r) => /履历空窗/.test(r)).length, 0);
  });

  test("解析标了空窗但时间线连续 → 提示人工核对 (不是直接判有问题)", () => {
    const p = profile(
      [
        { startDate: "2015-01", endDate: "2020-01" },
        { startDate: "2020-01", endDate: "2024-01", isCurrent: true },
      ],
      { careerGaps: JSON.stringify([{ from: "2018-01", to: "2018-06", months: 5 }]) }
    );
    const hit = p.risks.find((r) => /时间线连续|核对起止时间/.test(r));
    assert.ok(hit, `risks 里没有一致性提示: ${JSON.stringify(p.risks)}`);
  });

  test("时间线算不出 (起止缺失) 但解析标了空窗 → 退回采信解析结果", () => {
    const p = profile(
      [{ startDate: null, endDate: null, company: "某公司" }],
      { careerGaps: JSON.stringify([{ from: "2020-01", to: "2020-09", months: 8 }]) }
    );
    const hit = p.risks.find((r) => /解析标注 1 段职业空窗/.test(r));
    assert.ok(hit, `risks 里没有退回采信的提示: ${JSON.stringify(p.risks)}`);
  });

  test("careerGaps 是自由文本时, 不许按分号数段 (否则误报「两边不一致」)", () => {
    // 真实数据长这样: "2022.11-2023.02 无在职记录（约3个月）；2025.08 之后无在职记录"
    // 按分号拆会得到 2 段, 而时间线只算出 1 段 → 报一条假的"不一致"。
    // 自由文本只采信"提到了空窗", 不采信段数。
    const p = profile(
      [
        { startDate: "2015-01", endDate: "2020-01" },
        { startDate: "2020-09", endDate: "2024-01", isCurrent: true }, // 空 8 个月
      ],
      { careerGaps: "2022.11-2023.02 无在职记录（约3个月）；2025.08 之后无在职记录" }
    );
    const stab = stabilityOf(p);
    // 关键: 不许出现"2 段与时间线不一致"这种假警
    assert.doesNotMatch(stab.evidence, /与时间线不一致/);
    assert.match(stab.evidence, /空窗 1 段合计 8 个月/);
  });

  test("自由文本 + 时间线不可用 → 风险提示写「若干段」而不是编一个数", () => {
    const p = profile([{ startDate: null, endDate: null, company: "某公司" }], {
      careerGaps: "2022.11-2023.02 无在职记录（约3个月）；2025.08 之后无在职记录",
    });
    const hit = p.risks.find((r) => /职业空窗/.test(r));
    assert.ok(hit, `没提示: ${JSON.stringify(p.risks)}`);
    assert.match(hit, /解析标注 若干段职业空窗/);
  });
});

describe("3. 空窗不许被拿去发正分", () => {
  test("没有风险信号时, 不因为「有空窗但没红线」凭空造一个红线分数", () => {
    // 第一版实现给过 88 分, 等于凭"没发现风险"发正分, 会把所有有轻微空窗的人
    // 的职业特质分数整体抬起, 方向是反的。
    const p = profile([
      { startDate: "2015-01", endDate: "2020-01" },
      { startDate: "2021-03", endDate: "2024-01", isCurrent: true },
    ]);
    const red = p.dimensions
      .find((d) => d.key === "traits")
      ?.subs.find((s) => s.key === "red_flag");
    assert.equal(red, undefined, "没有 redFlagSignals 就不该有 red_flag 子指标");
  });

  test("有空窗 + 有红线信号 → 风险清单里能同时看到两件事", () => {
    // 2026-12-01 第五十轮: 红线不再是一个 0-100 的能力分, 直接进 risks 清单。
    // 断言从"子指标证据"改为"风险清单" —— 信息一点没少, 只是不再冒充分数。
    const p = profile(
      [
        { startDate: "2015-01", endDate: "2020-01" },
        { startDate: "2021-03", endDate: "2024-01", isCurrent: true },
      ],
      { redFlagSignals: JSON.stringify(["简历时间与社保记录不符", "离职原因表述模糊"]) }
    );
    const joined = p.risks.join(" | ");
    assert.match(joined, /风险信号 2 项/);
    assert.match(joined, /履历空窗 1 段/);
    const red = p.dimensions.find((d) => d.key === "traits")?.subs.find((s) => s.key === "red_flag");
    assert.equal(red, undefined, "红线不再作为能力分子指标");
  });
});
