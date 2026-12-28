// AI Hunter · 工具升级: 岗位画像分析 (D1 #1 v2.0 升级) 单元测试
// 跑法: npx tsx tests/job-profile.test.mjs
//       (绕过 next dev server, 直接 import TS 函数 + 调 LLM)
//
// 覆盖:
//   ① profileJob 基本返回结构 (走真 LLM)
//   ② 高级 Java 工程师 P7 - 7 大维度全覆盖 (走真 LLM)
//   ③ 产品经理 C 端 (走真 LLM)
//   ④ 大客户销售 (走真 LLM)
//   ⑤ 极简 JD - 兜底维度 (走真 LLM)
//   ⑥ emptyJobProfile 兜底
//   ⑦ profileJob 边界 (空字符串 / 超长) 兜底
//   ⑧ 7 大维度 schema 完整性 (类型层)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// 必须在 import job-profile.ts 之前加载 env,否则 llm.ts 顶层 initClients 读不到 KEY
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
  const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}
// 显式 hint: 调试时看 env 是否生效
if (process.env.DEBUG_ENV) {
  console.log("[env] BASE_URL:", process.env.MINIMAX_BASE_URL);
  console.log("[env] KEY1 set:", !!process.env.MINIMAX_API_KEY_PRIMARY);
}

// 用 dynamic import 避免 ESM 提升把 env load 推到 import 之后
// node 22 直接 import .ts 能过, 但 src/lib/job-profile.ts 内部用了 "@/lib/..." 别名,
// node ESM 不认 tsconfig paths → 用仓库现成的 jiti helper (tests/_jiti-helper.mjs, 带 @ → src 别名)
import { loadTsModule } from "./_jiti-helper.mjs";
const { profileJob, emptyJobProfile } = await loadTsModule("src/lib/job-profile.ts");

// 真实 JD 文本 (公开 JD 改写脱敏)
const JAVA_P7_JD = `
岗位: 高级 Java 工程师 (P7)
职责:
- 负责高并发后端服务设计与开发
- 主导核心模块的架构演进
- Code Review 与团队技术布道
要求:
- 5+ 年 Java 开发经验
- 精通 Spring Boot, MySQL, Redis, Kafka
- 熟悉 Kubernetes, Docker, Service Mesh
- 有大型分布式系统经验
- 良好的团队协作能力
薪酬: 35-50K × 14 薪
`;

const PM_JD = `
产品经理 负责 C 端产品规划 3 年经验 熟悉 SQL/Axure 互联网产品经理 负责订单履约方向 用户增长 数据驱动 本科及以上
`;

const SALES_JD = `
大客户销售 负责 KA 客户开发 5 年 B2B 销售经验 熟悉 SaaS 行业 有 500 强客户资源 抗压能力强 沟通协调 头部互联网公司背景
`;

const MINIMAL_JD = `产品助理`;

// ====== ⑥ emptyJobProfile 兜底 (不走 LLM) ======
describe("emptyJobProfile - 兜底结构", () => {
  test("应返 7 大维度空结构", () => {
    const p = emptyJobProfile();
    assert.deepEqual(p.coreSkills, []);
    assert.deepEqual(p.bonusPoints, []);
    assert.deepEqual(p.minusPoints, []);
    assert.deepEqual(p.experienceRequirement.years, { min: 0, max: 0 });
    assert.equal(p.experienceRequirement.level, "P5");
    assert.deepEqual(p.experienceRequirement.industry, []);
    assert.deepEqual(p.softSkills, []);
    assert.deepEqual(p.salaryRange, { min: 0, max: 0, confidence: "low" });
    assert.deepEqual(p.industryTrend, []);
    console.log("  ✓ 7 大维度空结构正确");
  });
});

// ====== ① profileJob 基本返回结构 (走真 LLM) ======
describe("profileJob - 基本返回结构", () => {
  test("Java P7 JD 应返完整 7 维度结构", async () => {
    const start = Date.now();
    const p = await profileJob(JAVA_P7_JD);
    const dur = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`[LLM 耗时] ${dur}s`);

    // 7 维度都存在
    assert.ok(Array.isArray(p.coreSkills), "coreSkills 必须是 array");
    assert.ok(Array.isArray(p.bonusPoints), "bonusPoints 必须是 array");
    assert.ok(Array.isArray(p.minusPoints), "minusPoints 必须是 array");
    assert.ok(p.experienceRequirement, "experienceRequirement 必须存在");
    assert.ok(Array.isArray(p.softSkills), "softSkills 必须是 array");
    assert.ok(p.salaryRange, "salaryRange 必须存在");
    assert.ok(Array.isArray(p.industryTrend), "industryTrend 必须是 array");

    // 内部结构
    assert.ok(p.experienceRequirement.years);
    assert.ok(typeof p.experienceRequirement.years.min === "number");
    assert.ok(typeof p.experienceRequirement.years.max === "number");
    assert.ok(["P5", "P6", "P7", "P8", "P9", "未知"].includes(p.experienceRequirement.level));
    assert.ok(typeof p.salaryRange.min === "number");
    assert.ok(typeof p.salaryRange.max === "number");
    assert.ok(["low", "medium", "high"].includes(p.salaryRange.confidence));
  });
});

