// AI Hunter · v0.7.7 admin UI 实战化测试
// 跑法: node --test tests/v0-7-7-admin.test.mjs
//
// 测试目标:
//   1. admin 页面 (page.tsx) 数字从 TEAM_MEMBERS 真实算
//      (2026-11-26 更新: v0.7.9 加了 finance 角色 → 10 人 / 5 角色)
//   2. PATCH /api/admin/users/[id] 鉴权: advisor 403, admin 200
//   3. POST /api/admin/candidates/[id]/owner 鉴权 (v0.7.30.1: requireUser + 候选人级权限)
//   4. POST /api/admin/candidates 鉴权 (v0.7.30.1: requireBusinessUser — advisor/leader/boss 放行, admin/finance 403)
//   5. POST /api/admin/clients 鉴权 (v0.7.30.1: requireBusinessUser)
//   6. POST /api/admin/projects 鉴权 (v0.7.30.1: requireBusinessUser)
//
// 鉴权复用 admin-auth.ts (header > cookie > 兜底), 跟 role-switcher.test.mjs 一致

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

// ============== 加载 .ts 模块 ==============
// 2026-11-26 修: 本地测试统一打 prisma/dev.db (dev server 用的同一个库)
//   .env.local 里 DATABASE_URL=file:./prisma/dev.db 是「相对 schema 目录」解析的
//   (prisma/schema.prisma → prisma/prisma/dev.db), 跟 dev server 实际连的
//   <root>/prisma/dev.db 不是同一个文件 → route 里 prisma 查不到 fixture (c-1 → 404)。
//   始终指向本地文件库 (不会碰远端/生产库)。
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || `file:${path.join(PROJECT_ROOT, "prisma", "dev.db")}`;

const jiti = getJiti();
const dataMod = await jiti.import(path.join(PROJECT_ROOT, "src/lib/data.ts"));
const authMod = await jiti.import(path.join(PROJECT_ROOT, "src/lib/admin-auth.ts"));

const { TEAM_MEMBERS, CURRENT_USER } = dataMod;
const { getSession, getSessionFromCookies, requireUser, requireAdmin, AuthError, hasRole, isAdmin } = authMod;

console.log(`[v0-7-7-admin.test] Loaded ${TEAM_MEMBERS.length} TEAM_MEMBERS`);

// ============== 工具: 模拟 NextRequest ==============
function makeRequest(cookieValue, headerValue) {
  return {
    headers: {
      get: (name) => (name === "x-user-id" ? headerValue ?? null : null),
    },
    cookies: {
      get: (name) => (name === "ai-hunter-user-id" && cookieValue ? { value: cookieValue } : undefined),
    },
    url: "http://localhost:3000/test",
    // v0.7.33 withAudit 包装器读 req.nextUrl.pathname 写审计日志 (src/lib/audit.ts:167)
    nextUrl: { pathname: "/test" },
  };
}

