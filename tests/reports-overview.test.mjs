// AI Hunter · 报表中心总览页 (/reports) 静态测试 (2026-12-28 报表优化项 1)
//
// 覆盖 src/app/reports/page.tsx:
//   1) 文件存在 + 服务端页面契约 (force-dynamic / searchParams Promise / 未登录 redirect)
//   2) 页头 PageHeader + 汇报 tabs (NavTabs / REPORT_TABS / active="overview")
//   3) 范围切换 (ReportScopeSwitch + parseReportScope + getReportScopeUserIds + availableReportScopes)
//   4) 核心 KPI 5 个 StatTile + 主流程漏斗 + 近 6 个月趋势 + 子报表 5 个入口
//   5) 规范: 无内联 style / 无 hex 色值 / 无 rgb(a) / 无渐变 / 无 emoji / 不新增 CSS
//
// 运行: node --test tests/reports-overview.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE = "src/app/reports/page.tsx";
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const HEX_COLOR_RE = /#[0-9a-fA-F]{6}\b/;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}]/u;

describe("报表优化项 1: 报表中心总览页 /reports", () => {
  test("文件存在 + 服务端页面契约", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, PAGE)), "src/app/reports/page.tsx 应存在");
    const raw = read(PAGE);
    const code = stripComments(raw);
    assert.ok(code.includes('export const dynamic = "force-dynamic"'), "应声明 force-dynamic");
    assert.ok(code.includes("export default async function"), "应为 async 服务端组件");
    assert.ok(/searchParams:\s*Promise</.test(code), "Next 15 的 searchParams 应为 Promise");
    assert.ok(code.includes("await props.searchParams"), "应 await searchParams");
    assert.ok(code.includes("getReportViewer"), "应取当前查看人");
    assert.ok(code.includes("redirect(") && code.includes("/login?from=/reports"), "未登录应跳登录页");
    assert.ok(!code.includes('"use client"'), "应为服务端组件, 不标 use client");
  });

  test("页头 + 汇报 tabs + 范围切换", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes('title="报表中心"'), "页头标题应为「报表中心」");
    assert.ok(code.includes("NavTabs"), "应使用 NavTabs");
    assert.ok(code.includes("REPORT_TABS"), "应使用 REPORT_TABS");
    assert.ok(code.includes('active="overview"'), "当前 tab 应为 overview");
    assert.ok(code.includes("ReportScopeSwitch"), "应放范围切换");
    assert.ok(code.includes('basePath="/reports"'), "范围切换 basePath 应为 /reports");
    assert.ok(code.includes("availableReportScopes"), "应传可用范围");
    assert.ok(code.includes("parseReportScope"), "应解析 ?scope=");
    assert.ok(code.includes("getReportScopeUserIds"), "应按范围取 userIds 过滤");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应从 @/components/ds 导入设计系统组件");
    assert.ok(/from\s*["']@\/lib\/reports-scope["']/.test(code), "应从 @/lib/reports-scope 导入公共口径");
  });

  test("核心 KPI 5 个 StatTile (本月)", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes("StatTile"), "应使用 StatTile");
    for (const label of ["本月推荐数", "本月面试场次", "本月 Offer", "本月入职", "本月回款"]) {
      assert.ok(code.includes(label), "缺少 KPI: " + label);
    }
    assert.ok(code.includes("pg-stat-row"), "KPI 容器应使用 pg-stat-row");
    const tileCount = (code.match(/<StatTile/g) || []).length;
    assert.equal(tileCount, 5, "应恰好 5 个 StatTile");
    assert.ok(code.includes("fmtMoney"), "回款应用 fmtMoney 格式化");
    assert.ok(code.includes("fmtDate"), "日期应用 fmtDate 格式化");
  });

  test("主流程漏斗 + 近 6 个月趋势 + 子报表入口", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes("主流程漏斗"), "应有主流程漏斗卡片");
    assert.ok(code.includes("近 6 个月趋势"), "应有近 6 个月趋势卡片");
    assert.ok(code.includes("lastNMonths(6"), "趋势应取近 6 个月");
    assert.ok(code.includes("monthKeyOf"), "应按 monthKeyOf 落月");
    assert.ok(code.includes("DataTable"), "漏斗/趋势应使用 DataTable");
    assert.ok(code.includes("fmtPct"), "转化率应用 fmtPct");
    for (const stage of ["推荐", "面试", "Offer", "入职", "通过保证期"]) {
      assert.ok(code.includes('label: "' + stage + '"'), "漏斗缺少阶段: " + stage);
    }
    assert.ok(code.includes("passed_probation"), "通过保证期口径应为 passed_probation");
    assert.ok(code.includes("cancelled"), "面试应排除已取消");
    assert.ok(code.includes("合计"), "趋势应有合计行");
    assert.ok(code.includes("子报表入口"), "应有子报表入口卡片");
    for (const href of [
      "/reports/team",
      "/reports/projects",
      "/reports/hiring",
      "/reports/finance",
      "/reports/recommend",
    ]) {
      assert.ok(code.includes('"' + href + '"'), "缺少子报表入口: " + href);
    }
    // 各表范围过滤字段
    assert.ok(code.includes("sentById"), "Recommendation 应按 sentById 过滤");
    assert.ok(code.includes("kpiUserId"), "Interview 应按 kpiUserId 过滤并回退项目归属");
    assert.ok(code.includes("ownerId") && code.includes("mainConsultantId"), "应按项目 owner/mainConsultant 回退");
    assert.ok(code.includes("createdById"), "Offer 应按 createdById 过滤");
    assert.ok(code.includes("requestedById"), "Invoice 应按 requestedById 过滤");
    assert.ok(code.includes("paidAmount"), "回款金额应取 paidAmount");
    assert.ok(code.includes("Promise.all"), "各表应并发查询");
    assert.ok(!code.includes("\$queryRaw"), "不应使用原生 SQL");
  });

  test("规范: 无内联 style / hex / rgb(a) / 渐变 / emoji / 旧类", () => {
    const raw = read(PAGE);
    const code = stripComments(raw);
    assert.ok(!/\bstyle\s*=/.test(raw), "禁止内联 style");
    assert.ok(!HEX_COLOR_RE.test(raw), "禁止 hex 色值");
    assert.ok(!/rgba?\(/.test(raw), "禁止 rgb()/rgba()");
    assert.ok(!/linear-gradient|radial-gradient/.test(raw), "禁止渐变");
    assert.ok(!EMOJI_RE.test(raw), "禁止 emoji");
    assert.ok(!/\bh-btn\b|\bh-card\b/.test(raw), "禁止旧类 h-btn / h-card");
    assert.ok(!/var\(--(text-1|text-2|text-3|text-4|bg|surface|border|divider)\)/.test(raw), "禁止旧 token");
    assert.ok(!/import\s+["'][^"']+\.css["']/.test(raw), "不新增/导入 CSS");
    assert.ok(!/<canvas|<svg/.test(raw), "不画图 (漏斗/趋势用 DataTable)");
  });

  test("规范: 本测试文件自身无 hex 色值与 emoji", () => {
    const self = readFileSync(new URL(import.meta.url), "utf8");
    assert.ok(!HEX_COLOR_RE.test(self), "测试文件不应含 hex 色值");
    assert.ok(!EMOJI_RE.test(self), "测试文件不应含 emoji");
  });
});
