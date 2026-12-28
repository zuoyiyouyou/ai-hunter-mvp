// 参考档位 · 回归测试 (2026-12-01 第六十轮)
//
// 本轮改的是**报告怎么写**, 不是分数怎么算。
//
// 背景: 原先优势/风险的判定是「基准 ± 10 分」等距阈值。
// 109 份实测发现这个阈值不成立, 因为四个维度的离散度差得太多:
//   foundation 70~87 分 (基准 77, +10 = 87 = 全样本最高分)
//   growth     58~76 分 (基准 66, +10 = 76 = 全样本最高分)
//   expertise  62~86 分 (基准 72, +10 = 82 ≈ p90)
//   traits     55~85 分 (基准 71, +10 = 81 ≈ p90)
// 同样的 10 分, 在 foundation / growth 上要求"史上最强", 在 traits 上只要前 40%。
// 结果是 优势 5% / 风险 15% —— 报告结构性偏负面, 而原因不是候选人差, 是单位不等长。
//
// 改为参考样本自身的 p25 / p75 分位线 (BAND_LINES), 每个维度上各约 1/4 进优势、1/4 进风险。
//
// 运行: node --test tests/talent-profile-bench-band.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

const DIMS = ["foundation", "expertise", "traits", "growth"];

describe("BAND_LINES 分位线", () => {
  test("四个维度都有 lo < hi, 且都在 0-100 内", () => {
    for (const k of DIMS) {
      const line = T.BAND_LINES[k];
      assert.ok(line, `缺少 ${k} 的分位线`);
      assert.ok(line.lo < line.hi, `${k}: lo(${line.lo}) 应小于 hi(${line.hi})`);
      assert.ok(line.lo > 0 && line.hi < 100, `${k}: 分位线越界`);
    }
  });

  test("lo~hi 区间不能太窄, 否则 mid 档形同虚设", () => {
    for (const k of DIMS) {
      const { lo, hi } = T.BAND_LINES[k];
      assert.ok(hi - lo >= 4, `${k}: lo~hi 区间过窄 (${hi - lo}), 大部分人会落进 mid 而拿不到任何评价`);
    }
  });
});

describe("bandOf 判定", () => {
  test("high / mid / low 三段按 lo/hi 切分", () => {
    for (const k of DIMS) {
      const { lo, hi } = T.BAND_LINES[k];
      assert.equal(T.bandOf(k, hi), "high", `${k}: ${hi} 应判 high`);
      assert.equal(T.bandOf(k, hi + 5), "high");
      assert.equal(T.bandOf(k, lo), "low", `${k}: ${lo} 应判 low`);
      assert.equal(T.bandOf(k, lo - 5), "low");
      const mid = Math.round((lo + hi) / 2);
      assert.equal(T.bandOf(k, mid), "mid", `${k}: ${mid} 应判 mid`);
      assert.equal(T.bandOf(k, null), null);
    }
  });

  test("同一分数在不同维度可以落在不同档位 —— 这正是换成档位的目的", () => {
    // 71 分: 在 growth 是前 25% (hi=68), 在 traits 只是中间段 (lo=61, hi=77)
    assert.equal(T.bandOf("growth", 71), "high");
    assert.equal(T.bandOf("traits", 71), "mid");
    // 77 分: 在 traits 刚好够前 25%, 在 foundation 只是中位
    assert.equal(T.bandOf("traits", 77), "high");
    assert.equal(T.bandOf("foundation", 77), "mid");
  });
});

describe("优势 / 风险 列表与档位一致", () => {
  const NOW = new Date("2026-11-30T12:00:00+08:00");
  const input = {
    candidate: {
      name: "测试甲",
      currentPosition: "高级后端工程师",
      currentCompany: "某科技",
      yearsOfExperience: 8,
      education: "本科",
      skills: ["Java", "Spring Boot", "MySQL", "Redis", "Kafka", "微服务", "Docker"],
    },
    educations: [{ school: "某大学", major: "计算机科学与技术", degree: "本科", startDate: "2012-09", endDate: "2016-06" }],
    workExperiences: [
      {
        company: "某科技",
        position: "高级后端工程师",
        startDate: "2021-03",
        endDate: "至今",
        description:
          "负责交易核心链路重构, 主导订单服务拆分, 将接口 P99 从 820ms 降到 210ms, 日均处理订单 320 万单, QPS 提升 4 倍, 团队 6 人。",
        achievements: "重构后线上故障率下降 62%, 年度成本节约 180 万元。",
      },
      {
        company: "某互联网",
        position: "后端工程师",
        startDate: "2016-07",
        endDate: "2021-02",
        description: "参与用户中心开发, 负责积分与权益模块, 接口日调用量 2000 万。",
      },
    ],
    projectExperiences: [],
  };

  test("strengths 只收 high 档, 且排除低可信维度", () => {
    const p = T.buildTalentProfile({ ...input, now: NOW });
    for (const line of p.strengths) {
      assert.match(line, /前 25%/, `优势文案应标明档位: ${line}`);
      assert.doesNotMatch(line, /可靠证据仅/, "低可信维度不应出现在优势里");
    }
    // 每条优势都能对应到一个 high 档且非低可信的维度
    const highDims = p.dimensions.filter((d) => d.band === "high" && d.confidence !== "low");
    assert.equal(p.strengths.length, highDims.length, "优势条数应等于 high 档且非低可信的维度数");
  });

  test("风险里的档位条目只来自 low 档", () => {
    const p = T.buildTalentProfile({ ...input, now: NOW });
    const bandRisks = p.risks.filter((r) => /后 25%/.test(r));
    const lowDims = p.dimensions.filter((d) => d.band === "low" && d.confidence !== "low");
    assert.equal(bandRisks.length, lowDims.length, "档位风险条数应等于 low 档且非低可信的维度数");
  });

  test("不再出现等距阈值的旧文案", () => {
    const p = T.buildTalentProfile({ ...input, now: NOW });
    const all = [...p.strengths, ...p.risks].join("\n");
    assert.doesNotMatch(all, /高于参考基准/, "旧的 ±10 分文案应已移除");
    assert.doesNotMatch(all, /低于参考基准/, "旧的 ±10 分文案应已移除");
  });

  test("每个维度都带 band 字段, 且与 score 自洽", () => {
    const p = T.buildTalentProfile({ ...input, now: NOW });
    for (const d of p.dimensions) {
      if (d.score === null) {
        assert.equal(d.band, null, `${d.key}: 无分时 band 应为 null`);
        continue;
      }
      assert.equal(d.band, T.bandOf(d.key, d.score), `${d.key}: band 与 score 不一致`);
    }
  });
});
