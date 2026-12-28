// AI Hunter · 小有随手记 (M2 周任务 #2) 测试
// 跑法: TEST_BASE_URL=http://localhost:3000 CRON_SECRET=xxx node --test tests/cron/xiaoyou-notebook.test.mjs
//
// 跟 M2-#1 daily-report.test.mjs 风格一致:
//   静态检查: readFileSync + 正则 (避开 tsconfig paths alias @/lib, Node 22 ESM 不支持)
//   e2e:       HTTP 调用 lh 端 (绕过 import src/lib/...)
//
// 测试矩阵 (10 个, 5 静态 + 5 e2e):
//   静态 (不依赖 db, 纯 import 验证):
//     1. NOTE_CATEGORIES 6 元素
//     2. QUICK_NOTE_USER_TARGETS 5 角色
//     3. DEFAULT_QUICK_NOTE_USER = u-9
//     4. classifyNoteContent 降级逻辑 (空文本 → fallback general) - 正则
//     5. classifyNoteContent 降级逻辑 (超长截断 500 字) - 正则
//   e2e (走 lh 端 prod 实跑, 需 TEST_BASE_URL + CRON_SECRET):
//     6. POST missing_text 400
//     7. POST unauthorized 401
//     8. POST forceCategory=invalid 400
//     9. POST success 200 + noteId (LLM 真跑, 异步 e2e)
//    10. POST forceCategory=candidate 跳过 LLM 直接落库

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "../..");

// D-12 阶段 3 续: notebook.ts 已拆 3 文件 ——
//   notebook.ts        = 主入口 (只做 re-export, 57 行)
//   notebook-types.ts  = 4 类型 + 3 常量 (NOTE_CATEGORIES / QUICK_NOTE_USER_TARGETS /
//                        DEFAULT_QUICK_NOTE_USER)
//   notebook-core.ts   = 业务实现 (LLM 1 维分类 + 落 XiaoyouNote)
// 所以静态断言要分别对着 3 个文件查, 并额外断言主入口仍 re-export (外部 import 路径不变).
const NOTEBOOK_TYPES = join(ROOT, "src/lib/xiaoyou/notebook-types.ts");
const NOTEBOOK_CORE = join(ROOT, "src/lib/xiaoyou/notebook-core.ts");
const BARREL_SRC = readFileSync(join(ROOT, "src/lib/xiaoyou/notebook.ts"), "utf-8");
const TYPES_SRC = readFileSync(NOTEBOOK_TYPES, "utf-8");
const CORE_SRC = readFileSync(NOTEBOOK_CORE, "utf-8");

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

describe("[1] NOTE_CATEGORIES 6 元素", () => {
  test("6 元素: candidate/project/market/interview/followup/general", () => {
    // 验证 NOTE_CATEGORIES 数组包含所有 6 类
    for (const cat of ["candidate", "project", "market", "interview", "followup", "general"]) {
      const re = new RegExp(`"${cat}"`, "g");
      const matches = TYPES_SRC.match(re);
      assert.ok(matches && matches.length > 0, `${cat} 类别未在 NOTE_CATEGORIES 中出现`);
    }
    // 主入口必须继续 re-export (外部 import 路径不变)
    assert.ok(/\bNOTE_CATEGORIES\b/.test(BARREL_SRC), "notebook.ts 必须 re-export NOTE_CATEGORIES");
    // 数组正好 6 个元素, 不多不少
    const block = TYPES_SRC.match(/export const NOTE_CATEGORIES[^=]*=\s*\[([\s\S]*?)\]/);
    assert.ok(block, "NOTE_CATEGORIES 数组块未找到");
    const n = (block[1].match(/"[a-z]+"/g) || []).length;
    assert.equal(n, 6, `NOTE_CATEGORIES 应正好 6 个元素, 实际 ${n}`);
  });
});

