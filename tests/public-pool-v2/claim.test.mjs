// AI Hunter · P2 #9 公共池 v2 (认领 + 总览 + 飞书通知) e2e 测试 (v0.8.43 新增)
//
// 测试目标:
//   1. /api/public-pool/candidates/[id]/claim: 改 ownerId + 飞书通知
//   2. /api/public-pool/stats: 统计返 total + claimRate
//   3. /advisor/public-pool: 列表 + "认领" 按钮 (UI 升级)
//   4. /public-pool: 新总览页 (admin/boss 视角, 4 大统计 + Top 10 + 角色分布)
//   5. sidebar 入口: boss/admin 加 "公共池总览"

import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ADMIN_PHONE, ADMIN_PASSWORD } from "../../scripts/load-admin-cred.mjs";

// 3000 端口被另一款应用 (SimplexAI static-host) 占用, 本项目 dev server 在 3001
const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const ROOT = resolve(import.meta.dirname, "../..");

let pass = 0, fail = 0;
const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (ok) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name}\n    ${detail}`); }
}

async function login(phone = ADMIN_PHONE, password = ADMIN_PASSWORD) {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone, password }),
  });
  if (!res.ok) throw new Error(`login failed: HTTP ${res.status}`);
  return res.headers.get("set-cookie").split(";")[0];
}

// ============== 1. 静态文件 ==============
console.log("\n[1] 静态文件存在性");
try {
  const claim = readFileSync(join(ROOT, "src/app/api/public-pool/candidates/[id]/claim/route.ts"), "utf-8");
  record("claim API 存在", /export async function POST/.test(claim), "POST 缺失");
  record("claim admin/finance 拒", /admin.*finance[\s\S]*role_forbidden/.test(claim), "admin 拒绝缺失");
  record("claim 改 ownerId", /ownerId: user\.id/.test(claim), "ownerId 改写缺失");
  record("claim 记录 originalOwnerId", /originalOwnerId[\s\S]*candidate\.ownerId/.test(claim), "originalOwner 记录缺失");
  record("claim 409 already_mine", /already_mine[\s\S]*409/.test(claim), "409 兜底缺失");
  record("claim 推飞书 sendNotifyCard", /sendNotifyCard/.test(claim), "飞书推送缺失");
  record("claim fire-and-forget 飞书", /\.catch\(\(e\) =>\s*console\.warn/.test(claim), "fire-and-forget 缺失");
  record("claim 二次认领 notified 字段", /wasClaimed/.test(claim), "二次认领逻辑缺失");

  const client = readFileSync(join(ROOT, "src/app/advisor/public-pool/PublicPoolClient.tsx"), "utf-8");
  record("PublicPoolClient 有 handleClaim", /handleClaim/.test(client), "handleClaim 缺失");
  record("PublicPoolClient 调 /claim API", /\/api\/public-pool\/candidates\/.*claim/.test(client), "claim API 调用缺失");
  record("PublicPoolClient 认领按钮", /认领.*title=.*认领到您的名下/.test(client) || />\s*认领\s*</.test(client), "认领按钮 UI 缺失");

  // 2026-12-15 多角色优化: /public-pool 总览页并入 /advisor/public-pool (统计就在顾问端页内),
  // 旧地址改 307 跳转; 菜单里重复的「公共池总览」删除, 公共人才库对 admin 开放
  const overview = readFileSync(join(ROOT, "src/app/public-pool/page.tsx"), "utf-8");
  record("/public-pool 并入公共人才库 (307 跳转)", /redirect\("\/advisor\/public-pool"\)/.test(overview), "跳转缺失");

  // 侧边栏菜单自 S2 起统一走 src/components/nav-config.ts (navForRole 单一真值源),
  // AppShell.tsx 只负责渲染, 不再内嵌菜单项 —— 所以入口断言读 nav-config.ts
  const navConfig = readFileSync(join(ROOT, "src/components/nav-config.ts"), "utf-8");
  record(
    "sidebar 公共人才库对 admin 开放",
    /label:\s*"公共人才库"[\s\S]*?href:\s*"\/advisor\/public-pool"[\s\S]*?roles:\s*\[[^\]]*"admin"[^\]]*\]/.test(navConfig),
    "admin 入口缺失 (nav-config.ts)"
  );
  record(
    "sidebar 不再有重复的 公共池总览",
    !/label:\s*"公共池总览"/.test(navConfig),
    "仍有重复入口 (nav-config.ts)"
  );
} catch (e) {
  record("静态文件读", false, e.message);
}

// ============== 2. 端到端 (需 dev server) ==============
console.log("\n[2] 端到端 (需 dev server)");
if (process.env.SKIP_E2E === "1") {
  console.log("  SKIP_E2E=1 跳过");
} else {
  try {
    const health = await fetch(`${BASE}/api/health`).catch(() => null);
    if (!health || !health.ok) {
      console.log("  SKIP: dev server 未启动");
    } else {
      const cookie = await login();

      // /api/public-pool/stats
      const statsRes = await fetch(`${BASE}/api/public-pool/stats`, { headers: { Cookie: cookie } });
      record("GET /api/public-pool/stats 200", statsRes.ok, `HTTP ${statsRes.status}`);
      const statsJson = await statsRes.json();
      record("stats 返 totalCandidates", typeof statsJson.totalCandidates === "number", "totalCandidates 缺失");
      record("stats 返 claimedCandidates", typeof statsJson.claimedCandidates === "number", "claimedCandidates 缺失");
      record("stats 返 claimTopOwners (数组)", Array.isArray(statsJson.claimTopOwners || statsJson.topOwners), "topOwners 缺失");

      // /api/public-pool/candidates
      const cRes = await fetch(`${BASE}/api/public-pool/candidates`, { headers: { Cookie: cookie } });
      record("GET /api/public-pool/candidates 200", cRes.ok, `HTTP ${cRes.status}`);
      const cJson = await cRes.json();
      record("candidates 返 items (数组)", Array.isArray(cJson.candidates), "candidates 数组缺失");

      // /advisor/public-pool UI
      const uiRes = await fetch(`${BASE}/advisor/public-pool`, { headers: { Cookie: cookie } });
      record("GET /advisor/public-pool 200", uiRes.ok, `HTTP ${uiRes.status}`);
      const uiHtml = await uiRes.text();
      record("UI 含 公共人才库 标题", uiHtml.includes("公共人才库") || uiHtml.includes("公共池"), "标题缺失");

      // /public-pool UI (新总览页)
      const ovRes = await fetch(`${BASE}/public-pool`, { headers: { Cookie: cookie } });
      record("GET /public-pool 200", ovRes.ok, `HTTP ${ovRes.status}`);
      const ovHtml = await ovRes.text();
      record("总览页 含 公共人才库 · 总览", ovHtml.includes("公共人才库 · 总览") || ovHtml.includes("总览"), "总览标题缺失");
      record("总览页 不含 emoji (维护者铁律)", !/[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]/u.test(ovHtml.split("公共人才库 · 总览")[1]?.split("</h1>")[0] || ""), "emoji 还在");

      // claim 鉴权: 未登录
      const noAuth = await fetch(`${BASE}/api/public-pool/candidates/cand-cross-ws-e2e/claim`, { method: "POST" });
      record("未登录 claim 401/302", noAuth.status === 401 || [302, 307].includes(noAuth.status), `HTTP ${noAuth.status}`);

      // claim 实际跑 (admin 不能认领, 但可以测 403)
      // 注意: 当前用户 u-9 是 admin, 应该返 403
      const adminClaim = await fetch(`${BASE}/api/public-pool/candidates/cand-cross-ws-e2e/claim`, {
        method: "POST",
        headers: { Cookie: cookie },
      });
      record("admin claim 403", adminClaim.status === 403, `HTTP ${adminClaim.status}`);

      // 用 advisor 账号 (u-1 李顾问) 跑实际认领
      // 先创建 advisor session
      // 但 seed 没设 advisor 密码, 跳过实际 claim, 只验 API 签名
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
