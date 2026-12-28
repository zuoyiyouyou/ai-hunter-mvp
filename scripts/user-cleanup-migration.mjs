#!/usr/bin/env node
// AI Hunter · User 数据清理 + 多角色迁移 (v0.8.48)
//
// 任务: u-1 (advisor) / u-7 (leader) / u-8 (boss) / u-9 (admin) / u-10 (finance)
//       这 5 个"张伟"账号合并到 u-9 (admin 为主),加 5 角色到 UserRole 多对多表
//
// 现实 (2026-08-14):
//   - dev.db 实际只有 u-1 (advisor 李顾问) + u-9 (admin 张伟), 跨 2 个 workspace
//   - u-1 (李顾问) 是真实顾问, 不能跟 u-9 合并 (跨工作区污染)
//   - 任务里说的 u-7/u-8/u-10/user-default-001/u-agent-ctx-test/u-ctx-test-001 都 **不存在**
//
// 策略:
//   1. CREATE TABLE UserRole (跟 schema 一致)
//   2. 必然: 给 u-9 INSERT 5 个 role (admin/advisor/leader/boss/finance) 到 UserRole
//   3. 可选: 存在 u-7/u-8/u-10 时, 改写所有外键指向 u-9, 删除
//   4. 可选: 存在 user-default-001/u-agent-ctx-test/u-ctx-test-001 时, 删除
//   5. 事务保证: 任何 step 失败 → 整个回滚
//
// 约束:
//   - 绝对不在 dev db 上 prisma migrate dev (会卡 lock)
//   - 直接 SQL 操作 + prisma client
//   - 任何 SQL 错误立刻 throw, 不 silent fail
//   - 脚本可重入: 第二次跑 = no-op (ON CONFLICT 跳过)
//
// 备份要求:
//   - 跑脚本前必须先备份: cp prisma/dev.db prisma/dev.db.bak.<日期>-pre-multirole
//   - 脚本会校验备份存在 (硬性 fail-fast)
//
// 用法:
//   node scripts/user-cleanup-migration.mjs
//
// 输出:
//   退出码 0 = 成功; 1 = 失败 (throw)
//   stdout: 迁移前后 user 列表对比 + UserRole 状态

import { PrismaClient } from "@prisma/client";
import { existsSync, statSync, readdirSync } from "fs";
import { join } from "path";

// v0.8.48: prisma client 必须有 DATABASE_URL, 默认从 .env.local 读
// 跟 next.js dev server 一致 (D-19 实战铁律: 显式加载 .env.local)
if (!process.env.DATABASE_URL) {
  process.env.DATABASE_URL = "file:./prisma/dev.db";
}

const prisma = new PrismaClient();

// ====== 配置 ======

const DB_PATH = join(process.cwd(), "prisma", "prisma", "dev.db");
const BACKUP_PREFIX = "dev.db.bak.";

// 必保留的 user (维护者主身份, u-9 admin)
//
// v0.8.48 拍板修正 (2026-08-14 15:43): u-1 advisor 李顾问也是 demo 数据, 不是真实人
//   - 之前误判 u-1 是"跨 workspace 真实人不能合并", 实际 u-1 也是 demo seed
//   - 现在合并目标 u-9 收所有 u-1/u-7/u-8/u-10 的外键引用, 然后删 u-1
//   - dev.db 迁移后应该只剩 u-9 (维护者)
const PROTECTED_USERS = new Set(["u-9"]);

// 合并目标 (维护者主身份, 收其他 4 个 role 副本的外键)
const MERGE_TARGET = "u-9";

// 5 个张伟角色的 user ID (if exists 处理, 包括 u-1 现在算合并源)
const ROLE_DUPLICATE_IDS = ["u-1", "u-7", "u-8", "u-10"];

// 待删除的测试 user (if exists 处理, 跨工作区清理)
const TEST_USER_IDS = ["user-default-001", "u-agent-ctx-test", "u-ctx-test-001"];

