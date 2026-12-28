// 细分赛道补全 + 标签收敛 回归测试 (2026-12-14)
//
// 起因 (维护者): 「细分赛道不完善，可以按照系统中已有客户和项目，逐渐完善」
// 附截图是「武威项目副总兼集团商务经理」的能力标签：招聘、组织发展、采购执行、仓储物流、
// 法规注册、内控合规、跨境物流 —— 七个标签横跨人力资源/供应链/财务/生物医药四条赛道，
// 而他的主赛道判定是「无」。读不出这个人到底干什么的。
//
// 追下去是两个真问题：
//   A) 生产上唯一的项目「总裁办主任」**没有任何对口赛道** —— 只能被供应链关键词「计划」
//      (来自 JD 的「经营计划」) 拉进供应链，一个技能都没命中 (affinity 0.13)，
//      必备项被派生成「供应商管理/采购执行/库存管理…」，13 人全部「不匹配」(实测 0–55 分)。
//   B) flattenSkillTags 把**所有命中赛道**无条件平铺，而 detectTracks 只要一个弱同义词
//      命中就让整条赛道成立 (如「注册」命中「法规注册」) ⇒ 标签成一锅乱炖。
//
// 本文件锁：
//   1) 两条新赛道存在，且关键词取自真实 JD 措辞；
//   2) 「总裁办主任」这类文本判进 general-management，不再进 supply-chain；
//   3) 供应链/财务补上了 lanes (此前 13/14 个技能却 0 个方向)；
//   4) 裸「计划」不再作为供应链关键词；
//   5) 标签只来自可信赛道：主赛道 + (核心命中≥2 且 affinity≥主赛道 60%)。
//
// 运行: node --test tests/track-taxonomy-expansion.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti } from "./_jiti-helper.mjs";

const jiti = getJiti();
const TX = jiti("./src/lib/tech-taxonomy.ts");
const { TRACKS, getTrack, detectTracks, flattenSkillTags, primaryTrack } = TX;
const { jobRequirementFromProject } = jiti("./src/lib/job-fit.ts");

/** 生产上「总裁办主任」的真实 JD 全文 (2026-12-14 从 /opt/ai-hunter 取的 234 字) */
const JD_GENERAL_MANAGER = `岗位职责：
1、组织年度战略目标和经营计划的制订与监督执行
2、组织制度、流程体系的建立与完善，并监督执行
3、公司重要会议的组织与管理
4、商标的申请和公司重要文件、合同、档案等资料的归档管理
5、项目申报管理
6、政府、协会等对接和接待工作

任职要求：
1、本科以上学历
2、以上中大型企业总裁办管理工作经验，具政府外联和接待工作多年经验
3、具较强的组织协调沟通、人际交往、统筹计划和文字组织能力
4、具较强的制度、流程编写能力
5、性格外向，作风严谨，有魄力`;

