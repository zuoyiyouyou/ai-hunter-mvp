// P1/P2 审计清单第二批回归测试 (2026-12-21)
//
// 这一批按审计清单做低风险收口（子 Agent 并行完成）：
//   W1 共享组件: ds Field 标签关联 a11y / ds Tabs 去伪 tab 语义 / NavTabs aria-current /
//      AppShell 顶栏铃铛接 /notifications、侧栏 badge aria-label 纠正
//   W2 P1-A: tasks 全量取数+前端过滤(统计不再归零)/优先级 P7 对齐;
//      interviews 筛选空态文案; public-pool 统计卡换真实指标、移除查询按钮、补 aria-label;
//      invoices/public-pool 未登录统一 redirect; projects 原生 a → Link
//   W3 P1-B: leader 页头两个同跳按钮合并、成员管理文案、死链清理、clampCell 放宽;
//      fcg-recommend clampCell 放宽; followup/greet 加 breadcrumb、占位 "?" → "—"
//   W4 P2-设置: 去掉版本号/User ID/hex 显示/App ID·open_id·env/飞书/P0 术语
//   W5 P2-管理端: 实时统计、user.id、403 中文角色名
//
// 运行: node --test tests/p1-p2-audit-batch.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("P1/P2 审计清单第二批 (2026-12-21)", () => {
  test("1) 共享组件: Field 标签关联 / Tabs 去伪 tab 语义 / AppShell 铃铛可点", () => {
    const field = read("src/components/ds/Field.tsx");
    assert.ok(field.includes("canWrapInLabel"), "Field 应按子节点安全包裹 label");
    assert.ok(field.includes("<label className={cls}>"), "单一控件时用 label 根 (点标签可聚焦)");
    assert.ok(!field.includes('<label className="ds-field__label">'), "标签节点不能用 label 造成嵌套");
    const tabs = read("src/components/ds/Tabs.tsx");
    assert.ok(!tabs.includes('role="tablist"'), "Tabs 不应再用不可聚焦的 tablist 语义");
    assert.ok(!tabs.includes('role="tab"'), "Tabs 项不应再用伪 tab 语义");
    const nav = read("src/components/NavTabs.tsx");
    assert.ok(nav.includes("aria-current"), "NavTabs 激活链接用 aria-current");
    const shell = read("src/components/AppShell.tsx");
    assert.ok(shell.includes('href="/notifications"'), "顶栏铃铛应可跳通知页");
    assert.ok(shell.includes('aria-label="通知"'), "铃铛 aria-label 应为通知");
    assert.ok(!shell.includes("无新消息"), "不应再写死无新消息");
    assert.ok(!shell.includes("项未读"), "侧栏 badge aria-label 不应误标未读");
  });

  test("2) P1-A: tasks 全量统计 / interviews 筛选空态 / public-pool 清理 / 未登录跳转", () => {
    const tasks = stripComments(read("src/app/tasks/page.tsx"));
    assert.ok(tasks.includes('fetch("/api/tasks")'), "tasks 应拉全量任务");
    assert.ok(!tasks.includes("/api/tasks?status="), "不应只按过滤状态取数");
    assert.ok(tasks.includes("filteredTasks"), "展示列表在客户端按状态过滤");
    assert.ok(tasks.includes('7: "P7"'), "优先级 P7 应有标签");

    const iv = stripComments(read("src/app/interviews/page.tsx"));
    assert.ok(iv.includes("暂无「${activeStatusMeta.label}」面试记录"), "筛选态空态文案应区分");
    assert.ok(iv.includes("查看全部"), "筛选空态应给查看全部入口");
    assert.ok(iv.includes("暂无面试记录"), "未筛选空态保留原文案");

    const inv = stripComments(read("src/app/advisor/invoices/page.tsx"));
    assert.ok(inv.includes('redirect("/login?from=/advisor/invoices")'), "发票页未登录统一 redirect");
    const pool = stripComments(read("src/app/advisor/public-pool/page.tsx"));
    assert.ok(pool.includes('redirect("/login?from=/advisor/public-pool")'), "公共池页未登录统一 redirect");

    const poolClient = stripComments(read("src/app/advisor/public-pool/PublicPoolClient.tsx"));
    assert.ok(!poolClient.includes("种状态"), "去掉无意义的「状态分布·种状态」统计");
    assert.ok(poolClient.includes('aria-label="搜索候选人"'), "搜索框补 aria-label");
  });

  test("3) P1-B: leader 入口去重/文案 / 截断放宽 / followup·greet breadcrumb", () => {
    const leader = stripComments(read("src/app/leader/page.tsx"));
    assert.ok(!leader.includes("一键分配"), "一键分配改为成员管理");
    assert.ok(leader.includes("成员管理"), "成员管理入口");
    assert.ok(!leader.includes("实时统计"), "清理实时统计口吻");
    assert.ok(!leader.includes("view=stage"), "去掉无效的 view=stage 死链");
    const rec = stripComments(read("src/app/fcg-recommend/page.tsx"));
    assert.ok(rec.includes('clampCell(r.title || "—", 16)'), "fcg-recommend 标题截断放宽");
    for (const f of ["src/app/candidates/[id]/followup/page.tsx", "src/app/candidates/[id]/greet/page.tsx"]) {
      const src = stripComments(read(f));
      assert.ok(src.includes("返回候选人详情"), f + " 应给面包屑返回候选人详情");
    }
  });

  test("4) P2 设置与管理端: 不暴露内部标识/版本号/技术实现", () => {
    const settings = stripComments(read("src/app/settings/page.tsx"));
    assert.ok(!settings.includes("当前版本"), "不向用户显示版本号");
    assert.ok(!settings.includes("User ID"), "不向用户显示 User ID");
    const notif = stripComments(read("src/app/settings/notifications/page.tsx"));
    for (const bad of ["cli_0000000000000001", "ou_d21ac", "FEISHU_AI_HUNTER_APP_SECRET", "飞书 App", "P0 任务"]) {
      assert.ok(!notif.includes(bad), "通知设置页不应出现 " + bad);
    }
    const theme = stripComments(read("src/app/settings/theme/page.tsx"));
    assert.ok(!theme.includes("当前: {form.themeNavBgColor}"), "主题页不显示 hex 色值");
    const cal = stripComments(read("src/app/settings/calendar/page.tsx"));
    for (const bad of ["FEISHU_CALDAV_USERNAME", "tsdav", "X-Cron-Secret"]) {
      assert.ok(!cal.includes(bad), "日历设置页不应出现 " + bad);
    }
    const adminPage = stripComments(read("src/app/admin/page.tsx"));
    assert.ok(!adminPage.includes('description="实时统计"'), "admin 页去掉实时统计");
    assert.ok(!adminPage.includes("（${x.user.id}）"), "admin 系统说明不暴露 user.id");
    const adminLayout = stripComments(read("src/app/admin/layout.tsx"));
    assert.ok(adminLayout.includes("需要管理员权限"), "403 标题用中文角色名");
  });
});
