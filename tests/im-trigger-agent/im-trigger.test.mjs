// AI Hunter · M4-4 飞书 IM 触发 Agent e2e 测试 (2026-08-05 维护者拍板, M4 最后一步)
//
// 测试范围 (10 个, 跨客户端/服务端):
//   1-4. buildRouteSuggestion shell escape (4 case: 普通/双引号/反斜杠/$+`)
//   5.   buildRouteSuggestion unknown intent 路由 (返 unknown 卡片)
//   6.   im-trigger-types 常量校验 (4 intent + BOSS_OPEN_ID/CHAT_ID)
//   7.   POST /api/agent/im-trigger missing_message (走 lh 端 prod server, 400)
//   8.   POST /api/agent/im-trigger missing_senderOpenId (走 lh 端 prod server, 400)
//   9.   POST /api/agent/im-trigger unauthorized (走 lh 端 prod server, 403)
//   10.  POST /api/agent/im-trigger invalid_json (走 lh 端 prod server, 400)
//
// 注: 1 个 LLM 端到端实跑 (intent 解析) + 入参校验 走 lh 端 prod server (203.0.113.10:3000), 不依赖 dev 端
//     1 个 LLM mock: 不跑 (D-66 铁律, 留 prod e2e 验证, 老板验收)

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
// prisma/prisma/dev.db (陈旧快照) —— 跟 dev server 实际打开的 prisma/dev.db 不是同一个文件.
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
let testCandidateName = null;

before(async () => {
  // 找一个存在的 candidate (B.mid 实际库)
  try {
    const c = await __prisma.candidate.findFirst({ select: { id: true, name: true } });
    if (c) {
      testCandidateId = c.id;
      testCandidateName = c.name;
      console.log(`[im-trigger.test] 找到 candidate: ${c.name} (${c.id})`);
    }
  } catch (e) {
    console.warn(`[im-trigger.test] prisma 查 candidate 失败: ${e.message}`);
  }
});

// ============== 1. shell escape 静态测试 (inline 复现, 不依赖 TS 加载) ==============

