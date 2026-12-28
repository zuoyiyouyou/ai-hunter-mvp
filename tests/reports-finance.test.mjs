// AI Hunter · 财务汇总页 (/reports/finance) 静态测试 (2026-12-28 报表优化项 5)
//
// 覆盖:
//   1) 页面文件存在且为服务端动态页面 (force-dynamic)
//   2) 使用公共件: PageHeader / NavTabs / REPORT_TABS / ReportScopeSwitch / 报表范围工具
//   3) 包含关键区块文案: 申请中 / 未到款 / 逾期未到款 / 已到款 / 退款 / 最近应收 / 业绩分配未申请发票
//   4) 规范: 无内联 style、无十六进制色值、无 rgb()/rgba()/linear-gradient、无 emoji
//
// 运行: node --test tests/reports-finance.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE = "src/app/reports/finance/page.tsx";
const pagePath = path.join(PROJECT_ROOT, PAGE);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

describe("报表优化项 5: 财务汇总页 /reports/finance", () => {
  test("页面文件存在", () => {
    assert.ok(existsSync(pagePath), "应存在 " + PAGE);
  });

  test("服务端动态页 + 公共件接入", () => {
    const code = read(PAGE);
    assert.ok(code.includes('export const dynamic = "force-dynamic"'), "应为 force-dynamic 服务端页面");
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("NavTabs"), "应使用 NavTabs");
    assert.ok(code.includes("REPORT_TABS"), "应使用 REPORT_TABS");
    assert.ok(code.includes('active="finance"'), "NavTabs active 应为 finance");
    assert.ok(code.includes("ReportScopeSwitch"), "应使用 ReportScopeSwitch");
    assert.ok(code.includes("getReportViewer"), "应使用 getReportViewer");
    assert.ok(code.includes("parseReportScope"), "应使用 parseReportScope");
    assert.ok(code.includes("getReportScopeUserIds"), "应使用 getReportScopeUserIds");
    assert.ok(code.includes("fmtMoney"), "金额应使用 fmtMoney");
    assert.ok(code.includes("fmtDate"), "日期应使用 fmtDate");
  });

  test("关键区块与口径文案", () => {
    const code = read(PAGE);
    for (const kw of [
      "申请中",
      "未到款",
      "逾期未到款",
      "已到款",
      "退款合计",
      "最近应收",
      "退款发票",
      "全部退款",
      "部分退款",
      "业绩分配未申请发票",
      "暂无退款记录",
      "暂无待开票 Offer",
      "dueDate",
      "refundAmount",
      "paidAmount",
      "invoiceLinks",
      "statusHistory",
    ]) {
      assert.ok(code.includes(kw), "页面应包含: " + kw);
    }
    // 范围过滤口径: 发票按 requestedById, Offer 按 createdById
    assert.ok(code.includes("requestedById"), "发票应按 requestedById 过滤");
    assert.ok(code.includes("createdById"), "Offer 应按 createdById 过滤");
    assert.ok(code.includes("EmptyState"), "空态应使用 EmptyState");
    assert.ok(code.includes("DataTable"), "列表应使用 DataTable");
    assert.ok(code.includes("StatTile"), "指标应使用 StatTile");
  });

  test("规范: 无内联 style / 十六进制色值 / 渐变 / emoji", () => {
    const code = read(PAGE);
    assert.ok(!code.includes("style={{"), "禁止内联 style");
    assert.ok(!/style=\{/.test(code), "禁止内联 style 写法");
    assert.ok(!/#[0-9a-fA-F]{6}/.test(code), "禁止十六进制色值");
    assert.ok(!/rgb\(|rgba\(/.test(code), "禁止 rgb()/rgba()");
    assert.ok(!/linear-gradient/.test(code), "禁止 linear-gradient");
    assert.ok(!/h-btn|h-card/.test(code), "禁止旧类 h-btn / h-card");
    // emoji 检测: 常见彩色 emoji 区段
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(code), "禁止 emoji");
  });

  test("测试文件自身规范: 无十六进制色值 / emoji", () => {
    const self = read("tests/reports-finance.test.mjs");
    // 断言里出现十六进制色值正则字面量是允许的, 排除该正则行后再检查其它位置
    const cleaned = self
      .split("\n")
      .filter((line) => !line.includes("0-9a-fA-F") && !line.includes("u{1F300}"))
      .join("\n");
    assert.ok(!/#[0-9a-fA-F]{6}/.test(cleaned), "测试文件不应含十六进制色值");
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(cleaned), "测试文件不应含 emoji");
  });
});
