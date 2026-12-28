// 人才画像 v3 · 算法缺陷回归校准 (2026-11-27)
//
// 本文件锁住一批**已修掉的真实缺陷**, 防止并发重构时回退。
// 每条断言只表达行为关系 (范围/大小/相等), 不写死具体分数。
//
// 运行: node --test tests/talent-profile-calibration.test.mjs
//
// 覆盖:
//   1. 院校简称不得子串误判 (school-tier 白名单)
//   2. 证据强度分层 (关键词推断 vs 结构化硬事实)
//   3. 小样本不得出高比例 (Laplace 收缩)
//   4. 当前在职不得拿 95 (新鲜度封顶)
//   5. 跨赛道多 ≠ 迁移能力强
//   6. 技能覆盖不得只数词表 (按最佳方向算覆盖率)
//   7. 技术深度不得只数条数 (结构证据优先)
//   8. 空容器字段不参与打分 ("{}" / "[]")
//   9. 维度分不虚高
//  10. 子指标强度与来源一致

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const TP = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const ST = jiti(path.join(PROJECT_ROOT, "src/lib/school-tier.ts"));
const TX = jiti(path.join(PROJECT_ROOT, "src/lib/tech-taxonomy.ts"));

const { buildTalentProfile } = TP;
const { schoolTierScore } = ST;
const { detectTracks } = TX;

// ---------- 小工具 ----------

function dim(p, key) {
  return p.dimensions.find((d) => d.key === key) ?? null;
}

function subOf(p, dimKey, subKey) {
  return dim(p, dimKey)?.subs.find((s) => s.key === subKey) ?? null;
}

/** 断言子指标存在且可读, 返回它 (不存在时带上下文报错) */
function requireSub(p, dimKey, subKey) {
  const s = subOf(p, dimKey, subKey);
  assert.ok(s, `${dimKey}.${subKey} 子指标应存在, 实际 subs = ${(dim(p, dimKey)?.subs || []).map((x) => x.key).join(",")}`);
  return s;
}

function aiWork(company, position, start, end, desc, isCurrent = false) {
  return { company, position, startDate: start, endDate: end, description: desc, isCurrent };
}

// ---------- 1. 院校简称不得子串误判 ----------

describe("院校层次 · 简称子串回归", () => {
  test("中南大学是 985 且明显低于 C9 档", () => {
    const r = schoolTierScore("中南大学");
    assert.ok(r, "应能判定院校层次");
    assert.equal(r.tier, "985", `中南大学应为 985, 实际 ${r.tier} (matched=${r.matched})`);
    assert.ok(r.score < 94, `中南大学分数应 < 94, 实际 ${r.score}`);
  });

  test("东北大学不得被判为 C9", () => {
    const r = schoolTierScore("东北大学");
    assert.ok(r);
    assert.notEqual(r.tier, "C9", `东北大学不应是 C9, 实际 ${r.tier} (matched=${r.matched})`);
  });

  test("清华大学确为 C9", () => {
    const r = schoolTierScore("清华大学");
    assert.ok(r);
    assert.equal(r.tier, "C9", `清华大学应为 C9, 实际 ${r.tier}`);
  });

  test("西安电子科技大学不得被子串抢匹配成 985", () => {
    const r = schoolTierScore("西安电子科技大学");
    assert.ok(r);
    assert.equal(r.tier, "211/双一流", `应为 211/双一流, 实际 ${r.tier} (matched=${r.matched})`);
  });

  test("浙江工业大学是普通本科且分数不超过 66", () => {
    const r = schoolTierScore("浙江工业大学");
    assert.ok(r);
    assert.equal(r.tier, "普通本科", `应为普通本科, 实际 ${r.tier} (matched=${r.matched})`);
    assert.ok(r.score <= 66, `普通本科分数应 <= 66, 实际 ${r.score}`);
  });

  test("院校信息为空时返回 null", () => {
    assert.equal(schoolTierScore(""), null);
    assert.equal(schoolTierScore(null), null);
    assert.equal(schoolTierScore(undefined), null);
  });
});

// ---------- 2. 证据强度分层 ----------

