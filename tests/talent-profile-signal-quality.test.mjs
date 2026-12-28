// 人才画像 · 子指标"有没有在算"回归 (2026-11-29)
//
// 背景: 四维体检在生产形状的 49 份简历上发现三个子指标等于没在算 ——
//   技术深度: 37 个有效值里 35 个同为 71 分 (输入字段团队规模/技术栈常年为空)
//   技能增长: 标准差 0.6, 且线上恒缺失 (只读 techStack, 而解析链路从不产这个字段)
//   抗压能力: 标准差 0.00, 49 人全是 54 分 (0 命中时给了地板分)
// 本文件锁住修复后的口径, 防止以后有人"为了让分数好看"把地板分加回去。
//
// 运行: node --test tests/talent-profile-signal-quality.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const TP = jiti(path.join(PROJECT_ROOT, "src/lib/talent-profile.ts"));
const TX = jiti(path.join(PROJECT_ROOT, "src/lib/tech-taxonomy.ts"));

const { buildTalentProfile } = TP;
const { detectSkillTokens } = TX;

const sub = (p, dim, key) => p.dimensions.find((d) => d.key === dim)?.subs.find((s) => s.key === key);

const prof = (candidate, projects = [], works = []) =>
  buildTalentProfile({
    candidate: { totalWorkYears: 10, ...candidate },
    educations: [],
    workExperiences: works,
    projectExperiences: projects,
    assessment: null,
  });

const BASE = {
  name: "x",
  currentPosition: "C++开发工程师",
  skills: ["C++", "OpenCASCADE", "计算几何", "Qt", "STL", "网格处理"],
};

describe("1. detectSkillTokens 从自由文本里认技术", () => {
  test("能认出别名 (pytorch → 深度学习框架 类词条)", () => {
    const t = detectSkillTokens("使用 PyTorch 训练模型, 部署在 Kubernetes");
    assert.ok(t.length >= 2, `应至少认出 2 个技术词元, 实际 ${t.length}: ${t}`);
  });

  test("无关文本返回空数组, 不硬凑", () => {
    // 2026-12-01 第四十七轮: 原先这条用「负责团队日常管理与绩效考核」当"无关文本",
    // 但补了人力资源赛道之后, 这句话本身就是明确的 HR 信号 (绩效考核),
    // 再要求返回空数组等于否认自家词表。改用真正无关的文本, 并另立一条
    // 断言"泛管理话术不得冒出技术词元"。
    assert.deepEqual(detectSkillTokens("今天天气不错, 中午吃了一碗面"), []);
    const mgmt = detectSkillTokens("负责团队日常管理与绩效考核");
    assert.ok(!mgmt.includes("微服务") && !mgmt.includes("深度学习"), "泛管理话术不得命中技术词元");
  });
});

