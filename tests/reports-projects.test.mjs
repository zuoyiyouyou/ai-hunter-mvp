// AI Hunter · 项目统计汇总页测试 (2026-12-28 报表优化项 3)
//
// 覆盖:
//   1) src/app/reports/projects/page.tsx 存在且为服务端页面 (force-dynamic)
//   2) 页头 / 页内 tabs / 范围切换 / 范围解析与过滤
//   3) 数据口径关键字: 项目统计汇总 / 面试轮次 / 过保 / 回款 / 阶段矩阵 / 空态
//   4) 规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无 emoji
//
// 运行: node --test tests/reports-projects.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE_REL = "src/app/reports/projects/page.tsx";
const PAGE = path.join(PROJECT_ROOT, PAGE_REL);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("报表优化项 3: 项目统计汇总页", () => {
  test("页面文件存在且为服务端 dynamic 页面", () => {
    assert.ok(existsSync(PAGE), PAGE_REL + " 应存在");
    const code = stripComments(read(PAGE_REL));
    assert.ok(
      code.includes('export const dynamic = "force-dynamic"'),
      "应声明 force-dynamic",
    );
    assert.ok(code.includes("getReportViewer"), "应调用 getReportViewer");
    assert.ok(code.includes("redirect("), "未登录应 redirect 到登录页");
    assert.ok(code.includes("workspaceId"), "查询应按 workspaceId 隔离");
    assert.ok(/workspaceId:\s*viewer\.workspaceId/.test(code), "应按 viewer.workspaceId 过滤项目");
  });

  test("页头 / 页内 tabs / 范围切换齐备", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("NavTabs"), "应使用 NavTabs");
    assert.ok(code.includes("REPORT_TABS"), "应使用 REPORT_TABS");
    assert.ok(code.includes('active="projects"'), "NavTabs 激活项应为 projects");
    assert.ok(code.includes("ReportScopeSwitch"), "应放 ReportScopeSwitch");
    assert.ok(code.includes('basePath="/reports/projects"'), "范围切换 basePath 应为 /reports/projects");
    assert.ok(code.includes("availableReportScopes"), "应使用 availableReportScopes");
    assert.ok(code.includes("parseReportScope"), "应使用 parseReportScope");
    assert.ok(code.includes("getReportScopeUserIds"), "应使用 getReportScopeUserIds");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应使用 @/components/ds");
  });

  test("数据查询与统计口径", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("项目统计汇总"), "应有「项目统计汇总」卡片标题");
    assert.ok(code.includes("项目统计"), "应有「项目统计」页面标题");
    for (const s of [
      "prisma.project.findMany",
      "prisma.projectCandidate.findMany",
      "prisma.recommendation.findMany",
      "prisma.interview.findMany",
      "prisma.offer.findMany",
      "prisma.invoice.findMany",
    ]) {
      assert.ok(code.includes(s), "缺少查询: " + s);
    }
    assert.ok(!/\$queryRaw|\$executeRaw/.test(code), "不应使用原生 SQL");
    assert.ok(code.includes('"cancelled"'), "面试应排除 cancelled");
    assert.ok(code.includes('status: "paid"'), "回款只取已到款发票");
    assert.ok(code.includes("paidAmount") && code.includes("offerLinks"), "发票应取 paidAmount 与 offerLinks");
    assert.ok(code.includes("passed_probation") && code.includes("failed_probation"), "应统计过保 / 未过保");
    assert.ok(code.includes("onboardDate"), "入职应参考 onboardDate");
    assert.ok(code.includes("通过保证期") || code.includes("过保"), "口径说明应提及通过保证期 / 过保");
    assert.ok(code.includes("未过保"), "表头应含未过保");
    assert.ok(code.includes("初试") && code.includes("复试") && code.includes("终试") && code.includes("其他"), "面试轮次列齐备");
    assert.ok(code.includes("Offer") && code.includes("推荐") && code.includes("入职") && code.includes("回款"), "其余列齐备");
    assert.ok(code.includes("link") || code.includes("Link"), "项目列应跳转项目详情");
    assert.ok(code.includes("/advisor/projects/"), "项目链接指向 /advisor/projects/[id]");
    assert.ok(code.includes("EmptyState") && code.includes("暂无项目"), "空数据应使用 EmptyState");
    assert.ok(code.includes("fmtMoney"), "金额应使用 fmtMoney");
    assert.ok(code.includes("PROJECT_STAGE_LABEL"), "阶段中文名应复用 PROJECT_STAGE_LABEL");
    assert.ok(code.includes("200"), "应限制最近 200 个项目并提示");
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