describe("证据强度 · 关键词推断不得等同硬事实", () => {
  // 只有关键词型证据: 技术栈堆满 + 软技能堆满, 但无学历/工作/项目
  const keywordOnly = {
    candidate: {
      name: "关键词型",
      currentPosition: "算法工程师",
      totalWorkYears: 6,
      skills: "Python, PyTorch, Transformer, vLLM, TensorRT, RAG, CUDA, 分布式训练, 大模型微调, 推理优化, MLOps, 多模态, 推荐系统",
      techStack: "Python,PyTorch,CUDA,TensorRT,vLLM,K8s,Docker,Spark",
      softSkillsSignals: "跨部门协作, 沟通, mentor 带人, 技术布道",
      rawResumeText: "负责大模型推理与训练优化",
    },
  };

  test("纯关键词型画像的技术深度被证据强度打折 (score 不得偏高, strength < 0.7)", () => {
    const p = buildTalentProfile(keywordOnly);
    const s = requireSub(p, "expertise", "tech_depth");
    assert.notEqual(s.raw, null, "有技术栈时应能算出 raw");
    assert.notEqual(s.score, null, "有技术栈时应有最终分");
    // 2026-11-29 改断言。原来是 `score < raw`, 前提是 raw 一定高于中性 60。
    // 现在技术深度只看"项目里的主导率", 只有技能清单、没有任何项目的人 raw 会被压到 62 以下,
    // 而收缩公式 60 + (raw-60)×strength 对低于 60 的 raw 是往上拉 —— `score < raw` 不再成立,
    // 但方向是对的: 52 分往上收到 56, 仍然远低于"有主导项目"的人 (70+)。本测试要的是后者。
    assert.ok(s.score < 65, `只有关键词、无项目的人技术深度不该到 65 分, 实际 ${s.score}`);
    assert.ok(s.strength < 0.7, `关键词推断的证据强度应 < 0.7, 实际 ${s.strength}`);
  });

  test("同样一堆技能, 有主导项目的人技术深度明显更高", () => {
    const p = buildTalentProfile({
      ...keywordOnly,
      projectExperiences: [
        { name: "推理引擎", role: "技术负责人", description: "主导架构设计与推理加速", achievements: "延迟下降 40%" },
        { name: "训练平台", role: "技术负责人", description: "主导分布式训练框架", achievements: "吞吐提升 2 倍" },
        { name: "RAG 服务", role: "核心开发", description: "负责检索链路优化", achievements: "" },
      ],
    });
    const withProj = requireSub(p, "expertise", "tech_depth");
    const noProj = requireSub(buildTalentProfile(keywordOnly), "expertise", "tech_depth");
    assert.ok(
      withProj.score > noProj.score + 8,
      `有主导项目应明显更高: ${withProj.score} vs ${noProj.score}`
    );
  });

  test("硕士 + 985 的学历类子指标强度 >= 0.9", () => {
    const p = buildTalentProfile({
      candidate: { name: "硬事实", totalWorkYears: 8 },
      educations: [{ school: "清华大学", degree: "硕士", major: "计算机科学与技术", schoolTier: "985" }],
    });
    const degree = requireSub(p, "foundation", "degree");
    const school = requireSub(p, "foundation", "school_tier");
    assert.ok(degree.strength >= 0.9, `学历证据强度应 >= 0.9, 实际 ${degree.strength}`);
    assert.ok(school.strength >= 0.9, `院校证据强度应 >= 0.9, 实际 ${school.strength}`);
  });
});

// ---------- 3. 小样本不得出高比例 ----------

describe("小样本收缩 · 1 段同赛道不得给近似满分", () => {
  const single = {
    candidate: { name: "单段", skills: "Python, PyTorch, Transformer", techStack: "PyTorch,vLLM", industryExp: "人工智能" },
    workExperiences: [aiWork("A 公司", "算法工程师", "2022-01", null, "PyTorch 模型训练与推理优化", true)],
  };
  const triple = {
    candidate: { name: "三段", skills: "Python, PyTorch, Transformer", techStack: "PyTorch,vLLM", industryExp: "人工智能" },
    workExperiences: [
      aiWork("A 公司", "算法工程师", "2018-01", "2021-01", "PyTorch 推荐模型训练与召回"),
      aiWork("B 公司", "高级算法工程师", "2021-02", "2023-01", "Transformer 大模型训练"),
      aiWork("C 公司", "算法专家", "2023-02", null, "vLLM 推理优化与部署", true),
    ],
  };

  test("1/1 段同赛道经历的行业连续性 raw 不得 >= 90", () => {
    const p = buildTalentProfile(single);
    const s = requireSub(p, "foundation", "industry_continuity");
    assert.notEqual(s.raw, null);
    assert.ok(s.raw < 90, `1 段同赛道不应判接近满分, 实际 raw=${s.raw} (${s.evidence})`);
  });

  test("3 段同赛道的行业连续性明显高于 1 段", () => {
    const one = requireSub(buildTalentProfile(single), "foundation", "industry_continuity");
    const three = requireSub(buildTalentProfile(triple), "foundation", "industry_continuity");
    assert.notEqual(one.raw, null);
    assert.notEqual(three.raw, null);
    assert.ok(
      three.raw > one.raw,
      `3 段同赛道 (${three.raw}) 应明显高于 1 段 (${one.raw})`
    );
  });
});

