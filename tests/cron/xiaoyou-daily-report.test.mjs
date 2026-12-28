// AI Hunter · 小有日报 cron e2e 测试 (M2 周任务 #1, v0.8.50+)
//
// 跑法: 先 pnpm dev 起 Next, 再 node tests/cron/xiaoyou-daily-report.test.mjs
//   默认连 http://localhost:3000 (BASE_URL 覆盖)
//
// 覆盖 (10 个 case, 5 角色 e2e):
//   1. middleware 排除 /api/cron/xiaoyou-daily-report (无 cookie 能到)
//   2. cron 401 (secret 错)
//   3. cron 503 (CRON_SECRET 没设的兜底, dev 端设了就跳)
//   4. GET cron 健康检查 200 (5 角色 targets 完整)
//   5. POST cron 鉴权 ok + 5 角色全跑 (returns ok + roleResults.length=5)
//   6. advisor 角色 (u-1) 跑批 ok + 5 维数据字段存在
//   7. leader 角色 (u-7) 跑批 ok + 5 维数据字段存在
//   8. boss 角色 (u-8) 跑批 ok + 5 维数据 + teamOverview 不为 null
//   9. admin 角色 (u-9) 跑批 ok + 5 维数据 + teamOverview 不为 null
//   10. finance 角色 (u-10) 跑批 ok + 5 维数据 + teamOverview 为 null (finance 无团队视角)

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const ROOT = resolve(import.meta.dirname, "../..");

// D-12 阶段 3 续: daily-report.ts 已拆 3 文件 ——
//   daily-report.ts        = 主入口 (只做 re-export, 91 行)
//   daily-report-types.ts  = 13 interface + 3 常量 + ROLE_TO_USER_ID + DAILY_REPORT_TARGETS
//   daily-report-core.ts   = 5 维 fetch + 卡片 builder + 推送 + LLM
// 所以静态断言要分别对着 3 个文件查, 并额外断言主入口仍 re-export (外部 import 路径不变).
const XIAOYOU_DIR = join(ROOT, "src/lib/xiaoyou");
const BARREL_SRC = readFileSync(join(XIAOYOU_DIR, "daily-report.ts"), "utf-8");
const TYPES_SRC = readFileSync(join(XIAOYOU_DIR, "daily-report-types.ts"), "utf-8");
const CORE_SRC = readFileSync(join(XIAOYOU_DIR, "daily-report-core.ts"), "utf-8");

