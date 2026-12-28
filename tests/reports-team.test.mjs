// AI Hunter · 员工业务统计页 (/reports/team) 静态测试 (2026-12-28 报表优化项 2)
//
// 覆盖:
//   1) 页面存在 + 服务端动态渲染 + 鉴权跳转
//   2) PageHeader / NavTabs(REPORT_TABS, active="team") / ReportScopeSwitch / 范围口径
//   3) 时间窗口 (月/季切换 + 季节前后移动 + 近 6 个月趋势)
//   4) 六大业务指标口径 (推荐 / 面试 / Offer / 入职 / 通过保证期 / 回款)
//   5) 三张表: 顾问业务统计 (含合计行) / 月度 KPI 趋势 / 目标完成率 (OKR)
//   6) 设计规范: 无内联 style / 无硬编码色值 / 无渐变 / 无旧类 / 无 emoji
//
// 运行: node --test tests/reports-team.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const PAGE = "src/app/reports/team/page.tsx";
const SELF = fileURLToPath(import.meta.url);

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const HEX = /#[0-9a-fA-F]{6}\b/g;
const RGB = /\brgba?\s*\(/g;
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

describe("报表优化项 2: /reports/team 员工业务统计页", () => {
  test("页面存在 + 服务端动态渲染 + 未登录跳转", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, PAGE)), "应存在 " + PAGE);
    const code = stripComments(read(PAGE));
    assert.ok(code.includes('export const dynamic = "force-dynamic"'), "应声明 force-dynamic");
    assert.ok(code.includes("getReportViewer"), "应通过 getReportViewer 取当前查看人");
    assert.ok(
      code.includes('redirect("/login?from=/reports/team")'),
      "未登录应跳转 /login?from=/reports/team",
    );
    assert.ok(code.includes("Promise<{ scope?: string; period?: string; month?: string; user?: string }>"), "应接收 scope/period/month/user 查询参数");
  });

  test("页头与范围切换: PageHeader / NavTabs / REPORT_TABS / active=\"team\" / ReportScopeSwitch", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes('title="员工业务统计"'), "页头标题应为「员工业务统计」");
    assert.ok(code.includes("NavTabs"), "应使用 NavTabs");
    assert.ok(code.includes("REPORT_TABS"), "应使用 REPORT_TABS");
    assert.ok(code.includes('active="team"'), "NavTabs 应激活 team");
    assert.ok(code.includes("ReportScopeSwitch"), "应使用 ReportScopeSwitch");
    assert.ok(code.includes('basePath="/reports/team"'), "ReportScopeSwitch basePath 应为 /reports/team");
    assert.ok(code.includes("parseReportScope") && code.includes("getReportScopeUserIds"), "应使用公共范围解析函数");
    assert.ok(code.includes("availableReportScopes"), "应使用 availableReportScopes");
    assert.ok(code.includes("scopeLabel"), "应展示范围标签");
    assert.ok(code.includes("prisma.user.findMany"), "应按工作区与范围查询人员");
    assert.ok(code.includes("workspaceId: viewer.workspaceId"), "查询应按 viewer.workspaceId 隔离");
  });

  test("时间窗口: 月/季切换 + 前后移动 + 近 6 个月趋势", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes('sp.period === "quarter" ? "quarter" : "month"'), "period 默认 month，可选 quarter");
    assert.ok(code.includes("/^\\d{4}-\\d{2}$/"), "month 参数应做 YYYY-MM 正则校验");
    assert.ok(code.includes("shiftMonthKey"), "应提供月份/季度前后移动");
    assert.ok(code.includes("按月") && code.includes("按季"), "应提供月/季切换链接");
    assert.ok(code.includes("上月") && code.includes("下月"), "应提供上月/下月链接");
    assert.ok(code.includes("上季") && code.includes("下季"), "季度模式应提供上季/下季链接");
    assert.ok(code.includes("lastNMonths(6)"), "趋势窗口应使用 lastNMonths(6)");
    assert.ok(code.includes('period=${period}&month=${monthKey}') || code.includes("period=${period}&month=${monthKey}"), "ReportScopeSwitch 应保留 period/month 查询");
  });

  test("业务口径: 推荐 / 面试场次 / Offer / 入职 / 通过保证期 / 回款额", () => {
    const code = stripComments(read(PAGE));
    // 推荐
    assert.ok(code.includes("prisma.recommendation.findMany"), "应查询 Recommendation");
    assert.ok(code.includes("sentAt") && code.includes("sentById"), "推荐按 sentAt / sentById 统计");
    // 面试场次
    assert.ok(code.includes("prisma.interview.findMany"), "应查询 Interview");
    assert.ok(code.includes('status: { not: "cancelled" }'), "面试应排除 cancelled");
    assert.ok(code.includes("kpiUserId") && code.includes("mainConsultantId") && code.includes("ownerId"), "面试归属应走 kpiUserId -> mainConsultantId -> ownerId");
    // Offer
    assert.ok(code.includes("prisma.offer.findMany"), "应查询 Offer");
    assert.ok(code.includes("createdById"), "Offer 按 createdById 归属");
    // 入职 / 通过保证期
    assert.ok(code.includes("prisma.projectCandidate.findMany"), "应查询 ProjectCandidate");
    assert.ok(code.includes("onboardDate"), "入职按 onboardDate 在窗口内");
    assert.ok(code.includes('"passed_probation"'), "通过保证期按 outcome === passed_probation");
    assert.ok(code.includes("outcomeAt") && code.includes("probationEndDate") && code.includes("updatedAt"), "通过保证期时间取 outcomeAt -> probationEndDate -> updatedAt");
    assert.ok(code.includes("latestOfferByPc") || code.includes("createdAt: \"desc\""), "入职归属应取该候选人最新 Offer 的 createdById");
    // 回款额
    assert.ok(code.includes("prisma.invoice.findMany"), "应查询 Invoice");
    assert.ok(code.includes('status: "paid"') && code.includes("paidAt"), "回款按 paid 且 paidAt 在窗口内");
    assert.ok(code.includes("allocations") && code.includes("percent") && code.includes("requestedById"), "回款优先按 allocations 分配，无分配回落 requestedById");
    assert.ok(code.includes("paidAmount ?? inv.amount"), "回款总额取 paidAmount ?? amount");
    // 格式化
    assert.ok(code.includes("fmtMoney") && code.includes("fmtDate"), "金额/日期应使用公共格式化函数");
  });

  test("三张表: 顾问业务统计 (含合计行) / 月度 KPI 趋势 / 目标完成率 (OKR)", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes("DataTable"), "应使用设计系统 DataTable");
    assert.ok(code.includes("StatTile"), "顶部应使用 StatTile");
    assert.ok(code.includes("CardHeader") && code.includes("CardBody"), "应使用 Card 结构");
    // 表1
    assert.ok(code.includes("顾问业务统计"), "应有「顾问业务统计」卡片");
    for (const col of ["顾问", "推荐", "面试场次", "Offer", "入职", "通过保证期", "回款额"]) {
      assert.ok(code.includes(col), "顾问业务统计表应含列: " + col);
    }
    assert.ok(code.includes("合计"), "顾问业务统计表应有合计行");
    assert.ok(code.includes("范围内顾问数") && code.includes("窗口内推荐合计") && code.includes("窗口内入职合计") && code.includes("窗口内回款合计"), "顶部 4 个统计指标应齐全");
    // 表2
    assert.ok(code.includes("月度 KPI 趋势"), "应有「月度 KPI 趋势」卡片");
    assert.ok(code.includes("近 6 个月"), "趋势窗口应为近 6 个月");
    assert.ok(code.includes("user: p.id") || code.includes("user="), "应可切换顾问查看趋势");
    // 表3
    assert.ok(/okr/i.test(code), "应接入 OKR 模块");
    assert.ok(code.includes("目标完成率"), "应有「目标完成率」卡片");
    assert.ok(code.includes("prisma.okr.findMany"), "应查询 Okr");
    assert.ok(code.includes('status: { not: "archived" }'), "OKR 应排除 archived");
    assert.ok(code.includes("on_track") && code.includes("at_risk") && code.includes("behind") && code.includes("done"), "健康度应映射四种状态");
    assert.ok(code.includes("正常") && code.includes("有风险") && code.includes("落后") && code.includes("完成"), "健康度中文标签应齐全");
    assert.ok(code.includes("周期起止") && code.includes("完成率") && code.includes("健康度"), "OKR 表列应齐全");
    assert.ok(code.includes("EmptyState") && code.includes("暂无 OKR"), "无 OKR 应显示 EmptyState");
  });
});