// ---------- 4. 当前在职不得拿 95 ----------

describe("活跃新鲜度 · 当前在职不得等同满分", () => {
  test("isCurrent 经历的 freshness raw 不得超过 85", () => {
    const p = buildTalentProfile({
      candidate: { name: "在职", skills: "Python, PyTorch", techStack: "PyTorch", industryExp: "人工智能" },
      workExperiences: [aiWork("A 公司", "算法工程师", "2023-01", null, "大模型训练与推理", true)],
    });
    const s = requireSub(p, "growth", "freshness");
    assert.notEqual(s.raw, null, "当前在职应能算出新鲜度");
    assert.ok(s.raw <= 85, `当前在职不应拿满级分, 实际 raw=${s.raw} (${s.evidence})`);
  });
});

// ---------- 5. 跨赛道多 ≠ 迁移能力强 ----------

describe("赛道迁移 · 数量多不等于能力强", () => {
  // 注: 2026-11-27 起赛道判定只吃结构化字段 (不再看 rawResumeText),
  // 所以这里把跨赛道证据写在 workExperiences 里, 这才是真实简历的形态。
  const fourTracks = {
    candidate: { name: "跨四赛道", totalWorkYears: 12 },
    workExperiences: [
      {
        company: "A 算法",
        position: "算法工程师",
        startDate: "2014-01",
        endDate: "2017-12",
        description: "大模型微调与分布式训练, PyTorch 推理优化 vLLM",
      },
      {
        company: "B 材料",
        position: "材料研发工程师",
        startDate: "2018-01",
        endDate: "2020-12",
        description: "正极材料配方开发, 中试放大, XRD/SEM 表征",
      },
      {
        company: "C 芯片",
        position: "版图工程师",
        startDate: "2021-01",
        endDate: "2022-12",
        description: "芯片版图设计, 晶圆制程, 良率分析",
      },
      {
        company: "D 新能源",
        position: "电芯工程师",
        startDate: "2023-01",
        endDate: "至今",
        isCurrent: true,
        description: "光伏储能电芯与 BMS 电力电子设计",
      },
    ],
  };
  const twoTracks = {
    candidate: { name: "AI+软件", totalWorkYears: 8 },
    workExperiences: [
      {
        company: "A 平台",
        position: "算法工程师",
        startDate: "2018-01",
        endDate: "2021-12",
        description: "大模型推理平台, PyTorch 与 vLLM 推理优化",
      },
      {
        company: "B 后端",
        position: "后端工程师",
        startDate: "2022-01",
        endDate: "至今",
        isCurrent: true,
        description: "微服务架构与高并发后端服务, Python 服务端",
      },
    ],
  };

  test("涉及 4 个赛道时 mobility raw 不得 >= 85", () => {
    const p = buildTalentProfile(fourTracks);
    const s = requireSub(p, "growth", "mobility");
    assert.notEqual(s.raw, null);
    assert.ok(s.raw < 85, `跨 4 个赛道不应给高分, 实际 raw=${s.raw} (${s.evidence})`);
  });

  test("跨 2 个相关赛道的迁移分高于跨 4 个", () => {
    const two = requireSub(buildTalentProfile(twoTracks), "growth", "mobility");
    const four = requireSub(buildTalentProfile(fourTracks), "growth", "mobility");
    assert.notEqual(two.raw, null);
    assert.notEqual(four.raw, null);
    assert.ok(
      two.raw > four.raw,
      `相关赛道迁移 (${two.raw}) 应高于广撒网 (${four.raw}), 实际 ${two.evidence} vs ${four.evidence}`
    );
  });
});

// ---------- 6. 技能覆盖不得只数词表 ----------

