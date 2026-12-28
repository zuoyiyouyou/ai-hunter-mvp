// AI Hunter · 工具 #1 单元 + 集成测试
// 运行:  node tests/jd-parser.test.mjs   (需先 pnpm dev 启动 localhost:3000)
//
// 覆盖:
//   ① validateInput 边界 (不走 LLM, 纯 HTTP 400 路径)
//   ② 简单 JD 端到端 (产品经理) - 走真 LLM
//   ③ 复杂 JD 端到端 (架构师, 学历/行业硬性要求) - 走真 LLM
//   ④ 9 预设模板 ID 走预设路径 - 走真 LLM
//   ⑤ 平台 URL 自动生成兜底 (走真 LLM)

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.JD_PARSE_BASE_URL || "http://localhost:3001";

// 真实 JD 文本 (来源: 公开 JD 改写脱敏, 不是编造)
const SIMPLE_JD = `
负责蚂蚁集团电商业务部产品规划与管理, 带领 5-10 人产品团队, 负责订单履约、用户增长、业务增长方向的核心产品设计与迭代。

要求:
- 5 年以上互联网产品经验
- 大厂电商背景优先
- toC 业务经验丰富
- 良好的逻辑思维和协调能力
- 本科 985/211 优先
`;

const COMPLEX_JD = `
【岗位职责】
1. 主导字节跳动抖音电商后端服务架构设计, 支撑亿级 QPS, 负责核心交易/支付/履约链路
2. 负责技术选型与系统演进, 推动微服务/Service Mesh/云原生落地
3. 带 10-20 人技术团队, 跨部门协调 30+ 协作方
4. Code Review、技术布道、人才培养

【任职要求】
- 计算机/软件工程硕士及以上, 985/211 优先
- 10+ 年互联网大厂后端经验, 至少 5 年架构师经验
- Java/Go 任一主流语言精通, 熟悉分布式/高并发/微服务/消息队列/数据库
- 有亿级用户系统从 0 到 1 经验
- 互联网/电商行业背景, 字节/阿里/美团/拼多多系优先
- 30-40 岁, 年包 80-150W
- 频繁跳槽者勿投 (平均 < 2 年)
`;

const PRESET_RAW_JD = COMPLEX_JD; // 预设 ID 测试用同一段复杂 JD 触发

// 9 个预设 ID (从 src/lib/profile-presets.ts 同步)
const ALL_PRESET_IDS = [
  "preset-arch-p7",
  "preset-backend-p6",
  "preset-frontend-p5",
  "preset-pm-senior",
  "preset-ux-designer",
  "preset-bd-sales",
  "preset-fresh-grad",
  "preset-mgmt-trainee",
  "preset-ops-manager",
];

