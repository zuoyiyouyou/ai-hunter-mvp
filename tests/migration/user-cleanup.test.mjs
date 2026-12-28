// AI Hunter · User 数据清理迁移测试 (v0.8.48)
//
// 跑法: node --test tests/migration/user-cleanup.test.mjs
//
// 覆盖 (8 个 case):
//   1) 备份存在 (dev.db.bak.20260814-pre-u1-delete)
//   2) UserRole 表存在 + 索引存在
//   3) u-9 有 5 个 role (admin/advisor/leader/boss/finance)
//   4) 迁移脚本可重入 (幂等) — 第二次跑,user 数不变,role 数不变
//   5) 合并源 user (u-1/u-7/u-8/u-10) 全部不存在 (if-exists 处理后)
//   6) 测试 user (user-default-001/u-agent-ctx-test/u-ctx-test-001) 不存在
//   7) u-1 不在 User 表, 所有 u-1 的外键引用都迁移到 u-9
//   8) 0 引用指向已删除 user (Project/Communication/Activity 等外键全指向现存 user)
//
// 修正 (2026-08-14 15:43): u-1 也是 demo 数据 (不是真实人), 必须合并到 u-9 后删除
//   - 之前测试 7.1 期望 u-1 保留 — 错误认知, 已修正
//   - 现在 dev.db 应该只剩 u-9 1 个 user
//
// 不依赖 next dev, 直接 prisma 操作

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { existsSync, statSync, copyFileSync, unlinkSync, readFileSync } from "fs";
import { join } from "path";
import { spawnSync } from "child_process";

// v0.8.48 D-37 实战铁律: Prisma 4 把相对路径 file:./prisma/dev.db 解析到
//   schema 所在目录的 prisma/ 子目录 (实际路径是 prisma/prisma/dev.db)
// 跟顶层 prisma/dev.db (lh 部署残留) 是不同 db — 备份/迁移必须用嵌套路径
process.env.DATABASE_URL = "file:./prisma/dev.db";

const PROJECT_ROOT = process.cwd();
const DB_PATH = join(PROJECT_ROOT, "prisma", "prisma", "dev.db");
const TOP_LEVEL_DB_PATH = join(PROJECT_ROOT, "prisma", "dev.db");
const BACKUP_PATH = join(PROJECT_ROOT, "prisma", "prisma", "dev.db.bak.20260814-pre-multirole");

const prisma = new PrismaClient();

// 测试前后备份/恢复, 让测试可重入
const TEST_TEMP_BACKUP = join(PROJECT_ROOT, "prisma", "prisma", "dev.db.test-temp-backup");

before(async () => {
  // 测试前: 把当前 dev.db 备份到 test-temp-backup
  if (existsSync(DB_PATH)) {
    copyFileSync(DB_PATH, TEST_TEMP_BACKUP);
  }
});

after(async () => {
  // 测试后: 恢复原 dev.db 状态 (让重复测试幂等)
  if (existsSync(TEST_TEMP_BACKUP)) {
    copyFileSync(TEST_TEMP_BACKUP, DB_PATH);
    unlinkSync(TEST_TEMP_BACKUP);
  }
  await prisma.$disconnect();
});

// ============== 测试 ==============

describe("1. 备份文件校验", () => {
  test("1.1 dev.db 备份存在 (prisma/prisma/dev.db.bak.20260814-pre-u1-delete)", () => {
    assert.ok(existsSync(BACKUP_PATH), `备份文件不存在: ${BACKUP_PATH}`);
    const stat = statSync(BACKUP_PATH);
    assert.ok(stat.size > 0, "备份文件大小为 0");
  });

  test("1.2 备份文件大小 > 0 (迁移前 db 内容完整)", () => {
    if (!existsSync(BACKUP_PATH)) return;
    const backupStat = statSync(BACKUP_PATH);
    assert.ok(backupStat.size > 0);
  });
});

describe("2. UserRole 表 + 索引", () => {
  test("2.1 UserRole 表存在", async () => {
    const result = await prisma.$queryRawUnsafe(
      `SELECT name FROM sqlite_master WHERE type='table' AND name='UserRole'`
    );
    assert.ok(Array.isArray(result) && result.length > 0, "UserRole 表不存在");
  });

  test("2.2 UserRole 唯一索引 (userId, role) 存在", async () => {
    const result = await prisma.$queryRawUnsafe(
      `SELECT name FROM sqlite_master WHERE type='index' AND name='UserRole_userId_role_key'`
    );
    assert.ok(Array.isArray(result) && result.length > 0, "UserRole_userId_role_key 索引不存在");
  });
});

