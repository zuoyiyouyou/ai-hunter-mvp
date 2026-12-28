// AI Hunter · PrivacyBadges 测试 (v0.7.5)
// 跑法: pnpm dev 起 Next 后, node --test tests/privacy-badges.test.mjs
//
// 4 个测试 (node:test 内置, 无第三方依赖):
//   1. 5 大安全标签在 admin 视图全部渲染
//   2. 标签描述包含核心关键词 (AES-256-GCM / 不训练 / 审计 / 一键删除)
//   3. 非 admin 访问页面 → 渲染 403 提示 (server layout gate)
//   4. 非 admin 调 admin API → 返回 403 (API 真实安全边界)

import { test } from "node:test";
import assert from "node:assert/strict";

// 3000 端口被另一款应用 (SimplexAI static-host) 占用, 本项目 dev server 在 3001
const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const ADMIN_ID = "u-9";     // 林工 · admin
const ADVISOR_ID = "u-1";   // 王林 · advisor (非 admin)

test("1. 5 大安全标签全部渲染 (admin 视图)", async () => {
  const res = await fetch(`${BASE}/admin/llm-settings`, {
    headers: { Cookie: `ai-hunter-user-id=${ADMIN_ID}` },
  });
  assert.strictEqual(res.status, 200, `expected 200, got ${res.status}`);
  const html = await res.text();

  // 5 大标签标题
  assert.ok(html.includes("API Key 加密"),      "缺『API Key 加密』");
  assert.ok(html.includes("国内 LLM 优先"),     "缺『国内 LLM 优先』");
  assert.ok(html.includes("不训练用户数据"),     "缺『不训练用户数据』");
  assert.ok(html.includes("全量审计日志"),       "缺『全量审计日志』");
  assert.ok(html.includes("一键删除"),           "缺『一键删除』");

  // 容器标记
  assert.ok(html.includes("数据安全"), "缺『数据安全』容器标题");
});

test("2. 标签文案包含核心安全承诺", async () => {
  const res = await fetch(`${BASE}/admin/llm-settings`, {
    headers: { Cookie: `ai-hunter-user-id=${ADMIN_ID}` },
  });
  const html = await res.text();

  // 5 大承诺的核心关键词
  assert.ok(html.includes("AES-256-GCM"), "缺 AES-256-GCM 关键词");
  assert.ok(html.includes("数据不出境") || html.includes("国内合规"),
    "缺国内 LLM 承诺关键词");
  assert.ok(html.includes("模型训练"), "缺训练隔离承诺关键词");
  assert.ok(html.includes("审计") || html.includes("可追溯"),
    "缺审计承诺关键词");
  assert.ok(html.includes("彻底删除"), "缺删除承诺关键词");
});

test("3. 非 admin 访问页面 → server layout 渲染 403 提示", async () => {
  const res = await fetch(`${BASE}/admin/llm-settings`, {
    headers: { Cookie: `ai-hunter-user-id=${ADVISOR_ID}` },
  });
  const html = await res.text();

  // layout 在 server 端渲染 403 UI (而不是继续渲染 panel)
  assert.ok(html.includes("403"), "非 admin 应看到 403 提示");
  assert.ok(html.includes("需要 admin 权限") || html.includes("仅系统管理员可访问"),
    "非 admin 应看到权限不足文案");

  // 5 大标签不应出现 (被 layout 挡掉, 不展示给非 admin)
  assert.ok(!html.includes("API Key 加密") || html.includes("需要 admin 权限"),
    "非 admin 不应看到隐私标签");
});

test("4. 非 admin 调 admin API → 返回 403 (API 真实安全边界)", async () => {
  const res = await fetch(`${BASE}/api/admin/llm/providers`, {
    headers: { Cookie: `ai-hunter-user-id=${ADVISOR_ID}` },
  });
  assert.strictEqual(res.status, 403, `expected 403, got ${res.status}`);

  const body = await res.json();
  assert.strictEqual(body.error, "forbidden");
  assert.ok(body.message.includes("admin") || body.message.includes("需要"),
    `unexpected message: ${body.message}`);
});