describe("细分赛道补全 (2026-12-14)", () => {
  test("1) 新增两条赛道, 且都带 lanes", () => {
    const ids = TRACKS.map((t) => t.id);
    assert.ok(ids.includes("general-management"), "应有「行政与综合管理」赛道");
    assert.ok(ids.includes("ecommerce-ops"), "应有「电商与新媒体运营」赛道");
    for (const id of ["general-management", "ecommerce-ops"]) {
      const t = getTrack(id);
      assert.ok(t.skills.length >= 10, `${t.label} 技能数应 ≥10, 实际 ${t.skills.length}`);
      assert.ok((t.lanes || []).length >= 2, `${t.label} 至少 2 个方向, 实际 ${(t.lanes || []).length}`);
    }
  });

  test("2) 总裁办主任 判进 general-management, 不再误入 supply-chain", () => {
    const hits = detectTracks([`总裁办主任 \n ${JD_GENERAL_MANAGER}`]);
    const top = primaryTrack(hits) || hits[0];
    assert.ok(top, "应至少命中一条赛道");
    assert.equal(top.trackId, "general-management", `主赛道应为 general-management, 实际 ${top.trackId}`);
    assert.ok(top.coreHits.length >= 3, `应命中多项核心技能, 实际 ${top.coreHits.length}`);
    assert.ok(top.affinity >= 0.8, `亲和度应 ≥0.8, 实际 ${top.affinity}`);
    // 供应链不该再出现 (JD 里没有采购/仓储/关务)
    const sc = hits.find((h) => h.trackId === "supply-chain");
    assert.equal(sc, undefined, "JD 里没有采购仓储内容, 不该命中供应链");
  });

  test("3) 总裁办主任 的必备项变成综合管理能力, 不再是供应商管理", () => {
    const req = jobRequirementFromProject({ title: "总裁办主任", jdText: JD_GENERAL_MANAGER });
    assert.deepEqual(req.tracks, ["general-management"]);
    const must = req.mustSkills.join(",");
    assert.ok(!must.includes("供应商管理"), `必备项不该再有供应商管理, 实际: ${must}`);
    assert.ok(!must.includes("采购执行"), `必备项不该再有采购执行, 实际: ${must}`);
    // 必备项取自 JD 真提到的东西
    assert.ok(/经营计划|制度建设|会议管理|项目申报|政府事务|档案证照/.test(must), `必备项应覆盖 JD 实际内容, 实际: ${must}`);
  });

  test("4) 供应链与财务补上了方向 (补齐前是 0 个)", () => {
    for (const id of ["supply-chain", "finance-accounting"]) {
      const t = getTrack(id);
      assert.ok((t.lanes || []).length >= 3, `${t.label} 应有 ≥3 个方向, 实际 ${(t.lanes || []).length}`);
      // lanes 的 core 必须都是本赛道真实存在的技能名 (否则覆盖率永远算错)
      const names = new Set(t.skills.map((s) => s.name));
      for (const l of t.lanes || []) {
        for (const c of l.core) {
          assert.ok(names.has(c), `${t.label}/${l.label} 的方向技能「${c}」不在本赛道技能表里`);
        }
      }
    }
  });

  test("5) 全部赛道的 lanes 引用都合法 (防手写错名字)", () => {
    for (const t of TRACKS) {
      const names = new Set(t.skills.map((s) => s.name));
      for (const l of t.lanes || []) {
        assert.ok(l.core.length > 0, `${t.label}/${l.label} 方向不能为空`);
        const bad = l.core.filter((c) => !names.has(c));
        assert.equal(bad.length, 0, `${t.label}/${l.label} 引用了不存在的技能: ${bad.join(",")}`);
      }
    }
  });

  test("6) 裸「计划」不再是供应链关键词 (它把「经营计划」拉进采购赛道)", () => {
    const sc = getTrack("supply-chain");
    assert.ok(!sc.keywords.includes("计划"), "裸「计划」必须去掉 —— 经营计划/培训计划都会命中");
    assert.ok(sc.keywords.includes("生产计划") || sc.keywords.includes("物料计划"), "应保留有行业含义的组合词");
  });

  test("7) 标签只来自可信赛道, 不再跨四条赛道堆砌", () => {
    // 复刻候选人截图的那个人: 商务/副总背景, 简历里零散提到注册、内控、采购
    const messy = `武威项目副总兼集团商务经理
6年董事长助理经验，长期承担经营计划督办、制度流程落地与政府商务接待。
参与项目注册申报、内控规范梳理、零星采购询价、跨境展会物流对接。`;
    const hits = detectTracks([messy], "英语");
    const tags = flattenSkillTags(hits, 12);
    const tracks = new Set(tags.map((t) => t.track));
    assert.ok(tracks.size <= 2, `标签最多来自 2 条赛道, 实际 ${tracks.size}: ${[...tracks].join("/")}`);
    // 主赛道那份必须都在
    const topLabel = hits[0].label;
    const fromTop = tags.filter((t) => t.track === topLabel).length;
    assert.ok(fromTop >= 3, `主赛道「${topLabel}」应至少给出 3 个标签, 实际 ${fromTop}`);
  });

  test("8) 单点弱命中的赛道不给标签", () => {
    // 只在正文里出现一次「注册」, 不该冒出「法规注册」标签
    const hits = detectTracks(["高级商务经理\n负责展会注册与客户接待。"]);
    const tags = flattenSkillTags(hits, 12);
    assert.ok(!tags.some((t) => t.name === "法规注册"), "单点「注册」不该产出生物医药标签");
  });

  test("9) 排序: 同亲和度时, 自述技能命中多者优先 (直播运营案)", () => {
    // 实测「直播运营」: 供应链 aff=1.00 declared=3 vs 电商 aff=1.00 declared=1
    // ⇒ 供应链在前是合理的 (他简历里真有仓储/生产计划)
    // 但若电商 declared 更多, 电商必须排前
    const ecom = `直播运营
负责直播间场控、主播排期、直播复盘、千川投放、选品上新。`;
    const hits = detectTracks([ecom], "直播运营,千川,选品");
    assert.equal(hits[0].trackId, "ecommerce-ops", `主赛道应为电商, 实际 ${hits[0].trackId}`);
  });
});