// ====== 工具: HTTP POST JSON ======
async function callParse(body) {
  const res = await fetch(`${BASE}/api/jd/parse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { __raw: text }; }
  return { status: res.status, body: json };
}

// ====== 预检: 服务是否在跑 ======
let serverUp = false;
before(async () => {
  try {
    const r = await fetch(`${BASE}/api/jd/parse`, { method: "GET" });
    serverUp = r.ok;
    if (serverUp) {
      const info = await r.json();
      console.log(`[setup] ${BASE} OK · tool=${info.tool} v${info.version}`);
    }
  } catch (e) {
    serverUp = false;
    console.warn(`[setup] ${BASE} 不可达 - 集成测试将自动跳过`);
  }
});

// ====== ① 入参校验 (不走 LLM) ======
describe("validateInput - 入参校验", () => {
  test("缺 jdText → 400 missing_jd_text", async () => {
    if (!serverUp) return;
    const r = await callParse({ clientName: "字节" });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "missing_jd_text");
  });

  test("空 jdText → 400", async () => {
    if (!serverUp) return;
    const r = await callParse({ jdText: "   " });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "missing_jd_text");
  });

  test("jdText 超长 (> 8000) → 400 jd_too_long", async () => {
    if (!serverUp) return;
    const r = await callParse({ jdText: "x".repeat(8001) });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "jd_too_long");
  });

  test("非法 JSON → 400 invalid_json", async () => {
    if (!serverUp) return;
    const res = await fetch(`${BASE}/api/jd/parse`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{ not json",
    });
    assert.equal(res.status, 400);
    const j = await res.json();
    assert.equal(j.error, "invalid_json");
  });

  test("profileRaw 与 profilePresetId 同时传 → 400 conflicting_profile_inputs", async () => {
    if (!serverUp) return;
    const r = await callParse({
      jdText: SIMPLE_JD,
      profileRaw: "x",
      profilePresetId: "preset-arch-p7",
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "conflicting_profile_inputs");
  });

  test("非法 preset ID → 400 invalid_preset_id", async () => {
    if (!serverUp) return;
    const r = await callParse({
      jdText: SIMPLE_JD,
      profilePresetId: "preset-nonexistent",
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_preset_id");
  });
});

// ====== ② 简单 JD (产品经理) - 真 LLM ======
describe("简单 JD 端到端 - 蚂蚁高级产品经理", () => {
  test("3 合 1 返回完整结构", async (t) => {
    if (!serverUp) return t.skip();
    const start = Date.now();
    const r = await callParse({ jdText: SIMPLE_JD, clientName: "蚂蚁集团" });
    const dur = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`[LLM 耗时] ${dur}s`);

    assert.equal(r.status, 200, `期望 200, 实际 ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
    assert.equal(r.body.ok, true);

    // ---- project ----
    assert.ok(r.body.project, "缺 project");
    assert.ok(r.body.project.title?.includes("蚂蚁"), `title 应含 '蚂蚁': ${r.body.project.title}`);
    assert.equal(r.body.project.clientName, "蚂蚁集团");
    assert.ok(["low","medium","high","critical"].includes(r.body.project.urgency), `非法 urgency: ${r.body.project.urgency}`);
    assert.ok(r.body.project.estimatedDays >= 7 && r.body.project.estimatedDays <= 180);
    assert.ok(r.body.project.feePercent >= 15 && r.body.project.feePercent <= 30);

    // ---- profile ----
    assert.ok(r.body.profile, "缺 profile");
    assert.ok(Array.isArray(r.body.profile.dimensions) && r.body.profile.dimensions.length > 0, "dimensions 应非空");
    // 权重总和 ≈ 1
    const totalW = r.body.profile.dimensions.reduce((s, d) => s + (d.weight || 0), 0);
    assert.ok(Math.abs(totalW - 1) < 0.05, `dimensions 权重总和应 ≈ 1, 实际 ${totalW}`);
    // 至少一个 required=true
    assert.ok(r.body.profile.dimensions.some((d) => d.required === true), "应有 required=true 的维度");
    // 数组字段都是 array
    assert.ok(Array.isArray(r.body.profile.mustHave));
    assert.ok(Array.isArray(r.body.profile.niceToHave));
    assert.ok(Array.isArray(r.body.profile.exclude));

    // ---- searchKeywords ----
    assert.ok(r.body.searchKeywords, "缺 searchKeywords");
    assert.ok(r.body.searchKeywords.internal?.boolean?.length > 0, "internal.boolean 应有内容");
    assert.ok(Array.isArray(r.body.searchKeywords.internal.tags));
    assert.ok(Array.isArray(r.body.searchKeywords.external.title));
    assert.ok(r.body.searchKeywords.external.title.length > 0, "external.title 应有内容");
    // 平台 URL 必须都有
    const p = r.body.searchKeywords.platforms;
    assert.ok(p.liepin?.startsWith("https://"), `liepin URL 异常: ${p.liepin}`);
    assert.ok(p.boss?.startsWith("https://"), `boss URL 异常: ${p.boss}`);
    assert.ok(p.linkedin?.startsWith("https://"), `linkedin URL 异常: ${p.linkedin}`);
    assert.ok(p.job51?.startsWith("https://"), `job51 URL 异常: ${p.job51}`);

    console.log(`  ✓ title: ${r.body.project.title}`);
    console.log(`  ✓ urgency: ${r.body.project.urgency} · est: ${r.body.project.estimatedDays}d · fee: ${r.body.project.feePercent}%`);
    console.log(`  ✓ dimensions: ${r.body.profile.dimensions.length} 个 (权重和=${totalW.toFixed(2)})`);
    console.log(`  ✓ mustHave: ${r.body.profile.mustHave.length} · niceToHave: ${r.body.profile.niceToHave.length} · exclude: ${r.body.profile.exclude.length}`);
    console.log(`  ✓ external.title: ${r.body.searchKeywords.external.title.slice(0, 3).join(", ")}...`);
    console.log(`  ✓ boolean: ${r.body.searchKeywords.internal.boolean.slice(0, 80)}`);
  });
});

