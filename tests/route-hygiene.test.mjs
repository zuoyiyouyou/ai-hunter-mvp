// 路由卫生 + 鉴权快照 回归测试 (2026-12-15)
//
// 背景:
//   1) v0-7-7-admin.test.mjs 直接用 jiti 加载 route.ts 调 handler。route.ts 里有 10 处
//      顶层 `const DEFAULT_WORKSPACE_ID = await resolveDefaultWorkspaceId();` —— jiti(CJS)
//      不支持 TLA, 一 import 就 `ReferenceError: await is not defined`, 整个测试文件起不来。
//      ⇒ 改成 handler 内现查 `(await resolveDefaultWorkspaceId())` (workspace-default 本来就
//        明确"不做进程级缓存"), 与其它 30 个路由写法一致。
//   2) 两个孤立页 /admin/calendar (含 4 个文件) 与 /admin/cron-templates 没有任何入口, 删除。
//   3) v0733 的 A1 偶发 401 (新账号刚登录 /api/auth/me 401): 快照 Map 是模块级变量,
//      Next 下不同 route bundle 的 admin-auth 是不同实例 ⇒ 登录路由 prime 的快照其它路由读不到。
//      改成挂 globalThis 共享; 同时 getSession 的 dev 明文路径也查 DB 状态快照, 离职立即失效。
//
// 运行: node --test tests/route-hygiene.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const SRC = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(SRC, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe("API 路由无顶层 await (jiti 可直接 import)", () => {
  test("src/app/api 下没有任何 route.ts 使用模块级顶层 await", () => {
    const bad = [];
    for (const f of walk(path.join(SRC, "app/api"))) {
      if (!f.endsWith("route.ts")) continue;
      const code = stripComments(readFileSync(f, "utf8"));
      // 只看行首顶层 (不缩进) 的 const/let = await
      if (/^(const|let) \w+ = await /m.test(code)) bad.push(path.relative(SRC, f));
    }
    assert.deepEqual(bad, [], `仍有顶层 await 的 route: ${bad.join(", ")}`);
  });
});

describe("孤立页已删除", () => {
  test("/admin/calendar 与 /admin/cron-templates 页面文件不存在", () => {
    assert.equal(existsSync(path.join(SRC, "app/admin/calendar/page.tsx")), false, "admin/calendar 页应已删");
    assert.equal(existsSync(path.join(SRC, "app/admin/calendar/Calendar.module.css")), false, "Calendar.module.css 应已删");
    assert.equal(existsSync(path.join(SRC, "app/admin/cron-templates/page.tsx")), false, "cron-templates 页应已删");
  });

  test("导航与页面不再链接到这两个已删页面", () => {
    const hits = [];
    for (const f of walk(SRC)) {
      const code = stripComments(readFileSync(f, "utf8"));
      if (/["'`]\/admin\/calendar\b|["'`]\/admin\/cron-templates\b/.test(code)) hits.push(path.relative(SRC, f));
    }
    assert.deepEqual(hits, [], `仍引用了已删页面: ${hits.join(", ")}`);
  });
});

describe("鉴权快照跨 route 共享 + 离职即时生效", () => {
  test("admin-auth 的快照状态挂在 globalThis 上 (不是一个 route 模块私有)", () => {
    const c = stripComments(read("lib/admin-auth.ts"));
    assert.ok(c.includes("globalThis"), "应把快照挂到 globalThis");
    assert.ok(/__AIHUNTER_AUTH_SNAP__|_authSnapGlobal/.test(c), "应有全局快照 key");
    assert.ok(!/^const userSnapshot = new Map/m.test(c), "不应再是模块私有 Map");
  });

  test("getSession 的 dev 明文路径也查 DB 状态 (离职后立即 fallback)", () => {
    const c = stripComments(read("lib/admin-auth.ts"));
    assert.ok(/isUserBlocked\(cookieId\)/.test(c), "cookie 明文路径应查 isUserBlocked");
    assert.ok(/isUserBlocked\(headerId\)/.test(c), "header 明文路径应查 isUserBlocked");
  });

  test("DELETE /api/admin/users/[id] 软删后立刻 primeUserStatus (不等 60s 快照刷新)", () => {
    const c = stripComments(read("app/api/admin/users/[id]/route.ts"));
    assert.ok(c.includes("primeUserStatus"), "应调用 primeUserStatus");
    assert.ok(/primeUserStatus\([^)]*"offboarded"\)/.test(c), "应把 offboarded 写入状态快照");
  });
});
