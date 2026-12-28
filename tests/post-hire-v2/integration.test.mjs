// AI Hunter · P1-8 入职跟进 e2e 测试 (v0.8.43 新增)
//
// 测试目标:
//   1. /api/post-hire/candidates: 拉真 ProjectCandidate (stage=hired/onJob/placed)
//   2. /api/cron/post-hire-reminders: X-Cron-Secret 鉴权 + 跑批
//   3. /lib/post-hire-risk-alerts.ts: 异常告警 3 类
//   4. /post-hire 页面: 改接真数据 + 去 emoji

import { strict as assert } from "node:assert";
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { ADMIN_PHONE, ADMIN_PASSWORD } from "../../scripts/load-admin-cred.mjs";

// 3000 端口被另一款应用 (SimplexAI static-host) 占用, 本项目 dev server 在 3001
const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const ROOT = resolve(import.meta.dirname, "../..");

/**
 * 取 cron 鉴权用的 CRON_SECRET (dev server 读的是仓库 .env.local 那份)。
 * 优先级: 进程 env → 仓库 .env.local → ~/.ai-hunter/.env
 * (值不打印, 只用于请求头)
 */
function resolveCronSecret() {
  if (process.env.CRON_SECRET) return process.env.CRON_SECRET;
  const candidates = [
    join(ROOT, ".env.local"),
    join(homedir(), ".ai-hunter", ".env"),
  ];
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    const m = readFileSync(p, "utf-8").match(/^CRON_SECRET=(.*)$/m);
    if (m && m[1].trim()) return m[1].trim();
  }
  return "";
}

