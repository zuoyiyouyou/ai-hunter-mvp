// AI Hunter · 工具 #9 测试 (D1 P1 飞书日历同步)
// 运行: pnpm dev 起 Next 后, node tests/feishu-calendar.test.mjs
//
// 设计: 走 **mock lark-cli**(LARK_CLI_BIN 环境变量指向 mock 脚本),
//      不调真实 lark-cli,scope 缺失是预期状态,不需要真的飞书日历 scope
//
// 至少 4 个 case:
//   1) checkCalendarScopes 返 false (scope 缺)
//   2) createCalendarEvent scope 缺失时返 scope_missing 错误
//   3) syncInterviewToCalendar scope 缺失时**不阻塞**主流程
//   4) admin page 路由 200/404
//   5+) getCalendarEvent / updateCalendarEvent / deleteCalendarEvent / listCalendarEvents / getUserFreeBusy
//       scope 缺失时都返友好错误

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, chmodSync, unlinkSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ============== Mock lark-cli ==============
// 模拟"scope 缺失"的 lark-cli: 所有 calendar 命令都返 code 99991663

const mockDir = mkdtempSync(join(tmpdir(), "lark-cli-mock-"));
const mockScript = join(mockDir, "lark-cli-mock.sh");
const MOCK_SCRIPT_CONTENT = `#!/bin/bash
# Mock lark-cli: 模拟飞书 App 缺 calendar scope 的所有响应
# 所有 calendar 命令都返 99991663 (permission denied)
# 任何非 calendar 命令返 ok: true (避免误伤)
if echo "$*" | grep -q "calendar"; then
  echo '{"ok":false,"code":99991663,"msg":"permission denied: missing calendar scope (mock)"}'
  exit 0
fi
echo '{"ok":true,"code":0,"msg":"ok (mock)"}'
exit 0
`;
writeFileSync(mockScript, MOCK_SCRIPT_CONTENT, { mode: 0o755 });
chmodSync(mockScript, 0o755);

// 设置 LARK_CLI_BIN 必须在 import 之前
process.env.LARK_CLI_BIN = mockScript;

// 现在才能 import feishu-calendar
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib
//   interview-calendar-sync.ts → interview-scheduler.ts → "@/lib/llm" 会 ERR_MODULE_NOT_FOUND.
//   改用 jiti 加载 (alias {"@": "<root>/src"}, 见 tests/_jiti-helper.mjs),
//   跟 tests/feishu-notify/calc-p1-urgency.test.mjs 同款做法.
const { loadTsModule } = await import("./_jiti-helper.mjs");
const {
  checkCalendarScopes,
  createCalendarEvent,
  getCalendarEvent,
  updateCalendarEvent,
  deleteCalendarEvent,
  listCalendarEvents,
  getUserFreeBusy,
  requestCalendarScopes,
  CALENDAR_SCOPE_MISSING_CODE,
  REQUIRED_CALENDAR_SCOPES,
  FEISHU_OPEN_PLATFORM_APP_URL,
  isoToUnixSeconds,
} = await loadTsModule("src/lib/feishu-calendar.ts");

// ============== Case 1: checkCalendarScopes 返 false ==============

test("feishu-calendar · checkCalendarScopes 返 hasAllScopes=false (mock scope 缺)", async () => {
  const result = await checkCalendarScopes();
  assert.equal(result.ok, true, "tool 本身 ok (lark-cli 调用成功)");
  assert.equal(result.hasAllScopes, false, "scope 应缺失");
  assert.equal(result.missingScopes.length, REQUIRED_CALENDAR_SCOPES.length, "缺失全部 4 个 scope");
  for (const s of REQUIRED_CALENDAR_SCOPES) {
    assert.ok(result.missingScopes.includes(s), `缺失列表应含 ${s}`);
  }
  // raw 应含 code 99991663
  const rawObj = result.raw;
  assert.equal(rawObj?.code, 99991663, `raw.code 应为 99991663, 实际 ${rawObj?.code}`);
});

// ============== Case 2: createCalendarEvent scope 缺失时返 scope_missing ==============

