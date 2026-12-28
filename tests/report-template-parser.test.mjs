// AI Hunter 报告模板解析器测试 (D1 工具 #18 / T3.2)
// 跑法: npx tsx tests/report-template-parser.test.mjs
//       (绕过 next dev server, 直接 import TS 函数 + 调 LLM)
//
// 覆盖:
//   ① 标准推荐报告模板 - 应识别 5+ 字段 (走真 LLM)
//   ② 文件名模式 - 应包含日期占位符 (走真 LLM)
//   ③ generateFilename 单元测试 (纯函数, 不走 LLM)
//   ④ 空文本兜底 (不走 LLM)
//   ⑤ 超长文本边界 (走 LLM 上限校验)
//   ⑥ Offer 报告模板 - 至少 1 个章节 (走真 LLM)
//
// 跟 tests/job-profile.test.mjs 同模式:
//   - 用 node:test 内置, 无需第三方依赖
//   - 先 load .env.local 再 import TS 函数 (否则 llm.ts 顶层 initClients 读不到 KEY)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// 必须在 import report-template-parser.ts 之前加载 env,否则 llm.ts 顶层 initClients 读不到 KEY
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
  const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}
if (process.env.DEBUG_ENV) {
  console.log("[env] BASE_URL:", process.env.MINIMAX_BASE_URL);
  console.log("[env] KEY1 set:", !!process.env.MINIMAX_API_KEY_PRIMARY);
  console.log("[env] MODEL:", process.env.MINIMAX_MODEL);
}

// 用 jiti 加载 TS (node 22 原生 ESM 不认识 "@/lib" 别名, src/lib/report-template-parser.ts 内部
// import { llmChat } from "@/lib/llm" 会 ERR_MODULE_NOT_FOUND)
// tests/_jiti-helper.mjs 是仓库里现成的 jiti 封装 (alias: @ -> src/), 复用它
const { loadTsModule } = await import("./_jiti-helper.mjs");
const { parseReportTemplate, generateFilename, emptyTemplate } = await loadTsModule(
  "src/lib/report-template-parser.ts"
);

// 真实模板文本 (模拟猎头公司上传的标准 .docx 模板)
const STANDARD_RECOMMEND_TEMPLATE = `
推荐报告

候选人姓名: {candidate_name}
项目名称: {project_name}
客户名称: {client_name}
猎企名称: {company_name}
岗位名称: {position}
推荐日期: {date}

一、候选人简介
{candidate_name} 拥有 5 年互联网产品经理经验,曾就职于阿里巴巴、字节跳动等大厂。

二、核心技能
- 5+ 年产品规划经验
- toC 用户增长方向
- 跨部门协调能力强

三、推荐理由
适合 {project_name} 项目,因为 {candidate_name} 有大厂背景 + 行业匹配 + 文化契合。

四、薪酬范围
期望年薪: 50-70 万
客户预算: {client_name} 提供 60-80 万

五、面试安排
第一轮: HR 面
第二轮: 业务面
第三轮: 高管面
`;

const OFFER_TEMPLATE = `
Offer 决策报告

候选人: {candidate_name}
项目: {project_name}
客户: {client_name}
日期: {date}

一、Offer 决策矩阵
候选人期望: 60W
客户预算: 55W
缺口: 5W

二、推荐 Offer
推荐 58W, 议价空间 55-62W

三、风险评估
- 候选人已有 1 个竞对 offer
- 客户可加预算到 60W

四、跟进建议
本周内发出 Offer 沟通, 争取 3 天内签约。
`;

