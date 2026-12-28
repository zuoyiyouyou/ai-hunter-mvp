// AI Hunter · M2-7 飞书通知统一入口测试 (≥5 case)
// 运行: node --test tests/feishu-notify-unified.test.mjs

import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { getJiti } from "./_jiti-helper.mjs";

let fetchCalls = [];
let fetchMockImpl = null;
globalThis.fetch = async (url, opts) => {
  fetchCalls.push({ url: String(url), opts });
  if (fetchMockImpl) return fetchMockImpl(url, opts);
  return { ok: false, status: 500, json: async () => ({ code: 999, msg: "no mock" }) };
};
function tokenMock() {
  return { ok: true, status: 200, json: async () => ({ code: 0, msg: "ok", tenant_access_token: "mock", expires_in: 7200 }) };
}
function sendOk() {
  return { ok: true, status: 200, json: async () => ({ code: 0, msg: "ok", data: { message_id: "om_mock" } }) };
}

process.env.FEISHU_AI_HUNTER_APP_SECRET = "mock_secret_for_test";
const jiti = getJiti();
const mod = await jiti.import("../src/lib/feishu-notify-unified.ts");
const { buildP1ProgressCard, buildP1SummaryCard, buildP1AlertCard, formatDuration, notifyCard, notifyText, notifyP1Progress, getUnifiedNotifyConfig } = mod;

afterEach(() => { fetchMockImpl = null; });

// Case 1: P1Progress 标题 + 字段
test("buildP1ProgressCard 标题格式 P1 进度 | YYYY-MM-DD HH:MM + 含完成度/下一步/token", () => {
  const card = buildP1ProgressCard({
    module: "M2-7", completion: 100, nextSteps: ["推 lh 端"],
    tokenUsage: "42k in / 12k out", durationSec: 1234,
  });
  assert.equal(card.config.wide_screen_mode, true);
  assert.equal(card.header.template, "indigo");
  assert.match(card.header.title.content, /^P1 进度 \| \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  const text = JSON.stringify(card);
  assert.match(text, /M2-7/);
  assert.match(text, /完成度/);
  assert.match(text, /下一步/);
  assert.match(text, /token/);
  assert.match(text, /20m34s/, "含格式化后的耗时");
});

// Case 2: P1Summary
test("buildP1SummaryCard 绿色模板 + doneItems + commit + metrics", () => {
  const card = buildP1SummaryCard({
    module: "M2-7", title: "完成", doneItems: ["审批 OK", "通知 OK"],
    metrics: { "测试通过率": "100%" }, commitHash: "abc123def456", filesChanged: 7, tokenUsage: "120k", durationSec: 1500,
  });
  assert.equal(card.header.template, "green");
  const text = JSON.stringify(card);
  assert.match(text, /审批 OK/);
  assert.match(text, /测试通过率/);
  assert.match(text, /100%/);
  assert.match(text, /abc123de/);
});

// Case 3: P1Alert 颜色 + 决策提示
test("buildP1AlertCard severity 决定颜色 + needsAction", () => {
  const high = buildP1AlertCard({ module: "M2-7", severity: "high", title: "CalDAV 阻塞", detail: "维护者密码未给", impact: "CalDAV 跳过", needsAction: ["补密码"] });
  assert.equal(high.header.template, "red");
  const low = buildP1AlertCard({ module: "M2-7", severity: "low", title: "警告", detail: "X" });
  assert.equal(low.header.template, "orange");
  const text = JSON.stringify(high);
  assert.match(text, /CalDAV 阻塞/);
  assert.match(text, /维护者密码未给/);
  assert.match(text, /补密码/);
});

// Case 4: formatDuration
test("formatDuration 各种秒数格式化", () => {
  assert.equal(formatDuration(30), "30s");
  assert.equal(formatDuration(60), "1m");
  assert.equal(formatDuration(90), "1m30s");
  assert.equal(formatDuration(3600), "1h");
  assert.equal(formatDuration(3660), "1h1m");
  assert.equal(formatDuration(5400), "1h30m");
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(-1), "?");
});

// Case 5: notifyCard 单目标
test("notifyCard 单目标 open_id 调 fetch", async () => {
  fetchMockImpl = (url) => String(url).includes("/auth/v3/") ? tokenMock() : sendOk();
  const card = buildP1ProgressCard({ module: "M2-7", completion: 50, nextSteps: ["x"] });
  const r = await notifyCard("ou_target_user", card);
  assert.equal(r.length, 1);
  assert.equal(r[0].ok, true);
  assert.equal(r[0].messageId, "om_mock");
  const calls = fetchCalls.filter((c) => c.url.includes("/im/v1/messages"));
  const last = calls[calls.length - 1];
  assert.match(last.url, /receive_id_type=open_id/);
  const body = JSON.parse(last.opts.body);
  assert.equal(body.receive_id, "ou_target_user");
});

// Case 6: notifyCard 多目标
test("notifyCard 多目标依次推 + receive_id_type 正确", async () => {
  fetchMockImpl = (url) => String(url).includes("/auth/v3/") ? tokenMock() : sendOk();
  const r = await notifyCard(
    [{ type: "open_id", id: "ou_a" }, { type: "chat_id", id: "oc_b" }, { type: "email", id: "c@x.com" }],
    { dummy: "card" }
  );
  assert.equal(r.length, 3);
  for (const x of r) assert.equal(x.ok, true);
  const calls = fetchCalls.filter((c) => c.url.includes("/im/v1/messages"));
  const last3 = calls.slice(-3);
  assert.equal(last3.length, 3);
  assert.match(last3[0].url, /receive_id_type=open_id/);
  assert.match(last3[1].url, /receive_id_type=chat_id/);
  assert.match(last3[2].url, /receive_id_type=email/);
});

// Case 7: notifyText
test("notifyText 推文本消息", async () => {
  fetchMockImpl = (url) => String(url).includes("/auth/v3/") ? tokenMock() : sendOk();
  const r = await notifyText("ou_user", "hello world");
  assert.equal(r.length, 1);
  assert.equal(r[0].ok, true);
  const calls = fetchCalls.filter((c) => c.url.includes("/im/v1/messages"));
  const last = calls[calls.length - 1];
  const body = JSON.parse(last.opts.body);
  assert.equal(body.msg_type, "text");
  const content = JSON.parse(body.content);
  assert.equal(content.text, "hello world");
});

// Case 8: notifyP1Progress 默认 target 维护者
test("notifyP1Progress 默认 target 维护者 open_id", async () => {
  fetchMockImpl = (url) => String(url).includes("/auth/v3/") ? tokenMock() : sendOk();
  const r = await notifyP1Progress({ module: "M2-7", completion: 80, nextSteps: ["部署"] });
  assert.equal(r.length, 1);
  assert.equal(r[0].ok, true);
  const calls = fetchCalls.filter((c) => c.url.includes("/im/v1/messages"));
  const last = calls[calls.length - 1];
  const body = JSON.parse(last.opts.body);
  assert.equal(body.receive_id, "ou_00000000000000000000000000000001");
  assert.equal(body.msg_type, "interactive");
});

// Case 9: getUnifiedNotifyConfig
test("getUnifiedNotifyConfig 返版本 + target 列表", () => {
  const cfg = getUnifiedNotifyConfig();
  assert.match(cfg.version, /M2-7/);
  assert.deepEqual(cfg.targetsSupported, ["open_id", "user_id", "email", "chat_id"]);
  assert.deepEqual(cfg.p1Templates, ["P1Progress", "P1Summary", "P1Alert"]);
});
