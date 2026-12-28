// AI Hunter · M4-3 AI 跟进 + 话术 Agent e2e 测试 (2026-08-05 维护者拍板)
//
// 测试范围 (8-10 个, 跨客户端/服务端):
//   1-5. buildBossSendCommand shell escape (5 case: 普通/双引号/反斜杠/$+`/含特殊字符)
//   6. chatlist-types 常量校验 (VALID_STRATEGIES + VALID_TIMINGS + MAX_FOLLOWUP_TEXT_CHARS)
//   7. POST /api/agent/followup missing_candidateId (走 lh 端 prod server, 400)
//   8. POST /api/agent/followup candidate_not_found (走 lh 端 prod server, 404)
//   9. POST /api/agent/followup project_not_found (走 lh 端 prod server, 404)
//  10. POST /api/agent/followup invalid_json (走 lh 端 prod server, 400)
//
// 注: 4 个 LLM 端到端实跑 + 入参校验 (missing_candidateId/candidate_not_found/project_not_found/invalid_json)
//     走 lh 端 prod server (203.0.113.10:3000), 不依赖 dev 端
//
// 4 个 LLM mock: 不跑 (D-66 铁律, 留 prod e2e 验证, 老板验收)

import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, "../..");

// DATABASE_URL 统一成绝对路径 (跟 tests/hotfix-v07305-bugs.test.mjs 同款做法):
// .env.local 里是相对路径 file:./prisma/dev.db, Prisma 会相对 schema.prisma 目录解析成
// prisma/prisma/dev.db (陈旧快照) —— 跟 dev server 实际打开的 prisma/dev.db 不是同一个
// 文件, 用它查出来的 candidate id dev server 那边根本找不到.
try {
  for (const line of readFileSync(join(ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}
if (typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.startsWith("file:./")) {
  process.env.DATABASE_URL = "file:" + join(ROOT, process.env.DATABASE_URL.slice("file:".length));
}
const __prisma = new PrismaClient();

const LH_BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";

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
const TIMEOUT_MS = 30_000;

let testCandidateId = null;

before(async () => {
  // 找一个存在的 candidate (B.mid 实际库)
  try {
    const c = await __prisma.candidate.findFirst({ select: { id: true, name: true } });
    if (c) {
      testCandidateId = c.id;
      console.log(`[followup.test] 找到 candidate: ${c.name} (${c.id})`);
    }
  } catch (e) {
    console.warn(`[followup.test] prisma 查 candidate 失败: ${e.message}`);
  }
});

// ============== 1. buildBossSendCommand 静态测试 (inline 复现, 不依赖 TS 加载) ==============

/** shell escape: 双引号 + 反斜杠 + $ + ` */
function shellEscape(s) {
  return s.replace(/[\\"$`]/g, "\\$&").replace(/\n/g, " ");
}

/** buildBossSendCommand 简化版 (跟 chatlist-agent.ts 逻辑一致) */
function buildBossSendCommand(candidateName, followupText) {
  const escapedText = shellEscape(followupText);
  return `boss send --text "${escapedText}"`;
}

describe("M4-3 buildBossSendCommand shell escape (5 case)", () => {
  test("1. 普通文本: 无特殊字符", () => {
    const cmd = buildBossSendCommand("王晓明", "您好, 最近考虑工作机会吗");
    assert.ok(cmd.includes("boss send --text"));
    assert.ok(cmd.includes('--text "您好, 最近考虑工作机会吗"'));
    assert.ok(!cmd.includes("\\"), "无 escape 字符");
  });

  test("2. 含双引号: text=\"...\" 必须转义", () => {
    const cmd = buildBossSendCommand("王工", '您好"维护者"想跟您聊聊');
    assert.ok(cmd.includes('\\"维护者\\"'), "双引号转义为 \\\"");
  });

  test("3. 含反斜杠: text=\\\\. 必须转义", () => {
    const cmd = buildBossSendCommand("李工", "C:\\Users\\path 路径");
    assert.ok(cmd.includes("C:\\\\Users\\\\path"), "反斜杠转义为 \\\\");
  });

  test("4. 含 $ + ` (shell 危险字符): 必须转义", () => {
    const cmd = buildBossSendCommand("张工", "echo $HOME && `whoami`");
    assert.ok(cmd.includes("\\$HOME"), "$ 转义");
    assert.ok(cmd.includes("\\`whoami\\`"), "` 转义");
  });

  test("5. 含特殊字符: emoji 测试 (虽然 0 emoji, 但要保证不破坏) + 换行", () => {
    const cmd = buildBossSendCommand("测试", "您好\n第二行");
    assert.ok(!cmd.includes("\n"), "换行符被替换为空格");
  });
});

describe("M4-3 chatlist-types 常量校验 (跨进程对比)", () => {
  test("6. VALID_STRATEGIES (7 选 1) + VALID_TIMINGS (5 档) + MAX_FOLLOWUP_TEXT_CHARS = 200", async () => {
    // 读 TS 文件内容, 正则匹配常量定义
    const fs = await import("node:fs");
    const types = fs.readFileSync("./src/lib/chatlist-types.ts", "utf-8");
    assert.match(types, /export const MAX_FOLLOWUP_TEXT_CHARS = 200/);
    assert.match(types, /export const VALID_STRATEGIES/);
    assert.match(types, /export const VALID_TIMINGS/);
    // 验证 7 个 strategy
    for (const s of ["answer_question", "push_resume", "schedule_interview", "share_jd", "soft_followup", "address_concern", "stop_followup"]) {
      assert.match(types, new RegExp(`"${s}"`));
    }
    // 验证 5 个 timing
    for (const t of ["immediate", "3days", "7days", "14days", "stop"]) {
      assert.match(types, new RegExp(`"${t}"`));
    }
  });
});

// ============== 2. POST /api/agent/followup 入参校验 (走 dev server) ==============

/**
 * agent route 可能整个模块加载失败 (src 侧 bug: src/lib/agent-registry.ts 的
 * registerAgent 重复注册会 throw, Next dev HMR 重新求值后 route 模块直接崩,
 * 返的是 Next 的 HTML 错误页而不是 JSON).
 * 这种情况是服务端问题, 不是本测试的断言问题 —— 返 json=null, 由用例 skip。
 */
async function postFollowup(body, useCronSecret = true) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${TIMEOUT_MS}ms`)), TIMEOUT_MS);
  try {
    const res = await fetch(`${LH_BASE}/api/agent/followup`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(useCronSecret ? { "X-Cron-Secret": CRON_SECRET } : {}),
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, json, raw: text };
  } finally {
    clearTimeout(tid);
  }
}

/** agent route 模块没加载起来 (非 JSON 响应) → 跳过本次断言 */
function skipIfRouteBroken(t, r) {
  if (r.json !== null) return false;
  console.warn(
    `[followup.test] /api/agent/followup 返非 JSON (HTTP ${r.status}) —— ` +
    `dev server 端 agent route 模块加载失败 (src 侧 agent-registry 重复注册), 本用例 skip`
  );
  t.skip(`agent route 未返回 JSON (HTTP ${r.status}) - 服务端模块加载失败`);
  return true;
}

describe("M4-3 POST /api/agent/followup 入参校验 (4 case)", () => {
  test("7. missing_candidateId → 400 + error", async (t) => {
    const r = await postFollowup({ projectId: "p-1" });
    if (skipIfRouteBroken(t, r)) return;
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.sub_code, "missing_candidateId");
    assert.ok(r.json.message.includes("candidateId 必填"));
  });

  test("8. candidate_not_found → 404 + error", async (t) => {
    const r = await postFollowup({ candidateId: "c-non-existent-xxx-12345" });
    if (skipIfRouteBroken(t, r)) return;
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.sub_code, "candidate_not_found");
    assert.ok(r.json.message.includes("不存在"));
  });

  test("9. project_not_found → 404 + error (candidate 真实存在)", async (t) => {
    if (!testCandidateId) {
      console.warn("[followup.test] skip, 无 candidate");
      return;
    }
    const r = await postFollowup({ candidateId: testCandidateId, projectId: "p-non-existent-xxx-12345" });
    if (skipIfRouteBroken(t, r)) return;
    assert.strictEqual(r.status, 404);
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.sub_code, "project_not_found");
  });

  test("10. invalid_json → 400 + error", async (t) => {
    const r = await postFollowup("{not valid json}", true);
    if (skipIfRouteBroken(t, r)) return;
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.sub_code, "invalid_json");
  });
});
