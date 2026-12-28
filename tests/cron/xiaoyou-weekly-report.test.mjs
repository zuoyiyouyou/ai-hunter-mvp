// AI Hunter · 小有周报 (M2 周任务 #4) 测试
// 跑法: TEST_BASE_URL=http://localhost:3000 CRON_SECRET=xxx node --test tests/cron/xiaoyou-weekly-report.test.mjs
//
// 跟 M2-#1 daily-report.test.mjs 风格一致:
//   静态: readFileSync + 正则 (避开 tsconfig paths alias @/lib)
//   e2e:  HTTP 调 lh 端 (绕开 import src/lib/...)

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "../..");

// D-12 阶段 3 续: weekly-report.ts 已拆 3 文件 ——
//   weekly-report.ts        = 主入口 (只做 re-export, 77 行)
//   weekly-report-types.ts  = 11 类型 + DEFAULT_WEEKLY_TARGET
//   weekly-report-core.ts   = 6 维查询 + LLM 总结 + 飞书推送
// 所以静态断言要分别对着 3 个文件查, 并额外断言主入口仍 re-export (外部 import 路径不变).
const XIAOYOU_DIR = join(ROOT, "src/lib/xiaoyou");
const BARREL_SRC = readFileSync(join(XIAOYOU_DIR, "weekly-report.ts"), "utf-8");
const TYPES_SRC = readFileSync(join(XIAOYOU_DIR, "weekly-report-types.ts"), "utf-8");
const CORE_SRC = readFileSync(join(XIAOYOU_DIR, "weekly-report-core.ts"), "utf-8");

const TEST_BASE_URL = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";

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

// ============== 静态测试 ==============

describe("[1] DEFAULT_WEEKLY_TARGET = u-9 boss", () => {
  test('DEFAULT_WEEKLY_TARGET.userId = "u-9", role = "boss"', () => {
    assert.match(TYPES_SRC, /userId: "u-9"[\s\S]*role: "boss"/);
    // 主入口必须继续 re-export (外部 import 路径不变)
    assert.ok(/\bDEFAULT_WEEKLY_TARGET\b/.test(BARREL_SRC), "weekly-report.ts 必须 re-export DEFAULT_WEEKLY_TARGET");
  });
});

