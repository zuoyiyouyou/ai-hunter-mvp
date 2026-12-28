// 子指标分工 · 回归测试 (2026-11-29 第十三轮)
//
// 背景: 维度相关性体检发现「专业能力 × 成长潜力」相关 0.71, 而跨维度 |r| ≥ 0.85 的重对为 0 对、
// 0.75–0.85 也是 0 对 —— 说明不是某两对在复制, 是多对中等相关累加出来的共同因子。
// 顺着查下去找到两条真实的重复计分:
//
//   1. 「项目贡献度」与「技术深度」共用同一个正则 (`主导|负责|owner|负责人|架构|牵头`)、
//      同一个概念 (是不是主导者), 只是分母不同 (项目总数 vs 可溯源项目数)。
//      实测这一对跨维度相关 0.62, 是全表最强的一对。
//   2. 「技能增长」数的是新技术的**绝对条数** —— 项目越多、简历写得越细, 词元总量越大,
//      新词自然越多, 于是它与「项目实操」(按项目数打分) 相关 0.62, 量到的是"材料丰富程度"。
//
// 这轮的分工:
//   技术深度   = 位置 (主导率有多高), 证据 = role + description, 分母 = 可溯源项目
//   项目贡献度 = 递进 (前后半段角色等级差), 证据 = role + achievements, **不含水位项**
//   技能增长   = 新技能占比 (Laplace 平滑), 不再用绝对条数
//
// 项目贡献度改了四版才定下来, 前三版都栽在同一件事上: 只要公式里含"角色等级均值",
// 它就必然与技术深度撞车 (读的是同一串 role 文本)。定版把水位整块删掉 ——
// 位置归技术深度, 成长潜力只回答"在不在往上走"。
//
// 运行: node --test tests/talent-profile-submetric-split.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const { buildTalentProfile } = T;

/** 造一个只含项目经历的候选人 */
function profile(projects, extra = {}) {
  return buildTalentProfile({
    candidate: { name: "测试", totalWorkYears: 8, currentPosition: "后端工程师", skills: "Java", ...extra },
    educations: [],
    workExperiences: [],
    projectExperiences: projects,
    assessment: null,
  });
}

function subOf(p, dimKey, subKey) {
  const d = p.dimensions.find((x) => x.key === dimKey);
  return d?.subs.find((s) => s.key === subKey);
}

const dim = (p, k) => p.dimensions.find((x) => x.key === k);

function proj(i, { role, desc = "", ach = "", start }) {
  return {
    name: `项目${i}`,
    role,
    description: desc,
    achievements: ach,
    startDate: start,
    techStack: "",
  };
}

/** 造一串只有角色不同的项目 (时间升序) */
function byRoles(roles) {
  return profile(roles.map((r, i) => proj(i + 1, { role: r, desc: "维护系统", start: `20${18 + i}-01` })));
}

