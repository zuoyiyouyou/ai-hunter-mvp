// AI Hunter · 目标完成情况报表页测试 (2026-12-28 报表优化项 10)
//
// 覆盖:
//   1) src/app/reports/targets/page.tsx 存在且为服务端页面 (force-dynamic)
//   2) 页头 / 页内 tabs / 范围切换 / 范围解析与过滤 / 导出按钮
//   3) 数据口径关键字: 目标完成 / 关键结果 / keyResults / OKR 空态 / 口径说明
//   4) 规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无 emoji
//
// 运行: node --test tests/reports-targets.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE_REL = "src/app/reports/targets/page.tsx";
const PAGE = path.join(PROJECT_ROOT, PAGE_REL);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("报表优化项 10: 目标完成情况页", () => {
  test("页面文件存在且为服务端 dynamic 页面", () => {
    assert.ok(existsSync(PAGE), PAGE_REL + " 应存在");
    const code = stripComments(read(PAGE_REL));
    assert.ok(
      code.includes('export const dynamic = "force-dynamic"'),
      "应声明 force-dynamic",
    );
    assert.ok(code.includes("getReportViewer"), "应调用 getReportViewer");
    assert.ok(code.includes("redirect("), "未登录应 redirect 到登录页");
    assert.ok(/workspaceId:\s*viewer\.workspaceId/.test(code), "应按 viewer.workspaceId 隔离");
  });

  test("页头 / 页内 tabs / 范围切换 / 导出按钮齐备", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("NavTabs"), "应使用 NavTabs");
    assert.ok(code.includes("REPORT_TABS"), "应使用 REPORT_TABS");
    assert.ok(code.includes('active="targets"'), "NavTabs 激活项应为 targets");
    assert.ok(code.includes("ReportScopeSwitch"), "应放 ReportScopeSwitch");
    assert.ok(code.includes('basePath="/reports/targets"'), "范围切换 basePath 应为 /reports/targets");
    assert.ok(code.includes("availableReportScopes"), "应使用 availableReportScopes");
    assert.ok(code.includes("parseReportScope"), "应使用 parseReportScope");
    assert.ok(code.includes("getReportScopeUserIds"), "应使用 getReportScopeUserIds");
    assert.ok(code.includes("ExportCsvButton"), "应使用 ExportCsvButton");
    assert.ok(code.includes("目标完成"), "导出文件名/标题应含「目标完成」");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应使用 @/components/ds");
  });

  test("数据查询与统计口径", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("prisma.okr.findMany"), "应查询 Okr");
    assert.ok(code.includes('status: { not: "archived" }'), "应排除已归档 OKR");
    assert.ok(code.includes('orderBy: { periodStart: "desc" }'), "应按周期起始时间倒序");
    assert.ok(code.includes("keyResults"), "应解析 keyResults");
    assert.ok(code.includes("JSON.parse"), "keyResults 应按 JSON 解析");
    assert.ok(code.includes("Array.isArray"), "keyResults 非数组应跳过");
    assert.ok(code.includes("150"), "关键结果行数上限应为 150");
    assert.ok(code.includes("目标完成情况"), "应有「目标完成情况」卡片标题");
    assert.ok(code.includes("关键结果达成"), "应有「关键结果达成」卡片标题");
    assert.ok(code.includes("顾问") && code.includes("周期") && code.includes("完成率"), "目标表列齐备");
    assert.ok(code.includes("健康度") && code.includes("状态"), "目标表应含状态/健康度列");
    assert.ok(code.includes("当前") && code.includes("目标值") && code.includes("单位") && code.includes("达成率"), "关键结果表列齐备");
    assert.ok(code.includes("EmptyState") && code.includes("暂无 OKR 目标"), "空数据应使用 EmptyState");
    assert.ok(code.includes("/advisor/okr"), "应链接到 OKR 模块");
    assert.ok(code.includes("fmtDate"), "日期应使用 fmtDate");
    assert.ok(code.includes("on_track") && code.includes("at_risk") && code.includes("behind") && code.includes("done"), "健康度映射齐备");
    assert.ok(!/\$queryRaw|\$executeRaw/.test(code), "不应使用原生 SQL");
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
