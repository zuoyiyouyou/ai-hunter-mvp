// 人才画像 v3 · 批次 2 真实简历暴露的缺陷回归 (2026-11-27)
//
// 本文件锁住 46 份真实简历跑出来的 6 个新缺陷。每条只表达行为关系, 不写死分数。
//
// 运行: node --test tests/talent-profile-batch2.test.mjs
//
// 覆盖:
//   1. 靠公司名/关键词凑出来的赛道不得算判定成功 (海外销售总监 ≠ 新材料)
//   2. 单项核心技能不够定赛道 (HRBP 写"按教程复现微调" ≠ 人工智能)
//   3. 泛词别名不得跨领域误命中 (ERP ≠ MES, SOP ≠ 工艺工程)
//   4. 无赛道时技能覆盖/技术深度标记"不适用", 不扣分也不进完整度分母
//   5. 最近一段结束时间未知时, 新鲜度不得拿旧经历推算
//   6. managementExp 对象解析 (团队管理子指标必须能算出来)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const TP = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const TX = jiti(path.join(PROJECT_ROOT, "src/lib/tech-taxonomy.ts"));

const { buildTalentProfile } = TP;
const { detectTracks, primaryTrack } = TX;

const sub = (profile, dimKey, subKey) =>
  profile.dimensions.find((d) => d.key === dimKey)?.subs.find((s) => s.key === subKey);

describe("1. 关键词凑不出赛道", () => {
  test("公司名含「新材料」但本人是销售, 不得判为新材料赛道", () => {
    // 真实案例: 海外销售总监在「深圳市同德新材料科技有限公司」工作
    const p = buildTalentProfile({
      candidate: {
        name: "王勇刚",
        currentPosition: "海外总监",
        currentCompany: "深圳市同德新材料科技有限公司",
        totalWorkYears: 13,
        skills: ["海外销售", "渠道拓展", "展会筹划", "商务谈判"],
        techStack: "",
      },
      educations: [{ school: "", degree: "本科", major: "" }],
      workExperiences: [
        {
          company: "深圳市同德新材料科技有限公司",
          position: "外贸总监",
          startDate: "2015-04",
          endDate: "2021-07",
          description: "负责海外市场销售与代理商渠道拓展",
        },
      ],
      projectExperiences: [],
    });
    // 2026-12-01 第四十七轮: 补了「销售与市场」赛道后, 这个人的**正确**判定是销售,
    // 而不是"无法判定"。原来断言 null 是因为词表里只有技术赛道 —— 那时的 null
    // 是词表缺陷, 不是能力。现在断言两件事: 不得判成新材料 (旧缺陷), 且应判成销售。
    assert.notEqual(p.primaryTrackLabel, "新材料", "纯关键词不得定赛道");
    assert.equal(p.primaryTrackLabel, "销售与市场", "有自述销售技能时应判到销售赛道");
  });
});

