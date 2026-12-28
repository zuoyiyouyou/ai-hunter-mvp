// AI Hunter · 面试与 Offer 漏斗汇总页测试 (2026-12-28 报表优化项 4)
//
// 覆盖:
//   1) src/app/reports/hiring/page.tsx 存在且为服务端页面 (force-dynamic)
//   2) 页头 / 页内 tabs / 范围切换 / 范围解析与过滤
//   3) 数据口径关键字: 面试场次 / 初试 / 复试 / 终试 / 通过率 / 录用失败 / 逾期未入职 / 关闭原因
//   4) 规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无 emoji
//   5) 测试文件自身无 hex / 无 emoji
//
// 运行: node --test tests/reports-hiring.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE_REL = "src/app/reports/hiring/page.tsx";
const TEST_REL = "tests/reports-hiring.test.mjs";
const PAGE = path.join(PROJECT_ROOT, PAGE_REL);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const HEX_RE = /#[0-9a-fA-F]{3,8}\b/g;
const RGB_RE = /\brgba?\(/g;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

describe("报表优化项 4: 面试与 Offer 漏斗汇总页", () => {
  test("页面文件存在且为服务端 dynamic 页面", () => {
    assert.ok(existsSync(PAGE), PAGE_REL + " 应存在");
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes('export const dynamic = "force-dynamic"'), "应声明 force-dynamic");
    assert.ok(code.includes("getReportViewer"), "应调用 getReportViewer");
    assert.ok(code.includes("redirect(") && code.includes("/login?from=/reports/hiring"), "未登录应 redirect 回 /reports/hiring");
    assert.ok(code.includes("workspaceId"), "查询应按 workspaceId 隔离");
    assert.ok(/workspaceId:\s*viewer\.workspaceId/.test(code), "应按 viewer.workspaceId 过滤");
  });

  test("页头 / 页内 tabs / 范围切换齐备", () => {
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("NavTabs"), "应使用 NavTabs");
    assert.ok(code.includes("REPORT_TABS"), "应使用 REPORT_TABS");
    assert.ok(code.includes('active="hiring"'), "NavTabs 激活项应为 hiring");
    assert.ok(code.includes("ReportScopeSwitch"), "应放 ReportScopeSwitch");
    assert.ok(code.includes('basePath="/reports/hiring"'), "范围切换 basePath 应为 /reports/hiring");
    assert.ok(code.includes("availableReportScopes"), "应使用 availableReportScopes");
    assert.ok(code.includes("parseReportScope"), "应使用 parseReportScope");
    assert.ok(code.includes("getReportScopeUserIds"), "应使用 getReportScopeUserIds");
    assert.ok(code.includes("面试与 Offer"), "应有「面试与 Offer」页面标题");
    assert.ok(code.includes("面试各轮次场次与通过率"), "应有页面描述");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应使用 @/components/ds");
  });

  test("数据查询与统计口径", () => {
    const code = stripComments(read(PAGE_REL));
    for (const s of [
      "prisma.interview.findMany",
      "prisma.offer.findMany",
      "prisma.projectCandidate.findMany",
    ]) {
      assert.ok(code.includes(s), "应查询 " + s);
    }
    assert.ok(code.includes("kpiUserId"), "面试应按 kpiUserId 归属");
    assert.ok(code.includes("ownerId") && code.includes("mainConsultantId"), "面试缺失 kpiUserId 应回退到项目 owner / 主顾问");
    assert.ok(code.includes("createdById"), "Offer 应按 createdById 过滤");
    for (const w of ["初试", "复试", "终试", "其他", "已反馈", "通过", "通过率"]) {
      assert.ok(code.includes(w), "应含面试汇总列: " + w);
    }
    assert.ok(code.includes("strong-yes"), "通过率应包含 strong-yes");
    assert.ok(code.includes("fmtPct"), "通过率应用 fmtPct");
    assert.ok(code.includes("lastNMonths(6)"), "近 6 个月应用 lastNMonths(6)");
    assert.ok(code.includes("monthKeyOf"), "应按 scheduledAt 落月");
    assert.ok(code.includes("合计"), "月度表应有合计行");
    assert.ok(code.includes("面试汇总 · 按项目"), "应有按项目汇总卡片");
    assert.ok(code.includes("面试汇总 · 近 6 个月"), "应有近 6 个月汇总卡片");
    for (const w of ["Offer 已发出", "Offer 已接受", "录用失败", "逾期未入职", "关闭原因", "预计上班", "年薪", "顾问"]) {
      assert.ok(code.includes(w), "应含 Offer 指标/列: " + w);
    }
    assert.ok(code.includes("Offer 汇总与明细"), "应有 Offer 汇总与明细卡片");
    assert.ok(code.includes("statusHistory"), "应解析 statusHistory 取关闭原因");
    assert.ok(/try\s*\{/.test(code) && /catch\s*[({]/.test(code), "statusHistory 解析应有 try/catch 容错");
    assert.ok(code.includes('"accepted"'), "逾期判定应基于 accepted Offer");
    assert.ok(code.includes("onJob") && code.includes("placed"), "逾期判定应排除已入职阶段");
    assert.ok(code.includes("逾期未入职 = Offer 已接受、预计上班日期已过且尚未入职"), "应写明逾期未入职口径");
    assert.ok(code.includes("fmtMoney") && code.includes("fmtDate"), "金额/日期应用 fmtMoney / fmtDate");
    assert.ok(code.includes("Tag"), "状态应使用 Tag");
    assert.ok(code.includes("EmptyState"), "空数据应使用 EmptyState");
    assert.ok(code.includes("DataTable"), "列表应使用 DataTable");
    assert.ok(code.includes("take: 200"), "Offer 明细应限 200 行");
  });

  test("规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无 emoji", () => {
    const raw = read(PAGE_REL);
    const code = stripComments(raw);
    assert.ok(!raw.includes("style={"), "不应使用内联 style");
    assert.deepEqual(code.match(HEX_RE) || [], [], "不应含硬编码 hex 色值");
    assert.deepEqual(code.match(RGB_RE) || [], [], "不应含 rgb/rgba");
    assert.ok(!code.includes("linear-gradient"), "不应含 linear-gradient");
    for (const old of ["h-btn", "h-card", "var(--text-1)", "var(--text-2)", "var(--text-3)", "var(--text-4)", "var(--bg)", "var(--surface)", "var(--border)", "var(--divider)"]) {
      assert.ok(!code.includes(old), "不应含旧类/旧 token: " + old);
    }
    assert.deepEqual(raw.match(EMOJI_RE) || [], [], "不应含 emoji");
  });

  test("测试文件自身无 hex / 无 emoji", () => {
    const self = read(TEST_REL);
    assert.deepEqual(self.match(HEX_RE) || [], [], "测试文件自身不应含 hex 色值");
    assert.deepEqual(self.match(EMOJI_RE) || [], [], "测试文件自身不应含 emoji");
  });
});
