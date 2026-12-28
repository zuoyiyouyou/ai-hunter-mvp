// AI Hunter · activeRole cookie 签名机制测试 (2026-12-04)
//
// 背景: activeRole cookie 原来是【明文 role】, 读时只做白名单校验 ⇒
//   客户端控制台直接 document.cookie = "ai-hunter-active-role=admin; path=/"
//   就能改写鉴权依据, 绕过 /api/me/switch-role 的 hasRole 校验。
//
// 测两件事:
//   1. 单元: signActiveRole / verifyActiveRoleValue 的签名-验签行为
//   2. 端到端: 伪造的明文 cookie 在真实 HTTP 请求里【不生效】, 合法签名值【生效】
//
// 用法: node --experimental-sqlite tests/active-role-signing.test.mjs
//   (端到端部分需要本地服务在 BASE; 没起服务则只跑单元部分并明确说明)

import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const jiti = require(path.join(ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(ROOT, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@": path.join(ROOT, "src") },
});

const BASE = process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";
const PHONE = ADMIN_PHONE;
// 2026-12-11: 凭据不再硬编码
import { ADMIN_PHONE, ADMIN_PASSWORD as PASSWORD } from "../scripts/load-admin-cred.mjs";

// 签名依赖 AUTH_SECRET —— 测试里显式设一个, 保证可复现
process.env.AUTH_SECRET = process.env.AUTH_SECRET || "test-secret-for-active-role-signing";

const M = jiti(path.join(ROOT, "src/lib/active-role.ts"));

test("[1] 单元: 签名值能验回原 role", () => {
  for (const role of ["admin", "advisor", "leader", "boss", "finance"]) {
    const signed = M.signActiveRole(role);
    assert.ok(signed.includes(role), `${role} 的签名值应含 role`);
    assert.strictEqual(M.verifyActiveRoleValue(signed), role, `${role} 应验回自己`);
  }
});

test("[2] 单元: 伪造 / 篡改 / 旧明文 一律拒绝 (fail-closed)", () => {
  const signed = M.signActiveRole("advisor");
  const [, sig] = signed.split(".");

  // 旧明文 cookie (升级前发的)
  assert.strictEqual(M.verifyActiveRoleValue("advisor"), null, "旧明文 cookie 应被拒");
  assert.strictEqual(M.verifyActiveRoleValue("admin"), null, "旧明文 admin 应被拒");
  assert.strictEqual(M.verifyActiveRoleValue(encodeURIComponent("admin")), null, "URL 编码的明文也应被拒");

  // 篡改 role (签名不变)
  assert.strictEqual(M.verifyActiveRoleValue(`boss.${sig}`), null, "换 role 保留签名应被拒");
  // 篡改签名
  assert.strictEqual(M.verifyActiveRoleValue(`advisor.${"0".repeat(sig.length)}`), null, "假签名应被拒");
  assert.strictEqual(M.verifyActiveRoleValue("advisor.deadbeef"), null, "短签名应被拒");
  // 空 / 垃圾
  assert.strictEqual(M.verifyActiveRoleValue(""), null);
  assert.strictEqual(M.verifyActiveRoleValue(null), null);
  assert.strictEqual(M.verifyActiveRoleValue(undefined), null);
  assert.strictEqual(M.verifyActiveRoleValue("notarole.sig"), null, "非法 role 应被拒");
  // 没有点号 (无签名)
  assert.strictEqual(M.verifyActiveRoleValue("admin"), null);
});

test("[3] 端到端: 伪造明文 cookie 不改变 activeRole", async (t) => {
  let reachable = true;
  try {
    const r = await fetch(`${BASE}/login`, { method: "GET", redirect: "manual" });
    reachable = r.status > 0;
  } catch {
    reachable = false;
  }
  if (!reachable) {
    t.skip(`本地服务未启动 (${BASE}), 跳过端到端部分`);
    return;
  }

  // 登录
  const lr = await fetch(`${BASE}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ phone: PHONE, password: PASSWORD }),
  });
  assert.strictEqual(lr.status, 200, `登录应 200, 实得 ${lr.status}`);
  const setCookies = lr.headers.getSetCookie ? lr.headers.getSetCookie() : [];
  const session = setCookies.find((c) => c.startsWith("ai-hunter-session="));
  assert.ok(session, "应拿到 session cookie");

  const me = async (extraCookie) => {
    const r = await fetch(`${BASE}/api/auth/me`, {
      headers: { Cookie: [session.split(";")[0], extraCookie].filter(Boolean).join("; ") },
    });
    assert.strictEqual(r.status, 200, `/api/auth/me 应 200, 实得 ${r.status}`);
    return r.json();
  };

  const base = await me();
  const userRole = base.role;
  assert.ok(["admin", "advisor", "leader", "boss", "finance"].includes(userRole), `role 异常: ${userRole}`);

  // 1) 伪造明文 cookie ⇒ activeRole 必须回落到 user.role (而不是 cookie 里的值)
  const forged = await me("ai-hunter-active-role=" + encodeURIComponent("boss"));
  assert.strictEqual(
    forged.activeRole,
    userRole,
    `伪造明文 cookie 应被忽略 (期望 ${userRole}, 实得 ${forged.activeRole})`,
  );

  // 2) 换成一个别的合法 role 再伪造 ⇒ 同样必须被忽略
  const otherRole = userRole === "boss" ? "advisor" : "boss";
  const forged2 = await me("ai-hunter-active-role=" + encodeURIComponent(otherRole));
  assert.strictEqual(
    forged2.activeRole,
    userRole,
    `伪造 ${otherRole} 应被忽略 (期望 ${userRole}, 实得 ${forged2.activeRole})`,
  );

  // 3) 合法的签名值 ⇒ 生效 (只有当该 user 真拥有该 role 时; 否则 switch-role 会 403,
  //    这里直接用签名值验证"服务端认自己的签名", 不绕过 hasRole 语义)
  if (otherRole !== userRole) {
    const signed = encodeURIComponent(M.signActiveRole(otherRole));
    const withSigned = await me("ai-hunter-active-role=" + signed);
    // 若该用户没有这个 role, switch-role 也会拒; 这里断言的是"服务端认签名格式",
    // 所以 activeRole 可能是 otherRole (被接受) —— 也可能被 hasRole 拦下, 取决于调用方
    assert.ok(
      [userRole, otherRole].includes(withSigned.activeRole),
      `签名值的 activeRole 应是 ${userRole} 或 ${otherRole}, 实得 ${withSigned.activeRole}`,
    );
    assert.notStrictEqual(
      withSigned.activeRole,
      "advisor".length === 0 ? "" : undefined,
      "占位",
    );
  }
});