describe("1. 项目贡献度 只量递进, 不量水位", () => {
  test("项目描述里写满「主导」但角色是参与者 → 技术深度高, 项目贡献度中性", () => {
    const p = profile([
      proj(1, { role: "开发工程师", desc: "主导了订单系统的架构设计与落地", start: "2019-01" }),
      proj(2, { role: "开发工程师", desc: "主导了支付网关重构", start: "2020-01" }),
      proj(3, { role: "开发工程师", desc: "主导了风控引擎建设", start: "2021-01" }),
    ]);
    const depth = subOf(p, "expertise", "tech_depth");
    const contrib = subOf(p, "growth", "contribution");
    assert.ok(depth && contrib, "两个子指标都应存在");
    // 技术深度按 role+description 判主导, 3/3 都是"主导" → 高分
    assert.ok(depth.score >= 70, `技术深度应偏高, 实际 ${depth.score} | ${depth.evidence}`);
    // 项目贡献度只看 role+achievements, 角色一直是"开发工程师" → 无递进
    assert.equal(contrib.score, 60, `无递进应拿中性分, 实际 ${contrib.score}`);
    assert.match(contrib.evidence, /前段 1\.0 → 后段 1\.0/);
  });

  test("水位不同但递进相同 → 项目贡献度同分, 技术深度不同", () => {
    // A: 参与 → 参与 → 负责 (+1)
    const a = byRoles(["参与开发", "参与开发", "模块负责人"]);
    // B: 负责 → 负责 → 主导 (+1)
    const b = byRoles(["模块负责人", "模块负责人", "项目负责人"]);
    const ca = subOf(a, "growth", "contribution");
    const cb = subOf(b, "growth", "contribution");
    assert.equal(ca.score, cb.score, `递进相同应同分: ${ca.score} vs ${cb.score}`);
    // 但两人的"位置"差一档, 必须由技术深度区分出来 —— 这就是分工的意义
    const da = subOf(a, "expertise", "tech_depth");
    const db = subOf(b, "expertise", "tech_depth");
    assert.ok(db.score > da.score, `水位更高的人技术深度应更高: ${db.score} vs ${da.score}`);
  });

  test("一直主导但不晋升 → 递进中性, 不因为一直是负责人白拿高分", () => {
    const lead = byRoles(["项目负责人", "项目负责人", "项目负责人"]);
    const contrib = subOf(lead, "growth", "contribution");
    assert.equal(contrib.score, 60, `水位不该进这一项, 实际 ${contrib.score}`);
    assert.match(contrib.evidence, /前段 3\.0 → 后段 3\.0/);
  });
});

describe("2. 项目贡献度 的方向性", () => {
  test("参与 → 参与 → 主导 高于 负责 ×3", () => {
    const rising = byRoles(["参与开发", "参与开发", "项目负责人"]);
    const flat = byRoles(["模块负责人", "模块负责人", "模块负责人"]);
    const a = subOf(rising, "growth", "contribution");
    const b = subOf(flat, "growth", "contribution");
    assert.match(a.evidence, /\+2\.0 级/);
    assert.match(b.evidence, /\+0\.0 级/);
    assert.ok(a.score > b.score, `向上的人应更高: ${a.score} vs ${b.score}`);
  });

  test("主导 → 参与 (走弱) 低于持平的人", () => {
    const falling = byRoles(["项目负责人", "参与开发", "参与开发"]);
    const flat = byRoles(["模块负责人", "模块负责人", "模块负责人"]);
    const s = subOf(falling, "growth", "contribution");
    assert.match(s.evidence, /-2\.0 级/);
    assert.ok(s.score < subOf(flat, "growth", "contribution").score, "走弱的人不应与持平的人同分");
  });

  test("项目 2 个 → 给分但标弱证据; 1 个 → 判缺失", () => {
    // 第三十三轮改口径: 2 段项目原本一律判缺失("算不出前后半段"),
    // 但"参与 → 负责人"这种信号是真的, 丢掉可惜。现在只比第 1 段 vs 第 2 段,
    // 强度降到 0.55 (两点定趋势很脆), 并在证据里写明弱证据。
    const two = profile([
      proj(1, { role: "参与开发", start: "2019-01" }),
      proj(2, { role: "项目负责人", start: "2021-01" }),
    ]);
    const s = subOf(two, "growth", "contribution");
    assert.notEqual(s.score, null, "两段项目应给分");
    assert.ok(s.strength <= 0.55, `弱证据强度须 ≤ 0.55, 实际 ${s.strength}`);
    assert.match(s.evidence, /弱证据/);

    const one = profile([proj(1, { role: "项目负责人", start: "2021-01" })]);
    const m = subOf(one, "growth", "contribution");
    assert.equal(m.score, null, `1 个项目算不出递进, 应为缺失, 实际 ${m.score}`);
    assert.match(m.evidence, /不足以判断角色是否递进/);
  });

  test("等级划分: 模块负责人算「负责」, 项目负责人算「主导」", () => {
    const a = byRoles(["模块负责人", "模块负责人", "模块负责人"]);
    const b = byRoles(["项目负责人", "项目负责人", "项目负责人"]);
    // 两者递进都是 0, 分相同 —— 但证据里的等级必须不同, 否则 /负责人/ 一刀切的旧问题回来了
    assert.match(subOf(a, "growth", "contribution").evidence, /前段 2\.0/);
    assert.match(subOf(b, "growth", "contribution").evidence, /前段 3\.0/);
  });
});