describe("规范检查: 页面与测试文件无内联 style / 硬编码色值 / 旧类 / emoji", () => {
  test("page.tsx 设计规范", () => {
    const code = stripComments(read(PAGE));
    assert.ok(!code.includes("style={{"), "不应使用内联 style");
    assert.ok(!/style=\{[^\{]/.test(code), "不应使用内联 style={...}");
    assert.deepEqual(code.match(HEX) || [], [], "不应含 #hex 硬编码色值");
    assert.deepEqual(code.match(RGB) || [], [], "不应含 rgb()/rgba()");
    assert.ok(!code.includes("linear-gradient"), "不应含 linear-gradient");
    assert.ok(!/\bh-btn\b/.test(code), "不应使用旧类 h-btn");
    assert.ok(!/\bh-card\b/.test(code), "不应使用旧类 h-card");
    assert.ok(!/var\(--(?:text-[1-4]|bg|surface|border|divider)\)/.test(code), "不应引用旧 token");
    assert.deepEqual(code.match(EMOJI) || [], [], "不应含 emoji");
    assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), "不应 import CSS 文件");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应统一从 @/components/ds 取组件");
  });

  test("test 文件自身无 hex / emoji", () => {
    const code = readFileSync(SELF, "utf8");
    assert.deepEqual(code.match(HEX) || [], [], "测试文件不应含 #hex");
    assert.deepEqual(code.match(EMOJI) || [], [], "测试文件不应含 emoji");
  });
});
