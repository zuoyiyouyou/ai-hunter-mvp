// 子指标口径解耦 · 回归测试 (2026-11-30 第二十二轮)
//
// 锁两处"指标量的不是它该量的东西":
//
// 1. 项目实操 曾把"成果量化密度"算进分, 而绩效表现整项就是按同一段成果文本打分 ——
//    同一件事被算两遍 (与第十四轮技术深度的重复计分同类, 只是这次跨维度)。
//    现在 项目实操 = 广度(可溯源项目数) + 体量(平均项目周期), 绩效表现 = 结果质量(量化密度)。
//
// 2. 创新潜力 曾用"关键词命中类型数"绝对值, 与简历原文长度相关性 r=0.65 ——
//    量的其实是篇幅。改为每千字命中率后降到 0.12。
//
// 运行: node --test tests/profile-decoupling.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));

const NOW = new Date("2026-11-30T12:00:00+08:00");
const build = (input) => T.buildTalentProfile({ ...input, now: NOW });
const subOf = (p, dim, key) => p.dimensions.find((d) => d.key === dim)?.subs?.find((s) => s.key === key);

describe("项目实操: 只回答「做过多少、做得多大」", () => {
  const mkProjects = (start, end, ach) => [
    { name: "支付清结算系统", role: "负责人", startDate: start, endDate: end, achievements: ach },
    { name: "风控规则引擎", role: "负责人", startDate: start, endDate: end, achievements: ach },
  ];
  // 原文里要出现项目名, 否则会被判"不可溯源"而不计分
  const RAW = "负责支付清结算系统与风控规则引擎的设计与交付, 覆盖交易、清结算、风控全链路。";

  test("项目周期越长, 体量分越高", () => {
    const long = build({
      candidate: { name: "长周期", rawResumeText: RAW, skills: "Java" },
      projectExperiences: mkProjects("2020-01", "2023-01", "上线后覆盖 200 万笔/日"),
    });
    const short = build({
      candidate: { name: "短周期", rawResumeText: RAW, skills: "Java" },
      projectExperiences: mkProjects("2022-01", "2022-07", "上线后覆盖 200 万笔/日"),
    });
    const a = subOf(long, "expertise", "project_practice").raw;
    const b = subOf(short, "expertise", "project_practice").raw;
    assert.ok(a > b, `24 个月项目应高于 6 个月: ${a} vs ${b}`);
  });

  test("成果里有没有数字, 不再影响项目实操 (那是绩效表现的事)", () => {
    const plain = build({
      candidate: { name: "无数", rawResumeText: RAW, skills: "Java" },
      projectExperiences: mkProjects("2020-01", "2022-01", "上线后故障率下降, 交付效率提升"),
    });
    const numeric = build({
      candidate: { name: "有数", rawResumeText: RAW, skills: "Java" },
      projectExperiences: mkProjects("2020-01", "2022-01", "上线后故障率下降 40%, 交付效率提升 30%"),
    });
    const a = subOf(plain, "expertise", "project_practice").raw;
    const b = subOf(numeric, "expertise", "project_practice").raw;
    assert.equal(a, b, `项目实操不应因成果里有数字而变高: ${a} vs ${b}`);
  });

  test("同一对输入, 绩效表现要能区分出数字 (证明拆分后各管一件事)", () => {
    // 2026-11-30 第二十七轮: performance 从 growth 移到 expertise。
    // 构念归属修正 —— "现在做得多好"是横截面水平, 属专业能力;
    // "未来还能长多少"才是成长潜力。留在 growth 时 expertise|growth 相关 0.711。
    const plain = build({
      candidate: { name: "无数", rawResumeText: RAW, skills: "Java" },
      projectExperiences: mkProjects("2020-01", "2022-01", "上线后故障率下降, 交付效率提升"),
    });
    const numeric = build({
      candidate: { name: "有数", rawResumeText: RAW, skills: "Java" },
      projectExperiences: mkProjects("2020-01", "2022-01", "上线后故障率下降 40%, 交付效率提升 30%"),
    });
    const a = subOf(plain, "expertise", "performance").raw;
    const b = subOf(numeric, "expertise", "performance").raw;
    assert.ok(b > a, `绩效表现应识别出量化成果: ${b} 应高于 ${a}`);
  });
});

