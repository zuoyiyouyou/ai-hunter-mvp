// 人才画像 v3 四维引擎单测 (2026-11-27)
//
// 覆盖:
//   1. 完整画像: 四维都有分 + 赛道识别 + 标签
//   2. 空数据降级: 不抛 / overall null / NA 级
//   3. 细分赛道差异化: AI vs 新材料 判定不串
//   4. 脏数据容错: 非法日期 / 乱码字段
//   5. 学历 / 稳定性 / 晋升斜率 / 红线 的单调性
//   6. 兼容层 candidate-match 映射
//
// 运行: node --test tests/talent-profile.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const TP = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const TX = jiti(path.join(PROJECT_ROOT, "src/lib/tech-taxonomy.ts"));
const CM = jiti(path.join(PROJECT_ROOT, "src/lib/candidate-match.ts"));

const {
  buildTalentProfile,
  emptyProfile,
  parseFlexDate,
  rankOf,
  quantificationDensity,
  DIMENSION_WEIGHTS,
} = TP;
const { detectTracks, primaryTrack, flattenSkillTags, trackFromMajor } = TX;
const { matchFromTalentProfile, computeMatch } = CM;

// ---------- 样例数据 ----------

const aiCandidate = {
  candidate: {
    name: "维护者",
    currentCompany: "某 AI 科技公司",
    currentPosition: "算法专家",
    currentLevel: "P7",
    totalWorkYears: 8,
    skills: "Python, PyTorch, Transformer, vLLM, RAG",
    techStack: "Python,PyTorch,CUDA,TensorRT",
    industryExp: "人工智能 8 年",
    softSkillsSignals: "跨部门协作, 技术布道, mentor 带人",
    potentialSignals: "从 0 到 1 搭建推理平台, 自研调度, 国产替代",
    redFlagSignals: "",
    certifications: "专利 2 项, CVPR 论文 1 篇",
    rawResumeText:
      "主导搭建大模型推理平台, 从 0 到 1 自研集群调度, 支撑 3000 QPS, 延迟降低 40%; 高并发大促保障; 申请专利 2 项",
  },
  educations: [
    { school: "某 985 大学", degree: "硕士", major: "计算机科学与技术", schoolTier: "985" },
  ],
  workExperiences: [
    {
      company: "A 公司",
      position: "算法工程师",
      startDate: "2018-07",
      endDate: "2021-06",
      description: "推荐系统召回与排序",
      achievements: "CTR 提升 12%",
    },
    {
      company: "B 公司",
      position: "高级算法工程师",
      startDate: "2021-07",
      endDate: "2023-05",
      description: "模型训练与推理优化",
      achievements: "训练耗时下降 30%",
    },
    {
      company: "C 公司",
      position: "算法专家",
      startDate: "2023-06",
      isCurrent: true,
      description: "大模型推理平台",
      achievements: "支撑 3000 QPS, 成本下降 25%",
    },
  ],
  projectExperiences: [
    {
      name: "大模型推理平台",
      role: "主导",
      startDate: "2023-06",
      isCurrent: true,
      description: "从 0 到 1 搭建",
      achievements: "3000 QPS, 延迟降低 40%",
      techStack: "vLLM,TensorRT,K8s",
      teamSize: 8,
    },
    {
      name: "推荐系统重构",
      role: "负责",
      startDate: "2021-07",
      endDate: "2022-12",
      achievements: "CTR +12%, 收入 +8%",
      techStack: "PyTorch,Spark",
      teamSize: 5,
    },
  ],
  assessment: {
    skillMatchScore: 88,
    techDepthScore: 85,
    potentialScore: 82,
    traitScore: 80,
    hardPassRate: 90,
  },
};

const materialCandidate = {
  candidate: {
    name: "材料候选人",
    currentPosition: "材料研发工程师",
    totalWorkYears: 5,
    skills: "SEM, XRD, 配方开发",
    rawResumeText: "负责正极材料配方开发与中试放大, 使用 SEM/XRD 做材料表征, 完成量产导入",
  },
  educations: [{ school: "某 211 大学", degree: "硕士", major: "材料科学与工程", schoolTier: "211" }],
  workExperiences: [
    { company: "某新材料公司", position: "研发工程师", startDate: "2021-03", isCurrent: true },
  ],
  projectExperiences: [],
  assessment: null,
};

// ---------- 1. 完整画像 ----------

