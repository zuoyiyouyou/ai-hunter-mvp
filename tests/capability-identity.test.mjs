// 多角色优化 回归测试 (2026-12-15): 动作即身份 (能力判定) + 页面收敛
//
// 起因 (维护者): 「1个用户同时多个角色，目前系统里的太复杂，分太多页面，看怎么优化。
//   比如做一个动作，智能识别身份」
//
// 改前:
//   - 3 个守卫读 activeRole cookie (requireBusinessUser/requireNonAdmin/requireAdvisorOrLeader),
//     一人 5 角色也得先切角色, 不切就 403; 34 处调用;
//   - 侧栏按 URL 前缀 detectRole 猜角色 (同一个人在不同路径看到不同菜单);
//   - /admin 整目录鉴权读静态 TEAM_MEMBERS;
//   - 6 组重复/孤立页面 (admin 项目详情 vs 顾问详情, 5 列看板 vs 10 列 Pipeline,
//     两个人才库, LLM 设置两处, 用户管理两处, 孤立 /search)。
//
// 改后:
//   - 能力判定: 用户角色集 (UserRole ∪ User.role) 与动作所需角色有交集即放行, 不再看 activeRole;
//   - 侧栏 navForRoles(角色并集), 顶栏切角色换成静态身份徽章;
//   - /admin 鉴权读数据库真实角色;
//   - 旧地址 307 跳转到唯一入口。
//
// 运行: node --test tests/capability-identity.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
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

