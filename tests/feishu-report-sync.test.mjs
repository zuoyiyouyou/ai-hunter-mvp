// AI Hunter · 报告同步飞书 测试 (D1 #18 v1.1 升级 / T2.2 飞书做深)
// 运行: npx tsx tests/feishu-report-sync.test.mjs
//       (绕过 next dev server, 直接 import TS 函数)
//
// 覆盖 (8 个 case):
//   1) buildReportCard 构造正确 (header.blue + 字段列表 + 按钮 + 摘要)
//   2) extractFieldValues 从 reportText 正则提取
//   3) extractFieldValues 兜底 (ReportData → field key)
//   4) buildReportDataFromContext 工厂
//   5) buildSimpleTemplate 模板构造
//   6) syncReportToFeishu 入参校验 (缺 candidateName → 返 error)
//   7) syncReportToFeishu 缺 APP_SECRET → 返 send_failed
//   8) syncReportToFeishu 全流程: mock sendNotifyCard → 返 ok + messageId
//
// 设计: 跟 report-template-parser.test.mjs 同模式 (纯函数优先, 端到端可选)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// load .env.local (必须在 import TS 前)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
  const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
}

// dynamic import (避免 ESM 提升) - 用 jiti 处理 TS + @ alias
const { loadTsModule } = await import("./_jiti-helper.mjs");
const {
  buildReportCard,
  extractFieldValues,
  buildReportDataFromContext,
  buildSimpleTemplate,
  syncReportToFeishu,
} = await loadTsModule("src/lib/feishu-report-sync.ts");
const { emptyTemplate } = await loadTsModule("src/lib/report-template-parser.ts");

// ============== ① buildReportCard 构造正确 ==============
describe("buildReportCard 卡片构造", () => {
  test("应返回 蓝色 header + 字段列表 + 摘要 + 按钮", () => {
    const data = {
      candidateId: "c-1",
      candidateName: "王晓明",
      projectName: "蚂蚁集团 · 高级架构师",
      clientName: "蚂蚁集团",
      position: "高级架构师",
      reportType: "recommend",
      reportText: "推荐报告正文",
      reportSummary: "王晓明 拥有 10 年 Java 经验...",
    };
    const template = buildSimpleTemplate([
      { key: "candidate_name", label: "候选人姓名", order: 1 },
      { key: "project_name", label: "项目名称", order: 2 },
      { key: "date", label: "报告日期", order: 3 },
    ]);
    const fieldValues = {
      candidate_name: "王晓明",
      project_name: "蚂蚁集团 · 高级架构师",
      date: "2026-07-17",
    };
    const card = buildReportCard(data, template, fieldValues);

    // header
    assert.equal(card.header?.template, "blue", "header.template 应为 blue");
    assert.ok(
      card.header?.title?.content?.includes("王晓明"),
      "header.title 应含候选人姓名"
    );

    // elements 至少 4 个 (元信息 + 字段 + 摘要 + 按钮)
    const elements = card.elements;
    assert.ok(elements.length >= 4, `elements 应 >= 4, 实际 ${elements.length}`);

    // 字段列表 element
    const fieldDiv = elements.find((e) =>
      e?.text?.content?.includes("关键字段")
    );
    assert.ok(fieldDiv, "应含'关键字段' div");
    assert.ok(
      fieldDiv.text.content.includes("候选人姓名") &&
        fieldDiv.text.content.includes("王晓明"),
      "字段列表应含 label + value"
    );

    // 摘要 element
    const summaryDiv = elements.find((e) =>
      e?.text?.content?.includes("报告摘要")
    );
    assert.ok(summaryDiv, "应含'报告摘要' div");
    assert.ok(
      summaryDiv.text.content.includes("王晓明 拥有 10 年"),
      "摘要应含原文"
    );

    // 按钮 element
    const action = elements.find((e) => e?.tag === "action");
    assert.ok(action, "应含 action 元素");
    const button = action.actions?.[0];
    assert.equal(button?.text?.content, "查看完整报告");
    assert.equal(button?.type, "primary");
    assert.ok(
      button?.url?.includes("/advisor/candidates/c-1/report"),
      `按钮 URL 应含 /advisor/candidates/c-1/report, 实际 ${button?.url}`
    );
  });

  test("无字段时仍可构造 (兜底)", () => {
    const data = {
      candidateId: "c-2",
      candidateName: "李婧",
      projectName: "字节 · 前端",
      clientName: "字节跳动",
      reportType: "offer",
      reportText: "Offer 报告",
    };
    const card = buildReportCard(data, emptyTemplate(), {});
    assert.equal(card.header?.template, "blue");
    const elements = card.elements;
    // 至少有 元信息 + 按钮 (无字段列表)
    assert.ok(elements.length >= 3, "无字段时 elements 仍 >= 3");
  });
});

// ============== ② extractFieldValues 正则提取 ==============
describe("extractFieldValues 字段提取", () => {
  test("应从 '字段: 值' 格式提取 (优先于兜底)", () => {
    const template = buildSimpleTemplate([
      { key: "candidate_name", label: "候选人姓名", order: 1 },
      { key: "project_name", label: "项目名称", order: 2 },
    ]);
    const data = {
      candidateId: "c-1",
      candidateName: "王晓明",
      projectName: "蚂蚁集团 · 高级架构师",
      clientName: "蚂蚁集团",
      reportType: "recommend",
      reportText: "",
    };
    const reportText = `
候选人姓名: 张三
项目名称: 字节跳动 · 前端P6
`;
    const values = extractFieldValues(template, data, reportText);

    // 正则提取优先于 ReportData 兜底
    assert.equal(values.candidate_name, "张三", "应从 reportText 提取 张三 (不是兜底 王晓明)");
    assert.equal(values.project_name, "字节跳动 · 前端P6", "应从 reportText 提取 字节跳动 (不是兜底 蚂蚁)");
  });

  test("reportText 无对应字段时 → 走 ReportData 兜底", () => {
    const template = buildSimpleTemplate([
      { key: "candidate_name", label: "候选人姓名", order: 1 },
      { key: "client_name", label: "客户名称", order: 2 },
    ]);
    const data = {
      candidateId: "c-1",
      candidateName: "李婧",
      projectName: "字节 · 前端",
      clientName: "字节跳动",
      reportType: "resume",
      reportText: "无任何字段标签",
    };
    const values = extractFieldValues(template, data, data.reportText);
    assert.equal(values.candidate_name, "李婧", "兜底应取 candidateName");
    assert.equal(values.client_name, "字节跳动", "兜底应取 clientName");
  });

  test("空字段值 → 返空字符串 (不返 undefined)", () => {
    const template = buildSimpleTemplate([
      { key: "position", label: "岗位", order: 1 },
    ]);
    const data = {
      candidateId: "c-1",
      candidateName: "X",
      projectName: "Y",
      clientName: "Z",
      // position 故意不传
      reportType: "offer",
      reportText: "",
    };
    const values = extractFieldValues(template, data, data.reportText);
    assert.equal(values.position, "");
  });
});

// ============== ③ buildReportDataFromContext 工厂 ==============
describe("buildReportDataFromContext 工厂", () => {
  test("应正确构造 ReportData (含 generatedAt)", () => {
    const data = buildReportDataFromContext({
      candidateId: "c-1",
      candidateName: "王晓明",
      projectName: "蚂蚁集团",
      clientName: "蚂蚁",
      companyName: "ABC 猎头",
      position: "P7",
      reportType: "recommend",
      reportText: "正文",
      reportSummary: "摘要",
      advisorFeishuId: "ou_xxx",
    });
    assert.equal(data.candidateId, "c-1");
    assert.equal(data.candidateName, "王晓明");
    assert.equal(data.projectName, "蚂蚁集团");
    assert.equal(data.clientName, "蚂蚁");
    assert.equal(data.companyName, "ABC 猎头");
    assert.equal(data.position, "P7");
    assert.equal(data.reportType, "recommend");
    assert.equal(data.advisorFeishuId, "ou_xxx");
    assert.ok(data.generatedAt, "应自动设 generatedAt");
    assert.ok(new Date(data.generatedAt).getTime() > 0, "generatedAt 必须是有效 ISO");
  });
});

// ============== ④ buildSimpleTemplate ==============
describe("buildSimpleTemplate", () => {
  test("应按入参顺序生成 fields + 默认 filenamePattern", () => {
    const t = buildSimpleTemplate([
      { key: "candidate_name", label: "人选姓名", order: 1 },
      { key: "project_name", label: "项目", order: 2 },
    ]);
    assert.equal(t.fields.length, 2);
    assert.equal(t.fields[0].key, "candidate_name");
    assert.equal(t.fields[0].label, "人选姓名");
    assert.equal(t.fields[0].order, 1);
    assert.ok(t.filenamePattern.includes("{date}"), "filenamePattern 应含 {date}");
    assert.ok(t.filenamePattern.includes(".docx"), "filenamePattern 应含 .docx");
  });
});

// ============== ⑤ syncReportToFeishu 入参校验 ==============
describe("syncReportToFeishu 入参校验", () => {
  test("入参非对象 → 返 invalid_data error", async () => {
    const r = await syncReportToFeishu(null);
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_data");
  });

  test("缺 candidateName → 返 missing_candidate_or_project", async () => {
    const r = await syncReportToFeishu({
      candidateId: "c-1",
      candidateName: "",
      projectName: "X",
      clientName: "Y",
      reportType: "recommend",
      reportText: "正文",
    });
    assert.equal(r.ok, false);
    assert.equal(r.error, "missing_candidate_or_project");
  });

  test("缺 reportText → 返 missing_report_text", async () => {
    const r = await syncReportToFeishu({
      candidateId: "c-1",
      candidateName: "X",
      projectName: "Y",
      clientName: "Z",
      reportType: "recommend",
      reportText: "",
    });
    assert.equal(r.ok, false);
    assert.equal(r.error, "missing_report_text");
  });
});

// ============== ⑥ syncReportToFeishu 缺 APP_SECRET 兜底 ==============
describe("syncReportToFeishu 缺 APP_SECRET 兜底", () => {
  test("未设 APP_SECRET 时 → 返 send_failed (不抛 throw)", async () => {
    // Mock fetch 让 im/v1/messages 返 401,模拟 APP_SECRET 无效
    const ORIG_FETCH = globalThis.fetch;
    globalThis.fetch = (async (url) => {
      const u = String(url);
      if (u.includes("/auth/v3/tenant_access_token")) {
        // token 返 401 (模拟 secret 错误)
        return {
          ok: false,
          status: 401,
          json: async () => ({ code: 99991663, msg: "invalid app_secret" }),
        };
      }
      return { ok: false, json: async () => ({ code: 999, msg: "unknown" }) };
    });

    try {
      const r = await syncReportToFeishu({
        candidateId: "c-1",
        candidateName: "王晓明",
        projectName: "蚂蚁集团",
        clientName: "蚂蚁",
        reportType: "recommend",
        reportText: "推荐报告正文 - 含 {candidate_name} 等占位符",
      });
      // token 失败时 sendNotify 抛错,被 syncReportToFeishu catch → 返 ok:false + error: "send_failed"
      assert.equal(r.ok, false, "应返 ok:false (token 失败)");
      assert.ok(["send_failed", "internal_error"].includes(r.error), `error 应 send_failed 或 internal_error, 实际 ${r.error}`);
      // 仍返 card + fieldCount (供调试)
      assert.ok(r.card, "缺 SECRET 时仍返 card JSON");
      assert.equal(typeof r.fieldCount, "number", "应返 fieldCount");
      assert.ok(r.filename, "应返 filename");
      assert.ok(r.durationMs !== undefined, "应返 durationMs");
      console.log(`  ✓ token 失败兜底: error=${r.error}, fieldCount=${r.fieldCount}, filename=${r.filename}`);
    } finally {
      globalThis.fetch = ORIG_FETCH;
    }
  });
});

// ============== ⑦ syncReportToFeishu 完整流程 (mock sendNotifyCard) ==============
describe("syncReportToFeishu 全流程 (mock)", () => {
  test("mock sendNotifyCard → 返 ok + messageId + card + fieldCount + filename", async () => {
    const ORIG_SECRET = process.env.FEISHU_AI_HUNTER_APP_SECRET;
    const ORIG_FETCH = globalThis.fetch;

    // parseReportTemplate 走 LLM, 而下面把 globalThis.fetch 整个换成 mock 之后,
    // LLM 的 HTTP 请求也会被拦掉 (OpenAI SDK 建 client 时捕获 globalThis.fetch)
    // → LLM 失败 → parseReportTemplate 兜底返 emptyTemplate → fieldCount 0.
    // 这里把 parser 换成确定性的 6 字段模板 (跟下面 reportText 里的占位符一一对应),
    // 让 fieldCount 可预期; parser 自身的 LLM 解析行为由 tests/report-template-parser.test.mjs 覆盖.
    const rtpMod = await loadTsModule("src/lib/report-template-parser.ts");
    const ORIG_parse = rtpMod.parseReportTemplate;
    rtpMod.parseReportTemplate = async (text) => ({
      template: buildSimpleTemplate([
        { key: "candidate_name", label: "候选人姓名", order: 1 },
        { key: "project_name", label: "项目名称", order: 2 },
        { key: "client_name", label: "客户名称", order: 3 },
        { key: "company_name", label: "公司名称", order: 4 },
        { key: "position", label: "岗位名称", order: 5 },
        { key: "date", label: "推荐日期", order: 6 },
      ]),
      originalLength: text.length,
      durationMs: 0,
      model: "mock-llm",
    });

    // 设一个 fake secret + 拦截 fetch
    process.env.FEISHU_AI_HUNTER_APP_SECRET = "fake_secret_for_test";
    globalThis.fetch = (async (url, _init) => {
      const u = String(url);
      if (u.includes("/auth/v3/tenant_access_token")) {
        return {
          ok: true,
          json: async () => ({ code: 0, msg: "ok", tenant_access_token: "mock_token", expires_in: 7200 }),
        };
      }
      if (u.includes("/im/v1/messages")) {
        return {
          ok: true,
          json: async () => ({ code: 0, msg: "ok", data: { message_id: "om_test_report_001" } }),
        };
      }
      return { ok: false, json: async () => ({ code: 999, msg: "unknown" }) };
    }) ;

    try {
      const r = await syncReportToFeishu({
        candidateId: "c-1",
        candidateName: "王晓明",
        projectName: "蚂蚁集团 · 高级架构师",
        clientName: "蚂蚁集团",
        position: "高级架构师",
        reportType: "recommend",
        // reportText 用填好的真实值 (不是 {candidate_name} 这种未填充占位符):
        // extractFieldValues 是按 "标签: 值" 从 reportText 正则取值的, 取到占位符原文的话
        // filename 会变成 "unknown-<date>.docx" (generateFilename 兜底), 跟下面
        // "filename 应含候选人姓名" 的断言对不上.
        reportText: `
推荐报告

候选人姓名: 王晓明
项目名称: 蚂蚁集团 · 高级架构师
客户名称: 蚂蚁集团
公司名称: 蚂蚁集团
岗位名称: 高级架构师
推荐日期: 2026-07-17

一、候选人简介
王晓明 拥有 10 年 Java 经验。

二、推荐理由
适合 蚂蚁集团 · 高级架构师 项目。
`,
        reportSummary: "王晓明 拥有 10 年 Java 经验, 来自阿里 P7, 适合蚂蚁集团高级架构师岗位。",
      });

      assert.equal(r.ok, true, `应 ok:true, 实际 error: ${r.error} - ${r.errorMessage}`);
      assert.equal(r.messageId, "om_test_report_001");
      assert.ok(r.card, "应返 card");
      assert.equal(r.card?.header?.template, "blue", "card header 应为 blue");
      assert.ok(r.fieldCount >= 5, `应提取 5+ 字段, 实际 ${r.fieldCount}`);
      assert.ok(r.filename, "应生成 filename");
      assert.ok(r.filename.includes("王晓明"), `filename 应含候选人姓名: ${r.filename}`);
      assert.ok(r.durationMs !== undefined && r.durationMs >= 0);

      console.log(`  ✓ messageId: ${r.messageId}`);
      console.log(`  ✓ fieldCount: ${r.fieldCount}`);
      console.log(`  ✓ filename: ${r.filename}`);
      console.log(`  ✓ durationMs: ${r.durationMs}`);
    } finally {
      rtpMod.parseReportTemplate = ORIG_parse;
      if (ORIG_SECRET !== undefined) {
        process.env.FEISHU_AI_HUNTER_APP_SECRET = ORIG_SECRET;
      } else {
        delete process.env.FEISHU_AI_HUNTER_APP_SECRET;
      }
      globalThis.fetch = ORIG_FETCH;
    }
  });
});