describe("抗压能力: 区分信号强度, 但不惩罚篇幅", () => {
  const PAD = "负责日常需求开发与线上问题排查, 参与团队技术评审, 配合产品完成迭代交付。".repeat(30);
  const res = (text) => subOf(build({ candidate: { name: "x", rawResumeText: text } }), "traits", "resilience");

  test("强信号权重高于一般信号", () => {
    const strong = res("大促期间负责救火, 连续通宵排查问题。");
    const medium = res("负责过高并发系统的日常开发。");
    assert.ok(strong.raw > medium.raw, `"救火/大促" 应高于 "高并发": ${strong.raw} vs ${medium.raw}`);
  });

  test("没有任何高压信号 → 判缺失, 不受篇幅影响", () => {
    const s = res("负责日常需求开发与代码评审。");
    assert.equal(s.raw, null);
    assert.equal(s.source, "missing");
    // 第三十二轮: 三项软技能 optional 统一为 false（面试可补），这里跟着改
    assert.equal(s.optional, false, "三项软技能证据都能靠面试补, 应可补");
    assert.match(s.evidence, /需面试验证/);
  });

  test("同样命中、篇幅不同 → 得分相同 (不做篇幅归一)", () => {
    // 第二十二轮给创新潜力做了每千字归一; 抗压试过, 结果变成"越短分越高",
    // 因为命中本身稀疏(中位 1 类), 分子不涨分母线性涨。这里锁住"不归一"这个决定。
    const short = res("大促期间负责救火。");
    const long = res("大促期间负责救火。" + PAD);
    assert.equal(short.raw, long.raw, `篇幅不应改变抗压得分: ${short.raw} vs ${long.raw}`);
  });

  test("信号越多分越高, 且证据里写清强弱各几类", () => {
    const one = res("大促期间负责救火。" + PAD);
    const many = res("大促期间负责救火, 参与双十一与 618 保障, 负责生产事故处理。" + PAD);
    assert.ok(many.raw > one.raw, `${one.raw} → ${many.raw}`);
    assert.match(many.evidence, /强信号\s*\d+\s*类\s*\/\s*一般信号\s*\d+\s*类/);
  });
});

describe("软技能三项: 零证据一律判缺失, 不给地板分", () => {
  // 第二十五轮统一口径。此前同一维度里三套标准:
  //   抗压 0 命中 → 缺失 / 创新 0 命中 → 48 / 协作 0 命中 → 50
  // "没找到证据"却给出具体分数, 会让 HR 把虚构值当成测量结果。

  test("协作能力: 专门字段与原文都没有协作证据 → 缺失", () => {
    // 2026-11-30 第三十二轮: 新增"回退看原文"这一级, 所以这里必须把原文也写成
    // 完全没有协作表述的样子, 否则会走回退分支拿到分 —— 那不是地板分, 是有证据的分。
    const p = build({
      candidate: { name: "x", softSkillsSignals: "学习能力强, 有责任心", rawResumeText: "负责日常需求开发与代码评审。" },
    });
    const s = subOf(p, "traits", "collaboration");
    assert.equal(s.raw, null, `不该给地板分: ${JSON.stringify(s)}`);
    assert.equal(s.source, "missing");
    // optional 统一为 false: 三项证据都能靠面试补, 该出现在"该补哪一栏"里
    assert.equal(s.optional, false);
  });

  test("协作能力: 专门字段为空但有原文强表述 → 回退给分, 且强度低于专门字段路径", () => {
    const p = build({
      candidate: { name: "x", softSkillsSignals: "", rawResumeText: "跨部门推动结算系统上线, 带领 5 人小组交付。" },
    });
    const s = subOf(p, "traits", "collaboration");
    assert.notEqual(s.raw, null, "原文有强协作表述时应回退出分");
    assert.ok(s.strength <= 0.55, `回退路径强度应封顶 0.55, 实际 ${s.strength}`);
    assert.match(s.evidence, /原文/);
  });

  test("协作能力: 有协作词 → 正常给分", () => {
    const p = build({ candidate: { name: "x", softSkillsSignals: "跨部门推动, 带过 5 人团队" } });
    const s = subOf(p, "traits", "collaboration");
    assert.notEqual(s.raw, null);
    assert.ok(s.raw > 50);
  });

  test("创新潜力: 一个创新词都没有 → 缺失", () => {
    const p = build({ candidate: { name: "x", rawResumeText: "负责日常需求开发, 参与代码评审与线上问题排查。" } });
    const s = subOf(p, "traits", "innovation");
    assert.equal(s.raw, null, `不该给 48 分地板: ${JSON.stringify(s)}`);
    assert.equal(s.source, "missing");
    assert.equal(s.optional, false, "第三十二轮: 面试可补, optional 统一为 false");
  });

  test("三项口径一致: 同为「无证据」时都是 missing 且都可补 (optional=false)", () => {
    // 第三十二轮把三项的 optional 统一为 false。
    // 原先为 true 的理由是"简历本来就不记录软技能, 不该要 HR 补";
    // 但现在面试评分已接入, 这三项**能补**, 且补了就直接从 inferred 升到 measured(0.95)。
    // 标成不可补会让它们从 dataRequests 里消失, HR 就再也看不到"该安排面试"的提示。
    const p = build({ candidate: { name: "x", softSkillsSignals: "责任心强", rawResumeText: "负责日常开发与代码评审。" } });
    const keys = ["collaboration", "innovation", "resilience"];
    for (const k of keys) {
      const s = subOf(p, "traits", k);
      assert.equal(s.source, "missing", `${k} 应判缺失`);
      assert.equal(s.optional, false, `${k} 应可补 (optional=false)`);
    }
  });
});

