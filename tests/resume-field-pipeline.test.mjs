// 解析链路 · 「抽到了但没写下去」回归 (2026-11-29 第八轮)
//
// 做了一次 schema 对齐审计: 把解析 prompt 里要求的每个字段, 顺着
// encodeTo30Fields → 导入器 → 子表映射 走一遍, 看有没有在半路被丢掉。
// 找出三处, 本文件锁住其中两处 (第三处 expected_locations 没有数据库列, 单独记录)。
//
//   1. Candidate.techStack —— 列存在, 但 prompt 里没这个字段、导入器也不写,
//      全库 34 人只有 3 人有值。而人才画像的技术深度/技能增长一直在读它。
//   2. ProjectExperience.teamSize —— 列存在, 映射从没写过, 全库填充率 0%。
//      "团队管理""技术深度"里读 teamSize 的分支因此永远拿不到数。
//
// 运行: node --test tests/resume-field-pipeline.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const PP = jiti(path.join(PROJECT_ROOT, "src/lib/resume-postprocess.ts"));
const RS = jiti(path.join(PROJECT_ROOT, "src/lib/resume-sections.ts"));

const { techStackFromResume } = PP;
const { toSectionRows } = RS;

describe("1. techStackFromResume: 只认词表里的技术, 不猜", () => {
  test("保留候选人自己写的原样条目 (给人看的是 OpenCASCADE, 不是词表规范名「几何内核」)", () => {
    const r = techStackFromResume("C++,OpenCASCADE,计算几何,Qt", "");
    const arr = r.split(",").filter(Boolean);
    assert.deepEqual(arr, ["C++", "OpenCASCADE", "计算几何", "Qt"]);
  });

  test("自述技能没有时, 从原文里补", () => {
    const r = techStackFromResume(
      "",
      "本项目使用 OpenCASCADE 做几何内核开发, 渲染层基于 OpenGL, 界面用 Qt 实现, 构建使用 CMake。"
    );
    const arr = r.split(",").filter(Boolean);
    assert.ok(arr.length >= 3, `应能从原文认出多项技术, 实际: ${r}`);
  });

  test("软技能不会被当成技术栈", () => {
    const r = techStackFromResume("沟通协调,跨部门协作,项目管理,抗压能力", "");
    assert.equal(r, "", `软技能不该进技术栈, 实际: ${r}`);
  });

  test("完全没有技术内容时返回空串, 不硬凑", () => {
    assert.equal(techStackFromResume("", "负责团队日常管理与绩效考核。"), "");
  });

  test("同一技术重复出现只留一份", () => {
    const r = techStackFromResume("C++,C++,cpp", "");
    const arr = r.split(",").filter(Boolean);
    assert.equal(new Set(arr).size, arr.length, `不应有重复: ${r}`);
  });

  test("自述技能太少时用原文补, 且不出现「Qt」和「Qt/桌面客户端」并存", () => {
    const r = techStackFromResume(
      "C++",
      "使用 OpenCASCADE 做几何内核, OpenGL 渲染, Qt 界面, CMake 构建, 计算几何算法。"
    );
    const arr = r.split(",").filter(Boolean);
    assert.ok(arr.length >= 3, `原文应能补出多项, 实际: ${r}`);
    assert.ok(arr[0] === "C++", `原样条目应排在前面, 实际: ${r}`);
    // 去重判据: 不能同时出现原样词和覆盖它的规范名
    const hasQtDup = arr.includes("Qt") && arr.includes("Qt/桌面客户端");
    assert.equal(hasQtDup, false, `不应同时出现 Qt 与其规范名: ${r}`);
  });

  test("有上限, 不会把整份简历的命中全塞进来", () => {
    const r = techStackFromResume("", "C++ Qt OpenGL Python Java Go Kubernetes Docker MySQL Redis");
    assert.ok(r.split(",").filter(Boolean).length <= 40);
  });
});

describe("2. 项目 teamSize 映射", () => {
  const mk = (p) => toSectionRows({ projectExperiences: JSON.stringify([{ name: "项目A", ...p }]) }).projects[0];

  test("team_size 下划线写法能映射", () => {
    assert.equal(mk({ team_size: 8 }).teamSize, 8);
  });

  test("teamSize 驼峰写法能映射", () => {
    assert.equal(mk({ teamSize: 6 }).teamSize, 6);
  });

  test("work 那侧的 team_size_managed 也能接到", () => {
    assert.equal(mk({ team_size_managed: 12 }).teamSize, 12);
  });

  test("「10-15人」这种区间取下限, 不是 null", () => {
    assert.equal(mk({ team_size: "10-15人" }).teamSize, 10);
  });

  test("「8 人」带空格也能取到", () => {
    assert.equal(mk({ team_size: "8 人" }).teamSize, 8);
  });

  test("缺失 / 非法 / 0 一律 null (0 人团队没有意义)", () => {
    assert.equal(mk({}).teamSize, null);
    assert.equal(mk({ team_size: 0 }).teamSize, null);
    assert.equal(mk({ team_size: "若干" }).teamSize, null);
  });
});

describe("3. 技术栈缺失时下游确实能感知 (不静默失败)", () => {
  test("techStack 为空串与有值, 下游靠空串判断 —— 不能返回 undefined", () => {
    const empty = techStackFromResume("", "");
    assert.equal(typeof empty, "string");
    assert.equal(empty, "");
  });
});