describe("技能覆盖 · 按最佳技能方向计算", () => {
  const frontend = {
    candidate: {
      name: "前端",
      currentPosition: "前端工程师",
      totalWorkYears: 6,
      skills: "React, Vue, TypeScript, Webpack, Vite, Node",
      techStack: "React,Vue,TypeScript,Webpack,Vite,Node.js",
      rawResumeText: "负责前端组件化建设与性能优化, 主导微前端架构",
    },
    educations: [{ school: "某大学", degree: "本科", major: "计算机科学与技术" }],
  };

  test("纯前端候选人在 software 赛道的技能覆盖不低于 60", () => {
    const p = buildTalentProfile(frontend);
    assert.equal(p.primaryTrack, "software", `前端应判定为 software, 实际 ${p.primaryTrack}`);
    const s = requireSub(p, "expertise", "skill_coverage");
    assert.notEqual(s.score, null);
    assert.ok(s.score >= 60, `前端候选人技能覆盖不应被后端清单压低, 实际 score=${s.score} (${s.evidence})`);
  });

  test("detectTracks 对纯前端文本命中 frontend 方向且覆盖率 >= 0.6", () => {
    const hits = detectTracks(["React Vue TypeScript Webpack Vite Node.js"]);
    const sw = hits.find((h) => h.trackId === "software");
    assert.ok(sw, "应命中 software 赛道");
    assert.ok(sw.lane, "software 赛道应带有技能方向");
    assert.equal(sw.lane.id, "frontend", `最佳方向应为 frontend, 实际 ${sw.lane.id}`);
    assert.ok(sw.lane.rate >= 0.6, `前端方向覆盖率应 >= 0.6, 实际 ${sw.lane.rate}`);
  });
});

// ---------- 7. 技术深度不得只数条数 ----------

describe("技术深度 · 结构证据优先于条目数", () => {
  const broadNoDepth = {
    candidate: {
      name: "广度型",
      techStack: "Java,Go,Python,React,Vue,TypeScript,Docker,K8s,MySQL,Redis,Kafka,Spring,微服务,高并发",
    },
  };
  const deepNarrow = {
    candidate: { name: "深度型", techStack: "Java,Go,Python,Docker,K8s,MySQL,Redis,Kafka" },
    projectExperiences: [
      {
        name: "交易中台",
        role: "主导",
        teamSize: 12,
        description: "主导架构设计与落地",
        achievements: "支撑 5000 QPS, 延迟降低 35%",
      },
      {
        name: "支付网关",
        role: "负责人",
        teamSize: 6,
        description: "负责整体方案与交付",
        achievements: "成功率提升 20%",
      },
    ],
  };

  test("8 项技术栈但主导 2 个项目带 12 人, raw 不低于 14 项空项目者", () => {
    const a = requireSub(buildTalentProfile(broadNoDepth), "expertise", "tech_depth");
    const b = requireSub(buildTalentProfile(deepNarrow), "expertise", "tech_depth");
    assert.notEqual(a.raw, null);
    assert.notEqual(b.raw, null);
    assert.ok(
      b.raw >= a.raw,
      `有主导项目/团队的 B (raw=${b.raw}, ${b.evidence}) 不应低于仅堆技术栈的 A (raw=${a.raw}, ${a.evidence})`
    );
  });
});

// ---------- 8. 空容器字段不参与打分 ----------

describe("空容器占位符视同缺失", () => {
  const p = buildTalentProfile({
    candidate: {
      name: "空容器",
      currentPosition: "算法工程师",
      industryExp: "{}",
      softSkillsSignals: "[]",
      managementExp: "{}",
      rawResumeText: "负责算法开发",
    },
  });

  function assertNotScored(sub, name) {
    if (!sub) return; // 未生成子指标 = 未参与打分, 同样合格
    assert.ok(
      sub.score === null || sub.source === "missing",
      `${name} 由空容器占位应视为缺失, 实际 score=${sub.score} source=${sub.source}`
    );
  }

  test("industryExp: \"{}\" 不被当成行业经验", () => {
    assertNotScored(subOf(p, "foundation", "industry_continuity"), "industry_continuity");
  });

  test("softSkillsSignals: \"[]\" 不被当成软技能", () => {
    assertNotScored(subOf(p, "traits", "collaboration"), "collaboration");
  });

  test("managementExp: \"{}\" 不被当成管理经验", () => {
    assertNotScored(subOf(p, "expertise", "management"), "management");
  });

  test("空容器不产生\"实测\"来源的分数", () => {
    for (const d of p.dimensions) {
      for (const s of d.subs) {
        if (["industry_continuity", "collaboration", "management"].includes(s.key)) {
          assert.ok(s.source !== "measured", `${s.key} 不应被标为实测, evidence=${s.evidence}`);
        }
      }
    }
  });
});