describe("能力判定 (动作即身份)", () => {
  test("1) capabilities.ts: 角色集合逐条保留原守卫口径", () => {
    const c = stripComments(read("lib/capabilities.ts"));
    // 三组必须与旧 require* 的允许集合完全一致, 不能合并/放宽
    assert.ok(/"business\.write":\s*\[\s*"advisor",\s*"leader",\s*"boss"\s*\]/.test(c), "business.write = advisor/leader/boss");
    assert.ok(/"business\.operate":\s*\[\s*"advisor",\s*"leader",\s*"boss",\s*"finance"\s*\]/.test(c), "business.operate = advisor/leader/boss/finance");
    assert.ok(/"share\.create":\s*\[\s*"advisor",\s*"leader"\s*\]/.test(c), "share.create = advisor/leader");
    for (const fn of ["rolesOf", "hasCapability", "capabilitiesOf", "actingRoleFor"]) {
      assert.ok(new RegExp(`export (async )?function ${fn}`).test(c), `应导出 ${fn}`);
    }
    assert.ok(c.includes("getUserRoles"), "角色来源应是 getUserRoles (UserRole ∪ User.role)");
  });

  test("2) 三个守卫改为 async 能力判定, 不再读 activeRole", () => {
    const c = stripComments(read("lib/admin-auth.ts"));
    const guards = [
      ["requireBusinessUser", "business.write"],
      ["requireNonAdmin", "business.operate"],
      ["requireAdvisorOrLeader", "share.create"],
    ];
    for (const [name, cap] of guards) {
      const idx = c.indexOf(`export async function ${name}(`);
      assert.ok(idx > 0, `${name} 应为 async function`);
      // 只取本函数体 (到函数结束的 "\n}" 为止), 别把后面 requirePermission 等函数算进来
      const end = c.indexOf("\n}", idx);
      const rest = c.slice(idx, end > idx ? end + 2 : idx + 400);
      assert.ok(rest.includes("hasCapability"), `${name} 应使用 hasCapability`);
      assert.ok(rest.includes(`"${cap}"`), `${name} 应校验能力 ${cap}`);
      assert.ok(!/getActiveRole\s*\(/.test(rest), `${name} 不应再读 activeRole cookie`);
    }
    // 既有导出不能丢 (别的模块/测试在用)
    for (const keep of ["getActiveRole", "requireUser", "getSession"]) {
      assert.ok(new RegExp(`export (async )?function ${keep}\\b`).test(c), `应保留导出 ${keep}`);
    }
  });

  test("3) API 里 34 处守卫调用全部 await (没有裸调用)", () => {
    const bare = [];
    for (const f of walk(path.join(R, "app/api"))) {
      const code = stripComments(readFileSync(f, "utf8"));
      const re = /(await\s+)?(requireBusinessUser|requireNonAdmin|requireAdvisorOrLeader)\(/g;
      let m;
      while ((m = re.exec(code))) {
        if (!m[1]) bare.push(`${path.relative(R, f)}: ${m[2]}`);
      }
    }
    assert.deepEqual(bare, [], `未 await 的守卫调用会导致鉴权失败被吞: ${bare.join("; ")}`);
  });
});

describe("侧栏按角色并集 + 顶栏身份徽章", () => {
  const jiti = getJiti();
  const mod = jiti(path.join(PROJECT_ROOT, "src/components/nav-config.ts"));

  test("1) navForRoles: 单角色等价 navForRole", () => {
    const a1 = mod.navForRoles(["advisor"]).flatMap((s) => s.items.map((i) => i.label));
    const a2 = mod.navForRole("advisor").flatMap((s) => s.items.map((i) => i.label));
    assert.deepEqual(a1, a2, "单角色时 navForRoles 应与 navForRole 一致");
  });

  test("2) navForRoles: 多角色取并集且同 href 去重", () => {
    const secs = mod.navForRoles(["advisor", "leader", "admin", "boss", "finance"]);
    const items = secs.flatMap((s) => s.items);
    const hrefs = items.map((i) => i.href);
    assert.equal(new Set(hrefs).size, hrefs.length, "并集结果不应出现重复 href");
    const labels = items.map((i) => i.label);
    assert.ok(labels.includes("候选人") && labels.includes("团队 Pipeline") && labels.includes("安全审计") && labels.includes("发票审批"), "五个角色的入口应都在同一套菜单里");
    assert.ok(labels.includes("公共人才库"), "admin 也应看到公共人才库");
    assert.ok(!labels.includes("公共池总览"), "重复的 公共池总览 已删除");
  });

  test("3) AppShell 用并集、不再按 path 猜角色、不再挂切角色下拉", () => {
    const c = stripComments(read("components/AppShell.tsx"));
    assert.ok(c.includes("navForRoles"), "应使用 navForRoles");
    assert.ok(!/navForRole\(/.test(c), "不应再按单一角色取菜单");
    assert.ok(!/detectRole\s*\(/.test(c), "不应再按 URL 前缀推角色");
    assert.ok(!/RoleSwitcher/.test(c), "顶栏不再渲染 RoleSwitcher");
    assert.ok(c.includes("ROLE_LABEL"), "身份徽章用中文角色名");
  });

  test("4) RootLayout 从数据库取角色并透传", () => {
    const layout = stripComments(read("app/layout.tsx"));
    assert.ok(layout.includes("getUserRoles"), "layout 应查 getUserRoles");
    assert.ok(/RootShell[^>]*roles=\{roles\}/.test(layout), "应把 roles 传给 RootShell");
    const shell = stripComments(read("components/RootShell.tsx"));
    assert.ok(shell.includes("roles"), "RootShell 应透传 roles");
  });
});

describe("/admin 鉴权改真实数据库角色", () => {
  test("不再用静态 TEAM_MEMBERS 判 admin, 改为 getUserRoles + includes(admin)", () => {
    const c = stripComments(read("app/admin/layout.tsx"));
    assert.ok(c.includes("getUserRoles"), "应查数据库角色");
    assert.ok(/roles\.includes\("admin"\)/.test(c), "应按角色集判 admin");
    assert.ok(!/effective\.role\s*!==\s*"admin"/.test(c), "不得再用静态名单的 role 判 admin");
    assert.ok(!/\|\|\s*"u-1"/.test(c), "不得再兜底成 u-1");
  });
});

describe("页面收敛 (6 组)", () => {
  const redirects = [
    ["app/admin/projects/[id]/page.tsx", /redirect\(`\/advisor\/projects\/\$\{encodeURIComponent\(id\)\}`\)/, "/admin/projects/<id> → /advisor/projects/<id>"],
    ["app/projects/[id]/kanban/page.tsx", /redirect\(`\/advisor\/projects\/\$\{encodeURIComponent\(id\)\}\/pipeline`\)/, "kanban → pipeline"],
    ["app/public-pool/page.tsx", /redirect\("\/advisor\/public-pool"\)/, "/public-pool → /advisor/public-pool"],
    ["app/settings/llm/page.tsx", /redirect\("\/admin\/llm-settings"\)/, "/settings/llm → /admin/llm-settings"],
    ["app/settings/users/page.tsx", /redirect\("\/admin"\)/, "/settings/users → /admin"],
    ["app/admin/users/page.tsx", /redirect\("\/admin"\)/, "/admin/users → /admin"],
    ["app/search/page.tsx", /redirect\(/, "/search → /advisor/candidates"],
  ];
  for (const [rel, re, desc] of redirects) {
    test(`跳转: ${desc}`, () => {
      assert.ok(re.test(stripComments(read(rel))), `${rel} 应为 307 跳转`);
    });
  }

  test("项目详情唯一页吸收 admin 页独有内容 (阶段切换 + 阶段进展)", () => {
    const c = read("app/advisor/projects/[id]/page.tsx");
    assert.ok(c.includes("ProjectStagePanel"), "应挂共享阶段面板");
    assert.ok(c.includes("@/components/ProjectStagePanel"), "应从 components 引共享组件");
    assert.ok(c.includes("stageHistory"), "应展示阶段进展");
    assert.ok(/stalledDays/.test(c), "应显示停滞天数");
  });

  test("canManage 改成按角色集判定 (不再排除 admin)", () => {
    const c = stripComments(read("app/advisor/projects/[id]/page.tsx"));
    assert.ok(!/me\.role\s*!==\s*"admin"/.test(c), "canManage 不得再按 me.role 排除 admin");
    assert.ok(/userRoles/.test(c), "应按 userRoles 角色集判定");
  });

  test("共享阶段面板支持别名归一 (interview/offer 等)", () => {
    const c = read("components/ProjectStagePanel.tsx");
    assert.ok(/interviewing|"interview"/.test(c) && /"offer"/.test(c), "应把 interview/offer 别名归一到 interviewed/offered");
    assert.ok(c.includes("/api/admin/projects/"), "PATCH 仍走 /api/admin/projects/<id>");
  });

  test("设置侧栏两项指向合并后的目标", () => {
    const c = read("app/settings/layout.tsx");
    assert.ok(c.includes('href: "/admin/llm-settings"'), "模型 & Key 指向 /admin/llm-settings");
    assert.ok(!c.includes('href: "/settings/llm"'), "不应再指向 /settings/llm");
    assert.ok(!c.includes('href: "/settings/users"'), "不应再指向 /settings/users");
    assert.ok(c.includes('href: "/admin"'), "用户 指向 /admin");
  });
});
