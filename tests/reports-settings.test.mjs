// AI Hunter · 报表设置页与设置侧栏入口测试 (2026-12-28 报表优化项 12)
//
// 覆盖:
//   1) src/app/settings/report/page.tsx 存在, 为服务端鉴权页面, 含 PageHeader / 报表设置 / 统一统计口径
//   2) 报表入口链接齐全 (报表中心 / 业绩预测 / 客户业绩 / 目标完成 / 报告模板 / 提醒中心 等)
//   3) 自动提醒卡片说明定时任务与 /notifications、/post-hire/summary 入口
//   4) 规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无 emoji
//   5) settings/layout.tsx 三项导航已启用且旧占位项已移除
//
// 运行: node --test tests/reports-settings.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE_REL = "src/app/settings/report/page.tsx";
const LAYOUT_REL = "src/app/settings/layout.tsx";
const PAGE = path.join(PROJECT_ROOT, PAGE_REL);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("报表优化项 12: 报表设置页", () => {
  test("页面文件存在且为服务端鉴权页面", () => {
    assert.ok(existsSync(PAGE), PAGE_REL + " 应存在");
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes('export const dynamic = "force-dynamic"'), "应声明 force-dynamic");
    assert.ok(code.includes("getSessionFromCookiesAsync"), "应调用 getSessionFromCookiesAsync");
    assert.ok(code.includes("redirect("), "未登录应 redirect 到登录页");
    assert.ok(code.includes("/login?from=/settings/report"), "应回跳 /settings/report");
    assert.ok(!/\$queryRaw|\$executeRaw/.test(code), "不应使用原生 SQL");
    assert.ok(!/prisma\./.test(code), "纯说明页不应引入不必要的查询");
    assert.ok(!/<form|<input|<button/.test(code), "纯说明与导航页不应有表单或写操作");
  });

  test("PageHeader / 标题 / 统一统计口径齐备", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes('title="报表设置"'), "标题应为报表设置");
    assert.ok(code.includes("报表设置"), "页面应含报表设置");
    assert.ok(code.includes("统一统计口径"), "应含统一统计口径");
    assert.ok(code.includes("auto") || code.includes("自动提醒"), "应含自动提醒说明");
    assert.ok(code.includes("post-hire-reminders"), "应说明定时任务 post-hire-reminders");
    assert.ok(code.includes("09:10"), "应说明每天 09:10 执行");
    assert.ok(code.includes("post-hire/summary"), "应给出 /post-hire/summary 入口");
    assert.ok(code.includes('from "@/components/ds"'), "应使用 @/components/ds");
  });

  test("报表入口链接齐全", () => {
    const code = stripComments(read(PAGE_REL));
    for (const href of [
      "/reports",
      "/reports/team",
      "/reports/projects",
      "/reports/hiring",
      "/reports/finance",
      "/reports/recommend",
      "/reports/forecast",
      "/reports/clients",
      "/reports/targets",
      "/settings/report-templates",
      "/advisor/okr",
      "/notifications",
    ]) {
      assert.ok(code.includes('href: "' + href + '"') || code.includes('href="' + href + '"'), "缺少入口: " + href);
    }
    assert.ok(code.includes('href="/post-hire/summary"'), "缺少入口: /post-hire/summary");
  });

  test("口径关键词与报表页一致", () => {
    const code = stripComments(read(PAGE_REL));
    for (const kw of [
      "sentById",
      "sentAt",
      "scheduledAt",
      "cancelled",
      "completed",
      "strong-yes",
      "invoiced",
      "passed_probation",
      "failed_probation",
      "onboardDate",
      "startDate",
      "paidAmount",
      "InvoiceAllocation",
      "dueDate",
      "refundAmount",
      "Okr.progress",
    ]) {
      assert.ok(code.includes(kw), "口径说明缺少关键词: " + kw);
    }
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
  });

  test("settings/layout.tsx 三项导航已启用, 旧占位项已移除", () => {
    const src = read(LAYOUT_REL);
    assert.ok(
      src.includes('{ href: "/reports", label: "BI 报表", enabled: true, hint: "报表中心 · 漏斗与月度趋势" }'),
      "BI 报表 应启用并指向 /reports",
    );
    assert.ok(
      src.includes('{ href: "/reports/targets", label: "业绩目标", enabled: true, hint: "目标完成情况（接 OKR）" }'),
      "业绩目标 应启用并指向 /reports/targets",
    );
    assert.ok(
      src.includes('{ href: "/settings/report", label: "报表设置", enabled: true, hint: "报表入口与统一统计口径" }'),
      "报表设置 应启用",
    );
    assert.ok(!src.includes('label: "BI 报表", enabled: false'), "BI 报表旧占位项应移除");
    assert.ok(!src.includes('label: "业绩目标", enabled: false'), "业绩目标旧占位项应移除");
    assert.ok(!src.includes('label: "报表设置", enabled: false'), "报表设置旧占位项应移除");
    assert.ok(
      src.includes('{ href: "/settings/report-templates", label: "报告模板", enabled: true'),
      "既有报告模板入口不应改动",
    );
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
