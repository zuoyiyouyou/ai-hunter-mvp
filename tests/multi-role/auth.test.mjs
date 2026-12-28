// AI Hunter · 多角色鉴权单元测试 (v0.8.48)
//
// 跑法: node --test tests/multi-role/auth.test.mjs
//
// 覆盖 (14 个 case):
//   user-roles.ts:
//     1) getUserRoles 拿 u-9 全 5 role (admin/advisor/leader/boss/finance)
//     2) getUserRoles 拿临时 user (单 role advisor)
//     3) getUserRoles 排序按 ALL_ROLES 顺序
//     4) hasRole 单 role 检查 (true/false)
//     5) hasRole UserRole 表 + User.role 兜底
//     6) hasRole 非法 role → false (不抛)
//     7) hasAnyRole 任一满足
//     8) hasAllRoles 全部满足
//     9) addUserRole 幂等 (第二次 = no-op)
//    10) removeUserRole 删除存在/不存在的 role
//    11) addUserRole 非法 role 抛错
//   active-role.ts:
//    12) resolveActiveRole cookie 优先, fallback user.role
//    13) resolveActiveRole 非法 activeRole → fallback
//    14) setActiveRoleCookie 写 cookie, 非法 role 抛错
//
// 修正 (2026-08-14 15:43): u-1 (李顾问) 也是 demo 数据, 现在已删
//   - 测试不再硬编码 u-1, 用 createTempUser helper 临时创建单 role user
//
// 不依赖 next dev, 直接 prisma 操作 + active-role 函数调用
//
// 测试前后备份/恢复, 让测试可重入

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { randomBytes } from "crypto";
import { existsSync, copyFileSync, unlinkSync } from "fs";
import { join } from "path";

process.env.DATABASE_URL = "file:./prisma/dev.db";

const PROJECT_ROOT = process.cwd();
const DB_PATH = join(PROJECT_ROOT, "prisma", "prisma", "dev.db");
const TEST_TEMP_BACKUP = join(PROJECT_ROOT, "prisma", "prisma", "dev.db.multi-role-test-backup");

const prisma = new PrismaClient();

// jiti loader (有 @ alias 配置, 支持 src/lib/* 的 @/ import)
import { loadTsModule } from "../_jiti-helper.mjs";

// 加载 TS 模块 (测试用)
const userRoles = await loadTsModule("src/lib/user-roles.ts");
const activeRole = await loadTsModule("src/lib/active-role.ts");

// jiti 的 default export 兼容处理
const ur = userRoles.default || userRoles;
const ar = activeRole.default || activeRole;

before(async () => {
  if (existsSync(DB_PATH)) {
    copyFileSync(DB_PATH, TEST_TEMP_BACKUP);
  }
});

/**
 * v0.8.48 修正 (2026-08-14 15:43): u-1 已合并删除, 测试不再用真实 user
 * 改用 createTempUser 创建临时测试 user, cleanupTempUser 清理
 * 这样测试跟实际 db user 内容无关, 重跑也安全
 */
async function createTempUser(role) {
  const id = `u-test-${randomBytes(4).toString("hex")}`;
  await prisma.user.create({
    data: {
      id,
      email: `${id}@test.local`,
      name: "Temp Test User",
      role,
      workspaceId: "ws-demo-001",
    },
  });
  return id;
}

async function cleanupTempUser(id) {
  // 先删 UserRole (cascade 也行, 但显式删更安全)
  await prisma.userRole.deleteMany({ where: { userId: id } });
  await prisma.user.deleteMany({ where: { id } });
}

after(async () => {
  if (existsSync(TEST_TEMP_BACKUP)) {
    copyFileSync(TEST_TEMP_BACKUP, DB_PATH);
    unlinkSync(TEST_TEMP_BACKUP);
  }
  await prisma.$disconnect();
});

// ============== 测试 ==============

