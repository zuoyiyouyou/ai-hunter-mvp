// AI Hunter · 业绩预测页测试 (2026-12-28 报表优化项 7)
//
// 覆盖:
//   1) src/app/reports/forecast/page.tsx 存在且为服务端页面 (force-dynamic)
//   2) 页头 / 导出按钮 / 页内 tabs / 范围切换 / 范围解析与过滤
//   3) 数据口径关键字: 加权预测 / 月份 / 项目 / 顾问 / 空态 / 口径说明
//   4) 规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无 emoji
//
// 运行: node --test tests/reports-forecast.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE_REL = "src/app/reports/forecast/page.tsx";
const PAGE = path.join(PROJECT_ROOT, PAGE_REL);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("报表优化项 7: 业绩预测页", () => {
  test("页面文件存在且为服务端 dynamic 页面", () => {
    assert.ok(existsSync(PAGE), PAGE_REL + " 应存在");
    const code = stripComments(read(PAGE_REL));
    assert.ok(
      code.includes('export const dynamic = "force-dynamic"'),
      "应声明 force-dynamic",
    );
    assert.ok(code.includes("getReportViewer"), "应调用 getReportViewer");
    assert.ok(code.includes("redirect("), "未登录应 redirect 到登录页");
    assert.ok(/workspaceId:\s*viewer\.workspaceId/.test(code), "应按 viewer.workspaceId 过滤 Offer");
    assert.ok(code.includes("createdById: { in: userIds }"), "范围过滤应作用于 Offer.createdById");
  });

  test("页头 / 导出按钮 / 页内 tabs / 范围切换齐备", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("ExportCsvButton"), "应使用 ExportCsvButton");
    assert.ok(code.includes('filename="业绩预测"'), "导出文件名应为 业绩预测");
    assert.ok(code.includes("NavTabs"), "应使用 NavTabs");
    assert.ok(code.includes("REPORT_TABS"), "应使用 REPORT_TABS");
    assert.ok(code.includes('active="forecast"'), "NavTabs 激活项应为 forecast");
    assert.ok(code.includes("ReportScopeSwitch"), "应放 ReportScopeSwitch");
    assert.ok(code.includes('basePath="/reports/forecast"'), "范围切换 basePath 应为 /reports/forecast");
    assert.ok(code.includes("availableReportScopes"), "应使用 availableReportScopes");
    assert.ok(code.includes("parseReportScope"), "应使用 parseReportScope");
    assert.ok(code.includes("getReportScopeUserIds"), "应使用 getReportScopeUserIds");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应使用 @/components/ds");
  });

  test("数据查询与预测口径", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("prisma.offer.findMany"), "应查询 Offer");
    assert.ok(code.includes("prisma.projectCandidate.findMany"), "应查询 ProjectCandidate 判断已入职");
    assert.ok(code.includes('"issued"') && code.includes('"accepted"') && code.includes('"invoiced"'), "应只取 issued/accepted/invoiced");
    assert.ok(code.includes("hired") && code.includes("onJob") && code.includes("placed") && code.includes("left"), "应识别已入职阶段");
    assert.ok(code.includes("0.8") && code.includes("0.5"), "应含 80% 与 50% 权重");
    assert.ok(code.includes("o.fee") && code.includes("o.salary"), "预估金额应优先 fee 否则 salary×费率");
    assert.ok(code.includes("feeRate") && code.includes("feePercent"), "费率应回落到项目 feeRate / feePercent");
    assert.ok(code.includes("monthKeyOf"), "月份应用 monthKeyOf 归月");
    assert.ok(code.includes("未定日期"), "无入职日期应归「未定日期」");
    assert.ok(code.includes("加权预测"), "表头应含加权预测");
    assert.ok(code.includes("确定金额") && code.includes("在谈金额"), "表头应含确定金额 / 在谈金额");
    assert.ok(code.includes("/advisor/projects/"), "项目列应跳转项目详情");
    assert.ok(code.includes("按预计入职月份") && code.includes("按项目") && code.includes("按顾问"), "三张表标题齐备");
    assert.ok(code.includes("EmptyState") && code.includes("暂无预测数据"), "空数据应使用 EmptyState");
    assert.ok(code.includes("fmtMoney"), "金额应使用 fmtMoney");
    assert.ok(code.includes("承诺费用"), "口径说明应提及承诺费用");
    assert.ok(code.includes("不含已关闭与草稿 Offer"), "口径说明应排除已关闭与草稿 Offer");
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