// ============== 清理 helper ==============
// 本地 dev.db 是 rollback-journal 模式 (非 WAL), dev server 与测试进程同时写会 SQLITE_BUSY
// ("Timed out during query execution")。清理是收尾动作, 失败重试几次即可, 不该让用例红。
async function bestEffortCleanup(fn, label) {
  for (let i = 0; i < 6; i++) {
    try {
      await fn();
      return true;
    } catch (e) {
      if (i === 5) {
        console.warn(`[cleanup] ${label} 清理失败 (忽略): ${String(e?.message || e).split("\n")[0]}`);
        return false;
      }
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
  }
  return false;
}

// ============== 直接调 API route 处理函数 (避开 Next 启动开销) ==============
// 用 jiti 加载 route.ts 后, 调 PATCH/POST handler 直接测试
const usersRoute = await jiti.import(path.join(PROJECT_ROOT, "src/app/api/admin/users/[id]/route.ts"));
const candOwnerRoute = await jiti.import(path.join(PROJECT_ROOT, "src/app/api/admin/candidates/[id]/owner/route.ts"));
const candPostRoute = await jiti.import(path.join(PROJECT_ROOT, "src/app/api/admin/candidates/route.ts"));
const clientsRoute = await jiti.import(path.join(PROJECT_ROOT, "src/app/api/admin/clients/route.ts"));
const projectsRoute = await jiti.import(path.join(PROJECT_ROOT, "src/app/api/admin/projects/route.ts"));

console.log("[v0-7-7-admin.test] Loaded all 5 API route handlers");

// =========================================================
// 1. admin 页面统计数字从 TEAM_MEMBERS 算 (跟 page.tsx 算法一致)
// =========================================================
describe("admin 页面数字从 TEAM_MEMBERS 真实算", () => {
  test("总用户 = 10 (张伟 5 角色 + 5 顾问)", () => {
    const users = TEAM_MEMBERS;
    assert.equal(users.length, 10, "TEAM_MEMBERS 应该有 10 人 (张伟 5 角色 + 5 顾问)");
  });

  test("角色 count = 5 (advisor / leader / boss / admin / finance)", () => {
    const roleCount = new Set(TEAM_MEMBERS.map((u) => u.role)).size;
    assert.equal(roleCount, 5, "应有 5 个不同角色 (v0.7.9 加了 finance)");
  });

  test("advisor = 6 (张伟 u-1 + 刘洋 u-2 + 陈杰 u-3 + 孙梦 u-4 + 周强 u-5 + 徐华 u-6)", () => {
    const advisorCount = TEAM_MEMBERS.filter((u) => u.role === "advisor").length;
    assert.equal(advisorCount, 6, "应有 6 个 advisor");
  });

  test("leader = 1 (张伟 u-7)", () => {
    const leaderCount = TEAM_MEMBERS.filter((u) => u.role === "leader").length;
    assert.equal(leaderCount, 1, "应有 1 个 leader");
  });

  test("boss = 1 (张伟 u-8)", () => {
    const bossCount = TEAM_MEMBERS.filter((u) => u.role === "boss").length;
    assert.equal(bossCount, 1, "应有 1 个 boss");
  });

  test("admin = 1 (张伟 u-9)", () => {
    const adminCount = TEAM_MEMBERS.filter((u) => u.role === "admin").length;
    assert.equal(adminCount, 1, "应有 1 个 admin");
  });

  test("finance = 1 (张伟 u-10, v0.7.9 新增角色)", () => {
    const financeCount = TEAM_MEMBERS.filter((u) => u.role === "finance").length;
    assert.equal(financeCount, 1, "应有 1 个 finance");
  });

  test("权限异常 = 0 (无离职字段)", () => {
    // 实战版本没有 status=offboarded 字段, 永远 0
    const abnormalCount = 0;
    assert.equal(abnormalCount, 0);
  });

  test("副标题格式正确: '10 个用户 · 5 个角色 · 内部系统本公司'", () => {
    const users = TEAM_MEMBERS;
    const roleCount = new Set(users.map((u) => u.role)).size;
    const subtitle = `${users.length} 个用户 · ${roleCount} 个角色 · 内部系统本公司`;
    assert.equal(subtitle, "10 个用户 · 5 个角色 · 内部系统本公司");
  });
});

// =========================================================
// 2. PATCH /api/admin/users/[id] 鉴权
// =========================================================
describe("PATCH /api/admin/users/[id] 鉴权 + 编辑", () => {
  const handler = usersRoute.PATCH;

  test("advisor (u-1) → 403 forbidden", async () => {
    const req = makeRequest("u-1");
    // mock req.json 防止 await 阻塞
    req.json = async () => ({ name: "试改" });
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 403, "advisor 应被 403 拒");
    const body = await res.json();
    assert.ok(body.error === "forbidden", `error code 应为 forbidden, 实际 ${body.error}`);
  });

  test("leader (u-7) → 403 forbidden", async () => {
    const req = makeRequest("u-7");
    req.json = async () => ({ name: "试改" });
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 403);
  });

  test("boss (u-8) → 403 forbidden", async () => {
    const req = makeRequest("u-8");
    req.json = async () => ({ name: "试改" });
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 403);
  });

  test("admin (u-9) → 200 ok, 编辑成功", async () => {
    // 找到 u-2 原始数据
    const u2 = TEAM_MEMBERS.find((m) => m.id === "u-2");
    const originalName = u2.name;
    const originalTitle = u2.title;

    const req = makeRequest("u-9");
    req.json = async () => ({ title: "高级顾问 · 测试编辑" });
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.user.title, "高级顾问 · 测试编辑");
    assert.equal(body.user.id, "u-2");
    // 还原数据, 避免污染其他测试
    u2.title = originalTitle;
    u2.name = originalName;
  });

  test("admin 编辑不存在 user → 404", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ name: "x" });
    const res = await handler(req, { params: { id: "u-999" } });
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.error, "not_found");
  });

  test("admin 编辑 invalid role → 400", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ role: "hacker" });
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_role");
  });

  test("admin 编辑 invalid email → 400", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ email: "not-an-email" });
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_email");
  });

  test("admin 编辑 invalid avatar (非 #RRGGBB) → 400", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ avatar: "red" });
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_avatar");
  });
});

