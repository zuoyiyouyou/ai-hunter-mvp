// AI Hunter · 提醒中心测试 (2026-12-27 报表优化项 11)
//
// 覆盖:
//   1) src/components/ReminderCenter.tsx 存在且导出 async 服务端组件
//   2) 7 类提醒文案 / workspaceId 隔离 / take 3 列表 / 来源页链接齐备
//   3) src/app/notifications/page.tsx 已接入 ReminderCenter 且保留原通知中心逻辑
//   4) 规范: 无内联 style / 无 hex / 无 rgb / 无渐变 / 无旧类 / 无 emoji
//   5) 测试文件自身无 hex / emoji
//
// 运行: node --test tests/reminder-center.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const COMPONENT_REL = "src/components/ReminderCenter.tsx";
const PAGE_REL = "src/app/notifications/page.tsx";
const COMPONENT = path.join(PROJECT_ROOT, COMPONENT_REL);
const PAGE = path.join(PROJECT_ROOT, PAGE_REL);
const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const HEX_RE = /#[0-9a-fA-F]{3,8}\b/g;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu;

describe("报表优化项 11: 提醒中心", () => {
  test("ReminderCenter 组件存在且为 async 服务端组件", () => {
    assert.ok(existsSync(COMPONENT), COMPONENT_REL + " 应存在");
    const code = stripComments(read(COMPONENT_REL));
    assert.ok(
      code.includes("export async function ReminderCenter"),
      "应导出 export async function ReminderCenter",
    );
    assert.ok(/ReminderCenter\(\{[^}]*workspaceId[^}]*\}:\s*\{\s*workspaceId:\s*string\s*\}\)/.test(code), "props 应含 workspaceId: string");
    assert.ok(code.includes('from "@/lib/prisma"'), "应直接使用 prisma");
    assert.ok(/from\s*["']@\/components\/ds["']/.test(code), "应使用 @/components/ds");
    assert.ok(code.includes("Card") && code.includes("CardHeader") && code.includes("CardBody") && code.includes("Tag"), "应使用 Card / CardHeader / CardBody / Tag");
    assert.ok(code.includes("misc-grid misc-grid--3"), "7 张卡应放在 misc-grid misc-grid--3 网格");
    assert.ok(code.includes("Link"), "应有来源页链接");
    assert.ok(!code.includes("DataTable"), "卡片内不应使用 DataTable");
  });

  test("7 类提醒文案与口径齐备", () => {
    const code = stripComments(read(COMPONENT_REL));
    for (const title of [
      "面试提醒",
      "预计上班提醒",
      "入职后跟进提醒",
      "试用期",
      "保证期",
      "业绩分配",
      "合同到期",
      "流程超时",
    ]) {
      assert.ok(code.includes(title), "缺少提醒类中文案: " + title);
    }
    assert.ok(code.includes("提醒中心"), "应有提醒中心标题");
    assert.ok(code.includes("7 类业务提醒"), "应有 7 类业务提醒描述");
    assert.ok(code.includes("workspaceId"), "查询应按 workspaceId 隔离");
    assert.ok(code.includes("take: 3"), "列表每类最多展示 3 条");
    for (const href of [
      "/interviews",
      "/post-hire",
      "/post-hire/summary",
      "/reports/finance",
      "/advisor/clients",
      "/leader",
    ]) {
      assert.ok(code.includes(href), "缺少来源页链接: " + href);
    }
    for (const q of [
      "prisma.interview",
      "prisma.offer",
      "prisma.projectCandidate",
      "prisma.contract",
      "prisma.project",
    ]) {
      assert.ok(code.includes(q), "缺少查询: " + q);
    }
    // 口径关键字
    assert.ok(code.includes('"scheduled"') && code.includes("48 * HOUR_MS"), "面试提醒应取 scheduled 且未来 48 小时");
    assert.ok(code.includes('"accepted"') && code.includes('"invoiced"'), "预计上班 / 待申请发票应取 accepted 与 invoiced");
    assert.ok(code.includes("逾期未入职") && code.includes("即将上班"), "预计上班应区分逾期未入职与即将上班");
    assert.ok(code.includes("invoiceLinks") && code.includes("none"), "待申请发票应排除已关联发票的 Offer");
    assert.ok(code.includes('"signed"') && code.includes("30 * DAY_MS"), "合同到期应取 signed 且 30 天内到期");
    assert.ok(code.includes("stalledDays") && code.includes("14 * DAY_MS"), "流程超时口径应含 stalledDays 与 14 天未更新");
    assert.ok(code.includes("try {") && code.includes("catch"), "每类查询应有 try/catch 降级");
  });

  test("通知中心页面已接入 ReminderCenter 且保留原有逻辑", () => {
    assert.ok(existsSync(PAGE), PAGE_REL + " 应存在");
    const code = stripComments(read(PAGE_REL));
    assert.ok(code.includes("ReminderCenter"), "应引入并渲染 ReminderCenter");
    assert.ok(code.includes("<ReminderCenter workspaceId={workspaceId} />"), "应传入 workspaceId");
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "应回落到默认 workspace");
    assert.ok(code.includes("通知中心"), "应保留通知中心标题");
    assert.ok(code.includes("feishuNotification"), "应保留通知记录查询");
    assert.ok(code.includes("TYPE_LABEL"), "应保留类型文案映射");
    assert.ok(code.includes("StatTile"), "应保留通知统计条");
    assert.ok(code.includes("DataTable"), "应保留通知列表");
    // ReminderCenter 须在统计条之前
    const reminderIdx = code.indexOf("<ReminderCenter");
    const statIdx = code.indexOf("ai-stat-row");
    assert.ok(reminderIdx >= 0 && statIdx > reminderIdx, "ReminderCenter 应位于通知统计条之前");
  });

  test("规范: 无内联 style / 无硬编码色值 / 无旧类 / 无 emoji", () => {
    for (const rel of [COMPONENT_REL, PAGE_REL]) {
      const code = stripComments(read(rel));
      assert.ok(!code.includes("style={{"), rel + " 不应使用内联 style");
      assert.ok(!/style=\{/.test(code), rel + " 不应使用内联 style 表达式");
      assert.ok(!/h-btn|h-card/.test(code), rel + " 不应使用旧类 h-btn / h-card");
      assert.ok(!/var\(--(text-[1-4]|bg|surface|border|divider)\)/.test(code), rel + " 不应使用旧 token");
      assert.ok(!/linear-gradient/.test(code), rel + " 不应使用渐变");
      const hex = code.match(HEX_RE) || [];
      assert.deepEqual(hex, [], rel + " 硬编码色值: " + hex.join(","));
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], rel + " 硬编码 rgb/rgba");
      const emoji = code.match(EMOJI_RE) || [];
      assert.deepEqual(emoji, [], rel + " 含 emoji: " + emoji.join(""));
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), rel + " 不应 import CSS 文件");
    }
  });

  test("测试文件自身无硬编码色值 / emoji", () => {
    const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.ok(self.length > 0, "测试文件应可读");
    const emoji = self.match(EMOJI_RE) || [];
    assert.deepEqual(emoji, [], "测试文件含 emoji");
    const hex = self.match(/#[0-9a-fA-F]{6}\b/g) || [];
    assert.deepEqual(hex, [], "测试文件含 hex 色值: " + hex.join(","));
  });
});