describe("四维画像 · 完整数据", () => {
  const p = buildTalentProfile(aiCandidate);

  test("四维全部有分, 权重和为 1", () => {
    assert.equal(p.dimensions.length, 4);
    const total = p.dimensions.reduce((s, d) => s + d.weight, 0);
    assert.ok(Math.abs(total - 1) < 1e-9, `权重和应为 1, 实际 ${total}`);
    for (const d of p.dimensions) {
      assert.notEqual(d.score, null, `${d.label} 应有分数`);
      assert.ok(d.score >= 0 && d.score <= 100, `${d.label} 分数应在 0-100`);
    }
  });

  test("综合分有值且落在 0-100, 等级不是 NA", () => {
    assert.notEqual(p.overall, null);
    assert.ok(p.overall > 0 && p.overall <= 100);
    assert.notEqual(p.level, "NA");
    assert.ok(p.completeness > 0.7, `完整数据完整度应 > 0.7, 实际 ${p.completeness}`);
  });

  test("赛道判定为人工智能, 核心技能命中", () => {
    assert.equal(p.primaryTrack, "ai");
    assert.equal(p.primaryTrackLabel, "人工智能");
    const core = p.skillTags.filter((t) => t.tier === "core").map((t) => t.name);
    assert.ok(core.includes("Python"), "应命中 Python");
    assert.ok(core.includes("PyTorch"), "应命中 PyTorch");
    assert.ok(core.includes("Transformer"), "应命中 Transformer");
  });

  test("成长曲线: 有 3 个点, 晋升 2 次, 斜率为正", () => {
    assert.equal(p.growth.points.length, 3);
    assert.equal(p.growth.promotions, 2);
    assert.notEqual(p.growth.slope, null);
    assert.ok(p.growth.slope > 0, `斜率应为正, 实际 ${p.growth.slope}`);
    assert.ok(p.growth.avgTenure > 2 && p.growth.avgTenure < 4);
  });

  test("子指标带来源标记, missing 的 score 必须为 null", () => {
    for (const d of p.dimensions) {
      for (const s of d.subs) {
        if (s.source === "missing") assert.equal(s.score, null, `${s.label} 缺数据不应有分`);
        else assert.notEqual(s.score, null, `${s.label} 有来源应有分`);
      }
    }
  });

  test("summary 与 nextActions 非空", () => {
    assert.ok(p.summary.length > 10);
    assert.ok(p.nextActions.length >= 1);
  });
});

// ---------- 2. 空数据降级 ----------

describe("四维画像 · 空数据降级", () => {
  test("只给姓名不抛错, 综合分为 null, 等级 NA", () => {
    const p = buildTalentProfile({ candidate: { name: "空白" } });
    assert.equal(p.overall, null);
    assert.equal(p.level, "NA");
    assert.equal(p.completeness, 0);
    assert.ok(p.gaps.length > 0);
  });

  test("emptyProfile() 不抛错并返回 NA", () => {
    const p = emptyProfile();
    assert.equal(p.level, "NA");
    assert.equal(p.overall, null);
  });

  test("完全空对象也不抛错", () => {
    assert.doesNotThrow(() => buildTalentProfile({ candidate: {} }));
  });
});

// ---------- 3. 赛道差异化 ----------

