// AI Hunter · 客户业绩分析页测试 (2026-12-28 报表优化项 8)
//
// 覆盖:
//   1) src/app/reports/clients/page.tsx 存在且为服务端页面 (force-dynamic)
//   2) 页头 / 页内 tabs / 范围切换 / 导出按钮 / 范围解析与过滤
//   3) 数据口径关键字: 客户业绩 / 逾期未回款 / 合同到期 / 已开票 / 已回款 / 空态
//   4) 规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无旧 token / 无 emoji
//
// 运行: node --test tests/reports-clients.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE_REL = "src/app/reports/clients/page.tsx";
const PAGE = path.join(PROJECT_ROOT, PAGE_REL);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("报表优化项 8: 客户业绩分析页", () => {
  test("页面文件存在且为服务端 dynamic 页面", () => {
    assert.ok(existsSync(PAGE), PAGE_REL + " 应存在");
    const code = stripComments(read(PAGE_REL));
    assert.ok(
      code.includes('export const dynamic = "force-dynamic"'),
      "应声明 force-dynamic",
    );
    assert.ok(code.includes("getReportViewer"), "应调用 getReportViewer");
    assert.ok(code.includes("redirect("), "未登录应 redirect 到登录页");
    assert.ok(/workspaceId:\s*viewer\.workspaceId/.test(code), "查询应按 viewer.workspaceId 隔离");
  });

  test("页头 / 页内 tabs / 范围切换 / 导出按钮齐备", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("NavTabs"), "应使用 NavTabs");
    assert.ok(code.includes("REPORT_TABS"), "应使用 REPORT_TABS");
    assert.ok(code.includes('active="clients"'), "NavTabs 激活项应为 clients");
    assert.ok(code.includes("ReportScopeSwitch"), "应放 ReportScopeSwitch");
    assert.ok(code.includes('basePath="/reports/clients"'), "范围切换 basePath 应为 /reports/clients");
    assert.ok(code.includes("ExportCsvButton"), "页头应放 ExportCsvButton");
    assert.ok(code.includes('filename="客户业绩"'), "导出文件名应为 客户业绩");
    assert.ok(code.includes("availableReportScopes"), "应使用 availableReportScopes");
    assert.ok(code.includes("parseReportScope"), "应使用 parseReportScope");
    assert.ok(code.includes("getReportScopeUserIds"), "应使用 getReportScopeUserIds");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应使用 @/components/ds");
  });

  test("数据查询与统计口径", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("客户业绩"), "应有「客户业绩」标题");
    for (const s of [
      "prisma.client.findMany",
      "prisma.project.findMany",
      "prisma.recommendation.findMany",
      "prisma.interview.findMany",
      "prisma.offer.findMany",
      "prisma.invoice.findMany",
      "prisma.contract.findMany",
      "prisma.projectCandidate.findMany",
    ]) {
      assert.ok(code.includes(s), "缺少查询: " + s);
    }
    assert.ok(!/\$queryRaw|\$executeRaw/.test(code), "不应使用原生 SQL");
    assert.ok(code.includes('"cancelled"'), "面试应排除 cancelled");
    assert.ok(code.includes('"issued"') && code.includes('"paid"'), "发票应区分 issued / paid");
    assert.ok(code.includes("paidAmount"), "发票应取 paidAmount");
    assert.ok(code.includes("dueDate"), "逾期应参考 dueDate");
    assert.ok(code.includes("onboardDate"), "入职应参考 onboardDate");
    assert.ok(code.includes("maintainerId") && code.includes("mainConsultantId"), "客户范围应参考维护人 / 项目负责人");
    assert.ok(code.includes("contract") || code.includes("Contract"), "应有合同到期统计");
    for (const col of ["在招项目", "推荐", "面试", "Offer", "入职", "已开票", "已回款", "逾期未回款", "合同到期", "标签"]) {
      assert.ok(code.includes(col), "表头缺少列: " + col);
    }
    assert.ok(code.includes("CLIENT_TAG_LABEL"), "客户标签中文名应复用 CLIENT_TAG_LABEL");
    assert.ok(code.includes("labelOf"), "标签应通过 labelOf 映射");
    assert.ok(code.includes("已到期"), "过期合同应标注已到期");
    assert.ok(code.includes("Tag"), "逾期 / 过期应用 Tag 展示");
    assert.ok(code.includes('tone="danger"'), "逾期未回款应用 danger 色调");
    assert.ok(code.includes("/advisor/clients/"), "客户链接应指向 /advisor/clients/[id]");
    assert.ok(code.includes("EmptyState") && code.includes("暂无客户数据"), "空数据应使用 EmptyState");
    assert.ok(code.includes("fmtMoney"), "金额应使用 fmtMoney");
    assert.ok(code.includes("fmtDate"), "日期应使用 fmtDate");
    assert.ok(code.includes("DataTable"), "主表应使用 DataTable");
    assert.ok(code.includes("200"), "应限制最多 200 行并提示");
  });

  test("规范: 无内联 style / 无硬编码色值 / 无旧类 / 无 emoji", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(!code.includes("style={{"), "不应使用内联 style");
    assert.ok(!/style=\{/.test(code), "不应使用内联 style 表达式");
    assert.ok(!/h-btn|h-card/.test(code), "不应使用旧类 h-btn / h-card");
    assert.ok(!/var\(--(text-[1-4]|bg|surface|border|divider)\)/.test(code), "不应使用旧 token");
    assert.ok(!/linear-gradient/.test(code), "不应使用渐变");
    const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
    assert.deepEqual(hex, [], "硬编码色值: " + hex.join(","));
    const rgb = code.match(/\brgba?\(/g) || [];
    assert.deepEqual(rgb, [], "硬编码 rgb/rgba");
    const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
    assert.deepEqual(emoji, [], "含 emoji: " + emoji.join(""));
    assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), "不应 import CSS 文件");
  });

  test("测试文件自身无硬编码色值 / emoji", () => {
    const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.ok(self.length > 0, "测试文件应可读");
    const emoji = self.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
    assert.deepEqual(emoji, [], "测试文件含 emoji");
    const hex = self.match(/#[0-9a-fA-F]{6}\b/g) || [];
    assert.deepEqual(hex, [], "测试文件含 hex 色值: " + hex.join(","));
  });
});
