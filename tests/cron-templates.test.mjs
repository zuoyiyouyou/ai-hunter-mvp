// AI Hunter · T3.3 定时任务模板 测试
// 运行: node --test tests/cron-templates.test.mjs
// 不依赖 LLM / DB,只测纯函数

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CRON_TEMPLATES,
  getTemplatesByCategory,
  getTemplateByKey,
  getTemplateCount,
  getCategoryStats,
  renderPrompt,
} from "../src/lib/cron-templates.ts";

// ============== 1. 总数 + 分类 ==============

test("CRON_TEMPLATES 共 13 个 (9 通用 + 4 猎头)", () => {
  assert.strictEqual(CRON_TEMPLATES.length, 13);
  const general = getTemplatesByCategory("general");
  const headhunter = getTemplatesByCategory("headhunter");
  assert.strictEqual(general.length, 9, "通用模板应有 9 个");
  assert.strictEqual(headhunter.length, 4, "猎头专属模板应有 4 个");
});

test("getTemplateCount 返 13", () => {
  assert.strictEqual(getTemplateCount(), 13);
});

test("getCategoryStats 正确", () => {
  const s = getCategoryStats();
  assert.deepStrictEqual(s, { general: 9, headhunter: 4, total: 13 });
});

// ============== 2. 字段完整性 ==============

test("每个模板都有完整字段 (key/name/description/prompt/schedule/emoji/category/enabled/builtin)", () => {
  for (const t of CRON_TEMPLATES) {
    assert.ok(t.key && typeof t.key === "string", `key 缺失: ${JSON.stringify(t)}`);
    assert.ok(t.name, `name 缺失: ${t.key}`);
    assert.ok(t.description, `description 缺失: ${t.key}`);
    assert.ok(t.prompt, `prompt 缺失: ${t.key}`);
    assert.ok(t.schedule, `schedule 缺失: ${t.key}`);
    assert.ok(t.emoji, `emoji 缺失: ${t.key}`);
    assert.ok(
      t.category === "general" || t.category === "headhunter",
      `category 不合法: ${t.key} = ${t.category}`
    );
    assert.strictEqual(typeof t.enabled, "boolean");
    assert.strictEqual(typeof t.builtin, "boolean");
  }
});

test("所有 key 唯一", () => {
  const keys = CRON_TEMPLATES.map((t) => t.key);
  const set = new Set(keys);
  assert.strictEqual(set.size, keys.length, `有重复 key: ${keys.join(",")}`);
});

test("所有 schedule 是合法 cron (5 段)", () => {
  for (const t of CRON_TEMPLATES) {
    const parts = t.schedule.split(/\s+/);
    assert.strictEqual(parts.length, 5, `${t.key} cron 段数错: ${t.schedule}`);
  }
});

// ============== 3. 查询函数 ==============

test("getTemplateByKey 查得到已知模板", () => {
  const t = getTemplateByKey("daily_briefing");
  assert.ok(t);
  assert.strictEqual(t.name, "每日早报");
  assert.strictEqual(t.category, "general");
});

test("getTemplateByKey 查不到返 undefined", () => {
  const t = getTemplateByKey("non_exist_key_zzz");
  assert.strictEqual(t, undefined);
});

test("4 个猎头专属模板全部在", () => {
  const expected = [
    "work_recap_today",
    "work_recap_yesterday",
    "monthly_insight",
    "ability_portrait",
  ];
  for (const key of expected) {
    const t = getTemplateByKey(key);
    assert.ok(t, `${key} 应该存在`);
    assert.strictEqual(t.category, "headhunter", `${key} 应该是猎头专属`);
    assert.strictEqual(t.builtin, true, `${key} 应该是内置`);
  }
});

test("9 个通用模板 key 正确", () => {
  const expected = [
    "daily_briefing",
    "industry_trends",
    "history_today",
    "daily_question",
    "weather_clothes",
    "cold_knowledge",
    "daily_tips",
    "health_reminder",
    "business_case",
  ];
  for (const key of expected) {
    const t = getTemplateByKey(key);
    assert.ok(t, `${key} 应该存在`);
    assert.strictEqual(t.category, "general");
  }
});

// ============== 4. renderPrompt 占位符替换 ==============

test("renderPrompt 替换 {today}", () => {
  const t = getTemplateByKey("history_today");
  assert.ok(t);
  const out = renderPrompt(t, new Date("2026-06-08T10:00:00Z"));
  assert.ok(!out.includes("{today}"), "应已替换 {today}");
  assert.ok(out.includes("2026-06-08"), "应包含日期");
});

test("renderPrompt 替换 {weekday}", () => {
  const t = { ...getTemplateByKey("history_today"), prompt: "今天 {weekday}" };
  // 2026-06-08 是周一
  const out = renderPrompt(t, new Date("2026-06-08T10:00:00Z"));
  assert.ok(out.includes("周一"), `应替换为周一, 实际: ${out}`);
});

test("renderPrompt 无占位符时原样输出", () => {
  const t = { ...getTemplateByKey("daily_question"), prompt: "没有占位符的纯文本 prompt" };
  const out = renderPrompt(t);
  assert.strictEqual(out, "没有占位符的纯文本 prompt");
});

// ============== 5. 默认启用状态 ==============

test("只有 daily_briefing 默认启用 (其他默认未启用)", () => {
  const enabled = CRON_TEMPLATES.filter((t) => t.enabled);
  assert.strictEqual(enabled.length, 1);
  assert.strictEqual(enabled[0].key, "daily_briefing");
});

test("所有模板都是 builtin=true (内置)", () => {
  for (const t of CRON_TEMPLATES) {
    assert.strictEqual(t.builtin, true, `${t.key} 应是 builtin`);
  }
});