describe("细分赛道差异化", () => {
  test("材料简历判定为新材料, 不误判为人工智能", () => {
    const p = buildTalentProfile(materialCandidate);
    assert.equal(p.primaryTrack, "new-material");
    const names = p.skillTags.map((t) => t.name);
    assert.ok(names.includes("材料表征"), "应命中材料表征");
    assert.ok(!names.includes("PyTorch"), "不应出现 AI 技能");
  });

  test("AI 简历不误判为新材料", () => {
    const hits = detectTracks([aiCandidate.candidate.rawResumeText + aiCandidate.candidate.skills]);
    assert.equal(primaryTrack(hits).trackId, "ai");
  });

  test("同义词归一: torch / pytorch / pytorch2.0 只算一个标签", () => {
    const hits = detectTracks(["pytorch torch pytorch2.0 torchscript"]);
    const ai = hits.find((h) => h.trackId === "ai");
    assert.ok(ai);
    assert.equal(ai.coreHits.filter((n) => n === "PyTorch").length, 1);
  });

  test("短缩写不误命中: 独立 ic 才判定半导体", () => {
    const withIc = detectTracks(["负责 IC 设计与版图"]);
    assert.ok(withIc.some((h) => h.trackId === "semiconductor"));
    const withoutIc = detectTracks(["擅长 basic 与 magic 玩法"]);
    assert.ok(!withoutIc.some((h) => h.trackId === "semiconductor" && h.coreHits.length > 0));
  });

  test("专业名可推断赛道 (无技能数据时降级路径)", () => {
    assert.equal(trackFromMajor("材料科学与工程"), "new-material");
    assert.equal(trackFromMajor("计算机科学与技术"), "ai");
    // 2026-12-01 第四十七轮: 补了通用职能赛道后, 会计学应判到「财务与会计」,
    // 不再返回 null (原先技术赛道表里没有财务, 只能放弃判定)
    assert.equal(trackFromMajor("会计学"), "finance-accounting");
    assert.equal(trackFromMajor("人力资源管理"), "human-resources");
    // 完全不对口的专业仍然不硬凑
    assert.equal(trackFromMajor("音乐表演"), null);
  });

  test("标签先核心后加分", () => {
    const tags = flattenSkillTags(detectTracks([aiCandidate.candidate.rawResumeText]), 6);
    const firstBonus = tags.findIndex((t) => t.tier === "bonus");
    const lastCore = tags.map((t) => t.tier).lastIndexOf("core");
    if (firstBonus >= 0 && lastCore >= 0) assert.ok(lastCore < firstBonus);
  });

  test("回归: 前端架构师不会被误判为新能源 (2026-11-27 真实库实测)", () => {
    // 根因: "组件" 曾是新能源关键词, "ems" 曾子串命中 "systems"
    const p = buildTalentProfile({
      candidate: {
        name: "李婷",
        currentPosition: "前端架构师",
        currentLevel: "P7",
        skills: "React, Vue, TypeScript",
        techStack: "React,Vue,Webpack",
        rawResumeText: "负责前端组件化建设与通用组件库封装, 主导微前端架构, 性能优化与监控体系搭建",
      },
      educations: [{ school: "某 211 大学", degree: "本科", major: "计算机科学与技术" }],
    });
    assert.notEqual(p.primaryTrack, "new-energy", "前端不应判为新能源");
    assert.notEqual(p.primaryTrack, "semiconductor", "前端组件封装不应判为半导体");
    assert.equal(p.primaryTrack, "software");
  });

  test("回归: 关键词须整词命中, 不被子串误触发", () => {
    const hits = detectTracks(["we build scalable systems and topics around best practices"]);
    const energy = hits.find((h) => h.trackId === "new-energy");
    assert.ok(!energy || energy.coreHits.length === 0, "systems/topics 不应命中 ems/pcs");
  });

  test("可选指标缺失不判为数据不足", () => {
    const p = buildTalentProfile({
      candidate: {
        name: "无管理经验",
        currentPosition: "后端工程师",
        totalWorkYears: 4,
        skills: "Java, MySQL, Redis",
        rawResumeText: "负责订单服务开发, 缓存优化, 接口响应时间降低 30%",
      },
      educations: [{ school: "某大学", degree: "本科", major: "软件工程" }],
    });
    // 无团队管理 / 无专利 / 无 LLM 评分都属正常, 不应被判为"数据不足"
    assert.ok(p.completeness >= 0.38, `完整度应 >= 0.38, 实际 ${p.completeness}`);
    assert.notEqual(p.overall, null, "应能出综合分");
    const optionalMissing = p.gaps.filter((g) => /团队管理|研发成果|文化契合|赛道迁移/.test(g));
    assert.equal(optionalMissing.length, 0, "可选指标缺失不应进数据缺口清单");
  });
});

// ---------- 4. 脏数据容错 ----------