// ====== ② 高级 Java 工程师 P7 - 7 大维度全覆盖 ======
describe("高级 Java 工程师 P7 - 7 大维度全覆盖", () => {
  test("Java 生态技术栈 + 7 维度全部识别", async () => {
    const p = await profileJob(JAVA_P7_JD);

    // ---- 维度 1: coreSkills 5-8 个 + Java 生态 ----
    assert.ok(p.coreSkills.length >= 5, `coreSkills 应 >= 5, 实际 ${p.coreSkills.length}`);
    assert.ok(p.coreSkills.length <= 8, `coreSkills 应 <= 8, 实际 ${p.coreSkills.length}`);
    const allSkills = p.coreSkills.join(" ").toLowerCase();
    // LLM 可能不字面写 Java, 但生态应到位
    const javaEcosystem = ["spring", "mysql", "redis", "kafka", "k8s", "kubernetes", "docker", "分布式", "微服务", "高并发", "java"];
    const techHits = javaEcosystem.filter((t) => allSkills.includes(t.toLowerCase()));
    assert.ok(techHits.length >= 3, `coreSkills 应识别 Java 生态, 命中: ${techHits.join(",")} | 实际: ${p.coreSkills.join(", ")}`);

    // ---- 维度 2: bonusPoints 3-5 个 ----
    assert.ok(p.bonusPoints.length >= 3, `bonusPoints 应 >= 3, 实际 ${p.bonusPoints.length}`);

    // ---- 维度 3: minusPoints 3-5 个 ----
    assert.ok(p.minusPoints.length >= 3, `minusPoints 应 >= 3, 实际 ${p.minusPoints.length}`);

    // ---- 维度 4: experienceRequirement ----
    const exp = p.experienceRequirement;
    assert.ok(exp.years.min >= 3, `年限下限应 >= 3 (JD 写 5+), 实际 ${exp.years.min}`);
    assert.ok(exp.years.max >= exp.years.min);
    assert.ok(["P6", "P7", "P8"].includes(exp.level), `P7 JD 推断应为 P6/P7/P8, 实际 ${exp.level}`);

    // ---- 维度 5: softSkills 3-5 个 ----
    assert.ok(p.softSkills.length >= 3, `softSkills 应 >= 3, 实际 ${p.softSkills.length}`);

    // ---- 维度 6: salaryRange ----
    const sal = p.salaryRange;
    assert.ok(sal.max >= 3, `薪酬上限应 >= 3 万/月 (JD 写 35K+), 实际 ${sal.max}`);
    assert.ok(sal.max >= sal.min);
    assert.ok(["medium", "high"].includes(sal.confidence), `JD 明确写薪酬时 confidence 应 medium/high, 实际 ${sal.confidence}`);

    // ---- 维度 7: industryTrend 1-2 句 ----
    assert.ok(p.industryTrend.length > 0, "industryTrend 应有内容");

    console.log(`  ✓ 7 维度全到齐:`);
    console.log(`    · coreSkills[${p.coreSkills.length}]: ${p.coreSkills.slice(0, 3).join(", ")}... (命中: ${techHits.join(",")})`);
    console.log(`    · bonusPoints[${p.bonusPoints.length}]: ${p.bonusPoints.slice(0, 2).join(", ")}...`);
    console.log(`    · minusPoints[${p.minusPoints.length}]: ${p.minusPoints.slice(0, 2).join(", ")}...`);
    console.log(`    · exp: ${exp.years.min}-${exp.years.max}年 · ${exp.level} · 行业[${exp.industry.join("/")}]`);
    console.log(`    · softSkills[${p.softSkills.length}]: ${p.softSkills.slice(0, 3).join(", ")}...`);
    console.log(`    · salaryRange: ${sal.min}-${sal.max}万/月 · ${sal.confidence}`);
    console.log(`    · industryTrend[${p.industryTrend.length}]: ${p.industryTrend[0]?.slice(0, 60)}...`);
  });
});