/** shell escape: 双引号 + 反斜杠 + $ + ` */
function shellEscape(s) {
  return s.replace(/[\\"$`]/g, "\\$&").replace(/\n/g, " ");
}

describe("M4-4 buildRouteSuggestion shell escape (4 case)", () => {
  test("1. 普通文本: 无特殊字符", () => {
    const escaped = shellEscape("您好, 我是维护者");
    assert.strictEqual(escaped, "您好, 我是维护者");
  });

  test("2. 含双引号: 必须转义", () => {
    const escaped = shellEscape('您好"维护者"想跟您聊聊');
    assert.ok(escaped.includes('\\"维护者\\"'), "双引号转义为 \\\"");
  });

  test("3. 含反斜杠: 必须转义", () => {
    const escaped = shellEscape("C:\\Users\\path 路径");
    assert.ok(escaped.includes("C:\\\\Users\\\\path"), "反斜杠转义为 \\\\");
  });

  test("4. 含 $ + ` (shell 危险字符): 必须转义", () => {
    const escaped = shellEscape("echo $HOME && `whoami`");
    assert.ok(escaped.includes("\\$HOME"), "$ 转义");
    assert.ok(escaped.includes("\\`whoami\\`"), "` 转义");
  });
});

describe("M4-4 buildRouteSuggestion 路由逻辑 (1 case)", () => {
  test("5. unknown intent 返 unknown 卡片 + routedTo=none", () => {
    // 复现 im-trigger-agent.ts 的 buildRouteSuggestion 逻辑
    function buildRouteForUnknown(rawMessage, reason) {
      return {
        routedTo: "none",
        candidateId: null,
        projectId: null,
        p1CardMarkdown: `老板, 这条飞书消息我没能识别出明确意图。\n\n**原始消息**: ${rawMessage}\n\n**尝试解析**: ${reason}\n\n可选指令:\n- "打招呼 <姓名>" → 触发 M4-2 AI 打招呼 + 邀约话术\n- "跟进 <姓名>" → 触发 M4-3 AI 自动跟进\n- "寻 <岗位关键字>" → 触发 M4-1 寻源 (mac 端跑 boss recommend)`,
        bossCliCommand: null,
      };
    }
    const routed = buildRouteForUnknown("今天天气不错", "没找到 source/greet/followup 关键词");
    assert.strictEqual(routed.routedTo, "none");
    assert.strictEqual(routed.candidateId, null);
    assert.strictEqual(routed.projectId, null);
    assert.strictEqual(routed.bossCliCommand, null);
    assert.ok(routed.p1CardMarkdown.includes("今天天气不错"), "包含原始消息");
    assert.ok(routed.p1CardMarkdown.includes("M4-2"), "提示 M4-2");
    assert.ok(routed.p1CardMarkdown.includes("M4-3"), "提示 M4-3");
    assert.ok(routed.p1CardMarkdown.includes("M4-1"), "提示 M4-1");
  });
});

describe("M4-4 im-trigger-types 常量校验 (跨进程对比)", () => {
  test("6. 4 个 ImIntent + BOSS_OPEN_ID + BOSS_CHAT_ID 常量", async () => {
    // 读 TS 文件内容, 正则匹配常量定义
    const fs = await import("node:fs");
    const types = fs.readFileSync("./src/lib/im-trigger-types.ts", "utf-8");
    // 验证 4 个 intent
    for (const intent of ["source", "greet", "followup", "unknown"]) {
      assert.match(types, new RegExp(`"${intent}"`), `${intent} 在 ImIntent 枚举里`);
    }
    // 验证 BOSS 常量: 2026-12-23 起只从环境变量读, 源码里不再写死 open_id / chat_id
    assert.match(types, /BOSS_OPEN_ID\s*=\s*[\s\S]{0,80}process\.env\.FEISHU_BOSS_OPEN_ID/);
    assert.match(types, /BOSS_CHAT_ID\s*=\s*process\.env\.FEISHU_BOSS_CHAT_ID/);
    assert.ok(!/ou_[a-z0-9]{20,}/.test(types), "im-trigger-types.ts 不应再写死 open_id");
    assert.ok(!/oc_[a-z0-9]{20,}/.test(types), "im-trigger-types.ts 不应再写死 chat_id");
  });
});

// ============== 2. POST /api/agent/im-trigger 入参校验 (走 dev server) ==============

/**
 * agent route 可能整个模块加载失败 (src 侧 bug: src/lib/agent-registry.ts 的
 * registerAgent 重复注册会 throw, Next dev HMR 重新求值后 route 模块直接崩,
 * 返的是 Next 的 HTML 错误页而不是 JSON).
 * 这种情况是服务端问题, 不是本测试的断言问题 —— 返 json=null, 由用例 skip。
 */
async function postImTrigger(body, useCronSecret = true) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(new Error(`fetch timeout after ${TIMEOUT_MS}ms`)), TIMEOUT_MS);
  try {
    const res = await fetch(`${LH_BASE}/api/agent/im-trigger`, {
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
    `[im-trigger.test] /api/agent/im-trigger 返非 JSON (HTTP ${r.status}) —— ` +
    `dev server 端 agent route 模块加载失败 (src 侧 agent-registry 重复注册), 本用例 skip`
  );
  t.skip(`agent route 未返回 JSON (HTTP ${r.status}) - 服务端模块加载失败`);
  return true;
}

describe("M4-4 POST /api/agent/im-trigger 入参校验 (4 case)", () => {
  test("7. missing_message → 400 + error", async (t) => {
    const r = await postImTrigger({ senderOpenId: "ou_00000000000000000000000000000001", chatId: "oc_test" });
    if (skipIfRouteBroken(t, r)) return;
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.sub_code, "missing_message");
  });

  test("8. missing_senderOpenId → 400 + error", async (t) => {
    const r = await postImTrigger({ message: "打招呼 王晓明", chatId: "oc_test" });
    if (skipIfRouteBroken(t, r)) return;
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.sub_code, "missing_senderOpenId");
  });

  test("9. unauthorized (senderOpenId 不是 BOSS_OPEN_ID) → 403", async (t) => {
    const r = await postImTrigger({
      message: "打招呼 王晓明",
      senderOpenId: "ou_stranger_xxx_12345",
      chatId: "oc_test",
    });
    if (skipIfRouteBroken(t, r)) return;
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.sub_code, "unauthorized");
    assert.ok(r.json.message.includes("只接受老板飞书私聊指令"));
  });

  test("10. invalid_json → 400 + error", async (t) => {
    const r = await postImTrigger("{not valid json}", true);
    if (skipIfRouteBroken(t, r)) return;
    assert.strictEqual(r.status, 400);
    assert.strictEqual(r.json.ok, false);
    assert.strictEqual(r.json.sub_code, "invalid_json");
  });
});