describe("脏数据容错", () => {
  test("非法日期不抛错, 无法解析的经历被忽略", () => {
    const p = buildTalentProfile({
      candidate: { name: "脏数据" },
      workExperiences: [
        { company: "X", position: "工程师", startDate: "abcd", endDate: "????" },
        { company: "Y", position: "工程师", startDate: "2019年3月", endDate: "2021.6" },
      ],
    });
    assert.equal(p.growth.points.length, 1);
    assert.ok(p.growth.avgTenure !== null && p.growth.avgTenure > 2);
  });

  test("redFlagSignals 为 JSON 数组时能解析并扣分", () => {
    const withFlag = buildTalentProfile({
      candidate: {
        name: "有红线",
        redFlagSignals: JSON.stringify(["频繁跳槽", "空窗期长"]),
        totalWorkYears: 5,
      },
      workExperiences: [{ company: "A", position: "工程师", startDate: "2020-01", isCurrent: true }],
    });
    // 第五十轮: 红线改成风险清单条目, 不再产出"红线检查 XX 分"
    const traits = withFlag.dimensions.find((d) => d.key === "traits");
    assert.equal(traits.subs.find((s) => s.key === "red_flag"), undefined, "红线不应再是能力分子指标");
    assert.ok(withFlag.risks.some((r) => r.includes("风险信号 2 项")), `风险清单应含红线, 实际 ${withFlag.risks.join(" | ")}`);
  });

  test("NaN / 负数年限不产生非法分数", () => {
    const p = buildTalentProfile({ candidate: { name: "X", totalWorkYears: NaN } });
    for (const d of p.dimensions) {
      if (d.score !== null) assert.ok(d.score >= 0 && d.score <= 100);
    }
  });

  test("回归: 空 JSON 容器不算有数据 (2026-11-27 真实简历实测)", () => {
    // 生产解析器 LLM 失败时会写 "[]"/"{}" 占位, 曾被当成有数据 ⇒ 基础条件人人 72 分
    const p = buildTalentProfile({
      candidate: {
        name: "空容器",
        currentPosition: "算法工程师",
        industryExp: "{}",
        managementExp: "{}",
        softSkillsSignals: "[]",
        potentialSignals: "[]",
        redFlagSignals: "[]",
        careerTimeline: "[]",
        companyTierHistory: "[]",
        businessFocus: "[]",
        careerGaps: "[]",
        skills: "[]",
        techStack: "[]",
        rawResumeText: "负责算法开发",
      },
    });
    const f = p.dimensions.find((d) => d.key === "foundation");
    const t = p.dimensions.find((d) => d.key === "traits");
    assert.equal(f.score, null, "基础条件不应有分");
    assert.equal(t.score, null, "职业特质不应有分");
    assert.ok(!JSON.stringify(p).includes('"[]"'), "不应出现空容器脏标签");
    // 管理经验不该被标成"实测 68"
    for (const d of p.dimensions) {
      for (const s of d.subs) {
        assert.ok(!(s.key === "management" && s.source === "measured"), "空管理经验不应标为实测");
      }
    }
  });

  test("回归: 单个可选子指标不能撑起整个维度", () => {
    // "赛道迁移"是可选指标, 不能单独把成长潜力撑到 90 分
    const p = buildTalentProfile({
      candidate: {
        name: "跨赛道",
        rawResumeText: "做过大模型算法, 也做过正极材料配方与中试放大, 还做过芯片版图设计",
      },
    });
    const g = p.dimensions.find((d) => d.key === "growth");
    assert.equal(g.score, null, "成长潜力不应只由赛道迁移撑起");
  });

  test("回归: 只有 1 个维度有分时不出综合分", () => {
    // 仅有原文时专业能力可算, 但基础条件/特质/成长都缺 ⇒ 不能把专业能力分当总分
    const p = buildTalentProfile({
      candidate: {
        name: "只有原文",
        rawResumeText:
          "主导大模型推理平台建设, Python/PyTorch/vLLM/TensorRT, 支撑 3000 QPS, 延迟降低 40%, 申请专利 2 项",
      },
    });
    const available = p.dimensions.filter((d) => d.score !== null).length;
    assert.ok(available <= 1, `应只有 <=1 个维度可算, 实际 ${available}`);
    assert.equal(p.overall, null, "单维度不应出综合分");
    assert.equal(p.level, "NA");
  });

  test("回归: JSON 数组形式的列表字段不产生脏标签", () => {
    // 生产解析器把 softSkillsSignals 等存成 '["跨部门协作","技术布道"]'
    const p = buildTalentProfile({
      candidate: {
        name: "JSON 字段",
        currentPosition: "算法工程师",
        totalWorkYears: 5,
        skills: '["Python","PyTorch","Transformer"]',
        techStack: '["PyTorch","TensorRT"]',
        softSkillsSignals: '["跨部门协作","技术布道","mentor 带人"]',
        redFlagSignals: '["频繁跳槽"]',
        rawResumeText: "负责模型训练与推理优化",
      },
      educations: [{ school: "某大学", degree: "硕士", major: "计算机" }],
      workExperiences: [{ company: "A", position: "算法工程师", startDate: "2020-01", isCurrent: true }],
    });
    const all = JSON.stringify(p);
    assert.ok(!all.includes('"[\\"'), "标签里不应出现 JSON 片段");
    assert.ok(!all.includes('\\"跨部门协作'), "标签应已去 JSON 包装");
    const traits = p.dimensions.find((d) => d.key === "traits");
    assert.ok(traits.tags.includes("跨部门协作"), `标签应含跨部门协作, 实际 ${traits.tags.join(",")}`);
    const red = traits.subs.find((s) => s.key === "red_flag");
    assert.equal(red, undefined, "红线不再产出子指标 (第五十轮)");
    assert.ok(p.risks.some((r) => /风险信号 \d+ 项/.test(r)), "JSON 数组红线应进风险清单");
  });
});