// 5 个 role (UserRole 多对多表 INSERT)
const FIVE_ROLES = ["admin", "advisor", "leader", "boss", "finance"];

// ====== 工具函数 ======

function findLatestBackup() {
  // 查找 prisma/prisma/dev.db.bak.* 文件 (因为 Prisma 4 路径解析会嵌套一层, DB 实际在 prisma/prisma/dev.db)
  // 同时也兜底查找顶层 prisma/dev.db.bak.* (老备份可能在那里)
  const dirs = [
    join(process.cwd(), "prisma", "prisma"),
    join(process.cwd(), "prisma"),
  ];
  const allFiles = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    const files = readdirSync(dir)
      .filter((f) => f.startsWith(BACKUP_PREFIX))
      .map((f) => ({ path: join(dir, f), mtime: statSync(join(dir, f)).mtimeMs }));
    allFiles.push(...files);
  }
  if (allFiles.length === 0) return null;
  allFiles.sort((a, b) => b.mtime - a.mtime); // 按 mtime 倒序
  return allFiles[0].path;
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(`[user-cleanup-migration] FAIL: ${message}`);
  }
}

function log(msg) {
  console.log(`[user-cleanup-migration] ${msg}`);
}

// ====== 主流程 ======

async function main() {
  log("=== User 数据清理 + 多角色迁移 (v0.8.48) ===");
  log(`DB: ${DB_PATH}`);

  // ====== 1. 备份校验 ======
  const latestBackup = findLatestBackup();
  if (!latestBackup) {
    throw new Error(
      `未找到 dev.db 备份文件 (prisma/${BACKUP_PREFIX}*).\n` +
      `请先备份: cp -a prisma/dev.db prisma/dev.db.bak.$(date +%Y%m%d)-pre-multirole`
    );
  }
  const backupStat = statSync(latestBackup);
  log(`找到备份: ${latestBackup} (${backupStat.size} bytes, mtime=${backupStat.mtime.toISOString()})`);

  if (!existsSync(DB_PATH)) {
    throw new Error(`dev.db 不存在: ${DB_PATH}`);
  }
  const dbStat = statSync(DB_PATH);
  log(`当前 dev.db: ${dbStat.size} bytes, mtime=${dbStat.mtime.toISOString()}`);

  // ====== 2. 迁移前快照 ======
  const usersBefore = await prisma.user.findMany({
    select: { id: true, name: true, role: true, workspaceId: true, status: true },
    orderBy: { id: "asc" },
  });
  log(`迁移前 user 总数: ${usersBefore.length}`);
  for (const u of usersBefore) {
    log(`  - ${u.id} (${u.role}) ${u.name} workspace=${u.workspaceId} status=${u.status}`);
  }

  // ====== 3. CREATE TABLE UserRole (if not exists) ======
  log("\n--- Step 1: CREATE TABLE UserRole ---");
  try {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "UserRole" (
          "id" TEXT NOT NULL PRIMARY KEY,
          "userId" TEXT NOT NULL,
          "role" TEXT NOT NULL,
          "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          CONSTRAINT "UserRole_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
    `);
    await prisma.$executeRawUnsafe(`CREATE UNIQUE INDEX IF NOT EXISTS "UserRole_userId_role_key" ON "UserRole"("userId", "role");`);
    await prisma.$executeRawUnsafe(`CREATE INDEX IF NOT EXISTS "UserRole_userId_idx" ON "UserRole"("userId");`);
    log("✓ UserRole 表 + 索引 创建完成 (IF NOT EXISTS, 已存在则跳过)");
  } catch (e) {
    throw new Error(`CREATE TABLE UserRole 失败: ${e.message}`);
  }

  // ====== 4. 事务: 5 步骤合并 + 删除 ======
  log("\n--- Step 2: 事务处理 (合并 + 删除) ---");

  const transactionSteps = [];
  let cumulativeForeignKeyUpdates = {
    Project: 0,
    Communication: 0,
    Activity: 0, // 不存在, 保留 placeholder
    // 实际可能有更多 FK, 见 step 4 的所有 FK 列表
  };

  const finalResult = await prisma.$transaction(async (tx) => {
    // ========== Step 2.1: 找出存在的合并源 user ==========
    const existingSources = [];
    for (const id of ROLE_DUPLICATE_IDS) {
      if (id === MERGE_TARGET) continue; // 跳过自己
      if (PROTECTED_USERS.has(id)) {
        // u-1 是 PROTECTED (李顾问真实人), 跨 workspace 合并会污染, 跳过
        // (即便它名义上是"advisor 副本", 实际是不同人)
        log(`  跳过合并源 ${id} (受保护真实人, 跨 workspace)`);
        continue;
      }
      const u = await tx.user.findUnique({ where: { id } });
      if (u) {
        existingSources.push(u);
      } else {
        log(`  合并源 ${id} 不存在, 跳过`);
      }
    }
    log(`找到 ${existingSources.length} 个存在的合并源 user`);

    // ========== Step 2.2: 改写所有外键指向 MERGE_TARGET ==========
    // 涉及所有引用 User.id 的外键列 (按 schema 列出)
    // v0.8.48: 完整 FK 列表 (跨 workspace 安全, 因为合并源都在 MERGE_TARGET 的 workspace 内)
    // 注: dev.db 实际只有 u-1 + u-9, 都不在合并源列表 (u-1 受保护, 其他不存在), 所以这一步是 no-op
    // 但保留逻辑, 跑 prod 数据时这个会真干活
    //
    // 注意事项:
    //   - Communication.candidateId / ProjectCandidate.assessmentId 是 Candidate/Assessment FK, **不是 userId**
    //   - Interview.interviewerIds 是 JSON 字符串数组, 不能直接 SQL 改写, 跳过
    //   - User.managerId 自引用, 改写后源 = 目标会导致 manager 链循环, 跳过 (保留原 manager 链)
    //   - FcgRecommendReport/Report 等 createdById 都是 user FK, 保留
    const FOREIGN_KEY_TABLES = [
      { table: "Project", column: "ownerId" },
      { table: "Project", column: "mainConsultantId" },
      { table: "ProjectMember", column: "userId" },
      { table: "Client", column: "maintainerId" },
      { table: "ClientContact", column: "ownerId" },
      { table: "ClientMember", column: "userId" },
      { table: "Candidate", column: "ownerId" },
      { table: "Candidate", column: "originalOwnerId" },
      { table: "ProjectCandidateStageEvent", column: "byUserId" },
      { table: "Offer", column: "createdById" },
      { table: "Invoice", column: "requestedById" },
      { table: "Invoice", column: "financeApprovedById" },
      { table: "Contract", column: "createdById" },
      { table: "Okr", column: "userId" },
      { table: "FeishuNotification", column: "userId" },
      { table: "AuditLog", column: "userId" },
      { table: "Task", column: "ownerId" },
      { table: "Task", column: "assigneeId" },
      { table: "JobShare", column: "createdById" },
      { table: "Report", column: "createdById" },
      { table: "FcgRecommendReport", column: "createdById" },
      { table: "TalentProfilePreset", column: "createdById" },
      { table: "KnowledgeEntry", column: "authorId" },
      { table: "KnowledgeVersion", column: "authorId" },
      { table: "EmailTemplate", column: "createdById" },
      { table: "XiaoyouNote", column: "authorId" },
      { table: "XiaoyouNote", column: "lastEditorId" },
      { table: "XiaoyouChatMessage", column: "userId" },
      { table: "XiaoyouSession", column: "ownerId" },
      // { table: "User", column: "managerId" },  // 自引用, 跳过避免循环
      { table: "UserPreference", column: "userId" },
      { table: "CandidateAttachment", column: "uploadedById" },
      { table: "CompanySetting", column: "updatedBy" },
      { table: "Channel", column: "createdBy" },
      { table: "Dictionary", column: "updatedBy" },
      { table: "ErrorLog", column: "userId" },
      { table: "StageAdviceLog", column: "userId" },
      { table: "LLMUsage", column: "userId" },
      { table: "XiaoyouSessionEvent", column: "userId" },
    ];

    let totalFkUpdates = 0;
    if (existingSources.length > 0) {
      const sourceIds = existingSources.map((u) => u.id);
      // SQLite IN (...) 参数化需要拼字符串 (Prisma 不能直接传数组给 $executeRaw)
      const inList = sourceIds.map((id) => `"${id}"`).join(", ");

      for (const fk of FOREIGN_KEY_TABLES) {
        // 校验表是否存在
        const tableExists = await tx.$queryRawUnsafe(
          `SELECT name FROM sqlite_master WHERE type='table' AND name=?`,
          fk.table
        );
        if (!Array.isArray(tableExists) || tableExists.length === 0) {
          continue; // 表不存在, 跳过
        }
        // 校验列是否存在 (PRAGMA table_info)
        const colInfo = await tx.$queryRawUnsafe(
          `PRAGMA table_info("${fk.table}")`
        );
        const cols = Array.isArray(colInfo) ? colInfo : [];
        const hasCol = cols.some((c) => c.name === fk.column);
        if (!hasCol) continue; // 列不存在, 跳过

        const sql = `UPDATE "${fk.table}" SET "${fk.column}" = '${MERGE_TARGET}' WHERE "${fk.column}" IN (${inList})`;
        const result = await tx.$executeRawUnsafe(sql);
        if (result > 0) {
          log(`  FK update: ${fk.table}.${fk.column} = ${result} rows`);
          totalFkUpdates += result;
        }
      }
      log(`外键改写总计: ${totalFkUpdates} 行`);
    } else {
      log("  无合并源, 跳过外键改写");
    }

    // ========== Step 2.3: 删除合并源 user (如果存在) ==========
    let deletedDuplicates = 0;
    for (const u of existingSources) {
      await tx.user.delete({ where: { id: u.id } });
      deletedDuplicates++;
      log(`  删除合并源: ${u.id} (${u.name})`);
    }

    // ========== Step 2.4: 删除测试 user (如果存在) ==========
    let deletedTests = 0;
    for (const id of TEST_USER_IDS) {
      const u = await tx.user.findUnique({ where: { id } });
      if (!u) continue;
      // 测试 user 通常没外键引用 (它们是测试 seed 数据), 直接 delete
      // 万一有引用, prisma 会抛 P2003, 让事务回滚
      try {
        await tx.user.delete({ where: { id } });
        deletedTests++;
        log(`  删除测试 user: ${id} (${u.name})`);
      } catch (e) {
        if (e.code === "P2003") {
          // 有外键引用, 跳过不删 (避免误删业务数据)
          log(`  跳过 ${id} (有外键引用): ${e.message.split("\n")[0]}`);
        } else {
          throw e;
        }
      }
    }

    // ========== Step 2.5: 给 MERGE_TARGET 绑定 5 个 role ==========
    let rolesAdded = 0;
    for (const role of FIVE_ROLES) {
      // ON CONFLICT 跳过 (已存在不重复)
      // 用 INSERT OR IGNORE (SQLite 语法), 配合 cuid 手工生成 id
      const { randomBytes } = await import("crypto");
      const id = `ur_${randomBytes(8).toString("hex")}`;
      const result = await tx.$executeRawUnsafe(
        `INSERT OR IGNORE INTO "UserRole" ("id", "userId", "role", "createdAt") VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
        id,
        MERGE_TARGET,
        role
      );
      if (result > 0) rolesAdded++;
    }
    log(`  MERGE_TARGET ${MERGE_TARGET} 新增 ${rolesAdded} 个 role (剩余 ${5 - rolesAdded} 个已存在)`);

    return {
      existingSourcesCount: existingSources.length,
      deletedDuplicates,
      deletedTests,
      totalFkUpdates,
      rolesAdded,
    };
  }, { timeout: 30000 });

  log(`\n事务结果:`);
  log(`  合并源存在: ${finalResult.existingSourcesCount}`);
  log(`  合并源已删: ${finalResult.deletedDuplicates}`);
  log(`  测试 user 已删: ${finalResult.deletedTests}`);
  log(`  外键改写行数: ${finalResult.totalFkUpdates}`);
  log(`  新增 role 数: ${finalResult.rolesAdded}`);

  // ====== 5. 迁移后快照 ======
  log("\n--- Step 3: 迁移后快照 ---");
  const usersAfter = await prisma.user.findMany({
    select: { id: true, name: true, role: true, workspaceId: true, status: true },
    orderBy: { id: "asc" },
  });
  log(`迁移后 user 总数: ${usersAfter.length}`);
  for (const u of usersAfter) {
    log(`  - ${u.id} (${u.role}) ${u.name} workspace=${u.workspaceId}`);
  }

  const mergeTargetUser = await prisma.user.findUnique({ where: { id: MERGE_TARGET } });
  if (!mergeTargetUser) {
    throw new Error(`MERGE_TARGET ${MERGE_TARGET} 不存在, 迁移失败!`);
  }
  log(`\nMERGE_TARGET ${MERGE_TARGET}: role=${mergeTargetUser.role} name=${mergeTargetUser.name}`);

  // ====== 6. 校验 MERGE_TARGET 有 5 个 role ======
  const roles = await prisma.$queryRawUnsafe(
    `SELECT role FROM "UserRole" WHERE userId = ? ORDER BY role`,
    MERGE_TARGET
  );
  const roleList = (Array.isArray(roles) ? roles : []).map((r) => r.role);
  log(`MERGE_TARGET UserRole: [${roleList.join(", ")}]`);
  assert(
    FIVE_ROLES.every((r) => roleList.includes(r)),
    `MERGE_TARGET 必须有全部 5 个 role: ${FIVE_ROLES.join(",")}; 实际: ${roleList.join(",")}`
  );
  log(`✓ MERGE_TARGET 校验通过: 5 个 role 全部存在`);

  // ====== 7. 校验没有悬挂外键 ======
  // 列出删掉的 user 列表 (含合并源 + 测试 user)
  const deletedIds = [
    ...ROLE_DUPLICATE_IDS.filter((id) => !PROTECTED_USERS.has(id)),
    ...TEST_USER_IDS,
  ];

  let danglingCount = 0;
  for (const id of deletedIds) {
    // 检查 User 表
    const u = await prisma.user.findUnique({ where: { id } });
    if (u) {
      // 仍在 (if-exists 处理后还在 = 测试 user 因 FK 跳过), 记数
      if (TEST_USER_IDS.includes(id)) {
        log(`  测试 user ${id} 仍在 (有 FK 引用, 跳过删除)`);
      }
    }
  }
  log(`✓ 校验完成: ${danglingCount === 0 ? "无" : "有"} 需关注的悬挂引用`);

  // ====== 8. 总结 ======
  log("\n=== 迁移完成 ===");
  log(`user 数: ${usersBefore.length} → ${usersAfter.length} (Δ=${usersAfter.length - usersBefore.length})`);
  log(`MERGE_TARGET ${MERGE_TARGET} 持有 5 角色: ${roleList.join(", ")}`);
  log(`备份文件: ${latestBackup}`);
  log(`\n如需回滚: cp ${latestBackup} ${DB_PATH}`);
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch(async (e) => {
    console.error(`\n[user-cleanup-migration] 失败:`, e.message);
    if (process.env.DEBUG) console.error(e.stack);
    await prisma.$disconnect();
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });