// 推荐报告 · 手动上传已有报告附件 + 来源字段回归测试 (2026-12-29)
//
// 起因 (维护者): 「AI 推荐报告应该可选，也有可能直接录入做好的推荐报告附件」
//
// 本文件锁:
//   1) 新建页有「AI 自动生成 / 上传已有推荐报告」两种模式, 上传模式走 /api/fcg-recommend/upload;
//   2) 上传接口: requireBusinessUser + source=manual + 附件 type=recommendation 且关联 reportId;
//   3) 详情页: source=manual 时展示「手动上传」与报告附件列表 (不渲染 AI 7 段);
//   4) 列表页: 手动报告显示「手动上传」标签, 不参与 AI 评分均值, 不新增列;
//   5) 导出/打印对 manual 报告走保护分支;
//   6) 附件上传接口支持可选 reportId; schema/init-db 有 source + reportId 列。
//
// 运行: node --test tests/manual-report-upload.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
const readRoot = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

const NEW_PAGE = "app/fcg-recommend/new/page.tsx";
const DETAIL_PAGE = "app/fcg-recommend/[id]/page.tsx";
const LIST_PAGE = "app/fcg-recommend/page.tsx";
const UPLOAD_API = "app/api/fcg-recommend/upload/route.ts";
const EXPORT_API = "app/api/fcg-recommend/[id]/export/route.ts";
const PRINT_PAGE = "app/fcg-recommend/[id]/print/page.tsx";
const ATTACH_API = "app/api/admin/candidates/[id]/attachments/route.ts";

describe("推荐报告 · 手动上传已有报告附件 (2026-12-29)", () => {
  test("1) 新建页提供 AI 生成 / 上传已有推荐报告 两种方式", () => {
    const src = read(NEW_PAGE);
    assert.ok(src.includes("AI 自动生成"), "应有 AI 自动生成模式");
    assert.ok(src.includes("上传已有推荐报告"), "应有上传已有推荐报告模式");
    assert.ok(src.includes("/api/fcg-recommend/upload"), "上传模式应调 /api/fcg-recommend/upload");
    assert.ok(src.includes('accept=".pdf,.doc,.docx,.md,.txt,.png,.jpg,.jpeg"'), "文件选择应限制常见文档格式");
    assert.ok(src.includes("multiple"), "支持多文件");
    assert.ok(src.includes("FormData"), "上传走 multipart FormData");
    assert.ok(src.includes('fetch("/api/fcg-recommend"'), "AI 生成仍调原接口");
  });

  test("2) 上传接口: 业务角色鉴权 + source=manual + 附件挂 reportId", () => {
    const src = read(UPLOAD_API);
    assert.ok(src.includes("requireBusinessUser"), "应受业务角色守卫");
    assert.ok(src.includes("REPORT_SOURCE_MANUAL"), "source 应为 manual 常量");
    assert.ok(src.includes("MANUAL_RECOMMENDATION"), "recommendation 用 manual 占位");
    assert.ok(src.includes('type: "recommendation"'), "文件写入候选人附件 type=recommendation");
    assert.ok(src.includes("reportId: report.id"), "附件应关联 reportId");
    assert.ok(src.includes("project_not_approved"), "关联项目未审核通过应拒绝");
  });

  test("3) 详情页: manual 报告展示手动上传 + 报告附件列表", () => {
    const src = read(DETAIL_PAGE);
    assert.ok(src.includes('report.source === "manual"'), "应区分 manual 来源");
    assert.ok(src.includes("手动上传"), "应显示手动上传标记");
    assert.ok(src.includes("报告附件"), "应展示报告附件列表");
    assert.ok(src.includes("where: { reportId: report.id }"), "按 reportId 查关联附件");
    assert.ok(src.includes("attachments/${encodeURIComponent(att.id)}/download"), "附件可下载");
  });

  test("4) 列表页: manual 报告显示手动上传, 不计入 AI 评分均值", () => {
    const src = read(LIST_PAGE);
    assert.ok(src.includes('r.source === "manual"'), "列表应区分 manual 来源");
    assert.ok(src.includes("手动上传"), "列表显示手动上传标签");
    assert.ok(src.includes('r.source !== "manual"'), "平均分/占比排除手动报告");
    assert.ok((src.match(/<th\b/g) || []).length <= 9, "不新增 <th> 列");
  });

  test("5) 导出/打印: manual 报告走保护分支", () => {
    const exp = read(EXPORT_API);
    assert.ok(exp.includes("manual_report_not_exportable"), "导出接口应拒绝手动报告");
    const pr = read(PRINT_PAGE);
    assert.ok(pr.includes('report.source === "manual"'), "打印页应处理手动报告");
  });

  test("6) 附件上传接口支持可选 reportId 关联报告", () => {
    const src = read(ATTACH_API);
    assert.ok(src.includes('formData.get("reportId")'), "应读 reportId 字段");
    assert.ok(src.includes("report_candidate_mismatch"), "报告不属于该候选人应拒绝");
  });

  test("7) schema + init-db: FcgRecommendReport.source + CandidateAttachment.reportId", () => {
    const schema = readRoot("prisma/schema.prisma");
    assert.ok(/model FcgRecommendReport[\s\S]*?source\s+String\s+@default\("ai"\)/.test(schema), "schema 应有 source 默认 ai");
    assert.ok(/model CandidateAttachment[\s\S]*?reportId\s+String\?/.test(schema), "schema 应有 reportId");
    const init = readRoot("scripts/init-db.mjs");
    assert.ok(init.includes('"source" TEXT NOT NULL DEFAULT \'ai\''), "init-db 应有 source 列");
    assert.ok(init.includes('"reportId" TEXT'), "init-db 应有 reportId 列");
    assert.ok(init.includes('"CandidateAttachment_reportId_idx"'), "init-db 应有 reportId 索引");
  });
});