// ---------- 5. 单调性 / 口径 ----------

describe("口径单调性", () => {
  test("博士基础条件高于大专", () => {
    const phd = buildTalentProfile({
      candidate: { name: "博士", totalWorkYears: 6 },
      educations: [{ school: "某大学", degree: "博士", major: "材料", schoolTier: "985" }],
    });
    const college = buildTalentProfile({
      candidate: { name: "大专", totalWorkYears: 6 },
      educations: [{ school: "某学院", degree: "大专", major: "材料", schoolTier: "其他" }],
    });
    const f1 = phd.dimensions.find((d) => d.key === "foundation").score;
    const f2 = college.dimensions.find((d) => d.key === "foundation").score;
    assert.ok(f1 > f2, `博士(${f1}) 应高于大专(${f2})`);
  });

  test("平均司龄长的候选人稳定性分更高", () => {
    const longStay = buildTalentProfile({
      candidate: { name: "稳定" },
      workExperiences: [
        { company: "A", position: "工程师", startDate: "2014-01", endDate: "2019-01" },
        { company: "B", position: "高级工程师", startDate: "2019-02", endDate: "2024-02" },
      ],
    });
    const jobHopper = buildTalentProfile({
      candidate: { name: "跳槽" },
      workExperiences: [
        { company: "A", position: "工程师", startDate: "2023-01", endDate: "2023-10" },
        { company: "B", position: "工程师", startDate: "2023-11", endDate: "2024-08" },
        { company: "C", position: "工程师", startDate: "2024-09", endDate: "2025-06" },
      ],
    });
    const s1 = longStay.dimensions.find((d) => d.key === "traits").subs.find((s) => s.key === "stability");
    const s2 = jobHopper.dimensions.find((d) => d.key === "traits").subs.find((s) => s.key === "stability");
    assert.ok(s1.score > s2.score, `稳定(${s1.score}) 应高于跳槽(${s2.score})`);
  });

  test("数据完整度: 完整 > 稀疏", () => {
    const full = buildTalentProfile(aiCandidate);
    const sparse = buildTalentProfile({ candidate: { name: "稀疏", totalWorkYears: 3 } });
    assert.ok(full.completeness > sparse.completeness);
  });

  test("量化密度: 有数字的文本 > 纯描述文本", () => {
    assert.ok(quantificationDensity("延迟降低 40%, 支撑 3000 QPS") > quantificationDensity("负责平台建设"));
  });
});

// ---------- 6. 工具函数 ----------

describe("工具函数", () => {
  test("parseFlexDate 支持多种格式", () => {
    for (const s of ["2020-01", "2020.01", "2020/1", "2020年1月", "2020"]) {
      const d = parseFlexDate(s);
      assert.ok(d, `${s} 应可解析`);
      assert.equal(d.getFullYear(), 2020);
    }
    assert.equal(parseFlexDate("abcd"), null);
    assert.equal(parseFlexDate(""), null);
    assert.ok(parseFlexDate("至今") instanceof Date);
  });

  test("rankOf 职级映射", () => {
    assert.equal(rankOf("实习生").rank, 0);
    assert.equal(rankOf("后端工程师").rank, 1);
    assert.equal(rankOf("高级后端工程师").rank, 2);
    assert.equal(rankOf("技术专家").rank, 4);
    assert.equal(rankOf("技术总监").rank, 5);
    assert.equal(rankOf("CTO").rank, 6);
  });
});

// ---------- 7. 兼容层 ----------

describe("兼容层 candidate-match", () => {
  test("matchFromTalentProfile 保留旧形状且分数来自画像", () => {
    const p = buildTalentProfile(aiCandidate);
    const m = matchFromTalentProfile(p);
    assert.equal(m.total, p.overall);
    assert.equal(m.level, p.level);
    assert.equal(m.dimensions.length, 4);
    assert.ok(m.levelColor.startsWith("var(--"));
  });

  test("无画像数据时 computeMatch 返回数据不足, 不编造分数", () => {
    const m = computeMatch({ name: "X" });
    assert.equal(m.total, null);
    assert.equal(m.level, "NA");
    assert.equal(m.dimensions.length, 0);
    assert.ok(m.summary.includes("未提供四维画像数据"));
  });
});