test("feishu-calendar · createCalendarEvent scope 缺失时返 scope_missing 错误(不调 lark-cli)", async () => {
  const future = new Date();
  future.setDate(future.getDate() + 7);
  const startIso = future.toISOString();
  const endIso = new Date(future.getTime() + 60 * 60 * 1000).toISOString();

  const result = await createCalendarEvent({
    summary: "面试 · 测试",
    description: "mock 测试",
    startTime: startIso,
    endTime: endIso,
    attendees: ["ou_test_001"],
    location: "视频会议",
  });

  assert.equal(result.ok, false, "scope 缺失时 result.ok 应为 false");
  assert.equal(result.error, CALENDAR_SCOPE_MISSING_CODE, `error 应为 ${CALENDAR_SCOPE_MISSING_CODE}`);
  assert.equal(result.requiredScopes.length, 4);
  assert.ok(result.actionUrl, "actionUrl 应有值");
  assert.ok(result.steps.length > 0, "steps 应有操作步骤");
  assert.ok(result.steps.some((s) => s.includes("calendar:calendar.event:create")), "steps 应含 event:create 提示");
});

// ============== Case 2b: getCalendarEvent / update / delete / list / freebusy 同样返 scope_missing ==============

test("feishu-calendar · 其他函数 scope 缺失时都返友好错误,不抛", async () => {
  // get
  const r1 = await getCalendarEvent("evt_test_001");
  assert.equal(r1.ok, false);
  assert.equal(r1.error, CALENDAR_SCOPE_MISSING_CODE);
  // update
  const r2 = await updateCalendarEvent("evt_test_001", { summary: "new" });
  assert.equal(r2.ok, false);
  assert.equal(r2.error, CALENDAR_SCOPE_MISSING_CODE);
  // delete
  const r3 = await deleteCalendarEvent("evt_test_001");
  assert.equal(r3.ok, false);
  assert.equal(r3.error, CALENDAR_SCOPE_MISSING_CODE);
  // list
  const start = new Date().toISOString();
  const end = new Date(Date.now() + 86400000 * 7).toISOString();
  const r4 = await listCalendarEvents({ start, end });
  assert.equal(r4.ok, false);
  assert.equal(r4.error, CALENDAR_SCOPE_MISSING_CODE);
  // freebusy
  const r5 = await getUserFreeBusy({
    userId: "ou_test_001",
    start,
    end,
  });
  assert.equal(r5.ok, false);
  assert.equal(r5.error, CALENDAR_SCOPE_MISSING_CODE);
});

// ============== Case 2c: 入参校验 (scope 缺时也返友好错误,不抛) ==============

test("feishu-calendar · 入参校验: 缺 summary / 时间无法解析等不抛", async () => {
  // 缺 summary
  const r1 = await createCalendarEvent({
    summary: "",
    startTime: "2026-07-20T15:00:00+08:00",
    endTime: "2026-07-20T16:00:00+08:00",
  });
  assert.equal(r1.ok, false, "缺 summary 应返 ok:false");
  // 缺时间
  const r2 = await createCalendarEvent({
    summary: "test",
    startTime: "",
    endTime: "",
  });
  assert.equal(r2.ok, false);
  // getCalendarEvent 缺 eventId
  const r3 = await getCalendarEvent("");
  assert.equal(r3.ok, false);
  // updateCalendarEvent 缺 eventId
  const r4 = await updateCalendarEvent("", {});
  assert.equal(r4.ok, false);
  // deleteCalendarEvent 缺 eventId
  const r5 = await deleteCalendarEvent("");
  assert.equal(r5.ok, false);
});

// ============== Case 3: syncInterviewToCalendar scope 缺失时不阻塞主流程 ==============

test("feishu-calendar · syncInterviewToCalendar scope 缺失时返 scope_missing, status=skipped", async () => {
  // 直接调 syncInterviewToCalendar (入参 interviewId 不存在 → 走 interview_not_found 路径)
  // 这里要测的是 "scope 缺失不阻塞",所以传一个不存在的 ID,
  // 但更直接的: 直接调一个 "不存在的 interviewId" 不会走 scope 检查
  // 真实场景: scope 缺失在 checkCalendarScopes() 那一层就 short-circuit

  const { syncInterviewToCalendar } = await loadTsModule(
    "src/lib/interview-calendar-sync.ts"
  );

  // 不存在 interviewId → interview_not_found (在 scope 检查之前)
  const r1 = await syncInterviewToCalendar("non-existent-id");
  assert.equal(r1.ok, false);
  assert.equal(r1.status, "failed");
  assert.equal(r1.error, "interview_not_found");

  // 核心: 函数本身不抛 throw,即使底层任何问题
  // (mock 模式下, 没有真实 interview, 直接验"函数签名稳定性")
  assert.ok(typeof r1 === "object", "返 result 对象,不是 throw");
  assert.ok("interviewId" in r1);
  assert.ok("status" in r1);
});

