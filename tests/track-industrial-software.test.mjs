// 人才画像 · 「工业软件与图形算法」赛道回归 (2026-11-29)
//
// 背景: 批次 3 的 48 份研发架构师简历里, 11 人 (23%) 匹配不到任何赛道,
// 全部是 C++ 几何内核 / 三维图形 / CAD 二次开发方向。原词表 7 个赛道
// (人工智能/软件与互联网/新材料/半导体/新能源/生物医药/智能制造) 一个都盖不住。
// 后果: 技术深度、技能覆盖被判"不适用", 专业能力维度只剩两个子指标;
//       岗位适配的赛道项(权重 0.2)拿不到分; 按赛道筛人时这批人等于不存在。
//
// 本文件锁住三件事:
//   1. 这个方向能被认出来 (几何内核 / 图形渲染 / CAD-BIM 三条支线都要认得出)
//   2. 不能被误认 —— 销售、后端 Java 这类"提过一嘴 CAD/多线程"的人不得判进来
//   3. 技术深度只回答"主导率", 不再与项目数/技能数重复计分
//
// 运行: node --test tests/track-industrial-software.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const TP = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const TX = jiti(path.join(PROJECT_ROOT, "src/lib/tech-taxonomy.ts"));

const { buildTalentProfile } = TP;
const { detectTracks, primaryTrack, TRACKS, getTrack } = TX;

const sub = (profile, dimKey, subKey) =>
  profile.dimensions.find((d) => d.key === dimKey)?.subs.find((s) => s.key === subKey);

const prof = (candidate, projects = [], works = []) =>
  buildTalentProfile({
    candidate: { totalWorkYears: 10, ...candidate },
    educations: [],
    workExperiences: works,
    projectExperiences: projects,
    assessment: null,
  });

describe("1. 赛道本身", () => {
  test("词表里有「工业软件与图形算法」赛道", () => {
    assert.ok(TRACKS.some((t) => t.id === "industrial-software"));
    assert.equal(getTrack("industrial-software").label, "工业软件与图形算法");
  });

  test("赛道有 3 个方向, 且方向核心技能都属于本赛道 core", () => {
    const t = getTrack("industrial-software");
    assert.equal(t.lanes.length, 3);
    const coreNames = new Set(t.skills.filter((s) => s.tier === "core").map((s) => s.name));
    for (const lane of t.lanes) {
      assert.ok(lane.core.length >= 3, `${lane.label} 方向核心技能太少`);
      for (const name of lane.core) {
        assert.ok(coreNames.has(name), `${lane.label} 引用了非 core 技能: ${name}`);
      }
    }
  });
});

describe("2. 认得出来 (三条支线)", () => {
  test("几何内核: OpenCASCADE + 计算几何 + Qt 的 C++ 工程师", () => {
    const p = prof({
      name: "几何内核工程师",
      currentPosition: "C++开发工程师",
      skills: ["C++", "OpenCASCADE", "计算几何", "Qt", "STL", "网格处理"],
    });
    assert.equal(p.primaryTrack, "industrial-software");
  });

  test("图形渲染: OpenGL + 渲染管线 + UE 的引擎工程师", () => {
    const p = prof({
      name: "渲染工程师",
      currentPosition: "图形算法工程师",
      skills: ["C++", "OpenGL", "渲染管线", "着色器", "Unreal", "三维图形"],
    });
    assert.equal(p.primaryTrack, "industrial-software");
  });

  test("CAD/BIM 应用: Revit + Grasshopper + C++ 的 CAD 二次开发", () => {
    const p = prof({
      name: "CAD工程师",
      currentPosition: "CAD软件工程师",
      skills: ["C++", "Revit", "Grasshopper", "BIM", "IFC", "二次开发"],
    });
    assert.equal(p.primaryTrack, "industrial-software");
  });

  test("认出赛道后, 技术深度与技能覆盖不再判「不适用」", () => {
    const p = prof(
      {
        name: "几何内核工程师",
        currentPosition: "C++开发工程师",
        skills: ["C++", "OpenCASCADE", "计算几何", "Qt", "STL", "网格处理"],
      },
      [{ name: "三维建模内核", role: "核心开发", description: "负责曲面重建与布尔运算", achievements: "性能提升 30%" }]
    );
    assert.notEqual(sub(p, "expertise", "tech_depth")?.score, null);
    assert.notEqual(sub(p, "expertise", "skill_coverage")?.score, null);
  });
});