describe("1. getUserRoles (拿 user 全 role 列表)", () => {
  test("1.1 u-9 拿到 5 个 role (admin/advisor/leader/boss/finance)", async () => {
    const roles = await ur.getUserRoles("u-9");
    // 按 ALL_ROLES 顺序: admin → advisor → leader → boss → finance
    assert.deepEqual(roles, ["admin", "advisor", "leader", "boss", "finance"]);
  });

  test("1.2 临时 user (单 role advisor, UserRole 表空) 只返 User.role 兜底", async () => {
    const tmpId = await createTempUser("advisor");
    try {
      const roles = await ur.getUserRoles(tmpId);
      assert.deepEqual(roles, ["advisor"]);
    } finally {
      await cleanupTempUser(tmpId);
    }
  });

  test("1.3 getUserRoles 排序按 ALL_ROLES 顺序 (admin → advisor → leader → boss → finance)", async () => {
    const roles = await ur.getUserRoles("u-9");
    const allRolesSorted = ur.ALL_ROLES.filter((r) => roles.includes(r));
    assert.deepEqual(roles, allRolesSorted);
  });

  test("1.4 不存在的 user 拿空数组", async () => {
    const roles = await ur.getUserRoles("u-nonexistent-fake-id");
    assert.deepEqual(roles, []);
  });

  test("1.5 空 userId 拿空数组", async () => {
    const roles = await ur.getUserRoles("");
    assert.deepEqual(roles, []);
  });
});

describe("2. hasRole (单 role 检查)", () => {
  test("2.1 u-9 有 admin role → true", async () => {
    assert.equal(await ur.hasRole("u-9", "admin"), true);
  });

  test("2.2 临时 user (advisor) 没 finance role → false", async () => {
    const tmpId = await createTempUser("advisor");
    try {
      assert.equal(await ur.hasRole(tmpId, "finance"), false);
    } finally {
      await cleanupTempUser(tmpId);
    }
  });

  test("2.3 u-9 有 leader role → true (UserRole 表)", async () => {
    assert.equal(await ur.hasRole("u-9", "leader"), true);
  });

  test("2.4 临时 user (advisor) UserRole 表空, 走 User.role 兜底 → true", async () => {
    const tmpId = await createTempUser("advisor");
    try {
      assert.equal(await ur.hasRole(tmpId, "advisor"), true);
    } finally {
      await cleanupTempUser(tmpId);
    }
  });

  test("2.5 非法 role → false (不抛)", async () => {
    assert.equal(await ur.hasRole("u-9", "fake_role"), false);
  });

  test("2.6 空 userId → false", async () => {
    assert.equal(await ur.hasRole("", "admin"), false);
  });
});

describe("3. hasAnyRole / hasAllRoles (多 role 检查)", () => {
  test("3.1 hasAnyRole: 临时 user (advisor) 有 advisor → 任一列表含 advisor = true", async () => {
    const tmpId = await createTempUser("advisor");
    try {
      assert.equal(await ur.hasAnyRole(tmpId, ["admin", "advisor"]), true);
    } finally {
      await cleanupTempUser(tmpId);
    }
  });

  test("3.2 hasAnyRole: 临时 user (advisor) 没 finance/leader → 任一列表不含 advisor = false", async () => {
    const tmpId = await createTempUser("advisor");
    try {
      assert.equal(await ur.hasAnyRole(tmpId, ["finance", "leader"]), false);
    } finally {
      await cleanupTempUser(tmpId);
    }
  });

  test("3.3 hasAllRoles: u-9 5 个 role 全部满足", async () => {
    assert.equal(await ur.hasAllRoles("u-9", ["admin", "advisor", "leader", "boss", "finance"]), true);
  });

  test("3.4 hasAllRoles: 临时 user (advisor) 缺 finance → false", async () => {
    const tmpId = await createTempUser("advisor");
    try {
      assert.equal(await ur.hasAllRoles(tmpId, ["advisor", "finance"]), false);
    } finally {
      await cleanupTempUser(tmpId);
    }
  });

  test("3.5 hasAnyRole 空数组 → false", async () => {
    assert.equal(await ur.hasAnyRole("u-9", []), false);
  });
});

