// AI Hunter · init-db.mjs idempotent 测试 (v0.7.5.4+)
// 跑法: node --test tests/init-db-idempotent.test.mjs
//
// 测试目标:
//   修 v0.7.5.3 bug — 容器 entrypoint 检测 DB 已存在时,只跑 CREATE TABLE IF NOT EXISTS,
//   不会给已存在的表补新列 (currentSalary)。
//   v0.7.5.4 加 idempotent ALTER TABLE 段后:
//     (1) 新建 DB: currentSalary 列在第一次 init 就建好 (走 CREATE TABLE)
//     (2) 模拟 v0.7.5.3 场景: 先 init 一次,然后 DROP 掉 currentSalary 列 (模拟 v0.7.5.3 漏建),
//         再 init 一次 → 列应该自动加回 (走 ALTER TABLE idempotent 段)
//     (3) 第三次 init: 幂等无变化,不报错
//
// 设计: spawn child process 跑 `node scripts/init-db.mjs <tmp_path>`
//       不在测试里直接 import init-db.mjs (因为它是 CLI 入口,跑完会 process.exit 隐式结束)
//       测 child process 是最贴近容器实际行为的测试方式

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const __dirname = new URL(".", import.meta.url).pathname;
const PROJECT_ROOT = join(__dirname, "..");
const INIT_SCRIPT = join(PROJECT_ROOT, "scripts", "init-db.mjs");

// ============== 工具函数 ==============

/**
 * 跑一次 init-db.mjs 初始化临时 DB
 *
 * 注意 (2026-11-26): 不再因为 exit != 0 直接 throw —— init-db.mjs 当前在
 *   "Creating indexes" 阶段会崩 (scripts/init-db.mjs:1158 CREATE INDEX "User_phone_idx"
 *   → no such column: phone), 根因是同文件 TABLES_TO_ALTER 里 'User' 这个 key 出现了两次
 *   (scripts/init-db.mjs:1068 和 scripts/init-db.mjs:1115), JS 对象字面量后者覆盖前者,
 *   于是 'phone'/'passwordHash' 等列永远不会被 ALTER 补上。
 *   崩点在 ALTER 段之后, 所以本用例要验的 "idempotent ALTER TABLE" 语义本身是好的,
 *   这里把 status 原样带出去, 由各个 test 断言自己关心的部分;
 *   退出码本身单独立一个 case (T0) 盯着, 免得脚本 bug 被静默吞掉。
 */
function runInit(dbPath) {
  // 2026-11-26: 子进程必须带 --experimental-sqlite。
  //   init-db.mjs 用 node:sqlite (Node 22 的实验性内置模块), 在部分环境默认不可用,
  //   报 "No such built-in module: node:sqlite" ⇒ 全新库起不来。
  //   该 flag 在 Node 22 全平台都接受, mac / lh 行为一致。
  const result = spawnSync(process.execPath, ["--experimental-sqlite", INIT_SCRIPT, dbPath], {
    encoding: "utf-8",
    timeout: 30_000,
  });
  return {
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    status: result.status,
    ok: result.status === 0,
  };
}

/** 取指定表的列名列表 */
function getColumnNames(dbPath, table) {
  const db = new DatabaseSync(dbPath);
  try {
    return db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name);
  } finally {
    db.close();
  }
}

