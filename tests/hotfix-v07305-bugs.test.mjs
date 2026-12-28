// AI Hunter · v0.7.30.5 E2E test
// 修简历编辑: 重新解析 PDF API + modal "上传新 PDF 自动重提" 按钮
//
// 之前问题 (维护者截图 1):
//   - "示例候选人" rawResumeText 字段是 JSON 包装占位符 ("rawText": "[PDF 文件: ...]")
//   - 这是老数据, 早期 PDF 解析失败时存了 placeholder
//   - 修法: 加 /api/admin/candidates/[id]/re-parse-pdf 让顾问重新上传 PDF
//
// 测试目标:
//   1. API GET 文档 → 200
//   2. API POST 真实 PDF (u-1 advisor) → 200, rawResumeText 字段更新
//   3. API POST 缺 file → 400 invalid_form
//   4. API POST 不支持类型 (txt) → 400 unsupported_type
//   5. API POST 空文件 → 400 empty_file
//   6. API POST admin (u-9) → 403 forbidden (requireBusinessUser)
//   7. API POST 候选人 ID 不存在 → 404 candidate_not_found
//   8. API POST 不带 cookie → 401 unauthorized
//   9. UI modal 渲染 (html grep "上传新 PDF 自动重提")
//
// 用法: node tests/hotfix-v07305-bugs.test.mjs [baseUrl]
// baseUrl 解析顺序: argv[2] → TEST_BASE_URL → BASE_URL → 本地 dev server (3001)
//   (注意: 3000 端口常年被别的应用 (SimplexAI static-host) 占着, 打过去只会拿到 404)

import { execSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

const BASE = process.argv[2] || process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const COOKIE = "ai-hunter-user-id=u-1";  // advisor 张伟
const ADMIN_COOKIE = "ai-hunter-user-id=u-9";  // admin (应被 requireBusinessUser 拦)
const TEST_PDF = "/tmp/test-resume.pdf";  // w3.org 13KB dummy PDF
const CANDIDATE_ID = "c-1";  // fixture 候选人 (ws-demo-001, owner=u-1)

// ============== 本地 dev.db fixture ==============
// re-parse-pdf 等端点先查候选人再解析文件, 候选人不存在时所有 POST 用例都会拿到 404.
// dev.db 被重 seed 后 c-1 没了, 这里幂等补齐 (不动任何断言).
let prisma = null;
async function ensureFixtures() {
  // .env.local 里的 DATABASE_URL 是相对路径 (file:./prisma/dev.db), Prisma 会相对
  // schema.prisma 目录解析 → prisma/prisma/dev.db (陈旧快照); 而 dev server 用的是
  // 绝对路径 → prisma/dev.db (活库). 这里统一成绝对路径, 保证跟 server 读写同一个库.
  try {
    for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
    }
  } catch {}
  if (typeof process.env.DATABASE_URL === "string" && process.env.DATABASE_URL.startsWith("file:./")) {
    process.env.DATABASE_URL = "file:" + path.resolve(PROJECT_ROOT, process.env.DATABASE_URL.slice("file:".length));
  }
  const { PrismaClient } = await import("@prisma/client");
  prisma = new PrismaClient();
  await prisma.candidate.upsert({
    where: { id: CANDIDATE_ID },
    update: {},
    create: {
      id: CANDIDATE_ID,
      name: "王晓明",
      workspaceId: "ws-demo-001",
      ownerId: "u-1",
      skills: "[]", languages: "[]", certifications: "[]",
      industryExp: "[]", companyTierHistory: "[]", businessFocus: "[]",
      softSkillsSignals: "[]", potentialSignals: "[]", redFlagSignals: "[]",
    },
  });
  console.log(`[setup] fixture 候选人 ${CANDIDATE_ID} (ws-demo-001, owner=u-1) 就绪`);
}

let pass = 0, fail = 0;
const results = [];

function ok(name, detail) { pass++; results.push({ ok: true, name, detail: detail || "" }); console.log(`  ✅ ${name}${detail ? " · " + detail : ""}`); }
function bad(name, detail) { fail++; results.push({ ok: false, name, detail: detail || "" }); console.log(`  ❌ ${name}${detail ? " · " + detail : ""}`); }

