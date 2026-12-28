// AI Hunter · Role Switcher 角色切换器测试 (v0.7.6 新增)
// 跑法: node --test tests/role-switcher.test.mjs
//
// 测试目标:
//   1. 4 个 user 都能通过 cookie 切换 (advisor u-1 / leader u-7 / boss u-8 / admin u-9)
//   2. 切换后下次请求 getSession() 返新 user
//   3. 角色权限检查: advisor 不能访问 admin only 路由
//   4. 角色权限检查: admin 能访问 admin only 路由
//   5. cookie 失效/清除后回退到默认 user (u-1 advisor)
//
// 用 jiti 加载 .ts 模块 (data.ts + admin-auth.ts), 跟 init-db-idempotent.test.mjs 风格一致

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

// 加载 .ts 模块 (data.ts / admin-auth.ts)
const jiti = getJiti();
const dataMod = await jiti.import(path.join(PROJECT_ROOT, "src/lib/data.ts"));
const authMod = await jiti.import(path.join(PROJECT_ROOT, "src/lib/admin-auth.ts"));

const { TEAM_MEMBERS, CURRENT_USER } = dataMod;
const { getSession, getSessionFromCookies, requireUser, requireAdmin, hasRole, isAdmin, AuthError } = authMod;

console.log(`[role-switcher.test] Loaded ${TEAM_MEMBERS.length} TEAM_MEMBERS, CURRENT_USER=${CURRENT_USER.id}`);

// ============== 工具: 模拟 NextRequest ==============
// NextRequest 在 node:test 里造一个, 只用 get/headers/cookies
function makeRequest(cookieValue, headerValue) {
  // 模拟最小 NextRequest 接口 (admin-auth.ts 只用 cookies + headers)
  return {
    headers: {
      get: (name) => (name === "x-user-id" ? headerValue ?? null : null),
    },
    cookies: {
      get: (name) => (name === "ai-hunter-user-id" && cookieValue ? { value: cookieValue } : undefined),
    },
    url: "http://localhost:3000/test",
  };
}

