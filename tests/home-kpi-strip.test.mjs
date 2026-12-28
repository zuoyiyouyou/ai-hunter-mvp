// AI Hunter · 首页经营指标条 / 阶段快捷入口 / 顾问排行榜 测试 (2026-12-28 品聘借鉴第 4 项)
//
// 覆盖:
//   1) 文件存在 + 组件/库导出契约 (HomeKpiStrip 服务端组件 / home-kpi-stats 纯函数与查询)
//   2) 指标纯函数: 本月 / 本年累计 / 环比 (上月为 0 显示 —) / 今日数 + 10 项指标口径
//   3) 排行榜纯函数: 已到款按 allocations 分配 / 无分配归申请人 / OKR 完成率 / 排序 / 空态
//   4) 页面接入: src/app/page.tsx 渲染 HomeKpiStrip, Dashboard 提供 topSlot
//   5) 范围口径: getReportViewer + defaultReportScope + getReportScopeUserIds + workspaceId 隔离
//   6) 设计规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无 emoji / 不新增 CSS / 不画图
//
// 运行: node --test tests/home-kpi-strip.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const STRIP = "src/components/HomeKpiStrip.tsx";
const STATS = "src/lib/home-kpi-stats.ts";
const PAGE = "src/app/page.tsx";
const DASHBOARD = "src/components/Dashboard.tsx";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const HEX_COLOR_RE = /#[0-9a-fA-F]{6}\b/;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}]/u;

const jiti = getJiti();
const H = jiti(path.join(PROJECT_ROOT, STATS));