describe("结构化字段全空时用简历原文兜底 (2026-12-14)", () => {
  const jiti2 = getJiti();
  const { buildTalentProfile } = jiti2("./src/lib/talent-profile.ts");

  /** 生产真实数据: 简历原文写得很清楚, 但三条工作经历 description/achievements 全空 */
  const raw = `武威项目副总兼集团商务经理
6年董事长助理经验，长期承担经营计划督办、制度流程落地与政府商务接待，
主导2个项目从0到1落地。负责公司重要会议组织、档案与证照管理、项目申报、政府与协会对接接待。`;

  const base = {
    name: "测试·商务副总",
    currentPosition: "武威项目副总兼集团商务经理",
    currentCompany: "某某医药科技有限公司",
    skills: "英语",
    rawResumeText: raw,
  };

  const emptyWorks = [
    { company: "某某医药科技有限公司", position: "武威项目副总兼集团商务经理", description: "", achievements: "" },
    { company: "某投资集团有限公司", position: "总助/董事长助理", description: "", achievements: "" },
  ];

  test("10) 经历描述全空 → 用原文兜底, 判出「行政与综合管理」", () => {
    const p = buildTalentProfile({ candidate: base, workExperiences: emptyWorks, projectExperiences: [], educations: [] });
    assert.ok(p.tracks.length > 0, "应判出赛道");
    assert.equal(p.tracks[0].label, "行政与综合管理", `主赛道应为行政与综合管理, 实际 ${p.tracks[0].label}`);
    const tags = p.skillTags.map((t) => t.name);
    assert.ok(tags.includes("经营计划"), `标签应含「经营计划」, 实际 ${tags.join("/")}`);
    assert.ok(tags.includes("政府事务") || tags.includes("项目申报"), "标签应含政府事务或项目申报");
  });

  test("11) 经历**有**描述时不吃原文 (保持 2026-11-27 那条防噪音决策)", () => {
    // 经历里只有一句无关内容, 原文里却提到「大模型微调」——不得因此判成人工智能
    const cand = { ...base, rawResumeText: "业余按教程复现大模型微调、多模态实验。" };
    const works = [
      { company: "某贸易公司", position: "销售经理", description: "负责区域渠道销售与客户维护", achievements: "" },
    ];
    const p = buildTalentProfile({ candidate: cand, workExperiences: works, projectExperiences: [], educations: [] });
    const top = p.tracks[0];
    assert.ok(!top || top.trackId !== "ai", `有结构化描述时不该因原文判成人工智能, 实际 ${top ? top.trackId : "无"}`);
  });
});
