// AI Hunter · 小有触达邮件 (M2 周任务 #3) 测试
// 跑法: TEST_BASE_URL=http://localhost:3000 CRON_SECRET=xxx CANDIDATE_ID=c-1 node --test tests/cron/xiaoyou-email.test.mjs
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
const EMAIL_LIB = join(ROOT, "src/lib/xiaoyou/email-draft.ts");
const EMAIL_SRC = readFileSync(EMAIL_LIB, "utf-8");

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
const CANDIDATE_ID = process.env.CANDIDATE_ID || "c-1";

// ============== 静态测试 ==============

describe("[1] EMAIL_CATEGORIES 7 元素", () => {
  test("7 元素: first_contact/interview_invite/followup/offer/onboarding/reject/thanks", () => {
    for (const cat of ["first_contact", "interview_invite", "followup", "offer", "onboarding", "reject", "thanks"]) {
      const re = new RegExp(`"${cat}"`, "g");
      const matches = EMAIL_SRC.match(re);
      assert.ok(matches && matches.length > 0, `${cat} 类别未在 EMAIL_CATEGORIES 中出现`);
    }
  });
});

describe("[2] EMAIL_CATEGORY_META 7 类都有 label/purpose/tone", () => {
  test("每类都有 label + purpose + tone", () => {
    assert.match(EMAIL_SRC, /label: "初次接触"[\s\S]*purpose:[\s\S]*tone:/);
    assert.match(EMAIL_SRC, /label: "面试邀约"/);
    assert.match(EMAIL_SRC, /label: "跟进催促"/);
    assert.match(EMAIL_SRC, /label: "Offer 通知"/);
    assert.match(EMAIL_SRC, /label: "入职准备"/);
    assert.match(EMAIL_SRC, /label: "婉拒通知"/);
    assert.match(EMAIL_SRC, /label: "感谢信"/);
  });
});

describe("[3] EMAIL_DRAFT_USER_TARGETS 5 角色映射", () => {
  test("5 角色: u-1/u-7/u-8/u-9/u-10", () => {
    for (const uid of ["u-1", "u-7", "u-8", "u-9", "u-10"]) {
      assert.ok(EMAIL_SRC.includes(`userId: "${uid}"`), `${uid} 缺 userId 映射`);
    }
  });
});

describe("[4] DEFAULT_EMAIL_DRAFT_USER = u-9 (维护者 admin 兜底)", () => {
  test('DEFAULT_EMAIL_DRAFT_USER = "u-9"', () => {
    assert.match(EMAIL_SRC, /export const DEFAULT_EMAIL_DRAFT_USER = "u-9"/);
  });
});

describe("[5] LLM JSON Schema 1 维输出校验", () => {
  test("subject ≤50 字 + body 300-500 字 + 3-5 keyPoints + followupSuggestion ≤50 字", () => {
    assert.match(EMAIL_SRC, /"subject": "≤50 字/);
    assert.match(EMAIL_SRC, /"body": "邮件正文 markdown, 300-500 字/);
    // keyPoints 在 schema 里是数组, 元素描述以 "3-5 个" 开头 (后面可以跟补充说明)
    assert.match(EMAIL_SRC, /"keyPoints":\s*\[\s*"3-5 个[^"]*"\s*\]/);
    assert.match(EMAIL_SRC, /"followupSuggestion": "≤50 字/);
  });
});

// ============== e2e 测试 (走 lh 端 prod) ==============

async function callApi(method, body, headers = {}) {
  const url = `${TEST_BASE_URL}/api/cron/xiaoyou-email`;
  const cmd = [
    "-sS", "-X", method,
    "-H", "Content-Type: application/json",
    ...Object.entries(headers).flatMap(([k, v]) => ["-H", `${k}: ${v}`]),
    ...(body ? ["-d", JSON.stringify(body)] : []),
    "-w", "\\n__HTTP_STATUS__%{http_code}",
    url,
  ];
  const r = spawnSync("curl", cmd, { encoding: "utf8", timeout: 60000 });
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

describe("[6] e2e: POST missing_candidateId → 400 invalid_input", () => {
  test("缺 candidateId 返 400", async () => {
    const r = await callApi("POST", { category: "first_contact" }, { "X-Cron-Secret": CRON_SECRET });
    assert.equal(r.status, 400);
    assert.equal(r.data.errorKind, "invalid_input");
    assert.match(r.data.message || "", /candidateId/);
  });
});

describe("[7] e2e: POST unauthorized → 401", () => {
  test("X-Cron-Secret 错返 401", async () => {
    const r = await callApi("POST",
      { candidateId: CANDIDATE_ID, category: "first_contact" },
      { "X-Cron-Secret": "wrong-secret" },
    );
    assert.equal(r.status, 401);
    assert.equal(r.data.error, "unauthorized");
  });
});

describe("[8] e2e: POST category=garbage → 400", () => {
  test("category 非法值返 400", async () => {
    const r = await callApi("POST",
      { candidateId: CANDIDATE_ID, category: "garbage" },
      { "X-Cron-Secret": CRON_SECRET },
    );
    assert.equal(r.status, 400);
    assert.equal(r.data.errorKind, "invalid_input");
    assert.match(r.data.message || "", /first_contact/);
  });
});

describe("[9] e2e: POST candidate_not_found → 404", () => {
  test("candidateId 不存在返 404", async () => {
    const r = await callApi("POST",
      { candidateId: "c-this-does-not-exist-99999", category: "first_contact" },
      { "X-Cron-Secret": CRON_SECRET },
    );
    assert.equal(r.status, 404);
    assert.equal(r.data.errorKind, "candidate_not_found");
    assert.match(r.data.error || "", /不存在/);
  });
});

describe("[10] e2e: POST success → 200 + draftId (LLM 真跑)", () => {
  test("成功生成邮件草稿,draftId 必返", async () => {
    const r = await callApi("POST",
      { candidateId: CANDIDATE_ID, category: "first_contact" },
      { "X-Cron-Secret": CRON_SECRET },
    );
    assert.equal(r.status, 200, `expected 200, got ${r.status}: ${JSON.stringify(r.data).slice(0, 500)}`);
    assert.equal(r.data.ok, true);
    assert.ok(r.data.draftId && r.data.draftId.length > 0, "draftId 必返");
    assert.ok(r.data.subject && r.data.subject.length > 0, "subject 必返");
    assert.ok(r.data.subject.length <= 50, `subject 超 50 字: ${r.data.subject.length}`);
    assert.ok(r.data.bodyPreview, "bodyPreview 必返");
    assert.ok(r.data.toneAnalysis, "toneAnalysis 必返");
    assert.ok(Array.isArray(r.data.keyPoints) && r.data.keyPoints.length > 0, "keyPoints 必返数组");
    assert.ok(r.data.followupSuggestion, "followupSuggestion 必返");
    assert.equal(r.data.category, "first_contact");
    assert.equal(r.data.categoryLabel, "初次接触");
    assert.equal(r.data.candidateId, CANDIDATE_ID);
    assert.ok(r.data.draft, "draft 必返");
    assert.ok(["llm", "fallback"].includes(r.data.draft.source), `source 必须是 llm 或 fallback, 实际 ${r.data.draft.source}`);
    assert.ok(r.data.durationMs && r.data.durationMs < 60000, "durationMs 必 < 60s");
  });
});