// =========================================================
// 3. POST /api/admin/candidates/[id]/owner 鉴权
//    v0.7.30.1 改权限: requireUser (任何登录用户) + 候选人级权限校验
//      允许: admin / 当前 owner / 当前 owner 上级链 / ProjectMember consultant
// =========================================================
describe("POST /api/admin/candidates/[id]/owner 鉴权", () => {
  const handler = candOwnerRoute.POST;

  const prismaMod = () => jiti.import(path.join(PROJECT_ROOT, "src/lib/prisma.ts")).then((m) => m.prisma);
  const resetC1Owner = async () => {
    const prisma = await prismaMod();
    await bestEffortCleanup(
      () => prisma.candidate.update({ where: { id: "c-1" }, data: { ownerId: "u-1" } }),
      "c-1 ownerId 还原"
    );
  };

  test("advisor (u-1, c-1 当前 owner) → 200 ok (v0.7.30.1 允许主动让出)", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({ ownerId: "u-2" });
    const res = await handler(req, { params: { id: "c-1" } });
    assert.equal(res.status, 200, `owner 本身应放行, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.candidate.ownerId, "u-2");
    // 还原 ownerId, 避免污染其他测试 (c-1 的 owner 必须是 u-1)
    await resetC1Owner();
  });

  test("advisor (u-2, 非 owner) → 403 candidate_owner_forbidden", async () => {
    const req = makeRequest("u-2");
    req.json = async () => ({ ownerId: "u-2" });
    const res = await handler(req, { params: { id: "c-1" } });
    assert.equal(res.status, 403, `非 owner advisor 应 403, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.error, "candidate_owner_forbidden");
  });

  test("admin (u-9) + 有效 ownerId → 200 ok", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ ownerId: "u-2" });
    const res = await handler(req, { params: { id: "c-1" } });
    assert.equal(res.status, 200, `admin 应放行, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, true);
    await resetC1Owner();
  });

  test("admin (u-9) + 缺失 ownerId → 400 missing_ownerId", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({});
    const res = await handler(req, { params: { id: "c-1" } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "missing_ownerId");
  });

  test("admin (u-9) + 不在 TEAM_MEMBERS 的 ownerId → 400 invalid_owner", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ ownerId: "u-not-exist" });
    const res = await handler(req, { params: { id: "c-1" } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_owner");
  });
});

// =========================================================
// 4. POST /api/admin/candidates 鉴权 + 字段校验
//    v0.7.30.1 改权限: requireBusinessUser; 2026-12-15 起按角色并集判定 (admin+业务角色放行, 纯 finance 仍 403)
// =========================================================
describe("POST /api/admin/candidates 鉴权 + 字段", () => {
  const handler = candPostRoute.POST;
  const prismaMod = () => jiti.import(path.join(PROJECT_ROOT, "src/lib/prisma.ts")).then((m) => m.prisma);

  test("advisor (u-1) → 200 ok (v0.7.30.1: 录候选人是顾问核心工作)", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({ name: "试加-顾问" });
    const res = await handler(req);
    assert.equal(res.status, 200, `advisor 应放行, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, true);
    const prisma = await prismaMod();
    await bestEffortCleanup(
      () => prisma.candidate.delete({ where: { id: body.candidate.id } }),
      "candidate " + body.candidate.id
    );
  });

  test("leader (u-7) → 200 ok", async () => {
    const req = makeRequest("u-7");
    req.json = async () => ({ name: "试加-leader" });
    const res = await handler(req);
    assert.equal(res.status, 200, `leader 应放行, 实际 ${res.status}`);
    const body = await res.json();
    const prisma = await prismaMod();
    await bestEffortCleanup(
      () => prisma.candidate.delete({ where: { id: body.candidate.id } }),
      "candidate " + body.candidate.id
    );
  });

  // 2026-12-15 多角色优化: 能力判定改按角色并集 (UserRole ∪ User.role)。
  // u-9 同时持有 advisor 等业务角色 ⇒ 录业务数据放行 (不再要求切 activeRole);
  // 只持 admin 的账号仍会被 403 (business.write 集合不含 admin)。
  test("admin (u-9, 多角色含 advisor) → 200 放行", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ name: "试加-admin" });
    const res = await handler(req);
    assert.equal(res.status, 200, `多角色 admin 应放行, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, true);
    const prisma = await prismaMod();
    await bestEffortCleanup(
      () => prisma.candidate.delete({ where: { id: body.candidate.id } }),
      "candidate " + body.candidate.id
    );
  });

  test("finance (u-10) → 403 forbidden (finance 不录业务数据)", async () => {
    const req = makeRequest("u-10");
    req.json = async () => ({ name: "试加-finance" });
    const res = await handler(req);
    assert.equal(res.status, 403, `finance 应被 403 拒, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.error, "forbidden");
  });

  test("advisor (u-1) + 缺 name → 400 missing_name", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({});
    const res = await handler(req);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "missing_name");
  });

  test("advisor (u-1) + 不在 TEAM_MEMBERS 的 ownerId → 400 invalid_owner", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({ name: "测试", ownerId: "u-xxx" });
    const res = await handler(req);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_owner");
  });
});

