// AI Hunter · 效率分析报表页测试 (2026-12-28 品聘借鉴 第 5 项)
//
// 覆盖: 页面存在 / force-dynamic / 范围隔离 / tabs / 范围切换 / 导出 / 关键口径 / 规范
// 运行: node --test tests/reports-efficiency.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE_REL = "src/app/reports/efficiency/page.tsx";
const PAGE = path.join(PROJECT_ROOT, PAGE_REL);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("品聘借鉴 5: 效率分析页", () => {
  test("页面文件存在且为服务端 dynamic 页面", () => {
    assert.ok(existsSync(PAGE), PAGE_REL + " 应存在");
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes('export const dynamic = "force-dynamic"'), "应声明 force-dynamic");
    assert.ok(code.includes("getReportViewer"), "应调用 getReportViewer");
    assert.ok(code.includes("redirect("), "未登录应 redirect 到登录页");
    assert.ok(/workspaceId:\s*viewer\.workspaceId/.test(code), "查询应按 viewer.workspaceId 隔离");
    assert.ok(code.includes("parseReportScope"), "应使用 parseReportScope");
    assert.ok(code.includes("getReportScopeUserIds"), "应使用 getReportScopeUserIds");
  });

  test("页头 / tabs / 范围切换 / 导出按钮齐备", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("NavTabs") && code.includes("REPORT_TABS"), "应使用 NavTabs + REPORT_TABS");
    assert.ok(code.includes('active="efficiency"'), "NavTabs 激活项应为 efficiency");
    assert.ok(code.includes("ReportScopeSwitch"), "应放 ReportScopeSwitch");
    assert.ok(code.includes('basePath="/reports/efficiency"'), "范围切换 basePath 应为 /reports/efficiency");
    assert.ok(code.includes("ExportCsvButton"), "页头应放 ExportCsvButton");
    assert.ok(code.includes('filename="效率分析"'), "导出文件名应为 效率分析");
    assert.ok(code.includes("StatTile"), "应有 StatTile 指标");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应使用 @/components/ds");
    assert.ok(!/\$queryRaw|\$executeRaw/.test(code), "不应使用原生 SQL");
  });

  test("关键口径与文案", () => {
    const code = stripComments(read(PAGE_REL));
    const must = ["顾问与客户效率","prisma.recommendation.findMany","prisma.interview.findMany","prisma.offer.findMany","prisma.invoice.findMany","prisma.projectCandidate.findMany","prisma.client.findMany","cancelled"];
    for (const s of must) assert.ok(code.includes(s), "缺少关键字: " + s);
  });

  test("规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无 emoji", () => {
    const raw = read(PAGE_REL);
    const code = stripComments(raw);
    assert.ok(!/style=\{\{/.test(code), "不应有内联 style");
    assert.ok(!/#[0-9a-fA-F]{6}\b/.test(code), "不应硬编码 hex");
    assert.ok(!/rgba?\(/.test(code), "不应硬编码 rgb");
    assert.ok(!/linear-gradient|radial-gradient/.test(code), "不应有渐变");
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(raw), "不应含 emoji");
  });
});