// ============== 测试组 ==============
describe("Role Switcher v0.7.6", () => {
  // ====== 1. 4 个 user cookie 切换 ======
  describe("4-user cookie 切换 (维护者一人 4 角色)", () => {
    const expectedUsers = [
      { id: "u-1", role: "advisor", name: "张伟" },
      { id: "u-7", role: "leader",  name: "张伟" },
      { id: "u-8", role: "boss",    name: "张伟" },
      { id: "u-9", role: "admin",   name: "张伟" },
    ];

    for (const exp of expectedUsers) {
      test(`cookie = u-${exp.id} → getSession 返 ${exp.name} (${exp.role})`, () => {
        const req = makeRequest(exp.id);
        const user = getSession(req);
        assert.equal(user.id, exp.id, `user.id 应为 ${exp.id}`);
        assert.equal(user.role, exp.role, `role 应为 ${exp.role}`);
        assert.equal(user.name, exp.name, `name 应为 ${exp.name}`);
      });
    }

    test("x-user-id header 优先级 > cookie", () => {
      // header 返 u-9 (admin), cookie 是 u-1 (advisor) → 应返 admin
      const req = makeRequest("u-1", "u-9");
      const user = getSession(req);
      assert.equal(user.id, "u-9", "header 优先级最高");
      assert.equal(user.role, "admin");
    });

    test("cookie 找不到 user → 回退兜底 (u-1 张伟)", () => {
      const req = makeRequest("u-not-exist");
      const user = getSession(req);
      // 兜底: v0.7.6+ 默认 u-1 (张伟 advisor)
      assert.equal(user.id, "u-1", "兜底应为 u-1 张伟");
      assert.equal(user.role, "advisor");
    });
  });

  // ====== 2. cookie 清除后回退 ======
  describe("cookie 缺失/清除", () => {
    test("无 cookie 无 header → 兜底 u-1 advisor", () => {
      const req = makeRequest(undefined);
      const user = getSession(req);
      assert.equal(user.id, "u-1");
      assert.equal(user.role, "advisor");
    });

    test("getSessionFromCookies 无 cookie → 兜底 u-1", () => {
      const fakeStore = { get: () => undefined };
      const user = getSessionFromCookies(fakeStore);
      assert.equal(user.id, "u-1");
      assert.equal(user.role, "advisor");
    });

    test("getSessionFromCookies 有 cookie → 返对应 user", () => {
      const fakeStore = { get: (n) => (n === "ai-hunter-user-id" ? { value: "u-9" } : undefined) };
      const user = getSessionFromCookies(fakeStore);
      assert.equal(user.id, "u-9");
      assert.equal(user.role, "admin");
    });
  });

  // ====== 3. 角色权限检查 ======
  describe("角色权限 (requireUser / requireAdmin)", () => {
    test("advisor (u-1) → requireAdmin 抛 forbidden (403)", () => {
      const req = makeRequest("u-1");
      assert.throws(
        () => requireAdmin(req),
        (e) => {
          assert.ok(e instanceof AuthError, "应抛 AuthError");
          assert.equal(e.code, "forbidden");
          assert.equal(e.status, 403);
          return true;
        }
      );
    });

    test("leader (u-7) → requireAdmin 抛 forbidden (403)", () => {
      const req = makeRequest("u-7");
      assert.throws(
        () => requireAdmin(req),
        (e) => e instanceof AuthError && e.code === "forbidden" && e.status === 403
      );
    });

    test("boss (u-8) → requireAdmin 抛 forbidden (403)", () => {
      const req = makeRequest("u-8");
      assert.throws(
        () => requireAdmin(req),
        (e) => e instanceof AuthError && e.code === "forbidden" && e.status === 403
      );
    });

    test("admin (u-9) → requireAdmin 通过, 返 admin user", () => {
      const req = makeRequest("u-9");
      const user = requireAdmin(req);
      assert.equal(user.id, "u-9");
      assert.equal(user.role, "admin");
    });

    test("requireUser 任何登录 user 都通过", () => {
      for (const u of ["u-1", "u-7", "u-8", "u-9"]) {
        const req = makeRequest(u);
        const user = requireUser(req);
        assert.equal(user.id, u);
      }
    });
  });

  // ====== 4. hasRole / isAdmin 工具 ======
  describe("角色工具 (hasRole / isAdmin)", () => {
    test("hasRole 检查 role 列表", () => {
      const admin = TEAM_MEMBERS.find((m) => m.id === "u-9");
      const advisor = TEAM_MEMBERS.find((m) => m.id === "u-1");
      assert.equal(hasRole(admin, "admin"), true);
      assert.equal(hasRole(admin, "admin", "leader"), true);
      assert.equal(hasRole(admin, "advisor", "leader"), false);
      assert.equal(hasRole(advisor, "advisor", "leader"), true);
      assert.equal(hasRole(advisor, "admin"), false);
    });

    test("isAdmin 只 admin=true", () => {
      const admin = TEAM_MEMBERS.find((m) => m.id === "u-9");
      const advisor = TEAM_MEMBERS.find((m) => m.id === "u-1");
      const leader = TEAM_MEMBERS.find((m) => m.id === "u-7");
      assert.equal(isAdmin(admin), true);
      assert.equal(isAdmin(advisor), false);
      assert.equal(isAdmin(leader), false);
    });
  });

  // ====== 5. 模拟"页面访问"场景 (cookie 切换完整流程) ======
  describe("完整切换流程 (端到端)", () => {
    test("advisor 访问 /admin 应被 403 拒 (MCP/cron-templates 测试场景)", () => {
      // 模拟: 用户先切到 advisor, 访问 /api/cron-templates
      const advisorReq = makeRequest("u-1");
      try {
        requireAdmin(advisorReq);
        assert.fail("advisor 不应能通过 requireAdmin");
      } catch (e) {
        assert.equal(e.code, "forbidden");
        assert.equal(e.status, 403);
        // 模拟"飞书卡片告知": forbidden 错误会原样 throw 到 route.ts, 转成 403 响应
      }
    });

    test("admin 访问 /api/cron-templates 成功", () => {
      const adminReq = makeRequest("u-9");
      const user = requireAdmin(adminReq);
      assert.equal(user.role, "admin");
      // 不抛 = route.ts 会进入业务逻辑
    });

    test("header x-user-id 也可模拟切换 (curl/服务间调用)", () => {
      // 场景: 部署后维护者 TAT 跑: curl -H "x-user-id: u-1" http://host/api/jd/profile
      const req = makeRequest(undefined, "u-1");
      const user = getSession(req);
      assert.equal(user.id, "u-1");
      assert.equal(user.role, "advisor");
    });
  });

  // ====== 6. 完整性: 4 个目标 user 都在 TEAM_MEMBERS 里 ======
  describe("完整性检查", () => {
    test("RoleSwitcher 4 个目标 user 都在 TEAM_MEMBERS", () => {
      // 这是 RoleSwitcher.tsx 硬编码的 4 个 user, 必须都能被 getSession 找到
      const ids = ["u-1", "u-7", "u-8", "u-9"];
      for (const id of ids) {
        const req = makeRequest(id);
        const user = getSession(req);
        assert.equal(user.id, id, `${id} 应在 TEAM_MEMBERS`);
      }
    });

    test("每个 user 都有 initials (RoleSwitcher 头像显示用)", () => {
      for (const u of ["u-1", "u-7", "u-8", "u-9"]) {
        const req = makeRequest(u);
        const user = getSession(req);
        assert.ok(user.initials && user.initials.length > 0, `${u} 必须有 initials`);
      }
    });
  });
});