describe("创新潜力: 按篇幅归一, 不再奖励写得长", () => {
  const PAD = "负责日常需求开发与线上问题排查, 参与团队技术评审, 配合产品完成迭代交付。".repeat(40);

  test("相同命中数, 长简历不得高于短简历", () => {
    const kw = "做过从 0 到 1 的自研平台, 负责架构设计。";
    const short = build({ candidate: { name: "短", rawResumeText: kw, skills: "Go" } });
    const long = build({ candidate: { name: "长", rawResumeText: kw + PAD, skills: "Go" } });
    const a = subOf(short, "traits", "innovation").raw;
    const b = subOf(long, "traits", "innovation").raw;
    assert.ok(b <= a, `长简历不应对创新潜力加分: 短=${a} 长=${b}`);
  });

  test("同等篇幅下, 命中更多类信号得分更高", () => {
    const one = build({ candidate: { name: "一类", rawResumeText: "负责架构设计。" + PAD, skills: "Go" } });
    const many = build({
      candidate: { name: "多类", rawResumeText: "负责架构设计、技术选型, 主导搭建自研平台, 实现国产替代。" + PAD, skills: "Go" },
    });
    const a = subOf(one, "traits", "innovation").raw;
    const b = subOf(many, "traits", "innovation").raw;
    assert.ok(b > a, `命中更多类应更高: ${a} vs ${b}`);
  });

  test("证据文本写清命中数与每千字命中率", () => {
    const p = build({ candidate: { name: "x", rawResumeText: "负责架构设计。" + PAD } });
    const s = subOf(p, "traits", "innovation");
    assert.match(s.evidence, /每千字/);
  });
});

