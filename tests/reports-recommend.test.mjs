// AI Hunter · 报表优化项 6 测试: 推荐统计页 + API 范围过滤 (2026-12-28)
//
// 覆盖:
//   1) /reports/recommend/page.tsx: server component, PageHeader + NavTabs(REPORT_TABS, active=recommend)
//      + ReportScopeSwitch, 走 getReportViewer / parseReportScope, force-dynamic
//   2) RecommendStatsClient.tsx: client 组件, 调 /api/recommendations/stats, 不引 server-only 的 reports-scope
//   3) /api/recommendations/stats/route.ts: buildReportViewer + parseReportScope + getReportScopeUserIds
//      + sentById 过滤 + 响应带 scope, 既有 funnel/rejectReasons/suggestions 保留
//   4) 规范: 三个文件无内联 style / 无 hex / 无 rgb / 无 emoji; 测试文件自身无 hex / emoji
//
// 运行: node --test tests/reports-recommend.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'\`\\])\/\/.*$/gm, "$1");

const PAGE = "src/app/reports/recommend/page.tsx";
const CLIENT = "src/app/reports/recommend/RecommendStatsClient.tsx";
const API = "src/app/api/recommendations/stats/route.ts";
const SELF = "tests/reports-recommend.test.mjs";

describe("优化项 6: 推荐统计页 (/reports/recommend)", () => {
  test("page.tsx: server 组件 + PageHeader/NavTabs/ReportScopeSwitch + 范围解析", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, PAGE)), "page.tsx 应存在");
    const code = stripComments(read(PAGE));
    assert.ok(!code.includes('"use client"') && !code.includes("'use client'"), "page.tsx 应为 server component");
    assert.ok(code.includes('export const dynamic = "force-dynamic"'), "应声明 force-dynamic");
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("NavTabs") && code.includes("REPORT_TABS"), "应使用 NavTabs + REPORT_TABS");
    assert.ok(code.includes('active="recommend"'), "NavTabs active 应为 recommend");
    assert.ok(code.includes("ReportScopeSwitch"), "应放 ReportScopeSwitch");
    assert.ok(code.includes("getReportViewer"), "应走 getReportViewer");
    assert.ok(code.includes("parseReportScope"), "应走 parseReportScope");
    assert.ok(code.includes("availableReportScopes"), "应传 availableReportScopes(viewer)");
    assert.ok(code.includes("redirect("), "未登录应 redirect 到 /login");
    assert.ok(code.includes("RecommendStatsClient"), "应渲染 RecommendStatsClient");
  });

  test("RecommendStatsClient.tsx: client, 调 stats API, 不引 server-only 模块", () => {
    const code = stripComments(read(CLIENT));
    assert.ok(code.includes('"use client"'), "应为 client 组件");
    assert.ok(code.includes("/api/recommendations/stats"), "应拉 /api/recommendations/stats");
    assert.ok(code.includes("scope=") && code.includes("encodeURIComponent(scope)"), "应按 scope 传参");
    assert.ok(!code.includes("@/lib/reports-scope"), "client 不得 import reports-scope (server-only)");
    assert.ok(code.includes('from "@/components/ds"'), "应使用设计系统组件");
    for (const c of ["StatTile", "Card", "CardHeader", "CardBody", "DataTable", "Banner", "EmptyState", "Tag"]) {
      assert.ok(code.includes(c), "应使用 DS 组件: " + c);
    }
    for (const l of ["已发送", "客户已读", "约面", "已拒绝"]) {
      assert.ok(code.includes(l), "漏斗指标应含: " + l);
    }
    assert.ok(code.includes("按推荐的当前状态统计"), "应有口径说明");
    for (const l of ["薪资", "经验", "稳定性", "文化", "其他"]) {
      assert.ok(code.includes(l), "拒绝原因中文映射应含: " + l);
    }
    assert.ok(code.includes("暂无拒绝记录"), "拒绝原因空态文案");
    assert.ok(code.includes("暂无画像反哺建议"), "建议空态文案");
    assert.ok(code.includes("加载中..."), "应有加载态");
    assert.ok(code.includes('tone="danger"') && code.includes("加载失败"), "错误应走 Banner danger");
  });
});

describe("优化项 6: /api/recommendations/stats 范围过滤", () => {
  test("route.ts: buildReportViewer + parseReportScope + sentById 过滤 + 响应带 scope", () => {
    const code = stripComments(read(API));
    assert.ok(code.includes("buildReportViewer"), "应构造 viewer");
    assert.ok(code.includes("parseReportScope"), "应解析 scope");
    assert.ok(code.includes("getReportScopeUserIds"), "应取范围 userIds");
    assert.ok(code.includes("scopeRaw") && code.includes('searchParams.get("scope")'), "应读 ?scope=");
    assert.ok(code.includes("sentById"), "应按 sentById 过滤");
    assert.ok(code.includes("viewer.workspaceId"), "应用 viewer.workspaceId 代替默认 workspace");
    assert.ok(!code.includes("resolveDefaultWorkspaceId"), "不再依赖 resolveDefaultWorkspaceId");
    assert.ok(code.includes("viewer) ?") || /if\s*\(\s*!viewer\s*\)/.test(code), "viewer 为空应返回 401");
    assert.ok(code.includes("401"), "viewer 为空应 401");
    // 既有响应字段保留
    assert.ok(code.includes("ok: true"), "保留 ok: true");
    assert.ok(code.includes("funnel:"), "保留 funnel");
    assert.ok(code.includes("rejectReasons"), "保留 rejectReasons");
    assert.ok(code.includes("suggestions"), "保留 suggestions");
    assert.ok(code.includes("scope,") || code.includes("scope:"), "响应应带 scope 字段");
    // 建议阈值保持不变
    assert.ok(code.includes("top.percent >= 50") && code.includes("top.count >= 3"), "建议阈值应保持 ≥50% 且 ≥3");
  });
});

describe("规范检查: 无内联 style / 硬编码色值 / emoji", () => {
  test("三个文件无 style={{ / #hex / rgb() / linear-gradient / emoji", () => {
    for (const rel of [PAGE, CLIENT, API]) {
      const code = stripComments(read(rel));
      assert.ok(!code.includes("style={{"), rel + " 不应有内联 style");
      assert.ok(!/style=\{/.test(code), rel + " 不应有 style={");
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], rel + " 硬编码色值: " + hex.join(","));
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], rel + " 硬编码 rgb/rgba");
      assert.ok(!code.includes("linear-gradient"), rel + " 不应有 linear-gradient");
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], rel + " 含 emoji: " + emoji.join(""));
    }
  });

  test("测试文件自身无 hex / emoji", () => {
    const code = stripComments(read(SELF));
    const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
    assert.deepEqual(hex, [], SELF + " 硬编码色值: " + hex.join(","));
    const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
    assert.deepEqual(emoji, [], SELF + " 含 emoji: " + emoji.join(""));
  });
});