// ---------- 9. 维度分不虚高 ----------

describe("综合分不虚高", () => {
  const excellent = {
    candidate: {
      name: "优秀",
      currentPosition: "算法总监",
      currentLevel: "P8",
      totalWorkYears: 11,
      skills: "Python, PyTorch, Transformer, vLLM, TensorRT, RAG, CUDA",
      techStack: "Python,PyTorch,CUDA,TensorRT,vLLM,K8s,Docker",
      industryExp: "人工智能 11 年",
      softSkillsSignals: "跨部门协作, 技术布道, mentor 带人, 沟通",
      potentialSignals: "从 0 到 1 搭建推理平台, 自研调度, 国产替代",
      certifications: "专利 3 项, CVPR 论文 1 篇",
      managementExp: JSON.stringify({ max_team_size: 12, total_years: 5 }),
      rawResumeText:
        "主导搭建大模型推理平台, 从 0 到 1 自研集群调度, 支撑 3000 QPS, 延迟降低 40%; 高并发大促保障; 申请专利 3 项",
    },
    educations: [{ school: "清华大学", degree: "硕士", major: "计算机科学与技术", schoolTier: "985" }],
    workExperiences: [
      aiWork("A 公司", "算法工程师", "2015-07", "2018-06", "推荐系统召回与排序, PyTorch 模型训练"),
      aiWork("B 公司", "高级算法工程师", "2018-07", "2021-06", "Transformer 大模型训练与推理优化"),
      aiWork("C 公司", "算法专家", "2021-07", "2024-06", "vLLM 推理平台建设, 成本下降 25%"),
      aiWork("D 公司", "算法总监", "2024-07", null, "主导大模型推理平台与团队管理", true),
    ],
    projectExperiences: [
      {
        name: "大模型推理平台",
        role: "主导",
        teamSize: 12,
        description: "从 0 到 1 搭建",
        achievements: "3000 QPS, 延迟降低 40%",
        techStack: "vLLM,TensorRT,K8s",
      },
      {
        name: "推荐系统重构",
        role: "负责人",
        teamSize: 6,
        description: "负责整体方案",
        achievements: "CTR +12%, 收入 +8%",
        techStack: "PyTorch,Spark",
      },
    ],
  };

  test("完整优秀画像的 overall 不得 >= 90", () => {
    const p = buildTalentProfile(excellent);
    assert.notEqual(p.overall, null, "完整画像应能出综合分");
    assert.ok(p.overall < 90, `完整优秀画像不应接近满分, 实际 overall=${p.overall} level=${p.level}`);
  });

  test("几乎空白的画像 overall 为 null 或等级 NA", () => {
    const p = buildTalentProfile({ candidate: { name: "空白" } });
    assert.ok(p.overall === null || p.level === "NA", `空白画像不应出分, 实际 overall=${p.overall} level=${p.level}`);
  });
});

// ---------- 10. 子指标强度与来源一致 ----------

describe("子指标强度与来源一致", () => {
  const samples = [
    buildTalentProfile({ candidate: { name: "空白" } }),
    buildTalentProfile({
      candidate: { name: "半张表", currentPosition: "算法工程师", totalWorkYears: 5, skills: "Python, PyTorch" },
      educations: [{ school: "中南大学", degree: "硕士", major: "计算机科学与技术" }],
    }),
  ];

  test("source === \"missing\" 的子指标 score 必须为 null", () => {
    for (const p of samples) {
      for (const d of p.dimensions) {
        for (const s of d.subs) {
          if (s.source === "missing") {
            assert.equal(s.score, null, `${d.label}·${s.label} 标记 missing 却有分 ${s.score}`);
          }
        }
      }
    }
  });

  test("missing 子指标强度必须为 0", () => {
    for (const p of samples) {
      for (const d of p.dimensions) {
        for (const s of d.subs) {
          if (s.source === "missing") {
            assert.equal(s.strength, 0, `${d.label}·${s.label} 标记 missing 但强度为 ${s.strength}`);
          }
        }
      }
    }
  });
});