describe("3. 技能增长 用占比, 不用绝对条数", () => {
  test("项目更多但技术全重复 → 不给高分", () => {
    const stale = profile(
      [1, 2, 3, 4, 5, 6].map((i) =>
        proj(i, { role: "后端开发", desc: "使用 Java Spring MySQL 开发后端接口", start: `20${10 + i}-01` })
      )
    );
    const s = subOf(stale, "growth", "skill_growth");
    assert.ok(s, "应有技能增长子指标");
    assert.ok(s.score <= 70, `技术全重复不应给高分, 实际 ${s.score} | ${s.evidence}`);
  });

  test("项目少但近期技术在换代 → 高于「项目多但全重复」", () => {
    const stale = profile(
      [1, 2, 3, 4, 5, 6].map((i) =>
        proj(i, { role: "后端开发", desc: "使用 Java Spring MySQL 开发后端接口", start: `20${10 + i}-01` })
      )
    );
    const fresh = profile([
      proj(1, { role: "后端开发", desc: "使用 Java Spring MySQL 开发后端接口", start: "2019-01" }),
      proj(2, { role: "后端开发", desc: "使用 Java Spring MySQL 开发后端接口", start: "2020-01" }),
      proj(3, { role: "后端开发", desc: "使用 Rust Kubernetes Redis 重构服务", start: "2024-01" }),
    ]);
    const a = subOf(fresh, "growth", "skill_growth");
    const b = subOf(stale, "growth", "skill_growth");
    assert.ok(a.score > b.score, `换代的人应更高: ${a.score} vs ${b.score}`);
    assert.ok(a.score >= 70, `占比高应进高桶, 实际 ${a.score} | ${a.evidence}`);
  });

  test("证据里给出的是占比而不是条数", () => {
    const p = profile([
      proj(1, { role: "后端开发", desc: "使用 Java Spring MySQL 开发", start: "2019-01" }),
      proj(2, { role: "后端开发", desc: "使用 Java Spring MySQL 开发", start: "2020-01" }),
      proj(3, { role: "后端开发", desc: "使用 Rust Kubernetes Redis 开发", start: "2024-01" }),
    ]);
    const s = subOf(p, "growth", "skill_growth");
    assert.match(s.evidence, /占 \d+%/);
  });
});

describe("4. 改动没有把维度分打崩", () => {
  test("含项目、经历、学历的完整输入仍能出四维分", () => {
    const p = buildTalentProfile({
      candidate: { name: "测试", totalWorkYears: 10, currentPosition: "后端工程师", skills: "Java,Spring,MySQL" },
      educations: [{ school: "某大学", degree: "本科", major: "计算机" }],
      workExperiences: [
        {
          company: "甲公司",
          position: "后端工程师",
          startDate: "2015-01",
          endDate: "2020-01",
          description: "负责订单系统开发",
          achievements: "主导订单中台重构, 支撑日均 100 万单",
        },
        {
          company: "乙公司",
          position: "技术负责人",
          startDate: "2020-02",
          endDate: "2024-01",
          isCurrent: true,
          description: "负责支付团队",
          achievements: "带 8 人团队完成支付网关迁移",
        },
      ],
      projectExperiences: [
        proj(1, { role: "参与开发", desc: "订单系统", start: "2016-01" }),
        proj(2, { role: "模块负责人", desc: "支付网关", start: "2021-01" }),
        proj(3, { role: "项目负责人", desc: "风控引擎", start: "2023-01" }),
      ],
      assessment: null,
    });
    for (const k of ["foundation", "expertise", "traits", "growth"]) {
      const d = dim(p, k);
      assert.ok(d, `缺少维度 ${k}`);
      assert.ok(d.score === null || (d.score >= 0 && d.score <= 100), `维度 ${k} 分数越界: ${d.score}`);
    }
    assert.ok(typeof p.overall === "number" || p.overall === null);
  });
});