// ====== ③ 产品经理 ======
describe("产品经理 C 端", () => {
  test("PM 岗 - 软技能 + 业务方向应体现", async () => {
    const p = await profileJob(PM_JD);
    assert.ok(p.coreSkills.length >= 3, `PM coreSkills 应 >= 3, 实际 ${p.coreSkills.length}`);
    assert.ok(p.softSkills.length >= 2, `PM softSkills 应 >= 2, 实际 ${p.softSkills.length}`);

    const allSoft = p.softSkills.join(" ").toLowerCase();
    assert.ok(
      /沟通|协调|数据|用户|逻辑|规划/.test(allSoft),
      `PM 软技能应含沟通/协调/数据/用户/逻辑/规划, 实际: ${p.softSkills.join(", ")}`
    );

    console.log(`  ✓ PM coreSkills: ${p.coreSkills.slice(0, 4).join(", ")}...`);
    console.log(`  ✓ PM softSkills: ${p.softSkills.join(", ")}`);
    console.log(`  ✓ PM level: ${p.experienceRequirement.level} · years: ${p.experienceRequirement.years.min}-${p.experienceRequirement.years.max}`);
  });
});

// ====== ④ 大客户销售 ======
describe("大客户销售", () => {
  test("销售岗 - 抗压/沟通/客户开发应在软技能或加分项里", async () => {
    const p = await profileJob(SALES_JD);
    // 销售岗经验要求通常 >= 3 年 (JD 写 5 年)
    assert.ok(p.experienceRequirement.years.min >= 3, `销售经验下限应 >= 3, 实际 ${p.experienceRequirement.years.min}`);

    const allCombined = (p.softSkills.join(" ") + " " + p.bonusPoints.join(" ")).toLowerCase();
    assert.ok(
      /沟通|抗压|客户|商务|谈判|关系|协调/.test(allCombined),
      `销售岗应含沟通/抗压/客户/商务/谈判/关系/协调, 实际: ${allCombined}`
    );

    console.log(`  ✓ 销售 exp: ${p.experienceRequirement.years.min}-${p.experienceRequirement.years.max}年 · ${p.experienceRequirement.level}`);
    console.log(`  ✓ 销售 soft: ${p.softSkills.join(", ")}`);
    console.log(`  ✓ 销售 salary: ${p.salaryRange.min}-${p.salaryRange.max}万/月 · ${p.salaryRange.confidence}`);
  });
});

// ====== ⑤ 极简 JD - 兜底维度 ======
describe("极简 JD - 兜底维度", () => {
  test("极短 JD 也能返有效 profile (兜底维度不应全 0)", async () => {
    const p = await profileJob(MINIMAL_JD);
    // 即便极简, coreSkills 也应至少能识别一些
    assert.ok(p.coreSkills.length >= 1, `极简 JD coreSkills 应 >= 1, 实际 ${p.coreSkills.length}`);
    // 行业趋势应至少有 1 句 (LLM 通用知识)
    assert.ok(p.industryTrend.length >= 1, `极简 JD industryTrend 应 >= 1`);

    console.log(`  ✓ 极简 JD coreSkills: ${p.coreSkills.join(", ")}`);
    console.log(`  ✓ 极简 JD level: ${p.experienceRequirement.level} · years: ${p.experienceRequirement.years.min}-${p.experienceRequirement.years.max}`);
    console.log(`  ✓ 极简 JD industryTrend: ${p.industryTrend[0]?.slice(0, 50)}...`);
  });
});

// ====== ⑦ profileJob 边界 (不入参) ======
describe("profileJob 边界 - 兜底", () => {
  test("空字符串应返空 profile (不抛错)", async () => {
    const p = await profileJob("");
    assert.deepEqual(p.coreSkills, []);
    assert.deepEqual(p.bonusPoints, []);
    assert.deepEqual(p.minusPoints, []);
    assert.equal(p.salaryRange.confidence, "low");
    assert.equal(p.experienceRequirement.years.min, 0);
    console.log("  ✓ 空 jd 兜底通过");
  });

  test("超长 jd (>18000) 内部截断不抛错", async () => {
    const longJd = "产品经理 " + "A".repeat(20000);
    const p = await profileJob(longJd);
    // 不抛错就是成功,profile 可能因为截断不全但结构正确
    assert.ok(Array.isArray(p.coreSkills));
    assert.ok(Array.isArray(p.softSkills));
    console.log("  ✓ 超长 jd 截断兜底通过");
  });
});

// ====== ⑧ 7 大维度 schema 完整性 (类型层) ======
describe("JobProfile 7 大维度 schema 完整性", () => {
  test("emptyJobProfile 应包含所有 7 大维度 + 1 个可选 matchedCandidates", () => {
    const p = emptyJobProfile();
    const required = [
      "coreSkills",
      "bonusPoints",
      "minusPoints",
      "experienceRequirement",
      "softSkills",
      "salaryRange",
      "industryTrend",
    ];
    for (const k of required) {
      assert.ok(k in p, `JobProfile 必须包含字段 ${k}`);
    }
    // matchedCandidates 是 optional
    assert.ok("matchedCandidates" in p || true, "matchedCandidates 是可选字段");
    console.log(`  ✓ 7 大维度全到齐: ${required.join(", ")}`);
  });
});