describe("3. u-9 有 5 个 role", () => {
  test("3.1 u-9 存在", async () => {
    const u = await prisma.user.findUnique({ where: { id: "u-9" } });
    assert.ok(u, "u-9 不存在");
    assert.equal(u.role, "admin");
    assert.equal(u.name, "张伟");
  });

  test("3.2 u-9 UserRole 包含 admin/advisor/leader/boss/finance", async () => {
    const roles = await prisma.$queryRawUnsafe(
      `SELECT role FROM "UserRole" WHERE userId = ? ORDER BY role`,
      "u-9"
    );
    const roleList = roles.map((r) => r.role).sort();
    assert.deepEqual(roleList, ["admin", "advisor", "boss", "finance", "leader"]);
  });

  test("3.3 u-9 唯一索引生效 (重复 role 不能存在)", async () => {
    // 尝试插入重复 role, 应该抛 unique constraint 错误
    let thrown = false;
    try {
      await prisma.$executeRawUnsafe(
        `INSERT INTO "UserRole" ("id", "userId", "role", "createdAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
        `ur_dup_test_${Date.now()}`,
        "u-9",
        "admin" // 重复
      );
    } catch (e) {
      thrown = true;
      assert.ok(e.message.includes("UNIQUE") || e.message.includes("unique") || e.code === "P2002");
    }
    assert.ok(thrown, "重复 role 应该被 unique 索引拒绝, 但插入成功");
  });
});

describe("4. 迁移脚本幂等性", () => {
  test("4.1 第二次跑迁移脚本 = no-op (user 数不变, role 数不变)", async () => {
    const usersBefore = await prisma.user.count();
    const rolesBefore = await prisma.userRole.count();

    // 跑迁移脚本
    const result = spawnSync("node", ["scripts/user-cleanup-migration.mjs"], {
      cwd: PROJECT_ROOT,
      encoding: "utf-8",
      env: { ...process.env, DATABASE_URL: "file:./prisma/dev.db" },
      timeout: 30000,
    });

    assert.equal(result.status, 0, `迁移脚本失败: ${result.stderr}`);
    assert.ok(result.stdout.includes("=== 迁移完成 ==="), "迁移脚本未完成");

    const usersAfter = await prisma.user.count();
    const rolesAfter = await prisma.userRole.count();

    assert.equal(usersAfter, usersBefore, `user 数变化: ${usersBefore} → ${usersAfter}`);
    assert.equal(rolesAfter, rolesBefore, `role 数变化: ${rolesBefore} → ${rolesAfter}`);
  });
});

describe("5. 合并源 user 不存在 (if-exists 处理)", () => {
  test("5.1 u-1 (advisor, 也是 demo 数据, 2026-08-14 15:43 拍板修正) 不在 User 表", async () => {
    const u = await prisma.user.findUnique({ where: { id: "u-1" } });
    assert.equal(u, null);
  });

  test("5.2 u-7 (leader) 不在 User 表", async () => {
    const u = await prisma.user.findUnique({ where: { id: "u-7" } });
    assert.equal(u, null);
  });

  test("5.3 u-8 (boss) 不在 User 表", async () => {
    const u = await prisma.user.findUnique({ where: { id: "u-8" } });
    assert.equal(u, null);
  });

  test("5.4 u-10 (finance) 不在 User 表", async () => {
    const u = await prisma.user.findUnique({ where: { id: "u-10" } });
    assert.equal(u, null);
  });
});

describe("6. 测试 user 不存在", () => {
  test("6.1 user-default-001 不在 User 表", async () => {
    const u = await prisma.user.findUnique({ where: { id: "user-default-001" } });
    assert.equal(u, null);
  });

  test("6.2 u-agent-ctx-test 不在 User 表", async () => {
    const u = await prisma.user.findUnique({ where: { id: "u-agent-ctx-test" } });
    assert.equal(u, null);
  });

  test("6.3 u-ctx-test-001 不在 User 表", async () => {
    const u = await prisma.user.findUnique({ where: { id: "u-ctx-test-001" } });
    assert.equal(u, null);
  });
});

describe("7. u-1 必须迁移到 u-9 后删除 (2026-08-14 15:43 拍板)", () => {
  test("7.1 u-1 不在 User 表 (合并后已删)", async () => {
    const u = await prisma.user.findUnique({ where: { id: "u-1" } });
    assert.equal(u, null);
  });

  test("7.2 u-1 没有 UserRole 残留 (没添加过)", async () => {
    const roles = await prisma.$queryRawUnsafe(
      `SELECT role FROM "UserRole" WHERE userId = ?`,
      "u-1"
    );
    assert.equal(roles.length, 0, `u-1 不应该有 UserRole, 实际: ${JSON.stringify(roles)}`);
  });

  test("7.3 Project.ownerId / mainConsultantId 全部 0 个指向 u-1", async () => {
    const projects = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM "Project" WHERE ownerId = ? OR mainConsultantId = ?`,
      "u-1",
      "u-1"
    );
    assert.equal(Number(projects[0].cnt), 0);
  });

  test("7.4 Candidate.ownerId / originalOwnerId 全部 0 个指向 u-1", async () => {
    const cands = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM "Candidate" WHERE ownerId = ? OR originalOwnerId = ?`,
      "u-1",
      "u-1"
    );
    assert.equal(Number(cands[0].cnt), 0);
  });

  test("7.5 ProjectCandidateStageEvent.byUserId 全部 0 个指向 u-1", async () => {
    const evts = await prisma.$queryRawUnsafe(
      `SELECT COUNT(*) AS cnt FROM "ProjectCandidateStageEvent" WHERE byUserId = ?`,
      "u-1"
    );
    assert.equal(Number(evts[0].cnt), 0);
  });

  test("7.6 dev.db 总 user 数 = 1 (只有 u-9)", async () => {
    const cnt = await prisma.user.count();
    assert.equal(cnt, 1, `期望 1 个 user, 实际: ${cnt}`);
  });

  test("7.7 唯一 user 是 u-9 (维护者)", async () => {
    const users = await prisma.user.findMany({ select: { id: true, name: true } });
    assert.equal(users.length, 1);
    assert.equal(users[0].id, "u-9");
    assert.equal(users[0].name, "张伟");
  });
});

describe("8. 外键完整性 (0 引用指向已删 user)", () => {
  test("8.1 Project.ownerId 全部指向现存 user", async () => {
    const allUsers = await prisma.user.findMany({ select: { id: true } });
    const validIds = new Set(allUsers.map((u) => u.id));

    const projects = await prisma.project.findMany({ select: { id: true, ownerId: true, mainConsultantId: true } });
    for (const p of projects) {
      assert.ok(validIds.has(p.ownerId), `Project ${p.id} ownerId=${p.ownerId} 指向已删 user`);
      if (p.mainConsultantId) {
        assert.ok(validIds.has(p.mainConsultantId), `Project ${p.id} mainConsultantId=${p.mainConsultantId} 指向已删 user`);
      }
    }
  });

  test("8.2 Candidate.ownerId 全部指向现存 user", async () => {
    const allUsers = await prisma.user.findMany({ select: { id: true } });
    const validIds = new Set(allUsers.map((u) => u.id));

    const candidates = await prisma.candidate.findMany({ select: { id: true, ownerId: true, originalOwnerId: true } });
    for (const c of candidates) {
      assert.ok(validIds.has(c.ownerId), `Candidate ${c.id} ownerId=${c.ownerId} 指向已删 user`);
      if (c.originalOwnerId) {
        assert.ok(validIds.has(c.originalOwnerId), `Candidate ${c.id} originalOwnerId=${c.originalOwnerId} 指向已删 user`);
      }
    }
  });

  test("8.3 ProjectCandidateStageEvent.byUserId 全部指向现存 user", async () => {
    const allUsers = await prisma.user.findMany({ select: { id: true } });
    const validIds = new Set(allUsers.map((u) => u.id));

    const evts = await prisma.$queryRawUnsafe(`SELECT id, byUserId FROM "ProjectCandidateStageEvent"`).catch(() => []);
    for (const e of evts) {
      assert.ok(validIds.has(e.byUserId), `ProjectCandidateStageEvent ${e.id} byUserId=${e.byUserId} 指向已删 user`);
    }
  });

  test("8.4 Task/ProjectMember 等关联表 (如果有) 都指向现存 user", async () => {
    const allUsers = await prisma.user.findMany({ select: { id: true } });
    const validIds = new Set(allUsers.map((u) => u.id));

    const members = await prisma.$queryRawUnsafe(`SELECT id, userId FROM "ProjectMember"`).catch(() => []);
    for (const m of members) {
      assert.ok(validIds.has(m.userId), `ProjectMember ${m.id} userId=${m.userId} 指向已删 user`);
    }

    const tasks = await prisma.$queryRawUnsafe(`SELECT id, ownerId, assigneeId FROM "Task"`).catch(() => []);
    for (const t of tasks) {
      assert.ok(validIds.has(t.ownerId), `Task ${t.id} ownerId=${t.ownerId} 指向已删 user`);
      if (t.assigneeId) {
        assert.ok(validIds.has(t.assigneeId), `Task ${t.id} assigneeId=${t.assigneeId} 指向已删 user`);
      }
    }

    const clientMembers = await prisma.$queryRawUnsafe(`SELECT id, userId FROM "ClientMember"`).catch(() => []);
    for (const cm of clientMembers) {
      assert.ok(validIds.has(cm.userId), `ClientMember ${cm.id} userId=${cm.userId} 指向已删 user`);
    }
  });
});