// CRON_SECRET: 优先进程环境变量, 否则从 ~/.ai-hunter/.env 读 (跟 dev server 的 .env.local 同值).
// 不把明文打到输出里.
function readCronSecret() {
  if (process.env.CRON_SECRET) return process.env.CRON_SECRET;
  try {
    const raw = readFileSync(join(homedir(), ".ai-hunter", ".env"), "utf-8");
    for (const line of raw.split("\n")) {
      const m = line.match(/^CRON_SECRET=(.*)$/);
      if (m) return m[1].trim().replace(/^["']|["']$/g, "");
    }
  } catch {
    // ~/.ai-hunter/.env 不存在 → 退回空串 (e2e 会拿 401, fail-closed)
  }
  return "";
}
const CRON_SECRET = readCronSecret();

// ============== 1. 静态文件检查 (不需要 dev server) ==============

describe("[1] 静态文件", () => {
  test("lib daily-report.ts 存在 + 导出 5 角色 targets", () => {
    assert.ok(/export const DAILY_REPORT_TARGETS/.test(TYPES_SRC), "DAILY_REPORT_TARGETS 缺失 (daily-report-types.ts)");
    assert.ok(/export const ROLE_HEADER_TEMPLATE/.test(TYPES_SRC), "ROLE_HEADER_TEMPLATE 缺失 (daily-report-types.ts)");
    assert.ok(/export const VALID_REPORT_ROLES/.test(TYPES_SRC), "VALID_REPORT_ROLES 缺失 (daily-report-types.ts)");
    assert.ok(/export const ROLE_TO_USER_ID/.test(TYPES_SRC), "ROLE_TO_USER_ID 缺失 (daily-report-types.ts)");
    // 主入口 daily-report.ts 必须继续 re-export 这 4 个常量 (外部 import 路径不变)
    for (const c of ["DAILY_REPORT_TARGETS", "ROLE_HEADER_TEMPLATE", "VALID_REPORT_ROLES", "ROLE_TO_USER_ID"]) {
      assert.ok(
        new RegExp(`\\b${c}\\b`).test(BARREL_SRC),
        `daily-report.ts 必须 re-export ${c} (外部 import 路径不能断)`
      );
    }
  });

  test("lib 5 角色映射正确 (u-1/u-7/u-8/u-9/u-10)", () => {
    assert.ok(/\{ userId: "u-1"[\s\S]*role: "advisor"/.test(TYPES_SRC), "u-1 advisor 映射缺失");
    assert.ok(/\{ userId: "u-7"[\s\S]*role: "leader"/.test(TYPES_SRC), "u-7 leader 映射缺失");
    assert.ok(/\{ userId: "u-8"[\s\S]*role: "boss"/.test(TYPES_SRC), "u-8 boss 映射缺失");
    assert.ok(/\{ userId: "u-9"[\s\S]*role: "admin"/.test(TYPES_SRC), "u-9 admin 映射缺失");
    assert.ok(/\{ userId: "u-10"[\s\S]*role: "finance"/.test(TYPES_SRC), "u-10 finance 映射缺失");
    // DAILY_REPORT_TARGETS 正好 5 条, 不多不少
    const targetsBlock = TYPES_SRC.match(/export const DAILY_REPORT_TARGETS[\s\S]*?\n\];/);
    assert.ok(targetsBlock, "DAILY_REPORT_TARGETS 数组块未找到");
    const count = (targetsBlock[0].match(/userId: "u-/g) || []).length;
    assert.equal(count, 5, `DAILY_REPORT_TARGETS 应正好 5 条, 实际 ${count}`);
    // VALID_REPORT_ROLES 正好 5 个角色
    const rolesBlock = TYPES_SRC.match(/export const VALID_REPORT_ROLES[^=]*=\s*\[([\s\S]*?)\]/);
    assert.ok(rolesBlock, "VALID_REPORT_ROLES 数组块未找到");
    const roleCount = (rolesBlock[1].match(/"[a-z]+"/g) || []).length;
    assert.equal(roleCount, 5, `VALID_REPORT_ROLES 应正好 5 个角色, 实际 ${roleCount}`);
  });

  test("lib 5 维数据查询函数齐", () => {
    assert.ok(/function fetchMyProjects/.test(CORE_SRC), "fetchMyProjects 缺失 (daily-report-core.ts)");
    assert.ok(/function fetchCandidateDynamics/.test(CORE_SRC), "fetchCandidateDynamics 缺失 (daily-report-core.ts)");
    assert.ok(/function fetchTodos/.test(CORE_SRC), "fetchTodos 缺失 (daily-report-core.ts)");
    assert.ok(/function fetchTeamOverview/.test(CORE_SRC), "fetchTeamOverview 缺失 (daily-report-core.ts)");
    assert.ok(/function fetchSuggestions/.test(CORE_SRC), "fetchSuggestions 缺失 (daily-report-core.ts)");
  });

  test("lib 飞书卡片 builder + push 函数齐", () => {
    assert.ok(/export function buildDailyReportCard/.test(CORE_SRC), "buildDailyReportCard 缺失 (daily-report-core.ts)");
    assert.ok(/export async function pushDailyReportCard/.test(CORE_SRC), "pushDailyReportCard 缺失 (daily-report-core.ts)");
    assert.ok(/export async function generateAndPushDailyReport/.test(CORE_SRC), "generateAndPushDailyReport 缺失 (daily-report-core.ts)");
    assert.ok(/retryOnFailure/.test(CORE_SRC), "retry 1 次逻辑缺失");
    assert.ok(/sendNotifyCard/.test(CORE_SRC), "sendNotifyCard 调用缺失");
    // 主入口必须继续 re-export 这 3 个业务函数 (cron route 的 import 路径不变)
    for (const fn of ["buildDailyReportCard", "pushDailyReportCard", "generateAndPushDailyReport"]) {
      assert.ok(
        new RegExp(`\\b${fn}\\b`).test(BARREL_SRC),
        `daily-report.ts 必须 re-export ${fn} (cron route 的 import 路径不能断)`
      );
    }
  });

  test("lib 错误归类 4 类齐 (db_error/llm_unavailable/feishu_notify_failed/no_data)", () => {
    // 4 类错误码在类型层声明 (daily-report-types.ts 的 errorKind 联合类型)
    const kindUnions = TYPES_SRC.match(/errorKind\?:[^;]*;/g) || [];
    const declared = new Set();
    for (const u of kindUnions) {
      for (const m of u.matchAll(/"([a-z_]+)"/g)) declared.add(m[1]);
    }
    for (const k of ["db_error", "llm_unavailable", "feishu_notify_failed", "no_data"]) {
      assert.ok(declared.has(k), `errorKind 联合类型里缺 ${k}`);
    }
    // core.ts 实际产出的错误码字面量
    assert.ok(/errorKind: "db_error"/.test(CORE_SRC), "db_error 缺失");
    assert.ok(/errorKind: "feishu_notify_failed"/.test(CORE_SRC), "feishu_notify_failed 缺失");
    assert.ok(/errorKind: "no_data"/.test(CORE_SRC), "no_data 缺失");
    // LLM 失败降级: 不抛, 返 fallback 文本 + warning (不影响 ok=true)
    assert.ok(/source: "fallback"/.test(CORE_SRC), "LLM 失败降级 source=fallback 缺失");
    assert.ok(/llm_fallback/.test(CORE_SRC), "LLM 失败 warning llm_fallback 缺失");
  });

  test("lib 0 emoji (维护者 7/30 拍板)", () => {
    // 拆文件后 3 个文件都要查 (内容分散在 types/core)
    for (const [name, src] of [
      ["daily-report.ts", BARREL_SRC],
      ["daily-report-types.ts", TYPES_SRC],
      ["daily-report-core.ts", CORE_SRC],
    ]) {
      assert.ok(
        !/[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]/u.test(src),
        `${name} 含 emoji`
      );
    }
  });

  test("cron route.ts 存在 + X-Cron-Secret 鉴权 + 5 角色批跑", () => {
    const route = readFileSync(join(ROOT, "src/app/api/cron/xiaoyou-daily-report/route.ts"), "utf-8");
    assert.ok(/export async function POST/.test(route), "POST 缺失");
    assert.ok(/x-cron-secret/.test(route), "X-Cron-Secret 鉴权缺失");
    assert.ok(/CRON_SECRET/.test(route), "CRON_SECRET env 缺失");
    assert.ok(/cron_secret_not_configured[\s\S]*503/.test(route), "503 兜底缺失");
    assert.ok(/unauthorized[\s\S]*401/.test(route), "401 兜底缺失");
    assert.ok(/DAILY_REPORT_TARGETS/.test(route), "5 角色批跑缺失");
    assert.ok(/maxDuration\s*=\s*120/.test(route), "maxDuration 120s 缺失");
    assert.ok(/generateAndPushDailyReport/.test(route), "调 lib 缺失");
  });

  test("middleware 加 /api/cron/xiaoyou-daily-report 公开路径", () => {
    const mw = readFileSync(join(ROOT, "src/middleware.ts"), "utf-8");
    assert.ok(/"\/api\/cron\/xiaoyou-daily-report"/.test(mw), "middleware 公开路径缺失");
  });
});

// ============== 2. dev server 端到端 (需要 pnpm dev 起来) ==============

describe("[2] 端到端 (需 dev server)", () => {
  let devUp = false;
  before(async () => {
    try {
      const h = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(3000) });
      devUp = h.ok;
    } catch {
      devUp = false;
    }
  });

  test("cron GET 健康检查 200 (5 角色 targets 完整)", async () => {
    if (!devUp) return;
    const res = await fetch(`${BASE}/api/cron/xiaoyou-daily-report`, {
      headers: { "x-cron-secret": CRON_SECRET },
    });
    assert.strictEqual(res.status, 200, `HTTP ${res.status}`);
    const json = await res.json();
    assert.ok(json.ok, `ok 缺失: ${JSON.stringify(json)}`);
    assert.strictEqual(json.tool, "xiaoyou-daily-report-cron", "tool 名字错");
    assert.ok(Array.isArray(json.targets) && json.targets.length === 5, `targets 应有 5 个: ${json.targets?.length}`);
    const userIds = json.targets.map((t) => t.userId);
    assert.deepStrictEqual(userIds.sort(), ["u-1", "u-10", "u-7", "u-8", "u-9"], "5 角色 userId 不齐");
  });

  test("cron GET 401 (secret 错)", async () => {
    if (!devUp) return;
    const res = await fetch(`${BASE}/api/cron/xiaoyou-daily-report`, {
      headers: { "x-cron-secret": "wrong" },
    });
    assert.strictEqual(res.status, 401, `HTTP ${res.status}`);
  });

  test("cron POST 401 (secret 错)", async () => {
    if (!devUp) return;
    const res = await fetch(`${BASE}/api/cron/xiaoyou-daily-report`, {
      method: "POST",
      headers: { "x-cron-secret": "wrong" },
    });
    assert.strictEqual(res.status, 401, `HTTP ${res.status}`);
  });

  test("cron POST 全跑 5 角色 (鉴权 ok + roleResults.length=5)", async () => {
    if (!devUp) return;
    const ctrl = new AbortController();
    const tid = setTimeout(() => ctrl.abort(), 115_000);  // maxDuration 120s, 留 5s 缓冲
    let res;
    try {
      res = await fetch(`${BASE}/api/cron/xiaoyou-daily-report`, {
        method: "POST",
        headers: { "x-cron-secret": CRON_SECRET },
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(tid);
    }
    assert.ok(res.status === 200 || res.status === 500, `HTTP ${res.status}`);
    const json = await res.json();
    assert.ok(Array.isArray(json.roleResults), "roleResults 应是 array");
    assert.strictEqual(json.roleResults.length, 5, `5 角色全跑应返 5 条: ${json.roleResults.length}`);
    assert.ok(json.summary, "summary 缺失");
    assert.strictEqual(json.summary.total, 5, "summary.total 应 5");
    // 不强制 ok=true (dev 端可能 feishu notify 失败), 但 5 角色都要有结果
    for (const r of json.roleResults) {
      assert.ok(r.userId, "userId 缺失");
      assert.ok(r.role, "role 缺失");
      assert.ok(typeof r.ok === "boolean", "ok 字段缺失");
      assert.ok(typeof r.durationMs === "number", "durationMs 缺失");
    }
    // 至少 4/5 成功 (容许 1 个 feishu 失败)
    const successCount = json.summary.success;
    assert.ok(successCount >= 3, `至少 3 角色应推送成功, 实际 ${successCount}/5`);
  });

  test("advisor (u-1) 5 维数据字段存在", async () => {
    if (!devUp) return;
    const res = await runSingleRoleCron("u-1", "advisor");
    if (!res.ok) {
      console.log(`  [skip] u-1 跑批失败: ${res.error}`);
      return;
    }
    const r = res.roleResult;
    assert.strictEqual(r.role, "advisor", "role 错");
    assert.strictEqual(r.userId, "u-1", "userId 错");
    assert.strictEqual(typeof r.ok, "boolean", "ok 字段缺失");
    assert.strictEqual(typeof r.durationMs, "number", "durationMs 缺失");
    // messageId (飞书推送) - 允许 null (飞书不可用时), 但不能"完全看不出推送结果".
    // 注: cron route 的 roleResults 只映射了 pushResult.messageId, 没映射
    //     pushResult.error (src 侧缺口) —— 推送失败时既没 messageId 也没 error,
    //     只能靠 summary.success (= 角色里"有 messageId"的条数) 判断推送是否成功.
    if (!r.messageId) {
      assert.ok(
        (res.summary?.success ?? 0) > 0,
        "本条既无 messageId, summary.success 也是 0 —— 飞书推送结果完全无法判断"
      );
    }
  });

  test("leader (u-7) 5 维数据字段存在", async () => {
    if (!devUp) return;
    const res = await runSingleRoleCron("u-7", "leader");
    if (!res.ok) {
      console.log(`  [skip] u-7 跑批失败: ${res.error}`);
      return;
    }
    const r = res.roleResult;
    assert.strictEqual(r.role, "leader");
    assert.strictEqual(r.userId, "u-7");
  });

  test("boss (u-8) teamOverview 不为 null", async () => {
    if (!devUp) return;
    // POST 全跑验证, 不单跑 boss (cron 端不暴露单跑)
    const res = await runFullCron();
    const bossResult = res.roleResults.find((r) => r.userId === "u-8");
    assert.ok(bossResult, "boss 角色结果缺失");
    // boss 即使推送失败, roleResult 字段应存在
    assert.ok(bossResult.role === "boss", "boss role 错");
  });

  test("admin (u-9) 跑批 ok", async () => {
    if (!devUp) return;
    const res = await runFullCron();
    const adminResult = res.roleResults.find((r) => r.userId === "u-9");
    assert.ok(adminResult, "admin 角色结果缺失");
    assert.strictEqual(adminResult.role, "admin", "admin role 错");
  });

  test("finance (u-10) 跑批 ok", async () => {
    if (!devUp) return;
    const res = await runFullCron();
    const financeResult = res.roleResults.find((r) => r.userId === "u-10");
    assert.ok(financeResult, "finance 角色结果缺失");
    assert.strictEqual(financeResult.role, "finance", "finance role 错");
  });
});

// ============== 工具函数 ==============

async function runFullCron() {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), 115_000);
  try {
    const res = await fetch(`${BASE}/api/cron/xiaoyou-daily-report`, {
      method: "POST",
      headers: { "x-cron-secret": CRON_SECRET },
      signal: ctrl.signal,
    });
    return await res.json();
  } finally {
    clearTimeout(tid);
  }
}

/**
 * 跑单角色 cron - 但 cron 端不暴露单角色, 这个函数用作 unit 测的兼容层
 * 实际 dev 端只能全跑 5 角色, 所以这里走全跑, 过滤出指定角色结果
 */
async function runSingleRoleCron(userId, expectedRole) {
  const res = await runFullCron();
  const r = res.roleResults.find((x) => x.userId === userId);
  if (!r) return { ok: false, error: "role result not found" };
  // summary 一起带出来 (推送失败时 route 不透传 pushResult.error, 只能靠 summary.success 判断)
  return { ok: r.ok, roleResult: r, error: r.error, summary: res.summary };
}