describe("2. 单项核心技能不够定赛道", () => {
  test("正文提过 AI 词但自述技能是 HR 的, 不得判为人工智能赛道", () => {
    // 真实案例: HRBP 简历里写了"按教程复现微调、API调用、多模态",
    // 但本人自述技能是人力资源六大模块 —— 不能因此判成 AI 赛道
    const p = buildTalentProfile({
      candidate: {
        name: "潘会山",
        currentPosition: "HRBP（兼企划）",
        currentCompany: "广东嘉利车灯有限公司",
        totalWorkYears: 9,
        skills: ["人力资源管理", "招聘", "培训", "员工关系", "企业文化"],
        techStack: "",
        rawResumeText:
          "人力资源 招聘 培训 员工关系 大模型 训练 多模态 按教程复现模型微调 API调用 基础案例",
      },
      educations: [{ school: "", degree: "本科", major: "人力资源管理" }],
      workExperiences: [
        {
          company: "广东嘉利车灯有限公司",
          position: "HRBP",
          startDate: "2020-01",
          endDate: "至今",
          isCurrent: true,
          description: "负责招聘、培训与员工关系",
        },
      ],
      projectExperiences: [],
    });
    assert.notEqual(p.primaryTrackLabel, "人工智能", "自述技能不含 AI 技能时不得判为人工智能赛道");
  });

  test("detectTracks 用自述技能计算 declaredHits", () => {
    const hits = detectTracks(
      ["大模型 训练 多模态 微调 招聘 培训"],
      "人力资源管理; 招聘; 培训; 员工关系"
    );
    const ai = hits.find((h) => h.trackId === "ai");
    assert.ok(ai, "正文命中应产生 ai 赛道候选");
    assert.ok(ai.coreHits.length >= 1, "全文本仍会有核心命中");
    assert.equal(ai.declaredHits.length, 0, "自述技能里没有 AI 技能 ⇒ declaredHits 为 0");
    // 2026-12-01 第四十七轮: 自述技能是人力资源六大模块 ⇒ 应判为人力资源赛道。
    // 关键结论不变: **不得因为正文提过 AI 词就判成人工智能**。
    const top = primaryTrack(hits);
    assert.notEqual(top?.trackId, "ai", "自述技能不含 AI 时不得判为人工智能赛道");
    assert.equal(top?.trackId, "human-resources", "自述技能是 HR 时应判为人力资源赛道");
  });

  test("≥2 项核心技能出现在自述技术栈里的真人应能判定赛道", () => {
    const hits = detectTracks(
      ["Java 后端架构师 Spring Boot MySQL Redis Kubernetes 微服务 分库分表 高并发"],
      "Java; Spring Boot; MySQL; Redis; Kubernetes; 微服务"
    );
    const top = primaryTrack(hits);
    assert.ok(top, "应当能判定赛道");
    assert.equal(top.trackId, "software");
    assert.ok(top.declaredHits.length >= 2);
  });

  test("AI 应用岗位: 自述 LangGraph/LangChain/RAG 应判为人工智能", () => {
    const hits = detectTracks(
      ["Agent架构师 负责智能体平台建设"],
      "Python; LangGraph; LangChain; Dify; MCP; RAG; Prompt工程"
    );
    const top = primaryTrack(hits);
    assert.ok(top, "应当能判定赛道");
    assert.equal(top.trackId, "ai", "大模型应用岗位应落在人工智能赛道");
  });
});

describe("3. 泛词别名不得跨领域误命中", () => {
  test("ERP 不得算作 MES/数字化车间", () => {
    const hits = detectTracks(["财务总监 主导电商公司完成ERP系统搭建 预算管理 经营分析"]);
    const sm = hits.find((h) => h.trackId === "smart-manufacturing");
    const core = sm ? sm.coreHits : [];
    assert.ok(!core.includes("MES/数字化"), "ERP 不是制造执行系统, 不能算 MES");
  });

  test("物流/职能岗写 SOP 不得算作工艺工程", () => {
    const hits = detectTracks(["国际物流 海运 海外仓 整理优化流程，建立 SOP 及检查机制"]);
    const sm = hits.find((h) => h.trackId === "smart-manufacturing");
    const core = sm ? sm.coreHits : [];
    assert.ok(!core.includes("工艺工程"), "SOP 是通用流程文档, 不能算工艺工程");
  });

  test("简历抬头写 CV 不得算作计算机视觉", () => {
    const hits = detectTracks(["CV 个人简历 求职意向 出纳 会计"]);
    assert.ok(!hits.some((h) => h.trackId === "ai"), "CV=简历, 不是计算机视觉");
  });
});