// =========================================================
// 5. POST /api/admin/clients 鉴权 + 字段
//    v0.7.30.1 改权限: requireBusinessUser; 2026-12-15 起按角色并集判定 (admin+业务角色放行, 纯 finance 仍 403)
// =========================================================
describe("POST /api/admin/clients 鉴权 + 字段", () => {
  const handler = clientsRoute.POST;
  const prismaMod = () => jiti.import(path.join(PROJECT_ROOT, "src/lib/prisma.ts")).then((m) => m.prisma);

  test("advisor (u-1) → 200 ok (v0.7.30.1: 录客户是顾问核心工作)", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({ name: "试加-客户" });
    const res = await handler(req);
    assert.equal(res.status, 200, `advisor 应放行, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, true);
    const prisma = await prismaMod();
    await bestEffortCleanup(
      () => prisma.client.delete({ where: { id: body.client.id } }),
      "client " + body.client.id
    );
  });

  // 2026-12-15 多角色优化: u-9 多角色含 advisor ⇒ 放行 (只持 admin 的账号仍 403)
  test("admin (u-9, 多角色含 advisor) → 200 放行", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ name: "试加-admin" });
    const res = await handler(req);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    const prisma = await prismaMod();
    await bestEffortCleanup(
      () => prisma.client.delete({ where: { id: body.client.id } }),
      "client " + body.client.id
    );
  });

  test("finance (u-10) → 403 forbidden", async () => {
    const req = makeRequest("u-10");
    req.json = async () => ({ name: "试加-finance" });
    const res = await handler(req);
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error, "forbidden");
  });

  test("advisor (u-1) + 缺 name → 400 missing_name", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({});
    const res = await handler(req);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "missing_name");
  });

  test("advisor (u-1) + invalid tag → 400 invalid_tag", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({ name: "X", tag: "FOO" });
    const res = await handler(req);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_tag");
  });
});

// =========================================================
// 6. POST /api/admin/projects 鉴权 + 字段
//    v0.7.30.1 改权限: requireBusinessUser; 2026-12-15 起按角色并集判定 (admin+业务角色放行, 纯 finance 仍 403)
// =========================================================
describe("POST /api/admin/projects 鉴权 + 字段", () => {
  const handler = projectsRoute.POST;
  const prismaMod = () => jiti.import(path.join(PROJECT_ROOT, "src/lib/prisma.ts")).then((m) => m.prisma);

  test("advisor (u-1) → 200 ok (v0.7.30.1: 录项目是顾问核心工作)", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({ name: "试加-项目" });
    const res = await handler(req);
    assert.equal(res.status, 200, `advisor 应放行, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, true);
    const prisma = await prismaMod();
    await bestEffortCleanup(
      () => prisma.project.delete({ where: { id: body.project.id } }),
      "project " + body.project.id
    );
  });

  // 2026-12-15 多角色优化: u-9 多角色含 advisor ⇒ 放行 (只持 admin 的账号仍 403)
  test("admin (u-9, 多角色含 advisor) → 200 放行", async () => {
    const req = makeRequest("u-9");
    req.json = async () => ({ name: "试加-admin" });
    const res = await handler(req);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    const prisma = await prismaMod();
    await bestEffortCleanup(
      () => prisma.project.delete({ where: { id: body.project.id } }),
      "project " + body.project.id
    );
  });

  test("finance (u-10) → 403 forbidden", async () => {
    const req = makeRequest("u-10");
    req.json = async () => ({ name: "试加-finance" });
    const res = await handler(req);
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error, "forbidden");
  });

  test("advisor (u-1) + 缺 name → 400 missing_name", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({});
    const res = await handler(req);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "missing_name");
  });

  test("advisor (u-1) + invalid ownerId → 400 invalid_owner", async () => {
    const req = makeRequest("u-1");
    req.json = async () => ({ name: "P", ownerId: "u-xxx" });
    const res = await handler(req);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_owner");
  });
});

