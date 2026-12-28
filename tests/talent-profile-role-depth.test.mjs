// 技术深度 · 主导/负责分档 (2026-11-30 第十四轮)
//
// 第十三轮把「位置」从项目贡献度整体让回给技术深度之后, 技术深度成了唯一表达"这人处在什么位置"的指标。
// 而它原来的口径是 `coreRoleN / traceableN`, 一条正则同时匹配「主导」和「负责」:
//
//   /主导|负责|owner|负责人|架构|牵头/   ← 模块负责人 与 项目负责人 落进同一个桶
//
// 实测「模块负责人×3」与「项目负责人×3」同为 73 分 —— 这一项在位置上没有分辨率,
// 而它已经是唯一的表达者。同时「/负责人/ 一刀切」这个坑在第十三轮给项目贡献度修过一次,
// 结果技术深度里还留着一份同样的问题。
//
// 这轮改成按等级加权: 主导 1.0 / 负责 0.55 / 参与 0, 并把等级判定抽成公共函数 projectRoleLevel,
// 两处共用一份正则 (第十三轮的教训: 同一个概念不要写两份判定)。
//
// 运行: node --test tests/talent-profile-role-depth.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const jiti = getJiti();
const T = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const { buildTalentProfile } = T;

function byRoles(roles) {
  return buildTalentProfile({
    candidate: { name: "测试", totalWorkYears: 8, currentPosition: "后端工程师", skills: "Java" },
    educations: [],
    workExperiences: [],
    projectExperiences: roles.map((r, i) => ({
      name: `项目${i + 1}`,
      role: r,
      description: "维护系统",
      achievements: "",
      startDate: `20${18 + i}-01`,
      techStack: "",
    })),
    assessment: null,
  });
}

const depthOf = (p) => p.dimensions.find((d) => d.key === "expertise")?.subs.find((s) => s.key === "tech_depth");

describe("1. 主导 / 负责 / 参与 三档必须能分开", () => {
  test("主导 ×3 > 负责 ×3 > 参与 ×3", () => {
    const lead = depthOf(byRoles(["项目负责人", "项目负责人", "项目负责人"]));
    const owner = depthOf(byRoles(["模块负责人", "模块负责人", "模块负责人"]));
    const join = depthOf(byRoles(["参与开发", "参与开发", "参与开发"]));
    assert.ok(lead.score > owner.score, `主导应高于负责: ${lead.score} vs ${owner.score}`);
    assert.ok(owner.score > join.score, `负责应高于参与: ${owner.score} vs ${join.score}`);
    assert.ok(lead.score - join.score >= 15, `三档跨度应明显, 实际 ${join.score} → ${lead.score}`);
  });

  test("证据里分别给出主导数与负责数", () => {
    const s = depthOf(byRoles(["项目负责人", "模块负责人", "参与开发"]));
    assert.match(s.evidence, /主导 1 \/ 负责 1 \/ 共 3 个可溯源项目/);
    assert.match(s.evidence, /加权角色强度/);
  });

  test("「模块负责人」不算主导 (第十二轮 /负责人/ 一刀切的同款问题)", () => {
    const s = depthOf(byRoles(["模块负责人", "模块负责人", "模块负责人"]));
    assert.match(s.evidence, /主导 0 \/ 负责 3/);
  });

  test("负责的比例越高分越高, 但不是按主导算", () => {
    const oneOwner = depthOf(byRoles(["模块负责人", "参与开发", "参与开发"]));
    const allOwner = depthOf(byRoles(["模块负责人", "模块负责人", "模块负责人"]));
    assert.ok(allOwner.score > oneOwner.score, `${oneOwner.score} → ${allOwner.score}`);
    // 全负责 (1.0×0.55 = 0.55 强度) 必须低于全主导 (1.0)
    const allLead = depthOf(byRoles(["项目负责人", "项目负责人", "项目负责人"]));
    assert.ok(allLead.score > allOwner.score);
  });
});

describe("2. 与项目贡献度仍然解耦 (第十三轮的口径不能被这轮破坏)", () => {
  test("递进相同但水位不同: 贡献度同分, 技术深度分档", () => {
    const a = byRoles(["参与开发", "参与开发", "模块负责人"]);   // +1 级, 水位低
    const b = byRoles(["模块负责人", "模块负责人", "项目负责人"]); // +1 级, 水位高
    const ca = a.dimensions.find((d) => d.key === "growth").subs.find((s) => s.key === "contribution");
    const cb = b.dimensions.find((d) => d.key === "growth").subs.find((s) => s.key === "contribution");
    assert.equal(ca.score, cb.score, "递进相同应同分");
    assert.ok(depthOf(b).score > depthOf(a).score, "技术深度应把水位差体现出来");
  });

  test("项目贡献度不看描述正文, 技术深度看 —— 同一个人两个指标不同步", () => {
    const projects = [
      { name: "项目1", role: "开发工程师", description: "主导了订单系统", achievements: "", startDate: "2019-01", techStack: "" },
      { name: "项目2", role: "开发工程师", description: "主导了支付网关", achievements: "", startDate: "2020-01", techStack: "" },
      { name: "项目3", role: "开发工程师", description: "主导了风控引擎", achievements: "", startDate: "2021-01", techStack: "" },
    ];
    const p = buildTalentProfile({
      candidate: { name: "测试", totalWorkYears: 8, currentPosition: "后端工程师", skills: "Java" },
      educations: [],
      workExperiences: [],
      projectExperiences: projects,
      assessment: null,
    });
    const contrib = p.dimensions.find((d) => d.key === "growth").subs.find((s) => s.key === "contribution");
    const depth = depthOf(p);
    assert.equal(contrib.score, 60, "贡献度只看角色与成果, 描述里的主导不算");
    assert.ok(depth.score >= 70, `技术深度读描述, 应偏高, 实际 ${depth.score}`);
  });
});

describe("3. 缺数据时不变差", () => {
  test("无可溯源项目时不崩, 仍按自述技能折算 (封 62)", () => {
    const p = buildTalentProfile({
      candidate: { name: "测试", totalWorkYears: 5, currentPosition: "后端工程师", skills: "Java,Spring,MySQL,Redis" },
      educations: [],
      workExperiences: [],
      projectExperiences: [],
      assessment: null,
    });
    const s = depthOf(p);
    assert.ok(s, "应有技术深度子指标");
    assert.ok(s.score === null || s.score <= 62, `无项目不应给高分, 实际 ${s.score}`);
  });

  test("维度分不越界", () => {
    const p = byRoles(["项目负责人", "模块负责人", "参与开发", "项目负责人"]);
    for (const d of p.dimensions) {
      assert.ok(d.score === null || (d.score >= 0 && d.score <= 100), `${d.key} 越界: ${d.score}`);
    }
  });
});