describe("品聘借鉴第 4 项: 首页经营指标条 / 阶段快捷入口 / 顾问排行榜", () => {
  test("文件存在 + 库导出契约", () => {
    for (const f of [STRIP, STATS]) {
      assert.ok(existsSync(path.join(PROJECT_ROOT, f)), "应存在 " + f);
    }
    for (const fn of [
      "momPct",
      "currentMonthWindow",
      "prevMonthWindow",
      "yearWindow",
      "quarterWindow",
      "dayWindow",
      "computeHomeKpiStats",
      "attributePaidByUser",
      "computeAdvisorLeaderboard",
      "loadHomeKpiBoard",
    ]) {
      assert.equal(typeof H[fn], "function", "home-kpi-stats 应导出函数: " + fn);
    }
  });

  test("HomeKpiStrip 为服务端组件 + 设计系统件接入", () => {
    const raw = read(STRIP);
    const code = stripComments(raw);
    assert.ok(!code.includes('"use client"'), "HomeKpiStrip 应为服务端组件, 不标 use client");
    assert.ok(code.includes("export default async function HomeKpiStrip"), "应导出 async 服务端组件");
    assert.ok(code.includes("loadHomeKpiBoard"), "应调用 loadHomeKpiBoard 取数");
    assert.ok(/from\s+["']@\/components\/ds["']/.test(code), "应从 @/components/ds 导入设计系统组件");
    for (const comp of ["Card", "CardBody", "CardHeader", "StatTile", "DataTable", "Tag", "EmptyState"]) {
      assert.ok(code.includes(comp), "应使用设计系统组件: " + comp);
    }
    assert.ok(code.includes("fmtMoney"), "金额应使用 reports-scope 的 fmtMoney");
    assert.ok(code.includes("HOME_STAGE_LINKS"), "应导出阶段快捷入口常量");
    assert.ok(code.includes("LeaderboardBlock"), "排行榜应用 DataTable 列表呈现");
    assert.ok(!code.includes("useState") && !code.includes("useEffect"), "服务端组件不应含客户端状态");
  });

  test("经营指标条: 10 个指标 + 本月 / 本年 / 环比 / 今日 展示", () => {
    const code = stripComments(read(STRIP));
    for (const label of [
      "已到款",
      "未到款",
      "入职人数",
      "Offer 人数",
      "客户面试数",
      "推荐客户数",
      "新增项目数",
      "新增客户数",
      "新增人才数",
      "项目人选数",
    ]) {
      assert.ok(read(STATS).includes(label), "指标定义缺少: " + label);
    }
    assert.ok(code.includes("<StatTile"), "指标应使用 StatTile");
    assert.ok(code.includes("pg-stat-row"), "指标条容器应使用 pg-stat-row");
    assert.ok(code.includes("本年"), "应展示本年累计");
    assert.ok(code.includes("环比"), "应展示环比");
    assert.ok(code.includes("今日"), "应展示今日数");
    assert.ok(code.includes("—"), "上月为 0 时环比应显示 —");
  });

  test("阶段快捷入口: 面试1面 / 面试2面 / 更多轮 / 签Offer / 入职", () => {
    const code = stripComments(read(STRIP));
    for (const label of ["面试1面", "面试2面", "更多轮", "签Offer", "入职"]) {
      assert.ok(code.includes('label: "' + label + '"'), "缺少阶段快捷入口: " + label);
    }
    assert.ok(code.includes('href: "/interviews"'), "面试轮次应跳 /interviews");
    assert.ok(code.includes('href: "/advisor/offers"'), "签 Offer 应跳 /advisor/offers");
    assert.ok(code.includes('href: "/post-hire"'), "入职应跳 /post-hire");
    assert.ok(code.includes("<Link"), "快捷入口应为 Link");
    assert.ok(!code.includes("/interviews?round="), "面试记录页不支持 round 参数, 不得伪造");
    assert.ok(!code.includes("/advisor/offers?"), "Offer 管理页不支持查询参数, 不得伪造");
    assert.ok(!code.includes("/post-hire?"), "入职跟进页不支持查询参数, 不得伪造");
    assert.ok(code.includes("不支持按轮次筛选"), "应写明现有页面不支持轮次筛选");
  });

  test("顾问排行榜: 本季度 / 本年度 + DataTable + EmptyState", () => {
    const code = stripComments(read(STRIP));
    assert.ok(code.includes("顾问排行榜"), "应有顾问排行榜卡片");
    assert.ok(code.includes("本季度"), "应展示本季度排行");
    assert.ok(code.includes("本年度"), "应展示本年度排行");
    for (const col of ["排名", "顾问", "已到款", "OKR 完成率"]) {
      assert.ok(code.includes(col), "排行榜表头应含: " + col);
    }
    assert.ok(code.includes("EmptyState"), "无数据应使用 EmptyState");
    assert.ok(code.includes("暂无排行数据"), "空态应有明确文案");
    assert.ok(!/<canvas|<svg/.test(code), "不画图, 用 DataTable 呈现");
  });

  test("页面接入: page.tsx 渲染 HomeKpiStrip, Dashboard 提供 topSlot", () => {
    const page = stripComments(read(PAGE));
    assert.ok(page.includes('import HomeKpiStrip from "@/components/HomeKpiStrip"'), "page.tsx 应引入 HomeKpiStrip");
    assert.ok(page.includes("topSlot={<HomeKpiStrip />}"), "page.tsx 应把 HomeKpiStrip 作为 topSlot 注入");
    assert.ok(page.includes('export const dynamic = "force-dynamic"'), "首页保持 force-dynamic");

    const dash = stripComments(read(DASHBOARD));
    assert.ok(/topSlot\?:\s*ReactNode/.test(dash), "Dashboard Props 应声明 topSlot?: ReactNode");
    assert.ok(dash.includes("{topSlot}"), "Dashboard 应渲染 topSlot");
    assert.ok(dash.includes('from "react"'), "应引入 ReactNode 类型");
  });

  test("范围与查询口径: reports-scope 公共件 + workspaceId 隔离 + 各表归属字段", () => {
    const code = stripComments(read(STATS));
    assert.ok(code.includes('import("@/lib/reports-scope")'), "应复用 reports-scope 公共范围工具");
    assert.ok(code.includes("getReportViewer"), "应使用 getReportViewer 取当前查看人");
    assert.ok(code.includes("defaultReportScope"), "应按角色默认范围: admin/boss/finance=all, leader=team, 其余=mine");
    assert.ok(code.includes("getReportScopeUserIds"), "应使用 getReportScopeUserIds 取范围用户");
    assert.ok(code.includes("scopeLabel"), "应展示当前范围文案");
    assert.ok(code.includes("workspaceId"), "查询应按 workspaceId 隔离");
    assert.ok(code.includes("prisma.invoice.findMany"), "应查询 Invoice");
    assert.ok(code.includes("prisma.offer.findMany"), "应查询 Offer");
    assert.ok(code.includes("prisma.interview.findMany"), "应查询 Interview");
    assert.ok(code.includes("prisma.recommendation.findMany"), "应查询 Recommendation");
    assert.ok(code.includes("prisma.projectCandidate.findMany"), "应查询 ProjectCandidate");
    assert.ok(code.includes("prisma.project.findMany"), "应查询 Project");
    assert.ok(code.includes("prisma.client.findMany"), "应查询 Client");
    assert.ok(code.includes("prisma.candidate.findMany"), "应查询 Candidate");
    assert.ok(code.includes("prisma.okr.findMany"), "应查询 Okr (排行榜完成率)");
    assert.ok(code.includes("Promise.all"), "各表应并发查询");
    assert.ok(code.includes("requestedById"), "发票按 requestedById 归属过滤");
    assert.ok(code.includes("createdById"), "Offer 按 createdById 归属过滤");
    assert.ok(code.includes("sentById"), "推荐按 sentById 归属过滤");
    assert.ok(code.includes("kpiUserId"), "面试按 kpiUserId 过滤并回退项目归属");
    assert.ok(code.includes("ownerId") && code.includes("mainConsultantId"), "项目/项目人选按 owner/mainConsultant 回退");
    assert.ok(code.includes("maintainerId"), "客户按 maintainerId 归属");
    assert.ok(code.includes("allocations"), "排行榜已到款按 allocations 分配");
    assert.ok(code.includes('status: { not: "cancelled" }'), "面试应排除 cancelled");
    assert.ok(code.includes('status: { not: "archived" }'), "OKR 应排除 archived");
    assert.ok(!code.includes("$queryRaw"), "不应使用原生 SQL");
  });

  test("纯函数: momPct 环比 (上月为 0 返回 null)", () => {
    assert.equal(H.momPct(120, 100), 20);
    assert.equal(H.momPct(80, 100), -20);
    assert.equal(H.momPct(100, 100), 0);
    assert.equal(H.momPct(0, 100), -100);
    assert.equal(H.momPct(5, 0), null);
    assert.equal(H.momPct(0, 0), null);
  });

  test("纯函数: 时间窗口 (月/上月/年/季/日)", () => {
    const now = new Date(2026, 11, 28, 10, 0, 0);
    const m = H.currentMonthWindow(now);
    assert.equal(m.start.getFullYear(), 2026);
    assert.equal(m.start.getMonth(), 11);
    assert.equal(m.start.getDate(), 1);
    assert.equal(m.end.getFullYear(), 2027);
    assert.equal(m.end.getMonth(), 0);

    const prev = H.prevMonthWindow(now);
    assert.equal(prev.start.getMonth(), 10);
    assert.equal(prev.end.getMonth(), 11);

    const y = H.yearWindow(now);
    assert.equal(y.start.getMonth(), 0);
    assert.equal(y.end.getFullYear(), 2027);
    assert.equal(y.label, "2026年");

    const q = H.quarterWindow(now);
    assert.equal(q.start.getMonth(), 9);
    assert.equal(q.end.getFullYear(), 2027);
    assert.equal(q.label, "2026 Q4");
    const q2 = H.quarterWindow(new Date(2026, 1, 10));
    assert.equal(q2.start.getMonth(), 0);
    assert.equal(q2.label, "2026 Q1");

    const d = H.dayWindow(now);
    assert.equal(d.start.getDate(), 28);
    assert.equal(d.end.getDate(), 29);
  });

  test("纯函数: computeHomeKpiStats 10 项指标的本月/本年/环比/今日", () => {
    const now = new Date(2026, 11, 28, 10, 0, 0);
    const dt = (y, m, d, hh = 9) => new Date(y, m - 1, d, hh, 0, 0);
    const input = {
      invoices: [
        // 已到款: 本月 6000 + 4000 = 10000 (今天 6000); 上月 5000; 本年另有 3 月 2000
        { status: "paid", paidAt: dt(2026, 12, 28), paidAmount: 6000, amount: 8000 },
        { status: "paid", paidAt: dt(2026, 12, 10), paidAmount: null, amount: 4000 },
        { status: "paid", paidAt: dt(2026, 11, 15), paidAmount: 5000, amount: 5000 },
        { status: "paid", paidAt: dt(2026, 3, 5), paidAmount: 2000, amount: 2000 },
        // 未到款 (issued): 本月 3000 + 1000 = 4000 (今天 1000); 上月 2000
        { status: "issued", issuedAt: dt(2026, 12, 20), amount: 3000 },
        { status: "issued", issuedAt: dt(2026, 11, 10), amount: 2000 },
        { status: "issued", issuedAt: dt(2026, 12, 28), amount: 1000 },
        // 不计入
        { status: "requested", requestedAt: dt(2026, 12, 1), amount: 9999 },
        { status: "cancelled", issuedAt: dt(2026, 12, 1), amount: 8888 },
        { status: "paid", paidAt: null, paidAmount: 777, amount: 777 },
      ],
      offers: [
        { at: dt(2026, 12, 5) },
        { at: dt(2026, 12, 28) },
        { at: dt(2026, 11, 3) },
        { at: dt(2026, 1, 15) },
        { at: dt(2025, 12, 31) },
      ],
      interviews: [{ at: dt(2026, 12, 2) }, { at: dt(2026, 12, 28) }, { at: dt(2026, 11, 20) }],
      recommendations: [{ at: dt(2026, 12, 28) }, { at: dt(2026, 11, 28) }],
      projectCandidates: [
        { at: dt(2026, 12, 10) },
        { at: dt(2026, 12, 28) },
        { at: dt(2026, 11, 11) },
        { at: dt(2025, 6, 1) },
      ],
      onboarding: [{ at: dt(2026, 12, 1) }, { at: dt(2026, 11, 1) }, { at: dt(2026, 6, 1) }],
      projects: [{ at: dt(2026, 12, 15) }, { at: dt(2026, 10, 15) }],
      clients: [{ at: dt(2026, 11, 5) }],
      candidates: [{ at: dt(2026, 12, 28) }, { at: dt(2026, 12, 1) }, { at: dt(2026, 2, 1) }],
    };

    const metrics = H.computeHomeKpiStats(input, now);
    assert.equal(metrics.length, 10, "应输出 10 个指标");
    assert.deepEqual(
      metrics.map((m) => m.label),
      [
        "已到款",
        "未到款",
        "入职人数",
        "Offer 人数",
        "客户面试数",
        "推荐客户数",
        "新增项目数",
        "新增客户数",
        "新增人才数",
        "项目人选数",
      ],
    );
    const byKey = Object.fromEntries(metrics.map((m) => [m.key, m]));

    // 已到款 (money)
    assert.equal(byKey.paid.unit, "money");
    assert.equal(byKey.paid.month, 10000);
    assert.equal(byKey.paid.prevMonth, 5000);
    assert.equal(byKey.paid.year, 17000);
    assert.equal(byKey.paid.today, 6000);
    assert.equal(byKey.paid.momPct, 100);

    // 未到款 (money)
    assert.equal(byKey.unpaid.unit, "money");
    assert.equal(byKey.unpaid.month, 4000);
    assert.equal(byKey.unpaid.prevMonth, 2000);
    assert.equal(byKey.unpaid.year, 6000);
    assert.equal(byKey.unpaid.today, 1000);
    assert.equal(byKey.unpaid.momPct, 100);

    // 入职人数
    assert.equal(byKey.onboard.month, 1);
    assert.equal(byKey.onboard.prevMonth, 1);
    assert.equal(byKey.onboard.year, 3);
    assert.equal(byKey.onboard.today, 0);
    assert.equal(byKey.onboard.momPct, 0);

    // Offer 人数
    assert.equal(byKey.offer.month, 2);
    assert.equal(byKey.offer.prevMonth, 1);
    assert.equal(byKey.offer.year, 4);
    assert.equal(byKey.offer.today, 1);
    assert.equal(byKey.offer.momPct, 100);

    // 客户面试数
    assert.equal(byKey.interview.month, 2);
    assert.equal(byKey.interview.prevMonth, 1);
    assert.equal(byKey.interview.year, 3);
    assert.equal(byKey.interview.today, 1);
    assert.equal(byKey.interview.momPct, 100);

    // 推荐客户数
    assert.equal(byKey.recommend.month, 1);
    assert.equal(byKey.recommend.prevMonth, 1);
    assert.equal(byKey.recommend.year, 2);
    assert.equal(byKey.recommend.today, 1);
    assert.equal(byKey.recommend.momPct, 0);

    // 新增项目数 (上月 0 → 环比 —)
    assert.equal(byKey.project.month, 1);
    assert.equal(byKey.project.prevMonth, 0);
    assert.equal(byKey.project.year, 2);
    assert.equal(byKey.project.today, 0);
    assert.equal(byKey.project.momPct, null);

    // 新增客户数 (本月 0, 上月 1 → -100%)
    assert.equal(byKey.client.month, 0);
    assert.equal(byKey.client.prevMonth, 1);
    assert.equal(byKey.client.year, 1);
    assert.equal(byKey.client.momPct, -100);

    // 新增人才数 (上月 0 → 环比 —)
    assert.equal(byKey.candidate.month, 2);
    assert.equal(byKey.candidate.prevMonth, 0);
    assert.equal(byKey.candidate.year, 3);
    assert.equal(byKey.candidate.today, 1);
    assert.equal(byKey.candidate.momPct, null);

    // 项目人选数
    assert.equal(byKey.projectCandidate.month, 2);
    assert.equal(byKey.projectCandidate.prevMonth, 1);
    assert.equal(byKey.projectCandidate.year, 3);
    assert.equal(byKey.projectCandidate.today, 1);
    assert.equal(byKey.projectCandidate.momPct, 100);
  });

  test("纯函数: 顾问排行榜 已到款归属 + OKR 完成率 + 排序 + Top N", () => {
    const now = new Date(2026, 11, 28, 10, 0, 0);
    const dt = (y, m, d) => new Date(y, m - 1, d, 9, 0, 0);
    const people = [
      { id: "u1", name: "张三", role: "advisor" },
      { id: "u2", name: "李四", role: "leader" },
      { id: "u3", name: "王五", role: "advisor" },
      { id: "u4", name: "赵六", role: "advisor" },
    ];
    const invoices = [
      // u1/u2 按 allocations 分: u1 走 percent 60%, u2 走 amount 4000
      {
        status: "paid",
        requestedById: "u1",
        paidAt: dt(2026, 12, 1),
        paidAmount: 10000,
        amount: 10000,
        allocations: [
          { userId: "u1", amount: null, percent: 60 },
          { userId: "u2", amount: 4000, percent: null },
        ],
      },
      // u3 无 allocations: 整笔归 requestedById
      { status: "paid", requestedById: "u3", paidAt: dt(2026, 11, 1), paidAmount: 12000, amount: 12000, allocations: [] },
      // u3 上季度 (Q3) 到款: 计入年度, 不计入本季度
      { status: "paid", requestedById: "u3", paidAt: dt(2026, 9, 1), paidAmount: 3000, amount: 3000, allocations: [] },
      // 未到款 (status=issued): 即使带 paidAt 也不计入
      { status: "issued", requestedById: "u1", paidAt: dt(2026, 12, 2), paidAmount: null, amount: 9999, allocations: [] },
      // 去年: 不计入
      { status: "paid", requestedById: "u1", paidAt: dt(2025, 12, 31), paidAmount: 8888, amount: 8888, allocations: [] },
      // 不在范围内的人: 忽略
      { status: "paid", requestedById: "outsider", paidAt: dt(2026, 12, 5), paidAmount: 7777, amount: 7777, allocations: [] },
      // 无 paidAt: 排除
      { status: "paid", requestedById: "u4", paidAt: null, paidAmount: 500, amount: 500, allocations: [] },
    ];
    const okrs = [
      { userId: "u3", period: "quarterly", periodStart: dt(2026, 10, 5), progress: 0.8, status: "active" },
      { userId: "u3", period: "monthly", periodStart: dt(2026, 5, 1), progress: 0.5, status: "active" },
      { userId: "u2", period: "quarterly", periodStart: dt(2026, 4, 1), progress: 0.9, status: "active" },
      { userId: "u1", period: "quarterly", periodStart: dt(2026, 10, 10), progress: 1, status: "archived" },
    ];

    const qWin = H.quarterWindow(now);
    const yWin = H.yearWindow(now);

    const qRows = H.computeAdvisorLeaderboard(people, invoices, okrs, qWin, "quarter", 8);
    assert.deepEqual(
      qRows.map((r) => [r.rank, r.name, r.paid, r.okrPct]),
      [
        [1, "王五", 12000, 80],
        [2, "张三", 6000, null],
        [3, "李四", 4000, null],
      ],
      "本季度应按已到款降序, 含 allocations 分配与 OKR 完成率, 无业绩者不入选",
    );

    const yRows = H.computeAdvisorLeaderboard(people, invoices, okrs, yWin, "year", 8);
    assert.deepEqual(
      yRows.map((r) => [r.rank, r.name, r.paid, r.okrPct]),
      [
        [1, "王五", 15000, 65],
        [2, "张三", 6000, null],
        [3, "李四", 4000, 90],
      ],
      "本年度应含 Q3 到款, 年度 OKR 完成率取窗口内未归档目标平均进度",
    );

    const top2 = H.computeAdvisorLeaderboard(people, invoices, okrs, qWin, "quarter", 2);
    assert.equal(top2.length, 2, "limit 应截断 Top N");
    assert.equal(top2[1].rank, 2);

    const empty = H.computeAdvisorLeaderboard(people, [], okrs, qWin, "quarter", 8);
    assert.deepEqual(empty, [], "无已到款数据应返回空数组 (界面走 EmptyState)");

    const map = H.attributePaidByUser(invoices, qWin, new Set(["u1", "u2", "u3"]));
    assert.equal(map.get("u1"), 6000);
    assert.equal(map.get("u2"), 4000);
    assert.equal(map.get("u3"), 12000);
    assert.equal(map.has("outsider"), false, "范围外的人不应出现");
  });

  test("规范: 无内联 style / hex / rgb(a) / 渐变 / emoji / 不新增 CSS", () => {
    for (const rel of [STRIP, STATS]) {
      const raw = read(rel);
      const code = stripComments(raw);
      assert.ok(!/\bstyle\s*=/.test(raw), rel + " 禁止内联 style");
      assert.ok(!HEX_COLOR_RE.test(raw), rel + " 禁止 hex 色值");
      assert.ok(!/rgba?\(/.test(raw), rel + " 禁止 rgb()/rgba()");
      assert.ok(!/linear-gradient|radial-gradient/.test(raw), rel + " 禁止渐变");
      assert.ok(!EMOJI_RE.test(raw), rel + " 禁止 emoji");
      assert.ok(!/\bh-btn\b|\bh-card\b/.test(raw), rel + " 禁止旧类 h-btn / h-card");
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(raw), rel + " 不新增/导入 CSS");
      assert.ok(!/var\(--(text-1|text-2|text-3|text-4|bg|surface|border|divider)\)/.test(code), rel + " 禁止旧 token");
    }
    assert.ok(!/<canvas|<svg/.test(read(STRIP)), "HomeKpiStrip 不画图");
  });

  test("规范: 本测试文件自身无 hex 色值与 emoji", () => {
    const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
    const cleaned = self
      .split("\n")
      .filter((line) => !line.includes("0-9a-fA-F") && !line.includes("u{1F300}"))
      .join("\n");
    assert.ok(!HEX_COLOR_RE.test(cleaned), "测试文件不应含 hex 色值");
    assert.ok(!EMOJI_RE.test(cleaned), "测试文件不应含 emoji");
  });
});