describe("3. 不能误认", () => {
  test("销售提过一嘴 CAD 图纸, 不得判为工业软件", () => {
    const p = prof({
      name: "销售总监",
      currentPosition: "海外销售总监",
      currentCompany: "深圳市某某智能装备有限公司",
      skills: ["海外销售", "渠道拓展", "商务谈判", "CAD 图纸识读"],
    });
    assert.notEqual(p.primaryTrack, "industrial-software");
  });

  test("后端 Java 工程师的多线程/性能调优不算本赛道核心技能", () => {
    // 这些词在本赛道里是 bonus, 不该靠它们凑够 2 项核心命中
    const p = prof({
      name: "后端工程师",
      currentPosition: "Java 后端架构师",
      skills: ["Java", "Spring Boot", "MySQL", "多线程", "性能调优", "微服务"],
    });
    assert.notEqual(p.primaryTrack, "industrial-software");
  });

  test("只写 C++ 一项, 不足以定到本赛道", () => {
    const hits = detectTracks(["熟悉 C++ 编程"], "C++");
    const top = primaryTrack(hits);
    assert.notEqual(top?.trackId, "industrial-software");
  });
});

describe("4. 技术深度只看主导率, 不与项目数重复计分", () => {
  const lead = (n, total) =>
    Array.from({ length: total }, (_, i) => ({
      name: `项目${i + 1}`,
      role: i < n ? "技术负责人" : "开发工程师",
      description: i < n ? "主导架构设计与技术选型" : "参与模块开发",
      achievements: "按期交付",
    }));

  test("主导率高的分更高", () => {
    const base = {
      name: "x",
      currentPosition: "C++开发工程师",
      skills: ["C++", "OpenCASCADE", "计算几何", "Qt", "STL", "网格处理"],
    };
    const hi = prof(base, lead(5, 5));
    const lo = prof(base, lead(1, 5));
    const hiS = sub(hi, "expertise", "tech_depth").score;
    const loS = sub(lo, "expertise", "tech_depth").score;
    assert.ok(hiS > loS, `主导率高的应更高: ${hiS} vs ${loS}`);
  });

  test("1 个项目里主导 1 个, 不该拿到接近满分 (小样本收缩)", () => {
    const p = prof(
      { name: "x", currentPosition: "C++开发工程师", skills: ["C++", "OpenCASCADE", "计算几何", "Qt"] },
      lead(1, 1)
    );
    const s = sub(p, "expertise", "tech_depth").score;
    assert.ok(s < 85, `1/1 主导不该接近满分, 实际 ${s}`);
  });

  test("项目数量只影响项目实操, 对技术深度几乎无影响", () => {
    // 同样 100% 主导率: 3 个项目 vs 8 个项目。
    // 技术深度允许有极小的差别 (shrinkRatio 让 8/8 的 0.9 比 3/3 的 0.8 略微更可信),
    // 但差别必须远小于项目实操 —— 否则就还是在拿"项目多"冒充"技术深"。
    const base = {
      name: "x",
      currentPosition: "C++开发工程师",
      skills: ["C++", "OpenCASCADE", "计算几何", "Qt", "STL", "网格处理"],
    };
    const few = prof(base, lead(3, 3));
    const many = prof(base, lead(8, 8));
    const tdGap = Math.abs(sub(many, "expertise", "tech_depth").score - sub(few, "expertise", "tech_depth").score);
    const ppGap = sub(many, "expertise", "project_practice").score - sub(few, "expertise", "project_practice").score;
    assert.ok(tdGap <= 6, `技术深度不该因项目数差太多, 实际差 ${tdGap}`);
    assert.ok(ppGap > tdGap, `项目实操的差距(${ppGap})应明显大于技术深度(${tdGap})`);
  });
});