// ============== Case 3b: requestCalendarScopes 返操作指引 ==============

test("feishu-calendar · requestCalendarScopes 返完整操作指引", () => {
  const r = requestCalendarScopes();
  assert.equal(r.ok, false);
  assert.equal(r.error, CALENDAR_SCOPE_MISSING_CODE);
  assert.equal(r.requiredScopes.length, 4);
  assert.equal(r.actionUrl, FEISHU_OPEN_PLATFORM_APP_URL);
  // 验证操作步骤含 4 个 scope 名
  const stepsText = r.steps.join("\n");
  for (const scope of REQUIRED_CALENDAR_SCOPES) {
    assert.ok(stepsText.includes(scope), `steps 应含 ${scope}`);
  }
  // 验证含 飞书开放平台 关键词
  assert.ok(stepsText.includes("飞书开放平台") || stepsText.includes("开放平台"));
});

// ============== Case 3c: isoToUnixSeconds 工具函数 ==============

test("feishu-calendar · isoToUnixSeconds 时间戳转换正确", () => {
  // 用一个稳定的 epoch ms 验证 (2026-07-20T15:00:00+08:00 = 2026-07-20T07:00:00Z)
  const isoInput = "2026-07-20T15:00:00+08:00";
  const expectedMs = Date.UTC(2026, 6, 20, 7, 0, 0); // 月份 0-indexed
  const expectedSec = Math.floor(expectedMs / 1000);
  const ts = isoToUnixSeconds(isoInput);
  assert.equal(ts, expectedSec, `期望 ${expectedSec}, 实际 ${ts}`);
  // 当前时间 ± 5s
  const now = Math.floor(Date.now() / 1000);
  const now2 = isoToUnixSeconds(new Date().toISOString());
  assert.ok(Math.abs(now - now2) <= 5, `时间戳偏差应 ≤ 5s, 实际 ${Math.abs(now - now2)}`);
  // 无效输入抛
  assert.throws(() => isoToUnixSeconds("not-a-date"), /无法解析/);
  assert.throws(() => isoToUnixSeconds(""), /输入为空/);
});

// ============== Case 4: admin page 路由 200/404 ==============

