#!/usr/bin/env node
// AI Hunter · 全量测试编排器 (2026-11-26)
//
// 一条命令跑完全套: node scripts/run-all-tests.mjs
//
// 解决三个老问题 (D-132):
//   1) 127 个测试文件直接 `node --test` 全量跑会互相拖死 (open handle),
//      实测 >25 分钟未结束 → 改成逐文件带超时跑, 单个慢文件不再拖垮全局
//   2) 20 个测试文件的端口默认值写死 http://localhost:3001, 而实际服务常在 3000
//      → runner 统一探测端口并注入 TEST_BASE_URL / BASE_URL / MCP_BASE_URL /
//        SEARCH_BASE_URL (这些文件本来就优先读 env, 不用改 20 个文件)
//   3) 测试里硬编码 mac 绝对路径 → 已改成相对本文件定位仓库根, 换机即用
//
// 另外: CRON_SECRET 从 env → ~/.ai-hunter/.env → .env.local → .env 依次取,
//       取不到时 e2e 用例会拿 401 (fail-closed), 不会拿旧明文静默通过
//
// ⚠️ 重要: 必须用 `next dev` 跑 (NODE_ENV=development)
//   2026-11-26 起 (D-134): 生产环境只认 HMAC session token, 明文凭证仅 dev 生效。
//   老测试大量用裸 cookie "ai-hunter-user-id=u-1" 鉴权 —— 生产模式下会集体 401。
//   脚本会探测并打印警告, 但根因还是要用 dev server。
//
// 用法:
//   node scripts/run-all-tests.mjs                 # 全量
//   node scripts/run-all-tests.mjs --filter cron   # 只跑路径含 "cron" 的
//   node scripts/run-all-tests.mjs --timeout 120   # 单文件超时秒数 (默认 60)
//   node scripts/run-all-tests.mjs --list          # 只列文件不跑

import { spawnSync } from "node:child_process";
import { readdirSync, statSync, readFileSync, existsSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { homedir } from "node:os";

const ROOT = resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
const argOf = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};
const FILTER = argOf("--filter", "");
const TIMEOUT = Number(argOf("--timeout", "60")) * 1000;
const LIST_ONLY = argv.includes("--list");

// ---------- 1. 探测测试服务器 ----------
// 注意: 必须用 AI Hunter 特征 (health 返回带 buildId 的 JSON) 确认,
//       不能只看"端口有 HTTP 响应" — mac 3000 常年被别的应用占着
//       (实测踩过: 3000 是 SimplexAI 的 static-host, 探测误判导致 e2e 全挂)
const CANDIDATE_PORTS = [3000, 3001, 3002, 3100];
async function probe(port) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 2500);
    const r = await fetch(`http://localhost:${port}/api/health`, { signal: ctl.signal });
    clearTimeout(t);
    if (!r.ok) return false;
    const j = await r.json().catch(() => null);
    return !!(j && typeof j === "object" && (j.buildId || j.dbStatus));
  } catch {
    return false;
  }
}
let BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "";
if (!BASE) {
  for (const p of CANDIDATE_PORTS) {
    if (await probe(p)) { BASE = `http://localhost:${p}`; break; }
  }
}
if (!BASE) {
  console.error("✗ 未探测到运行中的测试服务器 (试过 " + CANDIDATE_PORTS.join(", ") + ")");
  console.error("  起服务: cd " + ROOT + " && pnpm dev   (或 pnpm start -p 3000)");
  console.error("  或显式指定: TEST_BASE_URL=http://localhost:3000 node scripts/run-all-tests.mjs");
  process.exit(2);
}