describe("[2] QUICK_NOTE_USER_TARGETS 5 角色映射", () => {
  test("5 角色: u-1/u-7/u-8/u-9/u-10", () => {
    for (const uid of ["u-1", "u-7", "u-8", "u-9", "u-10"]) {
      assert.ok(TYPES_SRC.includes(`userId: "${uid}"`), `${uid} 缺 userId 映射`);
    }
    const block = TYPES_SRC.match(/export const QUICK_NOTE_USER_TARGETS[^=]*=\s*\[([\s\S]*?)\n\];/);
    assert.ok(block, "QUICK_NOTE_USER_TARGETS 数组块未找到");
    const n = (block[1].match(/userId: "u-/g) || []).length;
    assert.equal(n, 5, `QUICK_NOTE_USER_TARGETS 应正好 5 条, 实际 ${n}`);
    assert.ok(/\bQUICK_NOTE_USER_TARGETS\b/.test(BARREL_SRC), "notebook.ts 必须 re-export QUICK_NOTE_USER_TARGETS");
  });
});

describe("[3] DEFAULT_QUICK_NOTE_USER = u-9 (维护者 admin 兜底)", () => {
  test('DEFAULT_QUICK_NOTE_USER = "u-9"', () => {
    assert.match(TYPES_SRC, /export const DEFAULT_QUICK_NOTE_USER = "u-9"/);
    assert.ok(/\bDEFAULT_QUICK_NOTE_USER\b/.test(BARREL_SRC), "notebook.ts 必须 re-export DEFAULT_QUICK_NOTE_USER");
  });
});

describe("[4] classifyNoteContent 降级逻辑 - 空文本", () => {
  test("空文本 → fallback general + source=fallback", () => {
    // 验证降级路径存在
    assert.match(CORE_SRC, /category: "general"[\s\S]*source: "fallback"/);
    assert.match(CORE_SRC, /error: "empty_input"/);
  });
});

describe("[5] classifyNoteContent 降级逻辑 - 超长截断", () => {
  test("超长文本自动截断 (≤500 字)", () => {
    // 验证 500 字截断
    assert.match(CORE_SRC, /\.slice\(0, 500\)/);
    // 验证 title ≤30 字
    assert.match(CORE_SRC, /\.slice\(0, 30\)/);
  });
});

// ============== e2e 测试 (走 lh 端 prod) ==============

async function callApi(method, body, headers = {}) {
  const url = `${TEST_BASE_URL}/api/cron/xiaoyou-notebook`;
  const cmd = [
    "-sS", "-X", method,
    "-H", "Content-Type: application/json",
    ...Object.entries(headers).flatMap(([k, v]) => ["-H", `${k}: ${v}`]),
    ...(body ? ["-d", JSON.stringify(body)] : []),
    "-w", "\\n__HTTP_STATUS__%{http_code}",
    url,
  ];
  const r = spawnSync("curl", cmd, { encoding: "utf8", timeout: 30000 });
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

describe("[6] e2e: POST missing_text → 400 invalid_input", () => {
  test("缺 text 字段返 400", async () => {
    const r = await callApi("POST", { userId: "u-9" }, { "X-Cron-Secret": CRON_SECRET });
    assert.equal(r.status, 400);
    assert.equal(r.data.errorKind, "invalid_input");
    // error = 机器可读错误码 (invalid_input), message = 给人看的说明 ("text 必填")
    assert.match(r.data.message || "", /text/);
  });
});

describe("[7] e2e: POST unauthorized → 401", () => {
  test("X-Cron-Secret 错返 401", async () => {
    const r = await callApi("POST", { text: "李雷想看新机会" }, { "X-Cron-Secret": "wrong-secret" });
    assert.equal(r.status, 401);
    assert.equal(r.data.error, "unauthorized");
  });
});

describe("[8] e2e: POST forceCategory=invalid → 400", () => {
  test("forceCategory 非法值返 400", async () => {
    const r = await callApi("POST",
      { text: "李雷想看新机会", forceCategory: "garbage" },
      { "X-Cron-Secret": CRON_SECRET },
    );
    assert.equal(r.status, 400);
    assert.equal(r.data.errorKind, "invalid_input");
    assert.match(r.data.message || "", /candidate/);
  });
});

describe("[9] e2e: POST success → 200 + noteId (LLM 真跑)", () => {
  test("成功归档一句话,noteId 必返", async () => {
    const text = "李雷在 X 公司 P7 干了 5 年, 想看新机会, 优先 base 50W+";
    const r = await callApi("POST", { text, userId: "u-9" }, { "X-Cron-Secret": CRON_SECRET });
    assert.equal(r.status, 200, `expected 200, got ${r.status}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.ok, true);
    assert.ok(r.data.noteId && r.data.noteId.length > 0, "noteId 必返");
    assert.equal(r.data.category, "candidate", `李雷相关应该分到 candidate, 实际 ${r.data.category}`);
    assert.ok(r.data.title && r.data.title.length > 0, "title 必返");
    assert.ok(r.data.title.length <= 30, `title 超长: ${r.data.title.length}`);
    assert.ok(r.data.tags && Array.isArray(r.data.tags), "tags 必返数组");
    assert.equal(r.data.userId, "u-9");
    assert.ok(r.data.workspaceId && r.data.workspaceId.length > 0);
    assert.ok(r.data.classification, "classification 必返");
    assert.equal(r.data.classification.source, "llm", "success 应该是 llm source");
    assert.ok(r.data.durationMs && r.data.durationMs < 30000, "durationMs 必 < 30s");
  });
});

describe("[10] e2e: POST forceCategory=candidate 跳过 LLM 直接落库", () => {
  test("forceCategory 跳过 LLM 走 fallback", async () => {
    const text = "这条笔记强制分类到 candidate, 跳过 LLM";
    const r = await callApi("POST",
      { text, userId: "u-7", forceCategory: "candidate", extraTags: ["强制测试", "fast-path"] },
      { "X-Cron-Secret": CRON_SECRET },
    );
    assert.equal(r.status, 200, `expected 200, got ${r.status}: ${JSON.stringify(r.data)}`);
    assert.equal(r.data.ok, true);
    assert.equal(r.data.category, "candidate");
    assert.equal(r.data.userId, "u-7");
    assert.equal(r.data.classification.source, "fallback", "forceCategory 应该跳过 LLM 走 fallback");
    assert.equal(r.data.classification.confidence, 1);
    assert.ok(r.data.tags.includes("强制测试"), "extraTags 应该合并进去");
    assert.ok(r.data.tags.includes("fast-path"));
    assert.ok(!r.data.tags.includes("#强制测试"), "tags 不应该有 # 前缀");
  });
});