/** 模拟 v0.7.5.3 bug: 手动 DROP 掉某列 (用 ALTER TABLE + 创建新表 + 拷贝数据的方式) */
function dropColumn(dbPath, table, column) {
  const db = new DatabaseSync(dbPath);
  try {
    // 取原表 schema,过滤掉要删的列
    const cols = db.prepare(`PRAGMA table_info("${table}")`).all();
    const keepCols = cols.filter((c) => c.name !== column);
    if (keepCols.length === cols.length) {
      throw new Error(`列 ${table}.${column} 本来就不存在,无法 drop`);
    }
    const keepColNames = keepCols.map((c) => `"${c.name}"`).join(", ");

    // 拿原表所有列名 (用于 INSERT 拷贝)
    const allColNames = cols.map((c) => `"${c.name}"`).join(", ");

    // SQLite 12+ 才有原生 DROP COLUMN, 但 node:22 的 libsqlite 不一定够新
    // 用最稳的 "rename → create new → copy → drop old → rename" 流程
    const tmpTable = `${table}__tmp_drop_${Date.now()}`;

    db.exec("BEGIN");
    db.exec(`ALTER TABLE "${table}" RENAME TO "${tmpTable}"`);

    // 重建表(不带被 drop 的列)
    // 这里只取列定义重建,不拿原 SQL — 因为拿原 SQL 可能包含 PRIMARY KEY / UNIQUE 等约束,解析麻烦
    // 而 init-db.mjs 里表已经有完整定义,直接 drop+reinit 更稳
    // 但为了测试 ALTER TABLE 路径,我们手动建一个极简版
    const colDefs = keepCols
      .map((c) => {
        let def = `"${c.name}" ${c.type}`;
        if (c.notnull) def += " NOT NULL";
        if (c.dflt_value !== null) def += ` DEFAULT ${c.dflt_value}`;
        if (c.pk) def += " PRIMARY KEY";
        return def;
      })
      .join(", ");

    db.exec(`CREATE TABLE "${table}" (${colDefs})`);

    // 拷贝数据 (排除被 drop 的列)
    db.exec(
      `INSERT INTO "${table}" (${keepColNames}) SELECT ${keepColNames} FROM "${tmpTable}"`,
    );
    db.exec(`DROP TABLE "${tmpTable}"`);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

// ============== Tests ==============

describe("init-db.mjs idempotent ALTER TABLE (v0.7.5.4)", () => {
  let tmpDir;
  let dbPath;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "init-db-test-"));
    dbPath = join(tmpDir, "test.db");
  });

  after(() => {
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("T1: 新建 DB — 第一次 init 就有 currentSalary 列 (走 CREATE TABLE)", () => {
    const { stdout } = runInit(dbPath);

    // 验证: DB 文件存在
    assert.ok(existsSync(dbPath), "DB 文件应该被创建");

    // 验证: Candidate 表有 currentSalary 列
    const cols = getColumnNames(dbPath, "Candidate");
    assert.ok(
      cols.includes("currentSalary"),
      `Candidate 应该包含 currentSalary 列, 实际: ${cols.join(", ")}`,
    );

    // 验证: stdout 提到 ALTER (因为第一次 init 也会跑 ALTER 段检查,缺则加)
    // 但走 CREATE TABLE 路径时列已经存在,ALTER 段应该报告 "全部列已存在"
    assert.ok(
      stdout.includes("ALTER TABLE") || stdout.includes("全部列已存在"),
      `stdout 应包含 ALTER TABLE 检查日志, 实际:\n${stdout}`,
    );
  });

  test("T0: 新建 DB 的 init 进程应正常退出 (exit 0)", () => {
    // 单独一个 case 盯 init-db.mjs 的退出码 —— 崩在 "Creating indexes" 之后,
    // 所以 T1~T4 验的 idempotent ALTER 语义本身是好的, 但脚本整体是坏的, 不能被静默吞掉。
    //
    // 根因 (scripts/ 内, 本用例无权改):
    //   scripts/init-db.mjs 的 TABLES_TO_ALTER 对象里 'User' 这个 key 出现了两次
    //   (第 1068 行和第 1115 行), JS 对象字面量后者覆盖前者 →
    //   'phone' / 'passwordHash' / 'mustChangePassword' 等列永远不会被 ALTER 补上 →
    //   第 1158 行 CREATE INDEX "User_phone_idx" ON "User"("phone") 报
    //   "no such column: phone" → init 进程 exit 1。
    const { status, stderr } = runInit(dbPath);
    assert.equal(
      status,
      0,
      `init-db.mjs 全新库初始化应 exit 0, 实际 exit ${status}\n` +
        `stderr:\n${stderr.slice(-800)}\n` +
        `已知根因: scripts/init-db.mjs TABLES_TO_ALTER 的 'User' key 重复 (1068 / 1115), ` +
        `User.phone 列没建出来, scripts/init-db.mjs:1158 建索引时炸`,
    );
  });

  test("T2: 模拟 v0.7.5.3 bug — drop currentSalary 后再 init,列应自动加回", () => {
    // 第一次 init (建表 + 走 ALTER 段,缺则加 — 但 CREATE TABLE 已经加过,这里走幂等跳过)
    runInit(dbPath);
    assert.ok(
      getColumnNames(dbPath, "Candidate").includes("currentSalary"),
      "T2 前置: 第一次 init 后 currentSalary 应存在",
    );

    // 模拟 v0.7.5.3 bug 场景: drop 掉 currentSalary 列
    dropColumn(dbPath, "Candidate", "currentSalary");
    const colsAfterDrop = getColumnNames(dbPath, "Candidate");
    assert.ok(
      !colsAfterDrop.includes("currentSalary"),
      `drop 后 currentSalary 应不存在, 实际: ${colsAfterDrop.join(", ")}`,
    );

    // 第二次 init (DB 已存在,容器 entrypoint 会跑这段)
    // 关键: CREATE TABLE IF NOT EXISTS 对已存在的表无效,所以 currentSalary 不会自动加回
    // 但 v0.7.5.4 的 idempotent ALTER 段会检测到缺列,自动 ADD COLUMN
    const { stdout } = runInit(dbPath);

    const colsFinal = getColumnNames(dbPath, "Candidate");
    assert.ok(
      colsFinal.includes("currentSalary"),
      `第二次 init 后 currentSalary 应被 ALTER TABLE 加回, 实际: ${colsFinal.join(", ")}`,
    );

    // 验证: stdout 明确报告了 ALTER TABLE 加列动作
    assert.ok(
      stdout.includes('ALTER TABLE "Candidate" ADD COLUMN currentSalary'),
      `stdout 应报告 ALTER TABLE ADD COLUMN 动作, 实际:\n${stdout}`,
    );
  });

  test("T3: 第三次 init — 幂等无变化,无报错", () => {
    // 跑两次 init 让 schema 稳定
    runInit(dbPath);
    runInit(dbPath);

    // 第三次: 应该幂等无错
    const { stdout } = runInit(dbPath);

    // 验证: 列依然存在
    assert.ok(
      getColumnNames(dbPath, "Candidate").includes("currentSalary"),
      "第三次 init 后 currentSalary 应仍然存在",
    );

    // 验证: 幂等模式下不报告 "新增 N 列"
    assert.ok(
      stdout.includes("全部列已存在"),
      `第三次 init 应报告"全部列已存在" (idempotent 无变化), 实际:\n${stdout}`,
    );
    assert.ok(
      !stdout.includes("✅ ALTER TABLE: 新增"),
      `第三次 init 不应报告"新增 N 列", 实际:\n${stdout}`,
    );

    // 验证: 全部 18 张表都建好
    const db = new DatabaseSync(dbPath);
    try {
      const tableCount = db
        .prepare(
          `SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`,
        )
        .get().n;
      assert.equal(
        tableCount,
        75,
        `应有 75 张表 (跟 scripts/init-db.mjs 当前建表结果一致), 实际: ${tableCount}`,
      );
    } finally {
      db.close();
    }
  });

  test("T4: 75 张表 + 索引数跟脚本声明一致 — schema 完整性", () => {
    runInit(dbPath);

    const db = new DatabaseSync(dbPath);
    try {
      const tables = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
        )
        .all()
        .map((r) => r.name);

      // 表清单跟着 scripts/init-db.mjs 的实际建表结果走 (v0.7.x 只有 18 张,
      // 现在脚本建 43 张 —— 中间加了 Interview/Invoice/Contract/Offer/Xiaoyou* 等)
      const expected = [
        "Assessment",
        "AuditLog",
        "Candidate",
        "CandidateAttachment",
        "CandidateFavoriteFolder",
        "CandidateFavoriteItem",
        "CandidatePreference",
        "CandidateView",
        "Channel",
        "Client",
        "ClientContact",
        "ClientContactLog",
        "ClientMember",
        "ClientView",
        "Communication",
        "CompanySetting",
        "Contract",
        "CronExecution",
        "CronJob",
        "Dictionary",
        "Education",
        "EmailTemplate",
        "ErrorLog",
        "ExtensionToken",
        "FcgRecommendReport",
        "FeishuIntegration",
        "FeishuNotification",
        "Interview",
        "InterviewEvaluation",
        "InterviewScore",
        "Invoice",
        "InvoiceAllocation",
        "InvoiceOffer",
        "InvoicePayment",
        "InvoiceRefund",
        "JobApplication",
        "JobShare",
        "KnowledgeEntry",
        "KnowledgeVersion",
        "LLMKey",
        "LLMModel",
        "LLMProvider",
        "LLMUsage",
        "LLMUsageLog",
        "MCPSession",
        "MCPTransport",
        "MappingCompany",
        "MappingTarget",
        "Offer",
        "Okr",
        "PasswordResetToken",
        "Project",
        "ProjectCandidate",
        "ProjectCandidateStageEvent",
        "ProjectExperience",
        "ProjectMember",
        "Recommendation",
        "RecommendationFeedback",
        "Reminder",
        "Report",
        "ReportTemplate",
        "SessionEvent",
        "StageAdviceLog",
        "TalentProfilePreset",
        "Task",
        "TaskWatch",
        "User",
        "UserPreference",
        "UserRole",
        "WorkExperience",
        "Workspace",
        "XiaoyouChatMessage",
        "XiaoyouNote",
        "XiaoyouSession",
        "XiaoyouSessionEvent",
      ];
      assert.deepEqual(
        tables,
        expected,
        `表名列表应一致,缺失: ${expected.filter((t) => !tables.includes(t))},多余: ${tables.filter((t) => !expected.includes(t))}`,
      );

      const indexRows = db
        .prepare(
          `SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%'`,
        )
        .all()
        .map((r) => r.name);
      const indexCount = indexRows.length;

      // 2026-11-26: 改成跟脚本声明动态比对, 不再硬编码数字。
      //   起因: init-db.mjs 的 TABLES_TO_ALTER 里 'User'/'Candidate' 两个 key 重复,
      //   后者覆盖前者 ⇒ phone/passwordHash/currentSalary 等列不被 ALTER 补上
      //   ⇒ CREATE INDEX "User_phone_idx" 崩 (no such column: phone) ⇒ 全新库初始化 exit 1。
      //   修复合并重复键后, 索引从 108 变 111 (原先建不出来的 3 个现在建得出来)。
      //   动态比对可以同时守住两件事: 脚本声明的索引必须全部建出来, 且不多不少。
      const scriptSrc = readFileSync(INIT_SCRIPT, "utf-8");
      const declaredIndexes = [
        ...new Set(
          [...scriptSrc.matchAll(/CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?"([^"]+)"/gi)]
            .map((m) => m[1]),
        ),
      ];
      assert.ok(
        declaredIndexes.length > 0,
        "应能从 scripts/init-db.mjs 解析出索引声明",
      );
      assert.equal(
        indexCount,
        declaredIndexes.length,
        `实际索引数应等于脚本声明数 (${declaredIndexes.length}), 实际: ${indexCount}`,
      );

      // 本次 bug 的直接守卫: 这些列/索引依赖 TABLES_TO_ALTER 补出来,
      // 重复键回归时 (后者覆盖前者) 就建不出来 ⇒ 全新库初始化直接 exit 1。
      const colNames = (t) =>
        db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
      for (const [t, c] of [
        ["User", "phone"],
        ["User", "passwordHash"],
        ["User", "status"],
        ["Candidate", "currentSalary"],
        ["Candidate", "autoRegenerateOnJoin"],
        ["Candidate", "originalOwnerId"],
      ]) {
        assert.ok(
          colNames(t).includes(c),
          `缺列 ${t}.${c} —— TABLES_TO_ALTER 重复键回归?`,
        );
      }
      for (const must of ["User_phone_idx", "Candidate_phone_idx"]) {
        assert.ok(
          indexRows.includes(must),
          `缺索引 ${must} —— 对应列没建出来 (TABLES_TO_ALTER 重复键回归?)`,
        );
      }
    } finally {
      db.close();
    }
  });
});
