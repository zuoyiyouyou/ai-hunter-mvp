// AI Hunter · 保证期提醒 + 入职后汇总页 + 首页入职后计数 测试 (2026-12-27)
//
// 覆盖:
//   1) src/lib/probation-reminders.ts: runProbationReminders + 3 类 alertType + 7 天去重
//   2) cron route: 调 runProbationReminders, 响应带 probation, 既有字段/鉴权保留
//   3) /api/post-hire/summary: requireUser 鉴权 + statusKey / stats 字段 + 过滤
//   4) /post-hire/summary 页面: 标题「入职后汇总」+ 四个状态文案 + DS + var(--ds-*
//   5) /api/dashboard: postHire 字段
//   6) Dashboard.tsx: 四个入职后统计标签
//   7) 规范: 改动文件无 #hex / rgb( / emoji / import *.css
//
// 运行: node --test tests/post-hire-summary-reminders.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const LIB = "src/lib/probation-reminders.ts";
const CRON = "src/app/api/cron/post-hire-reminders/route.ts";
const SUMMARY_API = "src/app/api/post-hire/summary/route.ts";
const SUMMARY_PAGE = "src/app/post-hire/summary/page.tsx";
const DASH_API = "src/app/api/dashboard/route.ts";
const DASH = "src/components/Dashboard.tsx";