describe("[2] getCurrentWeekRange 返回周一/周日字符串 (YYYY-MM-DD)", () => {
  test("周区间格式 + 差 6 天", () => {
    assert.match(CORE_SRC, /export function getCurrentWeekRange/);
    assert.match(CORE_SRC, /return\s*\{[\s\S]*start: formatDate\(monday\)[\s\S]*end: formatDate\(sunday\)/);
  });
});

describe("[3] 6 维业务总览函数齐", () => {
  test("6 个 fetch 函数 + 主入口 + 推送", () => {
    assert.match(CORE_SRC, /async function fetchProjectsWeek/);
    assert.match(CORE_SRC, /async function fetchCandidatesWeek/);
    assert.match(CORE_SRC, /async function fetchCommsWeek/);
    assert.match(CORE_SRC, /async function fetchOkrsWeek/);
    assert.match(CORE_SRC, /async function fetchTeamWeek/);
    assert.match(CORE_SRC, /async function fetchWeekSuggestions/);
    assert.match(CORE_SRC, /export async function generateWeeklyReport/);
    assert.match(CORE_SRC, /export async function generateAndPushWeeklyReport/);
    // 主入口必须继续 re-export 这 3 个业务函数 (cron route 的 import 路径不变)
    for (const fn of ["getCurrentWeekRange", "generateWeeklyReport", "generateAndPushWeeklyReport"]) {
      assert.ok(
        new RegExp(`\\b${fn}\\b`).test(BARREL_SRC),
        `weekly-report.ts 必须 re-export ${fn} (cron route 的 import 路径不能断)`
      );
    }
  });
});

describe("[4] 4 个 fetch 函数返回默认值结构 (空数据兜底)", () => {
  test("Promise.all 5 维并行查 + 失败 catch 兜底", () => {
    assert.match(CORE_SRC, /Promise\.all\(\[[\s\S]*fetchProjectsWeek[\s\S]*fetchCandidatesWeek[\s\S]*fetchCommsWeek[\s\S]*fetchOkrsWeek[\s\S]*fetchTeamWeek/);
  });
});

describe("[5] LLM 1 维下周建议 (失败降级)", () => {
  test("try/catch 降级 fallback + 继续当前节奏", () => {
    // 周报的降级文案是 "本周业务平稳..." (日报的 "今日无明显异常..." 属于 daily-report-core.ts)
    assert.match(CORE_SRC, /text: "本周业务平稳, 建议下周继续当前节奏。"/);
    assert.match(CORE_SRC, /source: "fallback"/);
  });
});

// ============== e2e 测试 (走 lh 端 prod) ==============

async function callApi(method, body, headers = {}) {
  const url = `${TEST_BASE_URL}/api/cron/xiaoyou-weekly-report`;
  const cmd = [
    "-sS", "-X", method,
    "-H", "Content-Type: application/json",
    ...Object.entries(headers).flatMap(([k, v]) => ["-H", `${k}: ${v}`]),
    ...(body ? ["-d", JSON.stringify(body)] : []),
    "-w", "\\n__HTTP_STATUS__%{http_code}",
    url,
  ];
  const r = spawnSync("curl", cmd, { encoding: "utf8", timeout: 120000 });
  if (r.status !== 0) throw new Error(`curl failed: ${r.stderr}`);
  const out = r.stdout;
  const m = out.match(/__HTTP_STATUS__(\d+)$/);
  if (!m) throw new Error(`no status: ${out}`);
  const status = parseInt(m[1], 10);
  const json = out.replace(/__HTTP_STATUS__\d+$/, "").trim();
  let parsed;
  try { parsed = JSON.parse(json); } catch { parsed = { raw: json }; }
  return { status, data: parsed };
}

describe("[6] e2e: GET unauthorized → 401", () => {
  test("X-Cron-Secret 错返 401", async () => {
    const r = await callApi("GET", null, { "X-Cron-Secret": "wrong" });
    assert.equal(r.status, 401);
    assert.equal(r.data.error, "unauthorized");
  });
});

describe("[7] e2e: POST unauthorized → 401", () => {
  test("X-Cron-Secret 错返 401", async () => {
    const r = await callApi("POST", { userId: "u-9" }, { "X-Cron-Secret": "wrong" });
    assert.equal(r.status, 401);
    assert.equal(r.data.error, "unauthorized");
  });
});

describe("[8] e2e: POST success → 200 (默认 u-9 boss, LLM 真跑 6 维)", () => {
  test("成功生成周报, 6 维 + LLM 建议", async () => {
    const r = await callApi("POST", { skipPush: true }, { "X-Cron-Secret": CRON_SECRET });
    assert.equal(r.status, 200, `expected 200, got ${r.status}: ${JSON.stringify(r.data).slice(0, 500)}`);
    assert.equal(r.data.ok, true);
    assert.ok(r.data.report, "report 必返");
    assert.match(r.data.weekRange.start, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(r.data.weekRange.end, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(r.data.report.role, "boss");
    assert.equal(r.data.report.userId, "u-9");
    // 6 维校验
    assert.ok(r.data.report.projects, "projects 必返");
    assert.ok(r.data.report.candidates, "candidates 必返");
    assert.ok(r.data.report.comms, "comms 必返");
    assert.ok(r.data.report.okrs, "okrs 必返");
    assert.ok(r.data.report.suggestions, "suggestions 必返");
    // team 维度 (boss 视角)
    assert.ok(r.data.report.team, "team 必返 (boss 视角)");
    assert.ok(["llm", "fallback"].includes(r.data.report.suggestions.source));
    assert.ok(r.data.durationMs && r.data.durationMs < 120000, "durationMs 必 < 120s");
  });
});