// ============== ① 标准推荐报告模板 (走真 LLM) ==============
describe("标准推荐报告模板", () => {
  test("应识别 5+ 字段,含 candidate_name/project_name/date", async () => {
    const start = Date.now();
    const r = await parseReportTemplate(STANDARD_RECOMMEND_TEMPLATE);
    const dur = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`[LLM 耗时] ${dur}s`);

    // schema 校验
    assert.ok(r.template, "template 必须存在");
    assert.ok(Array.isArray(r.template.fields), "fields 必须是 array");
    assert.equal(typeof r.template.filenamePattern, "string", "filenamePattern 必须是 string");
    assert.ok(Array.isArray(r.template.contentSections), "contentSections 必须是 array");

    // 元数据
    assert.equal(r.originalLength, STANDARD_RECOMMEND_TEMPLATE.length);
    assert.equal(typeof r.model, "string");

    // 应识别 5+ 字段
    assert.ok(
      r.template.fields.length >= 5,
      `fields 应 >= 5, 实际 ${r.template.fields.length}: ${r.template.fields.map((f) => f.key).join(", ")}`
    );

    // 应包含核心字段
    const keys = r.template.fields.map((f) => f.key);
    assert.ok(keys.includes("candidate_name"), `应识别 candidate_name, 实际 keys: ${keys.join(", ")}`);
    assert.ok(keys.includes("project_name"), `应识别 project_name, 实际 keys: ${keys.join(", ")}`);
    assert.ok(keys.includes("date"), `应识别 date, 实际 keys: ${keys.join(", ")}`);

    // 字段结构: key snake_case + label 中文
    const KEY_RE = /^[a-z][a-z0-9_]*$/;
    for (const f of r.template.fields) {
      assert.match(f.key, KEY_RE, `key 必须是 snake_case: ${f.key}`);
      assert.ok(typeof f.label === "string" && f.label.length > 0, `label 必须非空: ${f.key}`);
      assert.equal(typeof f.order, "number", `order 必须是 number: ${f.key}`);
      assert.ok(f.order > 0, `order 必须 > 0: ${f.key}`);
    }

    // order 连续 (1, 2, 3, ...)
    const orders = r.template.fields.map((f) => f.order);
    for (let i = 0; i < orders.length; i++) {
      assert.equal(orders[i], i + 1, `order 应从 1 连续, 实际 ${orders.join(", ")}`);
    }

    // 应有 2+ 章节 (一、二、...)
    assert.ok(
      r.template.contentSections.length >= 2,
      `contentSections 应 >= 2, 实际 ${r.template.contentSections.length}: ${r.template.contentSections.map((s) => s.heading).join(" | ")}`
    );

    // 章节结构
    for (const s of r.template.contentSections) {
      assert.equal(typeof s.heading, "string");
      assert.ok(s.heading.length > 0, `heading 必须非空`);
      assert.equal(typeof s.bodyTemplate, "string");
    }

    console.log(`  ✓ 字段 [${r.template.fields.length}]: ${r.template.fields.map((f) => f.key).join(", ")}`);
    console.log(`  ✓ 标签: ${r.template.fields.slice(0, 4).map((f) => `${f.key}→${f.label}`).join(" | ")}`);
    console.log(`  ✓ 文件名模式: ${r.template.filenamePattern}`);
    console.log(`  ✓ 章节 [${r.template.contentSections.length}]: ${r.template.contentSections.map((s) => s.heading).join(" | ")}`);
  });
});

// ============== ② 文件名模式 (走真 LLM) ==============
describe("文件名模式", () => {
  test("应包含 {date} 占位符 + .docx 扩展", async () => {
    const r = await parseReportTemplate(STANDARD_RECOMMEND_TEMPLATE);
    assert.ok(
      r.template.filenamePattern.includes("{date}"),
      `filenamePattern 应包含 {date}, 实际 ${r.template.filenamePattern}`
    );
    assert.ok(
      /\.docx$/i.test(r.template.filenamePattern),
      `filenamePattern 应以 .docx 结尾, 实际 ${r.template.filenamePattern}`
    );
    // 应包含 candidate_name 占位符
    assert.ok(
      r.template.filenamePattern.includes("candidate_name"),
      `filenamePattern 应包含 candidate_name, 实际 ${r.template.filenamePattern}`
    );
    console.log(`  ✓ filenamePattern: ${r.template.filenamePattern}`);
  });
});