// ====== ③ 复杂 JD (架构师, 学历/行业硬性要求) - 真 LLM ======
describe("复杂 JD 端到端 - 字节抖音电商架构师", () => {
  test("硬性条件 + 多维度正确抽取", async (t) => {
    if (!serverUp) return t.skip();
    const start = Date.now();
    const r = await callParse({
      jdText: COMPLEX_JD,
      clientName: "字节跳动",
      profileRaw: "30-40岁,985/211 硕士,10+ 年 Java/Go 后端,亿级架构经验,30-40 岁,年包 80-150W,大厂电商背景,带 10-20 人技术团队。",
    });
    const dur = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`[LLM 耗时] ${dur}s`);

    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);

    // ---- project 准确性 ----
    const p = r.body.project;
    assert.ok(p.title?.includes("架构师"), `title 应含 '架构师': ${p.title}`);
    assert.equal(p.clientName, "字节跳动");
    // JD 没说急 → 默认 medium 或 high
    assert.ok(["medium", "high"].includes(p.urgency), `架构师岗通常是 medium/high, 实际 ${p.urgency}`);
    // 架构师高级岗, 估计天数应该偏长 (>= 30)
    assert.ok(p.estimatedDays >= 30, `架构师岗 estimatedDays 应 >= 30, 实际 ${p.estimatedDays}`);

    // ---- profile 关键信号 ----
    const prof = r.body.profile;
    // 学历要求 985/211/硕士 至少出现一个
    const allKws = JSON.stringify(prof);
    assert.ok(
      /985|211|硕士/.test(allKws),
      `profile 应含学历信号 (985/211/硕士), 实际: ${allKws.slice(0, 300)}`
    );
    // 必须有"硬性约束"维度
    const hardDim = prof.dimensions.find((d) => d.required === true);
    assert.ok(hardDim, "应有 required=true 的硬性维度");
    // exclude 不强制要求有内容 (LLM 可能不返回 red_flags 如果 profileRaw 里没明确提)

    // ---- 搜索关键词 ----
    const kw = r.body.searchKeywords;
    // boolean 应含 AND
    assert.ok(/\bAND\b|\bOR\b/.test(kw.internal.boolean), `boolean 应含 AND/OR, 实际: ${kw.internal.boolean}`);
    // 必含 Java/Go 至少一个
    const allSkills = kw.external.skills.join(" ") + " " + kw.external.title.join(" ");
    assert.ok(/Java|Go/i.test(allSkills), `skills 应含 Java 或 Go, 实际: ${allSkills}`);
    // companies 应有大厂
    assert.ok(
      kw.external.companies.length >= 2,
      `companies 应 >= 2 个, 实际: ${JSON.stringify(kw.external.companies)}`
    );

    console.log(`  ✓ title: ${p.title}`);
    console.log(`  ✓ urgency: ${p.urgency} · est: ${p.estimatedDays}d · fee: ${p.feePercent}%`);
    console.log(`  ✓ hardDim[0]: ${hardDim.name} = ${hardDim.keywords.join("|")}`);
    console.log(`  ✓ mustHave: ${prof.mustHave.length} · exclude: ${prof.exclude.length}`);
    console.log(`  ✓ boolean: ${kw.internal.boolean}`);
    console.log(`  ✓ companies: ${kw.external.companies.join(", ")}`);
  });
});

// ====== ④ 9 预设模板 ID ======
describe("9 预设模板 ID", () => {
  test("9 个 presetId 都能被 validateInput 接受 (无 LLM)", async () => {
    if (!serverUp) return;
    for (const presetId of ALL_PRESET_IDS) {
      const r = await callParse({
        jdText: "测试 JD 文本, 验证预设 ID 合法性",
        profilePresetId: presetId,
      });
      assert.equal(r.status, 200, `presetId=${presetId} 期望 200, 实际 ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
      assert.equal(r.body.ok, true);
      // 关键: 预设路径必须把 presetId 回填到 profile
      assert.equal(r.body.profile.presetId, presetId, `profile.presetId 应回填 ${presetId}`);
      // 画像必须有维度 (LLM 实际跑了)
      assert.ok(r.body.profile.dimensions.length > 0, `${presetId} dimensions 为空`);
      // 搜索关键词必须有
      assert.ok(r.body.searchKeywords.external.title.length > 0, `${presetId} external.title 为空`);
      console.log(`  ✓ ${presetId} → ${r.body.profile.level || "?"} · ${r.body.profile.dimensions.length} 维`);
    }
  });
});

// ====== ⑤ 平台 URL 兜底 ======
describe("平台 URL 自动兜底", () => {
  test("4 平台 URL 都 https:// 开头且包含编码关键词", async (t) => {
    if (!serverUp) return t.skip();
    const r = await callParse({ jdText: SIMPLE_JD });
    assert.equal(r.status, 200);
    const p = r.body.searchKeywords.platforms;
    for (const k of ["liepin", "boss", "linkedin", "job51"]) {
      assert.ok(p[k]?.startsWith("https://"), `${k} URL 应 https://, 实际: ${p[k]}`);
    }
    // liepin 应含 key= 参数
    assert.ok(/[?&]key=/.test(p.liepin), `liepin 应含 key= 参数, 实际: ${p.liepin}`);
    // boss 应含 query= 参数
    assert.ok(/[?&]query=/.test(p.boss), `boss 应含 query= 参数, 实际: ${p.boss}`);
  });
});