describe("4. 技能类指标: 有赛道才计分, 无赛道标为不适用", () => {
  // 2026-12-01 第四十七轮: 补了通用职能赛道后, 「财务经理」不再是"无赛道"。
  // 原来的断言 (skill_coverage = null) 记录的是"词表只覆盖技术岗"这个缺陷,
  // 现在财务简历应该正常拿到技能覆盖分; 真正无赛道的情形用教师岗来验证。
  const finance = buildTalentProfile({
    candidate: {
      currentPosition: "财务经理",
      totalWorkYears: 10,
      skills: ["预算管理", "成本核算", "财务分析", "税务申报", "内控合规"],
      techStack: "",
    },
    educations: [{ school: "", degree: "本科", major: "会计学" }],
    workExperiences: [
      { company: "某公司", position: "财务经理", startDate: "2016-01", endDate: "至今", isCurrent: true },
      { company: "某公司", position: "会计", startDate: "2013-01", endDate: "2015-12" },
    ],
    projectExperiences: [],
  });

  const teacher = buildTalentProfile({
    candidate: {
      currentPosition: "中学语文教师",
      totalWorkYears: 8,
      skills: ["语文教学", "班主任", "备课", "教研"],
      techStack: "",
    },
    educations: [{ school: "某师范大学", degree: "本科", major: "汉语言文学" }],
    workExperiences: [
      { company: "某中学", position: "语文教师", startDate: "2017-09", endDate: "至今", isCurrent: true },
    ],
    projectExperiences: [],
  });

  test("财务简历应判定为财务赛道, 技能覆盖正常计分", () => {
    assert.equal(finance.primaryTrackLabel, "财务与会计");
    const sc = sub(finance, "expertise", "skill_coverage");
    assert.equal(typeof sc.score, "number", "有赛道时技能覆盖必须计分");
    assert.equal(sc.optional, false);
  });

  test("确实没有对口赛道时 (教师), 技能覆盖标为不适用且不扣分", () => {
    assert.equal(teacher.primaryTrackLabel, null, "词表未覆盖的岗位应如实返回未判定");
    const sc = sub(teacher, "expertise", "skill_coverage");
    assert.equal(sc.score, null, "无赛道时技能覆盖不计分");
    assert.equal(sc.optional, true, "「不适用」必须标记 optional");
  });

  test("「不适用」不得把专业能力维度打成空", () => {
    const ex = teacher.dimensions.find((d) => d.key === "expertise");
    assert.notEqual(ex.score, null, "技能指标不适用时, 维度仍应基于其余指标给分");
  });
});

describe("5. 新鲜度不得用旧经历推算", () => {
  test("最近一段结束时间未知时, 新鲜度应为缺失", () => {
    const p = buildTalentProfile({
      candidate: { currentPosition: "海外总监", totalWorkYears: 13 },
      educations: [{ school: "", degree: "本科", major: "" }],
      workExperiences: [
        { company: "A", position: "外贸总监", startDate: "2015-04", endDate: "2021-07" },
        // 最近一段没有结束时间, 也没标在职
        { company: "B", position: "海外总监", startDate: "2021-08", endDate: null, isCurrent: false },
      ],
      projectExperiences: [],
    });
    const f = sub(p, "growth", "freshness");
    assert.equal(f.score, null, "最近一段结束时间未知 ⇒ 新鲜度未知, 不能按 2021 年推算成「离职 5 年」");
  });

  test("标了在职的应能算出新鲜度", () => {
    const p = buildTalentProfile({
      candidate: { currentPosition: "架构师", totalWorkYears: 8 },
      educations: [{ school: "", degree: "本科", major: "计算机" }],
      workExperiences: [
        { company: "A", position: "开发", startDate: "2016-01", endDate: "2020-12" },
        { company: "B", position: "架构师", startDate: "2021-01", endDate: "至今", isCurrent: true },
      ],
      projectExperiences: [],
    });
    const f = sub(p, "growth", "freshness");
    assert.equal(f.score, 82, "当前在职应为封顶后的 82 分 (原实现给 95)");
  });
});

describe("6. managementExp 对象解析", () => {
  test("JSON 字符串形式的管理经验应算出团队管理分", () => {
    const p = buildTalentProfile({
      candidate: {
        currentPosition: "生产经理",
        totalWorkYears: 15,
        managementExp: JSON.stringify({ total_years: 6, max_team_size: 27, current_team_size: 15 }),
      },
      educations: [{ school: "", degree: "本科", major: "机械" }],
      workExperiences: [{ company: "A", position: "生产经理", startDate: "2010-01", endDate: "至今", isCurrent: true }],
      projectExperiences: [],
    });
    const m = sub(p, "expertise", "management");
    assert.notEqual(m.score, null, "写了团队规模就必须算得出来");
    assert.ok(m.score >= 80, "27 人团队应落在高分段");
  });

  test("全 null 的管理经验对象应视为缺失", () => {
    const p = buildTalentProfile({
      candidate: {
        currentPosition: "专员",
        totalWorkYears: 3,
        managementExp: JSON.stringify({ total_years: null, max_team_size: null, current_team_size: null }),
      },
      educations: [{ school: "", degree: "本科", major: "管理" }],
      workExperiences: [{ company: "A", position: "专员", startDate: "2020-01", endDate: "至今", isCurrent: true }],
      projectExperiences: [],
    });
    const m = sub(p, "expertise", "management");
    if (m) assert.equal(m.score, null, "全 null 不得当成「有管理经验」");
  });
});