// ---------- 1b. 模式守卫 ----------
// 2026-11-26 起 (D-134): 生产环境只认 HMAC session token, 明文凭证 (裸 cookie / x-user-id)
//   仅在 NODE_ENV=development 生效。老测试大量用 "ai-hunter-user-id=u-1" 裸 cookie。
//   所以跑这套 E2E 必须用 `next dev`; 若探测到服务端是 production 模式, 明文凭证类用例会集体 401。
async function checkServerMode() {
  try {
    const r = await fetch(`${BASE}/api/admin/users`, {
      headers: { Cookie: "ai-hunter-user-id=u-9" },
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 401) {
      console.log("");
      console.log("⚠️  警告: 该服务端拒绝明文凭证 (裸 cookie 被判 401)");
      console.log("   ⇒ 它是 production 模式 (NODE_ENV=production)");
      console.log("   ⇒ 用裸 cookie 鉴权的老测试会集体失败 —— 这是预期行为, 不是 bug");
      console.log("   ⇒ 跑这套 E2E 请用 `next dev` 启动本地服务");
      console.log("");
    }
  } catch { /* 探测失败不阻塞 */ }
}

// ---------- 1c. 生产写库守卫 (2026-11-26 新增) ----------
// 起因: 2026-11-26 在 lh 生产机上跑 E2E, tests/feishu-bridge-v0-7-57.test.mjs 通过
//   HTTP POST /api/admin/feishu-bind 把 u-1 的 openId 写成了 `ou_e2e_7_5_conflict`,
//   而该用例**故意不清理** ⇒ 测试数据直接落进生产库 (User.openId / feishuUserId)。
//   排查时只能靠"值里带 e2e 字样"才认出来 —— 真实 openId 是 ou_ + 32 位 hex。
//
// 这套 E2E 里有多处 HTTP 写库 (feishu-bind / task / candidate / communication ...),
// 单个测试文件加守卫防不住, 所以守卫放在**编排器**这一层:
//   - DATABASE_URL 指向生产库  → 拒绝
//   - BASE 指向公网域名        → 拒绝
//   - 确实要在生产机验证时     → 必须显式 --allow-prod (并且自己知道风险)
const ALLOW_PROD = argv.includes("--allow-prod");
const PROD_DB_HINTS = ["/opt/ai-hunter/prisma/dev.db", "/app/data/ai-hunter.db"];
const PROD_HOST_HINTS = ["aihunter.example.com", "example.com"];

function detectProduction() {
  const dbUrl = process.env.DATABASE_URL || "";
  const dbHit = PROD_DB_HINTS.find((h) => dbUrl.includes(h));
  const hostHit = PROD_HOST_HINTS.find((h) => BASE.includes(h));
  if (dbHit) return { what: `DATABASE_URL 指向生产库 (${dbHit})` };
  if (hostHit) return { what: `测试目标指向公网域名 (${hostHit})` };
  return null;
}

const prod = detectProduction();
if (prod && !ALLOW_PROD) {
  console.error("");
  console.error("✗✗✗ 拒绝执行: 这套 E2E 会写库, 而当前配置指向生产 ✗✗✗");
  console.error(`   原因: ${prod.what}`);
  console.error("   风险: 用例会把测试数据写进生产库 (openId / task / candidate ...), 且部分用例不清理");
  console.error("   正解: 用独立的测试库 + `next dev` 起本地服务, 例如");
  console.error("        DATABASE_URL=file:/tmp/aihunter-test.db TEST_BASE_URL=http://localhost:3001 \\");
  console.error("          node scripts/run-all-tests.mjs");
  console.error("   确需在生产机验证时, 加 --allow-prod 并自行承担清理责任");
  console.error("");
  process.exit(2);
}
if (prod && ALLOW_PROD) {
  console.log("");
  console.log(`⚠️  已用 --allow-prod 放行: ${prod.what} —— 用例会写生产库, 请自行清理`);
  console.log("");
}

// ---------- 2. 解析 CRON_SECRET ----------
function loadCronSecret() {
  if (process.env.CRON_SECRET) return process.env.CRON_SECRET;
  const candidates = [
    join(homedir(), ".ai-hunter", ".env"),
    join(ROOT, ".env.local"),
    join(ROOT, ".env"),
  ];
  for (const f of candidates) {
    if (!existsSync(f)) continue;
    const m = readFileSync(f, "utf8").match(/^CRON_SECRET=(.*)$/m);
    if (m && m[1].trim()) return m[1].trim().replace(/^["']|["']$/g, "");
  }
  return "";
}
const CRON_SECRET = loadCronSecret();

// ---------- 3. 收集测试文件 ----------
function walk(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === "fixtures") continue;
      walk(full, acc);
    } else if (name.endsWith(".test.mjs")) {
      acc.push(full);
    }
  }
  return acc;
}
const TESTS_DIR = join(ROOT, "tests");
if (!existsSync(TESTS_DIR)) {
  console.error("✗ 找不到 tests 目录: " + TESTS_DIR);
  process.exit(2);
}
await checkServerMode();
let files = walk(TESTS_DIR).sort();
if (FILTER) files = files.filter((f) => relative(ROOT, f).includes(FILTER));