describe("2. 技能增长 = 近期项目新出现的技术, 不是数技术栈条数", () => {
  test("近年引入新技术的人, 分高于十年技术不变的人", () => {
    const changed = prof(BASE, [
      { name: "老项目", role: "开发", startDate: "2015-01", description: "Qt 客户端开发, C++ 实现", techStack: "Qt" },
      { name: "中期", role: "开发", startDate: "2019-01", description: "C++ 几何内核维护", techStack: "C++" },
      { name: "新项目", role: "负责", startDate: "2024-01", description: "引入 Rust 重写核心, 用 Kubernetes 部署", techStack: "Rust,Kubernetes,Docker" },
    ]);
    const stable = prof(BASE, [
      { name: "老项目", role: "开发", startDate: "2015-01", description: "Qt 客户端开发, C++ 实现", techStack: "Qt" },
      { name: "中期", role: "开发", startDate: "2019-01", description: "C++ 几何内核维护", techStack: "C++" },
      { name: "新项目", role: "负责", startDate: "2024-01", description: "继续 C++ 几何内核, Qt 界面", techStack: "C++,Qt" },
    ]);
    const a = sub(changed, "growth", "skill_growth");
    const b = sub(stable, "growth", "skill_growth");
    assert.ok(a.score > b.score, `引入新技术应更高: ${a.score} vs ${b.score}`);
  });

  test("技术栈写得长但内容不变的人, 不因条数多而得分高", () => {
    // 这条钉住 2026-11-27 的问题: 原实现 band(条数) 让"写得全"冒充"增长快"
    const verbose = prof(
      { ...BASE, skills: [...BASE.skills, "a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"] },
      [
        { name: "p1", role: "开发", startDate: "2016-01", description: "C++ Qt", techStack: "C++,Qt,OpenCASCADE,STL,CMake,GCC,GDB,VTK,OSG,OpenGL" },
        { name: "p2", role: "开发", startDate: "2024-01", description: "C++ Qt", techStack: "C++,Qt,OpenCASCADE,STL,CMake,GCC,GDB,VTK,OSG,OpenGL" },
      ]
    );
    const s = sub(verbose, "growth", "skill_growth");
    assert.ok(s.score <= 60, `技术没变不该拿高分, 实际 ${s.score} (${s.evidence})`);
  });

  test("只有 1 个项目时不出高分, 且证据强度更低", () => {
    const p = prof(BASE, [{ name: "唯一项目", role: "开发", startDate: "2024-01", description: "C++ Qt", techStack: "C++" }]);
    const s = sub(p, "growth", "skill_growth");
    if (s.score !== null) {
      assert.ok(s.score <= 66, `项目不足 2 段时不该高分, 实际 ${s.score}`);
      assert.ok(s.strength <= 0.45, `证据强度应更低, 实际 ${s.strength}`);
    }
  });
});

describe("3. 抗压能力: 没证据就说没证据, 不给地板分", () => {
  test("简历里没有任何高压场景 → 判缺失, 不是 54 分", () => {
    const p = prof({
      ...BASE,
      rawResumeText: "负责三维建模模块的开发与维护, 参与需求评审与代码审查, 输出设计文档。",
    });
    const s = sub(p, "traits", "resilience");
    assert.equal(s.score, null, `无高压信号时不该给分, 实际 ${s.score}`);
    assert.ok(/面试验证/.test(s.evidence), `说明应指向面试验证, 实际: ${s.evidence}`);
  });

  test("简历里有高压交付场景 → 有分, 且信号越多越高", () => {
    const one = prof({ ...BASE, rawResumeText: "参与双十一大促保障。" });
    const many = prof({
      ...BASE,
      rawResumeText: "负责双十一大促保障, 高并发场景压测; 线上故障处理与紧急救火; 7x24 值班。",
    });
    const a = sub(one, "traits", "resilience");
    const b = sub(many, "traits", "resilience");
    assert.notEqual(a.score, null);
    assert.ok(b.score > a.score, `信号多应更高: ${b.score} vs ${a.score}`);
  });
});

describe("4. 技术深度: 只有技能清单、没有项目时封顶 62", () => {
  test("技能堆得再多, 没有可溯源项目也上不去", () => {
    const p = prof({
      ...BASE,
      skills: ["C++", "OpenCASCADE", "计算几何", "Qt", "STL", "网格处理", "VTK", "OSG", "OpenGL", "CMake", "GDB", "Parasolid"],
    });
    const s = sub(p, "expertise", "tech_depth");
    assert.notEqual(s.score, null, "有技能时应能给出分");
    assert.ok(s.raw <= 62, `无可溯源项目时 raw 应封顶 62, 实际 ${s.raw}`);
  });

  test("有可溯源项目后, 主导率高的明显更高 (项目数与技能数不再掺进来)", () => {
    const mk = (lead, total) =>
      Array.from({ length: total }, (_, i) => ({
        name: `项目${i + 1}`,
        role: i < lead ? "技术负责人" : "开发工程师",
        description: i < lead ? "主导架构设计" : "参与模块开发",
        achievements: "按期交付",
        techStack: "C++",
      }));
    const hi = prof(BASE, mk(4, 4));
    const lo = prof(BASE, mk(1, 4));
    assert.ok(
      sub(hi, "expertise", "tech_depth").score > sub(lo, "expertise", "tech_depth").score,
      "主导率高的应更高"
    );
  });
});