// ============== ⑧ syncReportToFeishu LLM 兜底 ==============
describe("syncReportToFeishu LLM 失败兜底", () => {
  test("parseReportTemplate LLM 失败 → 返 emptyTemplate, syncReportToFeishu 仍能推飞书", async () => {
    // mock parseReportTemplate 直接返 emptyTemplate (模拟 LLM 失败)
    const rtpMod = await loadTsModule("src/lib/report-template-parser.ts");
    const ORIG_parse = rtpMod.parseReportTemplate;
    rtpMod.parseReportTemplate = async (text) => ({
      template: rtpMod.emptyTemplate(),
      originalLength: text.length,
      durationMs: 0,
      model: "mock-llm-failed",
    });

    // mock fetch
    const ORIG_FETCH = globalThis.fetch;
    globalThis.fetch = (async (url) => {
      const u = String(url);
      if (u.includes("/auth/v3/tenant_access_token")) {
        return {
          ok: true,
          json: async () => ({ code: 0, tenant_access_token: "mock_token", expires_in: 7200 }),
        };
      }
      if (u.includes("/im/v1/messages")) {
        return {
          ok: true,
          json: async () => ({ code: 0, data: { message_id: "om_fallback_001" } }),
        };
      }
      return { ok: false, json: async () => ({ code: 999 }) };
    });

    try {
      const r = await syncReportToFeishu({
        candidateId: "c-1",
        candidateName: "X",
        projectName: "Y",
        clientName: "Z",
        reportType: "resume",
        reportText: "非空报告内容 (parseTemplate 被 mock 成返 emptyTemplate)",
      });

      // 即使 LLM 失败, syncReportToFeishu 仍能推飞书
      assert.equal(r.ok, true, `应 ok:true, 实际 error: ${r.error} - ${r.errorMessage}`);
      assert.equal(r.messageId, "om_fallback_001");
      assert.equal(r.fieldCount, 0, "空模板 fieldCount 应为 0");
      assert.ok(r.filename, "兜底 filename 仍生成");
      console.log(`  ✓ LLM 失败兜底: messageId=${r.messageId}, fieldCount=${r.fieldCount}, filename=${r.filename}`);
    } finally {
      rtpMod.parseReportTemplate = ORIG_parse;
      globalThis.fetch = ORIG_FETCH;
    }
  });
});