describe("4. addUserRole (加 role, 幂等)", () => {
  let testUserId;
  let testRole;

  before(async () => {
    // 准备一个临时测试 user (避免污染 u-9)
    testUserId = `u-test-${randomBytes(4).toString("hex")}`;
    testRole = "finance"; // 给一个不影响 u-9 的 role
    await prisma.user.create({
      data: {
        id: testUserId,
        email: `${testUserId}@test.local`,
        name: "Test User",
        role: "advisor",
        workspaceId: "ws-demo-001",
      },
    });
  });

  after(async () => {
    // 清理临时 user
    await prisma.user.deleteMany({ where: { id: testUserId } });
  });

  test("4.1 addUserRole 给新 user 加 role, hasRole 返回 true", async () => {
    const added = await ur.addUserRole(testUserId, testRole);
    assert.equal(added, true, "第一次 addUserRole 应该返 true (新增)");
    assert.equal(await ur.hasRole(testUserId, testRole), true);
  });

  test("4.2 addUserRole 重复 = 幂等 (返 false, 不重复插)", async () => {
    const added2 = await ur.addUserRole(testUserId, testRole);
    assert.equal(added2, false, "第二次 addUserRole 应该返 false (已存在, 跳过)");
    // count 应该还是 1
    const count = await prisma.userRole.count({
      where: { userId: testUserId, role: testRole },
    });
    assert.equal(count, 1);
  });

  test("4.3 addUserRole 非法 role 抛错", async () => {
    await assert.rejects(
      () => ur.addUserRole(testUserId, "fake_role"),
      /无效 role/
    );
  });

  test("4.4 addUserRole 空 userId 抛错", async () => {
    await assert.rejects(
      () => ur.addUserRole("", "admin"),
      /userId 必填/
    );
  });
});

describe("5. removeUserRole (删 role)", () => {
  let testUserId;

  before(async () => {
    testUserId = `u-test-rm-${randomBytes(4).toString("hex")}`;
    await prisma.user.create({
      data: {
        id: testUserId,
        email: `${testUserId}@test.local`,
        name: "Test User RM",
        role: "advisor",
        workspaceId: "ws-demo-001",
      },
    });
    await ur.addUserRole(testUserId, "leader");
    await ur.addUserRole(testUserId, "boss");
  });

  after(async () => {
    await prisma.user.deleteMany({ where: { id: testUserId } });
  });

  test("5.1 removeUserRole 删存在的 role, 返 true", async () => {
    const removed = await ur.removeUserRole(testUserId, "leader");
    assert.equal(removed, true);
    assert.equal(await ur.hasRole(testUserId, "leader"), false);
  });

  test("5.2 removeUserRole 删不存在的 role, 返 false (不抛)", async () => {
    const removed = await ur.removeUserRole(testUserId, "leader"); // 已经删过了
    assert.equal(removed, false);
  });

  test("5.3 removeUserRole 不影响其他 role", async () => {
    await ur.removeUserRole(testUserId, "boss");
    // 应该 boss 没了, 但 User.role (advisor) 还在
    assert.equal(await ur.hasRole(testUserId, "boss"), false);
    assert.equal(await ur.hasRole(testUserId, "advisor"), true); // User.role 兜底
  });

  test("5.4 removeUserRole 非法 role 抛错", async () => {
    await assert.rejects(
      () => ur.removeUserRole(testUserId, "fake_role"),
      /无效 role/
    );
  });
});