describe("优化项 4: 保证期到期提醒 + 逾期未入职提醒", () => {
  test("lib/probation-reminders.ts: runProbationReminders + 三类 alertType + 7 天去重", () => {
    const code = stripComments(read(LIB));
    assert.ok(code.includes("export async function runProbationReminders"), "应导出 runProbationReminders");
    assert.ok(code.includes("scanned") && code.includes("sent") && code.includes("skipped") && code.includes("failed") && code.includes("details"), "返回结构应为 { scanned, sent, skipped, failed, details }");
    for (const t of ["probation_due_soon", "probation_overdue", "onboard_overdue"]) {
      assert.ok(code.includes(t), "缺少 alertType: " + t);
    }
    // 推送对象链: 候选人 owner → 项目主顾问 → 项目 owner
    assert.ok(code.includes("candidate") && code.includes("ownerId") && code.includes("mainConsultantId"), "应查候选人 owner 与项目主顾问");
    assert.ok(code.includes("openId") && code.includes("feishuUserId"), "应取有 openId/feishuUserId 的用户");
    assert.ok(code.includes("skipped"), "没有可发对象应 skipped");
    // 7 天去重
    assert.ok(code.includes("DEDUPE_DAYS = 7"), "应有 7 天去重常量");
    assert.ok(code.includes("7 天内同一提醒不重复推送") || code.includes("7 天去重"), "应有 7 天去重说明字符串");
    assert.ok(code.includes("reminder_probation") && code.includes("reminder_onboard"), "去重通知 type 应为 reminder_probation / reminder_onboard");
    assert.ok(code.includes("feishuNotification"), "应查 FeishuNotification 做去重");
    assert.ok(code.includes("candidateId") && code.includes("projectId") && code.includes("alertType"), "去重 payload 应含 candidateId/projectId/alertType");
    // 飞书发送复用 + best-effort
    assert.ok(code.includes("sendNotifyCard"), "应复用 sendNotifyCard");
    assert.ok(/try\s*\{/.test(code) && /catch\s*\(/.test(code), "应有 best-effort try/catch");
  });

  test("cron route: 调 runProbationReminders, 响应带 probation, 保留既有字段与鉴权", () => {
    const code = stripComments(read(CRON));
    assert.ok(code.includes("runProbationReminders"), "应调 runProbationReminders");
    assert.ok(code.includes("runProbationReminders()"), "应实际执行 runProbationReminders()");
    assert.ok(code.includes("probation:"), "响应 JSON 应新增 probation 字段");
    assert.ok(code.includes("probation: {") && code.includes("probationResult.sent"), "probation 字段应放结果对象");
    assert.ok(/try\s*\{[\s\S]*runProbationReminders\(\)[\s\S]*catch\s*\(/.test(code), "调用应包在 try/catch 里");
    // 既有契约保留
    assert.ok(code.includes("x-cron-secret") && code.includes("CRON_SECRET"), "鉴权保留");
    assert.ok(code.includes("reminders:") && code.includes("alerts:"), "既有 reminders / alerts 字段保留");
  });
});

describe("优化项 5: 入职后汇总 API 与页面", () => {
  test("GET /api/post-hire/summary: 鉴权 + 四类 statusKey + stats + 过滤", () => {
    const code = stripComments(read(SUMMARY_API));
    assert.ok(code.includes("export async function GET"), "应有 GET");
    assert.ok(code.includes("requireUser") && code.includes("authErrorResponse"), "应走 requireUser + authErrorResponse");
    for (const k of ['"probationing"', '"passed"', '"failed"', '"overdue"']) {
      assert.ok(code.includes(k), "缺少 statusKey: " + k);
    }
    for (const s of ["probationing", "passed", "failed", "overdueOnboard", "overdueGuarantee"]) {
      assert.ok(code.includes(s + ":"), "stats 应含 " + s);
    }
    for (const l of ["保证期中", "已通过保证期", "未通过保证期", "逾期未入职"]) {
      assert.ok(code.includes(l), "statusLabel 应含 " + l);
    }
    for (const f of ["candidateId", "candidateName", "projectId", "projectTitle", "advisorName", "statusKey", "statusLabel", "onboardDate", "probationEndDate", "outcome", "startDate"]) {
      assert.ok(code.includes(f + ":"), "row 字段应含 " + f);
    }
    assert.ok(code.includes('statusFilter') || code.includes("statusFilter"), "应支持 ?status=");
    assert.ok(code.includes("projectId") && code.includes("advisorId"), "应支持 ?projectId= / ?advisorId=");
    assert.ok(code.includes("ok: true") && code.includes("stats") && code.includes("rows"), "应返回 ok/stats/rows");
  });

  test("/post-hire/summary 页面: 「入职后汇总」+ 四个状态文案 + DS + var(--ds-", () => {
    const code = stripComments(read(SUMMARY_PAGE));
    assert.ok(code.includes("入职后汇总"), "应有「入职后汇总」标题");
    for (const l of ["保证期中", "已通过保证期", "未通过保证期", "逾期未入职"]) {
      assert.ok(code.includes(l), "应含状态文案: " + l);
    }
    assert.ok(code.includes('"use client"'), "应为客户端组件");
    assert.ok(code.includes("/api/post-hire/summary"), "应拉 /api/post-hire/summary");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应使用 @/components/ds");
    assert.ok(code.includes("PageHeader"), "应使用 PageHeader");
    assert.ok(code.includes("DataTable"), "列表应使用 DS DataTable");
    assert.ok(!code.includes("style={{"), "不应使用内联 style（用 DS 组件/现有样式类）");
    assert.ok(code.includes("Tag") && code.includes("Button"), "应有状态 Tag 与筛选 Button");
  });
});

describe("优化项 6: 首页入职后计数", () => {
  test("/api/dashboard: postHire 字段 + 保留既有鉴权与字段", () => {
    const code = stripComments(read(DASH_API));
    assert.ok(code.includes("postHire"), "响应应增加 postHire");
    assert.ok(code.includes("probationing") && code.includes("passed") && code.includes("failed") && code.includes("overdue"), "postHire 应含四个计数");
    assert.ok(code.includes("requireAdmin"), "requireAdmin 鉴权保留");
    assert.ok(code.includes("todayStats") && code.includes("recentCandidates") && code.includes("recentActivities"), "既有响应字段保留");
  });

  test("Dashboard.tsx: 新增四个入职后统计标签, 既有 quickLinks/todayStats 不改", () => {
    const code = stripComments(read(DASH));
    for (const l of ["保证期中", "已通过保证期", "未通过保证期", "逾期未入职"]) {
      assert.ok(code.includes(l), "应含标签: " + l);
    }
    assert.ok(code.includes("postHire?.probationing") && code.includes("postHire?.passed") && code.includes("postHire?.failed") && code.includes("postHire?.overdue"), "应读 data?.postHire 四个计数");
    assert.ok(code.includes("styles.statsRow") && code.includes("styles.statCard"), "应复用现有 statsRow/statCard class");
    assert.ok(code.includes("QUICK_META") && code.includes("quickLinks"), "quickLinks / QUICK_META 保留");
    assert.ok(code.includes('aria-label="入职后统计"'), "应有入职后统计 section");
  });
});

describe("规范检查: 改动文件无硬编码色值 / emoji / CSS import", () => {
  test("无 #hex / rgb( / emoji / import *.css", () => {
    for (const rel of [LIB, CRON, SUMMARY_API, SUMMARY_PAGE, DASH_API, DASH]) {
      const code = stripComments(read(rel));
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], rel + " 硬编码色值: " + hex.join(","));
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], rel + " 硬编码 rgb/rgba");
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], rel + " 含 emoji: " + emoji.join(""));
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), rel + " 不应 import CSS 文件");
    }
  });
});