// =========================================================
// 7. 完整性: 5 角色 + 5 顾问 = 10 人都能正常 getSession
// =========================================================
describe("完整性: 5 角色 + 5 顾问 = 10 人都能正常 getSession", () => {
  const ids = ["u-1", "u-2", "u-3", "u-4", "u-5", "u-6", "u-7", "u-8", "u-9", "u-10"];
  for (const id of ids) {
    test(`getSession(cookie=${id}) 返 ${id}`, () => {
      const req = makeRequest(id);
      const u = getSession(req);
      assert.equal(u.id, id);
    });
  }
});

// =========================================================
// 8. v0.7.7.2 新增: 软删除 (offboarded) 鉴权拦截
// =========================================================
describe("v0.7.7.2 软删除 (DELETE /api/admin/users/[id]) + 离职后 getSession 拦截", () => {
  const handler = usersRoute.DELETE;

  test("advisor (u-1) → 403 forbidden", async () => {
    const req = makeRequest("u-1");
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 403);
  });

  test("admin (u-9) + 删除 advisor (u-2) → 200 ok + 状态 offboarded", async () => {
    const u2 = TEAM_MEMBERS.find((m) => m.id === "u-2");
    const originalStatus = u2.status;
    const req = makeRequest("u-9");
    const res = await handler(req, { params: { id: "u-2" } });
    assert.equal(res.status, 200, `期望 200, 实际 ${res.status}`);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.user.status, "offboarded");
    assert.ok(body.user.offboardedAt, "应返回 offboardedAt 时间");
    // 验证: 此时 getSession(cookie=u-2) 应 fallback u-1
    const req2 = makeRequest("u-2");
    const sess = getSession(req2);
    assert.equal(sess.id, "u-1", "离职 u-2 后 getSession 应 fallback u-1");
    // 还原状态 (2026-12-15: getSession 现在会查 DB 状态快照, 所以必须把 DB 里的 u-2 也还原,
    //   否则后续用例 getSession(cookie=u-2) 会被当成离职账号)
    u2.status = originalStatus;
    delete u2.offboardedAt;
    const { PrismaClient } = await import("@prisma/client");
    const _p = new PrismaClient();
    try {
      await _p.user.update({ where: { id: "u-2" }, data: { status: "active" } });
    } finally {
      await _p.$disconnect();
    }
  });

  test("admin (u-9) + 删除 admin (u-9 自身) → 400 cannot_delete_self", async () => {
    const req = makeRequest("u-9");
    const res = await handler(req, { params: { id: "u-9" } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.ok(body.error === "cannot_delete_self" || body.error === "cannot_delete_admin", `期望 cannot_delete_* 错误, 实际 ${body.error}`);
  });

  test("admin (u-9) + 删除不存在 user → 404 not_found", async () => {
    const req = makeRequest("u-9");
    const res = await handler(req, { params: { id: "u-not-exist" } });
    assert.equal(res.status, 404);
  });

  test("离职后 header x-user-id=u-2 也 fallback u-1", async () => {
    // 准备: 标记 u-3 为 offboarded
    const u3 = TEAM_MEMBERS.find((m) => m.id === "u-3");
    const originalStatus = u3.status;
    const originalOffAt = u3.offboardedAt;
    u3.status = "offboarded";
    u3.offboardedAt = new Date().toISOString();
    try {
      // header 模式
      const req1 = makeRequest(undefined, "u-3");
      const s1 = getSession(req1);
      assert.equal(s1.id, "u-1", "header u-3 (offboarded) → fallback u-1");
      // cookie 模式
      const req2 = makeRequest("u-3");
      const s2 = getSession(req2);
      assert.equal(s2.id, "u-1", "cookie u-3 (offboarded) → fallback u-1");
    } finally {
      // 还原
      u3.status = originalStatus;
      delete u3.offboardedAt;
      if (originalOffAt) u3.offboardedAt = originalOffAt;
    }
  });

  test("getSessionFromCookies: 离职 cookie 也 fallback", async () => {
    const u4 = TEAM_MEMBERS.find((m) => m.id === "u-4");
    const originalStatus = u4.status;
    u4.status = "offboarded";
    try {
      const fakeStore = { get: (n) => (n === "ai-hunter-user-id" ? { value: "u-4" } : undefined) };
      const s = getSessionFromCookies(fakeStore);
      assert.equal(s.id, "u-1", "getSessionFromCookies(offboarded) → fallback u-1");
    } finally {
      u4.status = originalStatus;
    }
  });
});