describe("第三十三轮: 段数边界与「子指标不该凭空消失」", () => {
  // 两个空洞:
  //   ① 项目贡献度原本 2 段一律判缺失 —— 余华峰/孙源这种"参与→主导"的真信号被丢掉
  //   ② 团队管理在「managementExp 为空 + 项目没 teamSize」时**什么都不 push**,
  //      子指标从卡片上整块消失, HR 连"这项没评估"都看不到

  const proj = (role, start, ach = "") => ({
    name: "结算系统重构", role, startDate: start, endDate: start, achievements: ach,
  });
  const RAW = "负责结算系统重构与风控引擎建设, 覆盖交易与清结算全链路。";

  test("项目贡献度: 2 段项目 → 给分但只当弱证据", () => {
    const p = build({
      candidate: { name: "x", rawResumeText: RAW, skills: "Java" },
      projectExperiences: [proj("参与", "2020-01"), proj("负责人", "2022-01")],
    });
    const s = subOf(p, "growth", "contribution");
    assert.notEqual(s.raw, null, "两段项目也应给分, 不该判缺失");
    assert.ok(s.raw > 60, `参与→负责 应为正递进, 实际 ${s.raw}`);
    assert.ok(s.strength <= 0.55, `两段定趋势是弱证据, 强度须 ≤ 0.55, 实际 ${s.strength}`);
    assert.match(s.evidence, /弱证据/);
  });

  test("项目贡献度: 1 段项目 → 仍判缺失 (单点算不出递进)", () => {
    const p = build({
      candidate: { name: "x", rawResumeText: RAW, skills: "Java" },
      projectExperiences: [proj("负责人", "2020-01")],
    });
    const s = subOf(p, "growth", "contribution");
    assert.equal(s.raw, null);
    assert.equal(s.source, "missing");
    assert.match(s.evidence, /仅 1 个项目/);
  });

  test("团队管理: 完全没有管理证据 → 子指标仍在, 标为未评估且不催补", () => {
    const p = build({ candidate: { name: "x", rawResumeText: "负责日常需求开发与代码评审。", skills: "Java" } });
    const s = subOf(p, "expertise", "management");
    assert.ok(s, "子指标不应消失 —— 消失后 HR 连「没评估」都看不到");
    assert.equal(s.score, null);
    assert.equal(s.source, "missing");
    assert.equal(s.optional, true, "技术岗本来不带人, 不该天天催补下属人数");
    assert.ok(!p.dataRequests.some((r) => r.subKeys?.includes("management")), "可选缺失不该进补齐建议");
    assert.match(s.evidence, /团队规模|下属/);
  });

  test("团队管理: managementExp 里有带团队表述但没人数 → 仍给弱证据分 (旧通路不破)", () => {
    const p = build({
      candidate: { name: "x", rawResumeText: "负责团队日常管理。", skills: "Java", managementExp: '{"hasManagement":true}' },
    });
    const s = subOf(p, "expertise", "management");
    assert.notEqual(s.raw, null, "写明带团队就该给 64 分弱证据, 不该判缺失");
    assert.equal(s.source, "inferred");
  });
});

describe("第四十四轮: 软技能词表的跨行业泛化", () => {
  // 起因: 拿 63 份跨行业简历 (水利设计/审计/财务/销售/猎头/工艺) 只喂原文跑,
  // 抗压召回从技术岗那批的 59% 掉到 29%、协作掉到 30% —— 词表是"技术岗指纹"。
  // 这一组锁住"通用职场表述也能被识别", 防止以后有人把词表再收窄回技术岗。

  const at = (raw) => subOf(build({ candidate: { name: "x", rawResumeText: raw } }), "traits", "resilience");
  const inn = (raw) => subOf(build({ candidate: { name: "x", rawResumeText: raw } }), "traits", "innovation");
  const col = (raw) => subOf(build({ candidate: { name: "x", rawResumeText: raw } }), "traits", "collaboration");

  test("工程/设计岗的高压表述 (抢工期/工期节点/应急) 能识别为抗压", () => {
    const s = at("负责污水处理厂施工图设计, 抢工期阶段驻场配合, 编制应急预案, 保交付节点。");
    assert.notEqual(s.raw, null, "非技术岗的高压交付场景不该判缺失");
    assert.match(s.evidence, /高压场景/);
  });

  test("财务/审计岗的节点压力 (月末结账/审计/加班) 能识别", () => {
    const s = at("负责月度结账与年度审计配合, 月末加班完成报表, 多任务并行推进。");
    assert.notEqual(s.raw, null);
  });

  test("创新: 工艺改进/降本增效/标准化建设 也算创新信号", () => {
    const s = inn("主导工艺改进与降本增效, 推动标准化建设, 试点新工法。");
    assert.notEqual(s.raw, null, "制造业/工程岗的创新表述不该判缺失");
  });

  test("协作: 对接/协同/配合/牵头 能作为弱协作证据, 强度封顶 0.55", () => {
    const s = col("负责与业主对接, 协同设计与施工方, 牵头完成验收。");
    assert.notEqual(s.raw, null);
    assert.ok(s.strength <= 0.55, `原文回退路径强度须 ≤0.55, 实际 ${s.strength}`);
  });

  test("词表放宽不等于人人都给分: 一句协作词都没有的仍判缺失", () => {
    const s = col("独立负责后端接口开发与单元测试, 完成代码提交。");
    assert.equal(s.raw, null, `不该给地板分: ${JSON.stringify(s)}`);
    assert.equal(s.source, "missing");
  });
});
