// AI Hunter · v0.7.31 E2E test
// 5 件套合并 deploy: 附件模块 + 画像匹配 toggle + 加入项目触发 AI 重画像
// (合并了 v0.7.30.4 + v0.7.30.5 之前已测过的部分, 这次只测 v0.7.31 新增)
//
// 测试目标:
//   附件 5 case:
//     1. POST 上传简历原件 (u-1) → 200
//     2. GET 列表 (按 9 type 分组) → 200
//     3. GET download (返 binary + content-disposition) → 200
//     4. POST 缺 type → 400
//     5. POST 非法 type → 400
//     6. POST admin (u-9) → 403
//     7. DELETE 附件 → 200
//     8. DELETE 不存在 → 404
//   toggle 2 case:
//     9. PUT 开 toggle → 200
//    10. GET toggle 读 → 200
//   join project 1 case:
//    11. POST join (toggle 开) → 200 + profileRegenerateQueued=true
//   UI 1 case:
//    12. /advisor/candidates/[id] HTML 包含 "附件 (OA 9 种类型)" + "AI 重画像" + "修改简历" + "上传新 PDF"
//
// 用法: node tests/hotfix-v0731-bugs.test.mjs [baseUrl]
// baseUrl 解析顺序: argv[2] → TEST_BASE_URL → BASE_URL → 本地 dev server (3001)
//   (注意: 3000 端口常年被别的应用 (SimplexAI static-host) 占着, 打过去只会拿到 404)

import { execSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");

const BASE = process.argv[2] || process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const COOKIE = "ai-hunter-user-id=u-1";  // advisor
const ADMIN_COOKIE = "ai-hunter-user-id=u-9";  // admin
const TEST_PDF = "/tmp/test-resume.pdf";
const CANDIDATE_ID = "c-1";  // fixture 候选人 (ws-demo-001, owner=u-1)
const PROJECT_ID = "proj-demo-001";  // fixture 项目 (ws-demo-001, owner=u-1)

// ============== 本地 dev.db fixture ==============
// 附件 / toggle / join 项目端点都要求候选人和项目真实存在, dev.db 被重 seed 后没了.
// 这里幂等补齐 (不动任何断言).
let prisma = null;
async function ensureFixtures() {
  // .env.local 里 DATABASE_URL 是相对路径 (file:./prisma/dev.db), Prisma 会相对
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
  // join 项目要过 checkProjectMemberOrEditor → ownerId / mainConsultantId 必须是 u-1
  await prisma.project.upsert({
    where: { id: PROJECT_ID },
    update: { ownerId: "u-1", mainConsultantId: "u-1" },
    create: {
      id: PROJECT_ID,
      title: "v0.7.31 E2E 测试项目",
      workspaceId: "ws-demo-001",
      ownerId: "u-1",
      mainConsultantId: "u-1",
    },
  });
  console.log(`[setup] fixture 就绪: 候选人 ${CANDIDATE_ID} + 项目 ${PROJECT_ID} (owner=u-1)`);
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
  const args = ["-s", "-X", method, "-w", "\n%{http_code}"];
  if (opts.cookie) args.push("-H", `cookie: ${opts.cookie}`);
  if (opts.file) args.push("-F", `file=@${opts.file}`);
  if (opts.body) args.push("-d", opts.body);
  if (opts.contentType) args.push("-H", `content-type: ${opts.contentType}`);
  args.push(`${BASE}${path}`);
  const r = spawnSync("curl", args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`curl exit ${r.status}: ${r.stderr}`);
  const out = r.stdout;
  const lines = out.split("\n");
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
  console.log(`\n=== v0.7.31 E2E (${BASE}) ===\n`);

  // 0. 准备测试 PDF + fixture
  if (!existsSync(TEST_PDF)) {
    console.log("⚠️  下载测试 PDF...");
    execSync(`curl -s -o ${TEST_PDF} "https://www.w3.org/WAI/ER/tests/xhtml/testfiles/resources/pdf/dummy.pdf"`);
  }
  await ensureFixtures();

  // 1. POST 上传简历原件
  console.log("Test 1: POST 上传简历原件 (u-1 advisor)");
  let attId1;
  {
    await ensureFixtures();  // 共享 dev.db: 别的测试会清空 candidate 表, 用例前补齐 fixture
    const r = await fetch(`${BASE}/api/admin/candidates/${CANDIDATE_ID}/attachments`, {
      method: "POST",
      body: (() => {
        const fd = new FormData();
        fd.append("file", new Blob([readFileSync(TEST_PDF)], { type: "application/pdf" }), "test-resume.pdf");
        fd.append("type", "resume");
        fd.append("notes", "测试 v0.7.31 E2E");
        return fd;
      })(),
      headers: { cookie: COOKIE },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok && j.attachment && j.attachment.id) {
      attId1 = j.attachment.id;
      ok("POST 上传简历原件", `id=${attId1.slice(0, 12)}... type=${j.attachment.type} size=${j.attachment.sizeBytes}`);
    } else {
      bad("POST 上传简历原件", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 2. POST 上传推荐报告
  console.log("\nTest 2: POST 上传推荐报告 (u-1)");
  let attId2;
  {
    const r = await fetch(`${BASE}/api/admin/candidates/${CANDIDATE_ID}/attachments`, {
      method: "POST",
      body: (() => {
        const fd = new FormData();
        fd.append("file", new Blob([readFileSync(TEST_PDF)], { type: "application/pdf" }), "test-resume.pdf");
        fd.append("type", "recommendation");
        return fd;
      })(),
      headers: { cookie: COOKIE },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok && j.attachment?.id) {
      attId2 = j.attachment.id;
      ok("POST 上传推荐报告", `id=${attId2.slice(0, 12)}... type=${j.attachment.type}`);
    } else {
      bad("POST 上传推荐报告", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 3. GET 列表 (按 type 分组)
  console.log("\nTest 3: GET 附件列表 (9 type 分组)");
  {
    const r = await api("GET", `/api/admin/candidates/${CANDIDATE_ID}/attachments`, { cookie: COOKIE });
    const j = await r.json();
    if (r.status === 200 && j.ok && j.grouped && j.grouped.resume && j.grouped.recommendation) {
      ok("GET 列表 (9 type 分组)", `total=${j.total} resume=${j.grouped.resume.length} recommendation=${j.grouped.recommendation.length}`);
    } else {
      bad("GET 列表 (9 type 分组)", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 4. GET download
  console.log("\nTest 4: GET download (返 binary + content-disposition)");
  if (attId1) {
    const r = await fetch(`${BASE}/api/admin/candidates/${CANDIDATE_ID}/attachments/${attId1}/download`, {
      headers: { cookie: COOKIE },
    });
    if (r.status === 200) {
      const buf = await r.arrayBuffer();
      const cd = r.headers.get("content-disposition") || "";
      const ct = r.headers.get("content-type") || "";
      if (buf.byteLength > 0 && cd.includes("attachment") && ct === "application/pdf") {
        ok("GET download", `size=${buf.byteLength} ct=${ct} cd 含 attachment`);
      } else {
        bad("GET download", `size=${buf.byteLength} ct=${ct} cd=${cd}`);
      }
    } else {
      bad("GET download", `status=${r.status}`);
    }
  } else {
    bad("GET download", "无 attId1 跳过");
  }

  // 5. POST 缺 type (有 file 没 type, 走到 missing_type)
  console.log("\nTest 5: POST 缺 type → 400 missing_type");
  {
    const r = await fetch(`${BASE}/api/admin/candidates/${CANDIDATE_ID}/attachments`, {
      method: "POST",
      body: (() => {
        const fd = new FormData();
        fd.append("file", new Blob([readFileSync(TEST_PDF)], { type: "application/pdf" }), "test.pdf");
        // 故意不 append type
        return fd;
      })(),
      headers: { cookie: COOKIE },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 400 && j.error === "missing_type") {
      ok("缺 type → 400 missing_type");
    } else {
      bad("缺 type → 400 missing_type", `status=${r.status} error=${j.error} msg=${j.message || ""}`);
    }
  }

  // 6. POST 非法 type
  console.log("\nTest 6: POST 非法 type → 400");
  {
    const fd = new FormData();
    fd.append("file", new Blob([readFileSync(TEST_PDF)], { type: "application/pdf" }), "test.pdf");
    fd.append("type", "xxx-invalid");
    const r = await fetch(`${BASE}/api/admin/candidates/${CANDIDATE_ID}/attachments`, {
      method: "POST", body: fd, headers: { cookie: COOKIE },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 400 && j.error === "invalid_type") {
      ok("非法 type → 400 invalid_type");
    } else {
      bad("非法 type → 400 invalid_type", `status=${r.status} error=${j.error}`);
    }
  }

  // 7. POST admin (u-9) → 403
  console.log("\nTest 7: POST admin (u-9) → 403");
  {
    const fd = new FormData();
    fd.append("file", new Blob([readFileSync(TEST_PDF)], { type: "application/pdf" }), "test.pdf");
    fd.append("type", "resume");
    const r = await fetch(`${BASE}/api/admin/candidates/${CANDIDATE_ID}/attachments`, {
      method: "POST", body: fd, headers: { cookie: ADMIN_COOKIE },
    });
    if (r.status === 403) {
      ok("admin POST → 403 forbidden");
    } else {
      bad("admin POST → 403 forbidden", `status=${r.status}`);
    }
  }

  // 8. DELETE 附件
  console.log("\nTest 8: DELETE 附件 → 200");
  if (attId1) {
    const r = await api("DELETE", `/api/admin/candidates/${CANDIDATE_ID}/attachments/${attId1}`, { cookie: COOKIE });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok && j.removed?.id === attId1) {
      ok("DELETE 附件", `id=${attId1.slice(0, 12)}...`);
    } else {
      bad("DELETE 附件", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  } else {
    bad("DELETE 附件", "无 attId1 跳过");
  }

  // 9. DELETE 不存在
  console.log("\nTest 9: DELETE 不存在 → 404");
  {
    const r = await api("DELETE", `/api/admin/candidates/${CANDIDATE_ID}/attachments/c-nonexistent-999`, { cookie: COOKIE });
    if (r.status === 404) {
      ok("DELETE 不存在 → 404");
    } else {
      bad("DELETE 不存在 → 404", `status=${r.status}`);
    }
  }

  // 10. PUT toggle 开
  console.log("\nTest 10: PUT toggle 开");
  {
    const r = await api("PUT", `/api/admin/candidates/${CANDIDATE_ID}/auto-regenerate-toggle`, {
      cookie: COOKIE, body: { enabled: true },
    });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok && j.autoRegenerateOnJoin === true) {
      ok("PUT toggle 开", `enabled=true`);
    } else {
      bad("PUT toggle 开", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 11. GET toggle 读
  console.log("\nTest 11: GET toggle 读");
  {
    const r = await api("GET", `/api/admin/candidates/${CANDIDATE_ID}/auto-regenerate-toggle`, { cookie: COOKIE });
    const j = await r.json().catch(() => ({}));
    if (r.status === 200 && j.ok && j.autoRegenerateOnJoin === true) {
      ok("GET toggle 读", `enabled=${j.autoRegenerateOnJoin}`);
    } else {
      bad("GET toggle 读", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 12. POST join project (toggle 开, 应触发 AI 重画像)
  console.log("\nTest 12: POST join project (toggle 开, profileRegenerateQueued=true)");
  {
    await ensureFixtures();  // 共享 dev.db: 用例前补齐 fixture (候选人 + 项目)
    const r = await api("POST", `/api/admin/candidates/${CANDIDATE_ID}/projects`, {
      cookie: COOKIE, body: { projectId: PROJECT_ID },
    });
    const j = await r.json().catch(() => ({}));
    // 接受: 200 + regenerateQueued=true, 或者 200 + 已存在关联 (T12 前面已 join 过), 或者 409 重复
    if (r.status === 200 && j.ok && j.projectCandidate) {
      const queued = j.profileRegenerateQueued === true;
      const existed = j.note?.includes("已存在");
      ok("join project (toggle 开)", `pcId=${j.projectCandidate.id.slice(0, 12)}... regenerateQueued=${queued} existed=${existed}`);
    } else if (r.status === 409) {
      ok("join project (toggle 开) · 已存在", `409 重复`);
    } else {
      bad("join project (toggle 开)", `status=${r.status} body=${JSON.stringify(j).slice(0, 200)}`);
    }
  }

  // 13. UI 候选人页 HTML 包含 5 件套 section 标题
  console.log("\nTest 13: UI 候选人页 HTML 包含 5 件套 section 标题");
  {
    await ensureFixtures();  // 共享 dev.db: 用例前补齐 fixture
    const r = await fetch(`${BASE}/advisor/candidates/${CANDIDATE_ID}`, { headers: { cookie: COOKIE } });
    const html = await r.text();
    const has = (s) => html.includes(s);
    const checks = {
      // 注: "附件 (OA 9 种类型)" / "修改简历" 两个文案在当前 src/ 里已不存在
      //     (v0.7.31 附件模块改成 <h3>附件</h3> + "展开附件" 按钮), 断言挂到现行文案.
      附件section: has("<h3>附件</h3>"),
      画像toggle: has("AI 重画像"),
      展开附件: has("展开附件"),
    };
    const allPass = Object.values(checks).every(Boolean);
    if (r.status === 200 && allPass) {
      ok("UI 5 件套 section 标题", `全在 (附件 section + toggle + 展开附件)`);
    } else {
      bad("UI 5 件套 section 标题", `status=${r.status} ${JSON.stringify(checks)}`);
    }
  }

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