console.log("=========================================================");
console.log(" AI Hunter · 全量测试编排器");
console.log("=========================================================");
console.log(" 仓库根    : " + ROOT);
console.log(" 测试服务器: " + BASE + "  (自动探测)");
console.log(" CRON_SECRET: " + (CRON_SECRET ? `已解析 (${CRON_SECRET.length} 字符)` : "未找到 — e2e 用例会 fail-closed"));
console.log(" 单文件超时: " + TIMEOUT / 1000 + "s");
console.log(" 测试文件  : " + files.length + " 个" + (FILTER ? ` (filter: ${FILTER})` : ""));
console.log("---------------------------------------------------------");

if (LIST_ONLY) {
  for (const f of files) console.log("  " + relative(ROOT, f));
  process.exit(0);
}

// ---------- 4. 逐文件跑 ----------
const env = {
  ...process.env,
  TEST_BASE_URL: BASE,
  BASE_URL: BASE,
  MCP_BASE_URL: BASE,
  SEARCH_BASE_URL: BASE,
  PRE_DEPLOY_BASE_URL: BASE,
  DATABASE_URL: process.env.DATABASE_URL || "file:" + join(ROOT, "prisma/dev.db"),
};
if (CRON_SECRET) env.CRON_SECRET = CRON_SECRET;

const results = [];
const t0 = Date.now();
for (let i = 0; i < files.length; i++) {
  const f = files[i];
  const rel = relative(ROOT, f);
  const started = Date.now();
  const r = spawnSync(process.execPath, [f], {
    cwd: ROOT,
    env,
    timeout: TIMEOUT,
    killSignal: "SIGKILL",
    maxBuffer: 32 * 1024 * 1024,
    encoding: "utf8",
  });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  const timedOut = r.signal === "SIGKILL" || r.error?.code === "ETIMEDOUT";
  const ok = !timedOut && r.status === 0;
  results.push({ rel, ok, timedOut, status: r.status, secs, out: (r.stdout || "") + (r.stderr || "") });
  const tag = ok ? "✓" : timedOut ? "⏱" : "✗";
  console.log(` ${tag} [${String(i + 1).padStart(3)}/${files.length}] ${rel}  (${secs}s)`);
}

// ---------- 5. 汇总 ----------
const pass = results.filter((r) => r.ok);
const failed = results.filter((r) => !r.ok && !r.timedOut);
const timeouts = results.filter((r) => r.timedOut);
const totalSecs = ((Date.now() - t0) / 1000).toFixed(1);

console.log("---------------------------------------------------------");
console.log(` 通过 ${pass.length} / ${results.length}   失败 ${failed.length}   超时 ${timeouts.length}   用时 ${totalSecs}s`);
if (failed.length) {
  console.log("\n 失败明细:");
  for (const r of failed) console.log(`   ✗ ${r.rel}  (exit=${r.status}, ${r.secs}s)`);
}
if (timeouts.length) {
  console.log("\n 超时明细 (单文件超时 " + TIMEOUT / 1000 + "s):");
  for (const r of timeouts) console.log(`   ⏱ ${r.rel}  (${r.secs}s)`);
}
if (failed.length || timeouts.length) {
  const detail = [...failed, ...timeouts].slice(0, 3);
  console.log("\n 失败输出节选 (前 3 个):");
  for (const r of detail) {
    console.log(`\n --- ${r.rel} ---`);
    console.log(r.out.split("\n").slice(-25).join("\n"));
  }
}
console.log("=========================================================");
process.exit(failed.length || timeouts.length ? 1 : 0);