let pass = 0, fail = 0;
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n    ${detail}`); }
}

async function login() {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: ADMIN_PHONE, password: ADMIN_PASSWORD }),
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new Error(`login 失败: HTTP ${res.status} ${JSON.stringify(j)}`);
  }
  return res.headers.get("set-cookie").split(";")[0];
}

// ============== 1. 静态文件 ==============
console.log("\n[1] 静态文件存在性");
try {
  const page = readFileSync(join(ROOT, "src/app/post-hire/page.tsx"), "utf-8");
  record("page.tsx 用 useEffect 拉真数据", /useEffect[\s\S]*fetch\(["']\/api\/post-hire\/candidate/.test(page), "useEffect+fetch 缺失");
  record("page.tsx 不再用 CANDIDATES", !/CANDIDATES\s*,\s*type\s+Candidate/.test(page), "CANDIDATES mock 还在");
  record("page.tsx 无 emoji", !/[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]/u.test(page), "emoji 还在");
  record("page.tsx 渲染 pcId 作为 key", /key=\{c\.pcId\}/.test(page), "pcId key 缺失");
  record("page.tsx 显示顾问 + 负责人", /顾问:|负责人:/.test(page), "顾问/负责人 缺失");
  record("page.tsx 状态徽章 trial/converted/pending", /STATUS_COLOR[\s\S]*试用期中[\s\S]*已转正[\s\S]*待回访/.test(page), "状态映射缺失");

  const candidatesApi = readFileSync(join(ROOT, "src/app/api/post-hire/candidates/route.ts"), "utf-8");
  record("candidates API 存在", /export async function GET/.test(candidatesApi), "GET 缺失");
  record("candidates API 查 hired/onJob/placed", /stage[\s\S]*hired[\s\S]*onJob[\s\S]*placed/.test(candidatesApi), "stage 过滤缺失");
  record("candidates API 推断 hireDate", /inferHireDateFromEvent/.test(candidatesApi), "hireDate 推断缺失");
  record("candidates API 算 monthsEmployed", /monthsEmployed/.test(candidatesApi), "monthsEmployed 缺失");
  record("candidates API 拉 recentComms (last feedback)", /lastCommByCand/.test(candidatesApi), "lastComm 缺失");
  record("candidates API byStatus 分组", /byStatus/.test(candidatesApi), "byStatus 缺失");

  const cron = readFileSync(join(ROOT, "src/app/api/cron/post-hire-reminders/route.ts"), "utf-8");
  record("cron API 存在", /export async function POST/.test(cron), "POST 缺失");
  record("cron X-Cron-Secret 鉴权", /x-cron-secret[\s\S]*CRON_SECRET/.test(cron), "鉴权缺失");
  record("cron 503 if CRON_SECRET missing", /cron_secret_not_configured[\s\S]*503/.test(cron), "503 兜底缺失");
  record("cron 401 if secret mismatch", /unauthorized[\s\S]*401/.test(cron), "401 兜底缺失");
  record("cron 调 runPostHireReminders", /runPostHireReminders/.test(cron), "跑批调用缺失");
  record("cron 调 runPostHireRiskAlerts", /runPostHireRiskAlerts/.test(cron), "风险告警调用缺失");

  const alerts = readFileSync(join(ROOT, "src/lib/post-hire-risk-alerts.ts"), "utf-8");
  record("risk-alerts 库 3 类告警", /no_feedback_30d[\s\S]*no_checkin_90d[\s\S]*no_conversion_180d/.test(alerts), "3 类告警缺失");
  record("risk-alerts 3 个 severity (medium/high/critical)", /medium[\s\S]*high[\s\S]*critical/.test(alerts), "severity 缺失");
  record("risk-alerts 推断 hireDate from stageEvent", /inferHireDate[\s\S]*hired.*onJob.*placed/.test(alerts), "hireDate 推断缺失");
  record("risk-alerts 推飞书 (sendNotifyCard)", /sendNotifyCard/.test(alerts), "飞书推送缺失");
  record("risk-alerts critical 加维护者", /severity === "critical"[\s\S]*boss/.test(alerts), "维护者 escalation 缺失");
  record("risk-alerts 优雅缺凭证 (不抛)", /FEISHU_BOSS_OPEN_ID.*placeholder/.test(alerts) || /filter\(.*openId.*startsWith.*placeholder\)/.test(alerts), "缺凭证兜底缺失");
} catch (e) {
  record("静态文件读", false, e.message);
}

// ============== 2. middleware 排除 cron 端点 ==============
console.log("\n[2] middleware cron 排除");
try {
  const mw = readFileSync(join(ROOT, "src/middleware.ts"), "utf-8");
  record("middleware 排除 /api/cron/", /api\/cron\//.test(mw), "matcher 排除缺失");
} catch (e) {
  record("middleware 读", false, e.message);
}

// ============== 3. 端到端 (需 dev server) ==============
console.log("\n[3] 端到端 (需 dev server)");
if (process.env.SKIP_E2E === "1") {
  console.log("  SKIP_E2E=1 跳过");
} else {
  try {
    const health = await fetch(`${BASE}/api/health`).catch(() => null);
    if (!health || !health.ok) {
      console.log("  SKIP: dev server 未启动");
    } else {
      const cookie = await login();

      // GET /api/post-hire/candidates
      const cRes = await fetch(`${BASE}/api/post-hire/candidates`, { headers: { Cookie: cookie } });
      record("GET /api/post-hire/candidates 200", cRes.ok, `HTTP ${cRes.status}`);
      const cJson = await cRes.json();
      record("candidates 返 ok + items", cJson.ok && Array.isArray(cJson.items), JSON.stringify(cJson).slice(0, 200));
      record("candidates 返 byStatus", cJson.byStatus && typeof cJson.byStatus.total === "number", "byStatus 缺失");
      if (cJson.items && cJson.items.length > 0) {
        const c0 = cJson.items[0];
        record("candidates items 含 monthsEmployed", typeof c0.monthsEmployed === "number", "monthsEmployed 缺失");
        record("candidates items 含 projectTitle", typeof c0.projectTitle === "string", "projectTitle 缺失");
        record("candidates items 含 status", ["试用期中", "已转正", "待回访"].includes(c0.status), `status 异常: ${c0.status}`);
      } else {
        console.log("    [NOTE] candidates 返空, 跳过 items 详细检查");
      }

      // GET cron (健康检查)
      const cronHealth = await fetch(`${BASE}/api/cron/post-hire-reminders`, {
        headers: { "x-cron-secret": "test" },
      });
      record("GET cron 健康检查 401 if secret 错", cronHealth.status === 401, `HTTP ${cronHealth.status}`);

      // POST cron (实际跑批) - 用 dev 环境 CRON_SECRET
      // 2026-11-26: CRON_SECRET 已轮换, 不再硬编码明文兜底
      //   未设置时该 e2e 会拿 401 失败 (fail-closed)
      //   值从 .env.local / ~/.ai-hunter/.env 读, 不打印
      const cronSecret = resolveCronSecret();
      const cronRun = await fetch(`${BASE}/api/cron/post-hire-reminders`, {
        method: "POST",
        headers: { "x-cron-secret": cronSecret },
      });
      record("POST cron 鉴权 ok", cronRun.ok || cronRun.status === 503, `HTTP ${cronRun.status}`);
      const cronJson = await cronRun.json();
      record("cron 返 ok + reminders + alerts", cronJson.ok && cronJson.reminders && cronJson.alerts, JSON.stringify(cronJson).slice(0, 200));

      // UI 页面
      const uiRes = await fetch(`${BASE}/post-hire`, { headers: { Cookie: cookie } });
      record("GET /post-hire 200", uiRes.ok, `HTTP ${uiRes.status}`);
      const uiHtml = await uiRes.text();
      record("UI 含 '入职跟进'", uiHtml.includes("入职跟进"), "标题缺失");
      record("UI post-hire 区域不含 emoji (排除 AppShell 共享 emoji)", !/[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]/u.test(uiHtml.split("入职跟进 · 话术生成")[1]?.split("</h1>")[0] || ""), "emoji 还在");
    }
  } catch (e) {
    record("e2e 流程", false, e.message);
  }
}

// ============== 总结 ==============
console.log(`\n=== ${pass} pass, ${fail} fail ===`);
if (fail > 0) {
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  [FAIL] ${r.name}: ${r.detail}`);
  }
  process.exit(1);
}
process.exit(0);