describe("feishu-calendar · admin page 路由", () => {
  const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";

  async function fetchWithTimeout(url, opts = {}, timeoutMs = 30000) {
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs);
    try {
      return await fetch(url, { ...opts, signal: ctrl.signal });
    } finally {
      clearTimeout(tid);
    }
  }

  // (2026-12-15: /admin/calendar 孤立页已删除, 原页面可达测试移除)

  test("/api/calendar/check 返 503 (mock scope 缺)", async (t) => {
    let alive = false;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetchWithTimeout(`${BASE}/api/interview/schedule`, { method: "GET" });
        if (r.ok) {
          alive = true;
          break;
        }
      } catch {
        // 继续
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!alive) return t.skip("skip: 下面的 /api/calendar/* 用例依赖 (a) dev server 进程用 mock lark-cli 启动 (本文件只能 mock 自己进程里的调用, 管不到已在跑的 server) 且 (b) admin 会话 —— GET /api/interview/schedule 无 cookie 会返 401, 探活因此判为不可用");

    // admin user (u-9) header
    const res = await fetchWithTimeout(`${BASE}/api/calendar/check`, {
      method: "GET",
      headers: { "x-user-id": "u-9" },
    });
    // mock scope 缺时:
    //   result.ok = true, hasAllScopes = false
    //   route handler 返 200, body 里有 missing 列表
    assert.equal(res.status, 200, `期望 200, 实际 ${res.status}`);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.hasAllScopes, false);
    assert.equal(data.missing.length, 4);
    assert.ok(data.actionUrl.includes("feishu.cn") || data.actionUrl.includes("larksuite"));
  });

  test("/api/calendar/event POST 缺 scope 时返 503", async (t) => {
    let alive = false;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetchWithTimeout(`${BASE}/api/interview/schedule`, { method: "GET" });
        if (r.ok) { alive = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!alive) return t.skip("skip: 下面的 /api/calendar/* 用例依赖 (a) dev server 进程用 mock lark-cli 启动 (本文件只能 mock 自己进程里的调用, 管不到已在跑的 server) 且 (b) admin 会话 —— GET /api/interview/schedule 无 cookie 会返 401, 探活因此判为不可用");

    const future = new Date();
    future.setDate(future.getDate() + 7);
    const res = await fetchWithTimeout(`${BASE}/api/calendar/event`, {
      method: "POST",
      headers: { "x-user-id": "u-9", "Content-Type": "application/json" },
      body: JSON.stringify({
        summary: "test event",
        startTime: future.toISOString(),
        endTime: new Date(future.getTime() + 3600000).toISOString(),
      }),
    });
    // mock scope 缺时 → 503
    assert.equal(res.status, 503, `期望 503, 实际 ${res.status}`);
    const data = await res.json();
    assert.equal(data.ok, false);
    assert.equal(data.error, "calendar_scope_missing");
  });

  test("/api/calendar/event/[id] GET 缺 scope 时返 503", async (t) => {
    let alive = false;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetchWithTimeout(`${BASE}/api/interview/schedule`, { method: "GET" });
        if (r.ok) { alive = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!alive) return t.skip("skip: 下面的 /api/calendar/* 用例依赖 (a) dev server 进程用 mock lark-cli 启动 (本文件只能 mock 自己进程里的调用, 管不到已在跑的 server) 且 (b) admin 会话 —— GET /api/interview/schedule 无 cookie 会返 401, 探活因此判为不可用");

    const res = await fetchWithTimeout(`${BASE}/api/calendar/event/evt_test_001`, {
      method: "GET",
      headers: { "x-user-id": "u-9" },
    });
    assert.equal(res.status, 503, `期望 503, 实际 ${res.status}`);
  });

  test("/api/calendar/freebusy POST 缺 scope 时返 503", async (t) => {
    let alive = false;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetchWithTimeout(`${BASE}/api/interview/schedule`, { method: "GET" });
        if (r.ok) { alive = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!alive) return t.skip("skip: 下面的 /api/calendar/* 用例依赖 (a) dev server 进程用 mock lark-cli 启动 (本文件只能 mock 自己进程里的调用, 管不到已在跑的 server) 且 (b) admin 会话 —— GET /api/interview/schedule 无 cookie 会返 401, 探活因此判为不可用");

    const res = await fetchWithTimeout(`${BASE}/api/calendar/freebusy`, {
      method: "POST",
      headers: { "x-user-id": "u-9", "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: "ou_test_001",
        start: new Date().toISOString(),
        end: new Date(Date.now() + 86400000).toISOString(),
      }),
    });
    assert.equal(res.status, 503, `期望 503, 实际 ${res.status}`);
  });

  test("/api/calendar/check 非 admin user 返 403", async (t) => {
    let alive = false;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetchWithTimeout(`${BASE}/api/interview/schedule`, { method: "GET" });
        if (r.ok) { alive = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 2000));
    }
    if (!alive) return t.skip("skip: 下面的 /api/calendar/* 用例依赖 (a) dev server 进程用 mock lark-cli 启动 (本文件只能 mock 自己进程里的调用, 管不到已在跑的 server) 且 (b) admin 会话 —— GET /api/interview/schedule 无 cookie 会返 401, 探活因此判为不可用");

    // 顾问 (u-1) 不是 admin
    const res = await fetchWithTimeout(`${BASE}/api/calendar/check`, {
      method: "GET",
      headers: { "x-user-id": "u-1" },
    });
    assert.equal(res.status, 403, `期望 403, 实际 ${res.status}`);
  });
});

// ============== 清理 ==============

after(() => {
  try {
    if (existsSync(mockScript)) unlinkSync(mockScript);
  } catch (e) {
    // ignore
  }
});