// ============== ③ generateFilename 单元测试 (纯函数, 不走 LLM) ==============
describe("generateFilename 单元测试", () => {
  test("应替换所有 {xxx} 占位符, {date} 自动填今日", () => {
    const template = {
      fields: [],
      filenamePattern: "{candidate_name}-{project_name}-{date}.docx",
      contentSections: [],
    };

    const filename = generateFilename(template, {
      candidate_name: "张三",
      project_name: "阿里P7",
    });

    // {date} 应自动填今日 YYYYMMDD (8 位数字)
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    assert.equal(filename, `张三-阿里P7-${today}.docx`, `filename 应 = 张三-阿里P7-${today}.docx, 实际 ${filename}`);

    console.log(`  ✓ filename: ${filename}`);
  });

  test("未提供的字段值 - 替换为 unknown, 不留 {xxx} 残留", () => {
    const template = {
      fields: [],
      filenamePattern: "{candidate_name}-{client_name}-{date}.docx",
      contentSections: [],
    };

    const filename = generateFilename(template, {
      candidate_name: "李四",
      // client_name 未提供
    });

    assert.equal(filename, `李四-unknown-${new Date().toISOString().slice(0, 10).replace(/-/g, "")}.docx`);
    assert.ok(!filename.includes("{"), `filename 不应含 {xxx} 残留, 实际 ${filename}`);
    console.log(`  ✓ filename: ${filename}`);
  });

  test("特殊字符安全 (Windows 非法字符应替换为 _)", () => {
    const template = {
      fields: [],
      filenamePattern: "{candidate_name}-{date}.docx",
      contentSections: [],
    };

    // 包含 / \ : * ? " < > |  的候选人名
    const filename = generateFilename(template, {
      candidate_name: 'A/B\\C:D*E?F"G<H>I|J',
    });

    // 所有非法字符应替换为 _
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    assert.equal(filename, `A_B_C_D_E_F_G_H_I_J-${today}.docx`);
    assert.ok(!/[\\/:*?"<>|]/.test(filename), `filename 不应含 Windows 非法字符`);
    console.log(`  ✓ filename: ${filename}`);
  });

  test("空值替换为 '' (空字符串), 不留 undefined", () => {
    const template = {
      fields: [],
      filenamePattern: "{candidate_name}-{date}.docx",
      contentSections: [],
    };

    const filename = generateFilename(template, {
      candidate_name: "", // 空字符串
    });

    // 期望: "--YYYYMMDD.docx"
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    assert.ok(filename.startsWith("-"), `空 candidate_name 应替换为 '', 实际 ${filename}`);
    assert.ok(filename.endsWith(`-${today}.docx`));
    console.log(`  ✓ filename: ${filename}`);
  });
});

// ============== ④ 空文本兜底 (不走 LLM) ==============
describe("空文本兜底", () => {
  test("空字符串 - 应返空 template + 不调 LLM (model='none')", async () => {
    const r = await parseReportTemplate("");
    assert.equal(r.model, "none", "空字符串不应调 LLM");
    assert.equal(r.durationMs, 0, "空字符串 durationMs 应为 0");
    assert.equal(r.originalLength, 0);
    assert.deepEqual(r.template.fields, []);
    assert.equal(typeof r.template.filenamePattern, "string");
    assert.ok(r.template.filenamePattern.includes("{date}"), "filenamePattern 兜底应含 {date}");
    assert.deepEqual(r.template.contentSections, []);
    console.log(`  ✓ 空文本兜底通过 (model=none, fields=[], filenamePattern=${r.template.filenamePattern})`);
  });

  test("纯空白字符串 - 也走空文本分支", async () => {
    const r = await parseReportTemplate("   \n\t  ");
    assert.equal(r.model, "none");
    assert.deepEqual(r.template.fields, []);
    console.log("  ✓ 纯空白兜底通过");
  });
});

// ============== ⑤ 超长文本边界 ==============
describe("超长文本边界", () => {
  test("超过 16000 字符 - 应 throw (API 层返 413)", async () => {
    const tooLong = "推荐报告 " + "A".repeat(20000);
    await assert.rejects(
      () => parseReportTemplate(tooLong),
      /超过 16000 字符上限/,
      "超长应 throw"
    );
    console.log("  ✓ 超长 throw 通过 (20000 字符)");
  });
});

// ============== ⑥ Offer 报告模板 (走真 LLM) ==============
describe("Offer 报告模板", () => {
  test("应识别至少 1 个章节 + 字段", async () => {
    const r = await parseReportTemplate(OFFER_TEMPLATE);

    // schema 校验
    assert.ok(Array.isArray(r.template.fields));
    assert.ok(Array.isArray(r.template.contentSections));
    assert.equal(typeof r.template.filenamePattern, "string");

    // Offer 模板至少 1 章节 (LLM 自由判断, 但 Offer 模板明确有章节)
    assert.ok(
      r.template.contentSections.length >= 1,
      `contentSections 应 >= 1, 实际 ${r.template.contentSections.length}: ${r.template.contentSections.map((s) => s.heading).join(" | ")}`
    );

    // 应识别 candidate_name / project_name / client_name / date
    const keys = r.template.fields.map((f) => f.key);
    assert.ok(
      keys.includes("candidate_name"),
      `Offer 模板应识别 candidate_name, 实际 keys: ${keys.join(", ")}`
    );
    assert.ok(
      keys.includes("date"),
      `Offer 模板应识别 date, 实际 keys: ${keys.join(", ")}`
    );

    console.log(`  ✓ Offer 字段 [${r.template.fields.length}]: ${keys.join(", ")}`);
    console.log(`  ✓ Offer 章节 [${r.template.contentSections.length}]: ${r.template.contentSections.map((s) => s.heading).join(" | ")}`);
    console.log(`  ✓ Offer filenamePattern: ${r.template.filenamePattern}`);
  });
});

// ============== ⑦ emptyTemplate 单元测试 (不走 LLM) ==============
describe("emptyTemplate 兜底结构", () => {
  test("应返 3 大字段空结构", () => {
    const t = emptyTemplate();
    assert.deepEqual(t.fields, []);
    assert.equal(typeof t.filenamePattern, "string");
    assert.ok(t.filenamePattern.includes("{date}"));
    assert.ok(t.filenamePattern.includes(".docx"));
    assert.deepEqual(t.contentSections, []);
    console.log(`  ✓ emptyTemplate: {fields: [], filenamePattern: '${t.filenamePattern}', contentSections: []}`);
  });
});
