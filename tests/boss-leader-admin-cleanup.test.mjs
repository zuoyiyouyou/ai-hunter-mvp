// 老板端 / 团队页 / 管理端去假收口回归测试 (2026-12-21 第五批)
//
// 4 个子 Agent 并行把「主体已接真实数据、但仍夹着写死文案/假 Tab/死按钮/假演示」的页面收干净：
//   W1 leader/report: 动态周次、删死 Tabs、柱高归一化、真实周标签、亮点由真实数据派生、
//      去王林/新签客户假条目、死按钮 disabled+即将上线；
//      leader/members: 死按钮 disabled、删「操作/分配项目」列
//   W2 boss/page: 标题经营看板、去重导出季报、去自动推送承诺、删 period 死链、
//      营收卡片改如实「营收走势」不再假装有 AI 预测、移除跳战略页的「全部」；
//      boss/clients: 死按钮 disabled、去「切换视图」、矩阵按真实客户不重复铺 + 按健康度着色、
//      标签计数真实统计、最近互动→最近更新(updatedAt)+30 天真实判断
//   W3 boss/strategy: 动态季度、删死 Tabs、战略建议用真实 m.insights、关键决策项动态条数/空态、
//      OKR 去 Q3 + 空态 + tone 修复、行业情报改诚实占位、死按钮处理
//   W4 admin/security + admin/ai-wizard: 删整页伪造演示内容，改诚实占位（保留 NavTabs 测试约束）
//
// 运行: node --test tests/boss-leader-admin-cleanup.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("老板端/团队页/管理端去假收口 (2026-12-21 第五批)", () => {
  test("1) leader/report 动态真实化 + leader/members 死控件清理", () => {
    const report = stripComments(read("src/app/leader/report/page.tsx"));
    assert.ok(!report.includes("王林"), "报告不应再写死王林");
    assert.ok(!report.includes("W{21"), "周标签不应写死 W21+i");
    assert.ok(!report.includes("由小有 AI 自动生成"), "页头不应声称 AI 自动生成");
    assert.ok(!report.includes("新签客户记录"), "不应再有假亮点条目");
    assert.ok(!report.includes("<Tabs"), "删除不可点的周期 Tabs");
    assert.ok(report.includes("getIsoWeek"), "页头周次应动态计算");
    assert.ok(report.includes("maxW"), "柱高应按最大值归一化");
    assert.ok(report.includes('disabled title="即将上线"'), "无 handler 按钮应禁用并标明即将上线");
    assert.ok(report.includes("totalReferred"), "亮点应基于真实统计");

    const members = stripComments(read("src/app/leader/members/page.tsx"));
    assert.ok(members.includes('disabled title="即将上线"'), "成员页死按钮应禁用");
    assert.ok(!members.includes("分配项目"), "删除死控件「分配项目」");
    assert.ok(!members.includes("<th>操作</th>"), "操作列应已删除");
  });

  test("2) boss/page 与 boss/clients 去写死与死控件", () => {
    const boss = stripComments(read("src/app/boss/page.tsx"));
    assert.ok(boss.includes('title="经营看板"'), "页头应为经营看板");
    assert.ok(!boss.includes("张伟"), "不应写死人名");
    assert.ok(!boss.includes("导出季报"), "删除语义不符的导出季报");
    assert.ok(!boss.includes("自动推送"), "不应声称自动推送");
    assert.ok(!boss.includes("period=month"), "删除无人消费的 period 死链");
    assert.ok(!boss.includes("misc-legend__dot--pred"), "无预测数据时不展示 AI 预测图例");
    assert.ok(boss.includes("营收走势"), "营收卡片应如实命名");
    assert.ok(boss.includes("NavTabs items={BOSS_TABS} active=\"overview\""), "保留经营总览 NavTabs");
    assert.ok(boss.includes("@/lib/labels"), "保留 labels 引用");

    const clients = stripComments(read("src/app/boss/clients/page.tsx"));
    for (const bad of ["KA 32", "PS 56", "PRO 28", "MPC 12", "切换视图", "最近互动", "i % 8"]) {
      assert.ok(!clients.includes(bad), "clients 页不应再有写死/错误内容: " + bad);
    }
    assert.ok(clients.includes("MATRIX_CLIENTS"), "价值矩阵应基于真实客户且不重复铺");
    assert.ok(clients.includes("最近更新") && clients.includes("updatedAt"), "列表时间列应改为真实最近更新");
    assert.ok(clients.includes("disabled") && clients.includes('title="即将上线"'), "死按钮应禁用");
    assert.ok(clients.includes("NavTabs items={BOSS_TABS} active=\"clients\""), "保留客户全景 NavTabs");
    assert.ok(clients.includes("@/lib/labels"), "保留 labels 引用");
  });

  test("3) boss/strategy 去写死战略内容", () => {
    const s = stripComments(read("src/app/boss/strategy/page.tsx"));
    for (const bad of [
      "张伟",
      "KA 占比 45%",
      "Q3 战略规划",
      "2026 年 7-9 月",
      "竞品发布",
      "中高端猎头市场",
      "<Tabs",
      "4 项待您确认",
      "批准",
    ]) {
      assert.ok(!s.includes(bad), "strategy 页不应再有写死内容/死控件: " + bad);
    }
    assert.ok(s.includes("NavTabs items={BOSS_TABS} active=\"strategy\""), "保留战略 NavTabs");
    assert.ok(s.includes("m.insights"), "战略建议应使用真实 insights");
    assert.ok(s.includes("<EmptyState"), "空态应用 EmptyState");
    assert.ok(s.includes('disabled title="即将上线"'), "死按钮应禁用并标明即将上线");
    assert.ok(s.includes("行业情报数据源尚未接入"), "行业情报应改诚实占位");
    assert.ok(s.includes("off_track"), "OKR tone 逻辑应保留修正后的 health 映射");
  });

  test("4) admin/security 与 admin/ai-wizard 改诚实占位", () => {
    const sec = stripComments(read("src/app/admin/security/page.tsx"));
    for (const bad of ["林工", "王某", "陈董", "2026-07-12", "发现 3 项风险", "立即扫描", "一键修复"]) {
      assert.ok(!sec.includes(bad), "security 页不应再有伪造演示内容: " + bad);
    }
    assert.ok(sec.includes("EmptyState"), "安全审计页应用 EmptyState 诚实占位");
    assert.ok(sec.includes("数据源尚未接入"), "应说明数据源尚未接入");

    const wiz = stripComments(read("src/app/admin/ai-wizard/page.tsx"));
    for (const bad of ["林工", "10 个 KA", "一键应用", "修改建议"]) {
      assert.ok(!wiz.includes(bad), "ai-wizard 页不应再有伪造演示内容: " + bad);
    }
    assert.ok(wiz.includes("NavTabs items={AI_CONFIG_TABS} active=\"wizard\""), "保留 AI 配置 NavTabs 测试约束");
    assert.ok(wiz.includes("EmptyState"), "ai-wizard 应用 EmptyState 诚实占位");
  });
});