describe("6. isValidRole + ALL_ROLES", () => {
  test("6.1 5 个合法 role 都在 ALL_ROLES 里", () => {
    for (const r of ["admin", "advisor", "leader", "boss", "finance"]) {
      assert.equal(ur.isValidRole(r), true);
    }
  });

  test("6.2 ALL_ROLES 顺序固定: admin → advisor → leader → boss → finance", () => {
    assert.deepEqual([...ur.ALL_ROLES], ["admin", "advisor", "leader", "boss", "finance"]);
  });

  test("6.3 isValidRole 非法 role → false", () => {
    assert.equal(ur.isValidRole("superuser"), false);
    assert.equal(ur.isValidRole(""), false);
    assert.equal(ur.isValidRole(null), false);
    assert.equal(ur.isValidRole(undefined), false);
  });
});

describe("7. active-role cookie 解析", () => {
  test("7.1 getActiveRoleFromCookieStore 拿 cookie activeRole", () => {
    const cookieStore = {
      get: (name) => (name === ar.ACTIVE_ROLE_COOKIE ? { value: "advisor" } : undefined),
    };
    assert.equal(ar.getActiveRoleFromCookieStore(cookieStore), "advisor");
  });

  test("7.2 getActiveRoleFromCookieStore 没 cookie → null", () => {
    const cookieStore = { get: () => undefined };
    assert.equal(ar.getActiveRoleFromCookieStore(cookieStore), null);
  });

  test("7.3 getActiveRoleFromCookieStore 非法 cookie → null (容错)", () => {
    const cookieStore = {
      get: (name) => (name === ar.ACTIVE_ROLE_COOKIE ? { value: "fake_role" } : undefined),
    };
    assert.equal(ar.getActiveRoleFromCookieStore(cookieStore), null);
  });

  test("7.4 getActiveRoleFromCookieStore URL 编码兼容", () => {
    const cookieStore = {
      get: (name) => (name === ar.ACTIVE_ROLE_COOKIE ? { value: encodeURIComponent("advisor") } : undefined),
    };
    assert.equal(ar.getActiveRoleFromCookieStore(cookieStore), "advisor");
  });
});

describe("8. resolveActiveRole (cookie 优先 + fallback)", () => {
  test("8.1 activeRole 合法 + userRole 合法 → 返 activeRole", () => {
    assert.equal(ar.resolveActiveRole("leader", "advisor"), "advisor");
  });

  test("8.2 activeRole null → fallback userRole", () => {
    assert.equal(ar.resolveActiveRole("admin", null), "admin");
  });

  test("8.3 activeRole 非法 → fallback userRole", () => {
    assert.equal(ar.resolveActiveRole("leader", "fake_role"), "leader");
  });

  test("8.4 activeRole null + userRole null → 最兜底 'advisor'", () => {
    assert.equal(ar.resolveActiveRole(null, null), "advisor");
  });

  test("8.5 activeRole null + userRole 非法 → 最兜底 'advisor'", () => {
    assert.equal(ar.resolveActiveRole("fake_user_role", null), "advisor");
  });
});

describe("9. setActiveRoleCookie / clearActiveRoleCookie", () => {
  test("9.1 setActiveRoleCookie 写 cookie + URL 编码", () => {
    const writes = [];
    const cookies = {
      set: (name, value, opts) => writes.push({ name, value, opts }),
    };
    ar.setActiveRoleCookie(cookies, "boss");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].name, ar.ACTIVE_ROLE_COOKIE);
    assert.equal(writes[0].value, "boss");
    assert.equal(writes[0].opts.path, "/");
    assert.equal(writes[0].opts.maxAge, 24 * 60 * 60);
    assert.equal(writes[0].opts.sameSite, "lax");
  });

  test("9.2 setActiveRoleCookie 非法 role 抛错", () => {
    const cookies = { set: () => {} };
    assert.throws(() => ar.setActiveRoleCookie(cookies, "fake_role"), /无效 role/);
  });

  test("9.3 clearActiveRoleCookie 写 maxAge=0 清 cookie", () => {
    const writes = [];
    const cookies = {
      set: (name, value, opts) => writes.push({ name, value, opts }),
    };
    ar.clearActiveRoleCookie(cookies);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].value, "");
    assert.equal(writes[0].opts.maxAge, 0);
  });
});