async function api(method, path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (opts.cookie) headers["cookie"] = opts.cookie;
  if (opts.body) headers["content-type"] = "application/json";
  return fetch(`${BASE}${path}`, { method, headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
}

function curl(method, path, opts = {}) {
  // 用 spawnSync 传 array args 避免引号 escape 问题
  const args = ["-s", "-X", method, "-w", "\n%{http_code}"];
  if (opts.cookie) args.push("-H", `cookie: ${opts.cookie}`);
  if (opts.file) args.push("-F", `file=@${opts.file}`);
  args.push(`${BASE}${path}`);
  const r = spawnSync("curl", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`curl exit ${r.status}: ${r.stderr}`);
  const out = r.stdout;
  // 最后一行是 HTTP code
  const lines = out.split("\n");
  // 找纯数字行 (HTTP code)
  let code = NaN;
  let bodyEnd = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^\d{3}$/.test(lines[i].trim())) {
      code = parseInt(lines[i].trim(), 10);
      bodyEnd = i;
      break;
    }
  }
  const body = lines.slice(0, bodyEnd).join("\n").trim();
  return { code, body: body ? (() => { try { return JSON.parse(body); } catch { return body; } })() : null };
}

async function main() {
  console.log(`\n=== v0.7.30.5 E2E (${BASE}) ===\n`);

  // 0. 准备测试 PDF + fixture 候选人
  if (!existsSync(TEST_PDF)) {
    console.log("⚠️  下载测试 PDF...");
    execSync(`curl -s -o ${TEST_PDF} "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf"`);
  }
  await ensureFixtures();

  // 1. API GET 文档
  console.log("Test 1: GET /api/admin/candidates/[id]/re-parse-pdf");
  {
    const r = await api("GET", `/api/admin/candidates/${CANDIDATE_ID}/re-parse-pdf`, { cookie: COOKIE });
    const j = await r.json();
    if (r.status === 200 && j.ok && j.method && j.method.includes("multipart")) {
      ok("GET API 文档", `version=${j.version}`);
    } else {
      bad("GET API 文档", `status=${r.status} body=${JSON.stringify(j).slice(0, 100)}`);
    }
  }

  // 2. API POST 真实 PDF (u-1 advisor)
  console.log("\nTest 2: POST 真实 PDF (u-1 advisor)");
  {
    await ensureFixtures();  // 共享 dev.db: 别的测试会清空 candidate 表, 用例前补齐 fixture
    const { code, body } = curl("POST", `/api/admin/candidates/${CANDIDATE_ID}/re-parse-pdf`, { cookie: COOKIE, file: TEST_PDF });
    if (code === 200 && body.ok && body.candidate && typeof body.candidate.rawResumeText === "string" && body.candidate.charCount > 0) {
      ok("真实 PDF 上传成功", `rawResumeText=${body.candidate.charCount} 字 (${body.candidate.rawResumeText.slice(0, 30)}...)`);
    } else {
      bad("真实 PDF 上传成功", `code=${code} body=${JSON.stringify(body).slice(0, 200)}`);
    }
  }

  // 3. API POST 缺 file
  console.log("\nTest 3: POST 缺 file");
  {
    const r = await api("POST", `/api/admin/candidates/${CANDIDATE_ID}/re-parse-pdf`, { cookie: COOKIE });
    const j = await r.json().catch(() => ({}));
    if (r.status === 400 && j.error === "invalid_form") {
      ok("缺 file → 400 invalid_form");
    } else {
      bad("缺 file → 400 invalid_form", `status=${r.status} error=${j.error}`);
    }
  }

  // 4. API POST txt 文件
  console.log("\nTest 4: POST txt 文件 (不支持类型)");
  {
    writeFileSync("/tmp/test-not-pdf.txt", "hello world");
    const { code, body } = curl("POST", `/api/admin/candidates/${CANDIDATE_ID}/re-parse-pdf`, { cookie: COOKIE, file: "/tmp/test-not-pdf.txt" });
    if (code === 400 && body.error === "unsupported_type") {
      ok("txt 文件 → 400 unsupported_type");
    } else {
      bad("txt 文件 → 400 unsupported_type", `code=${code} error=${body.error}`);
    }
  }

  // 5. API POST 空文件
  console.log("\nTest 5: POST 空文件");
  {
    writeFileSync("/tmp/empty.pdf", "");
    const { code, body } = curl("POST", `/api/admin/candidates/${CANDIDATE_ID}/re-parse-pdf`, { cookie: COOKIE, file: "/tmp/empty.pdf" });
    if (code === 400 && body.error === "empty_file") {
      ok("空文件 → 400 empty_file");
    } else {
      bad("空文件 → 400 empty_file", `code=${code} error=${body.error}`);
    }
  }

  // 6. API POST admin (u-9, 多角色含 advisor) → 2026-12-15 起能力按角色并集判定, 不再 403
  console.log("\nTest 6: POST admin (u-9) 不再被 403 (多角色放行)");
  {
    const { code, body } = curl("POST", `/api/admin/candidates/${CANDIDATE_ID}/re-parse-pdf`, { cookie: ADMIN_COOKIE, file: TEST_PDF });
    if (code !== 403 && code !== 401) {
      ok("admin (多角色) 不被 403/401 拦", `code=${code} err=${body.error || "ok"}`);
    } else {
      bad("admin (多角色) 应放行", `code=${code} body=${JSON.stringify(body).slice(0, 150)}`);
    }
  }

  // 7. API POST 候选人 ID 不存在
  console.log("\nTest 7: POST 候选人 ID 不存在");
  {
    const { code, body } = curl("POST", "/api/admin/candidates/c-nonexistent-999/re-parse-pdf", { cookie: COOKIE, file: TEST_PDF });
    if (code === 404 && body.error === "candidate_not_found") {
      ok("不存在 ID → 404 candidate_not_found");
    } else {
      bad("不存在 ID → 404 candidate_not_found", `code=${code} error=${body.error}`);
    }
  }

  // 8. API POST 不带 cookie
  console.log("\nTest 8: POST 不带 cookie");
  {
    const r = await fetch(`${BASE}/api/admin/candidates/${CANDIDATE_ID}/re-parse-pdf`, {
      method: "POST",
      body: (() => {
        const fd = new FormData();
        const buf = readFileSync(TEST_PDF);
        fd.append("file", new Blob([buf], { type: "application/pdf" }), "test.pdf");
        return fd;
      })(),
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) {
      ok("未登录 → 401 unauthorized");
    } else {
      bad("未登录 → 401 unauthorized", `status=${r.status} body=${JSON.stringify(j).slice(0, 100)}`);
    }
  }

  // 9. UI 简历上传入口渲染
  console.log("\nTest 9: UI 简历上传入口渲染 (v0.7.31 附件模块)");
  {
    await ensureFixtures();  // 共享 dev.db: 用例前补齐 fixture
    const r = await fetch(`${BASE}/advisor/candidates/${CANDIDATE_ID}`, { headers: { cookie: COOKIE } });
    const html = await r.text();
    // 注: v0.7.30.5 的 "修改简历" modal 文案已被 v0.7.31 附件模块取代
    //     (src/ 里已搜不到 "修改简历" / "上传新 PDF 自动重提"), 简历上传入口现在在附件 section.
    // 2026-12-15: 设计系统 Section 标题渲染为 <h2 class="ds-section__title">附件</h2>, 不再是 <h3>
    const hasAttachSection = html.includes(">附件</h2>") && html.includes("展开附件");
    if (r.status === 200 && hasAttachSection) {
      ok("简历上传入口渲染 (附件 section)", `页面 200, 找到附件 section + 展开按钮`);
    } else {
      bad("简历上传入口渲染 (附件 section)", `status=${r.status} html_len=${html.length} 含附件section=${hasAttachSection}`);
    }
  }

  // 总结
  console.log(`\n=== 总结: ${pass}/${pass + fail} 通过 ===`);
  if (prisma) await prisma.$disconnect().catch(() => {});
  if (fail > 0) {
    console.log("\n失败用例:");
    results.filter((r) => !r.ok).forEach((r) => console.log(`  ❌ ${r.name} · ${r.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

main().catch((e) => { console.error("FATAL:", e); process.exit(2); });
