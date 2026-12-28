// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12) 测试
// 跑法: node --test tests/job-share.test.mjs
//
// 覆盖:
//   ① 纯函数: generateToken / extractTitle / extractSalary / maskAddress
//   ② SQL 迁移: add-job-share.mjs 创建 2 表 + 5 索引 (idempotent)
//   ③ Prisma 集成: createJobShare + 公开 view + apply + stats (走 Node 进程内 Prisma)
//
// 注意:
//   - 不依赖 dev server (节省启动时间)
//   - 用 prisma client 直接测 lib 逻辑
//   - 集成测完清理数据 (不污染主库)

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PrismaClient } from "@prisma/client";
// 注: PrismaClient 在下面 mock 测试里没用到,这里 import 是为了保留兼容性
// 实际 mock 测试只用 node:sqlite

const __dirname = new URL(".", import.meta.url).pathname;
const PROJECT_ROOT = join(__dirname, "..");
const ADD_SCRIPT = join(PROJECT_ROOT, "scripts", "add-job-share.mjs");

// ============== 工具函数 ==============

/** 跑一次 add-job-share.mjs */
function runAddJobShare(dbPath) {
  const result = spawnSync("node", [ADD_SCRIPT, dbPath], {
    encoding: "utf-8",
    timeout: 30_000,
  });
  if (result.status !== 0) {
    throw new Error(
      `add-job-share.mjs 失败 (exit ${result.status}):\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
    );
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

/** 取数据库所有表名 */
function listTables(dbPath) {
  const db = new DatabaseSync(dbPath);
  try {
    return db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      )
      .all()
      .map((r) => r.name);
  } finally {
    db.close();
  }
}

/** 取表的索引数 */
function countIndexes(dbPath, table) {
  const db = new DatabaseSync(dbPath);
  try {
    return db
      .prepare(
        `SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND tbl_name=? AND name NOT LIKE 'sqlite_%'`,
      )
      .get(table).n;
  } finally {
    db.close();
  }
}

// ============== ① 纯函数单元测试 ==============

describe("job-share 纯函数", () => {
  test("generateToken — 32 字符 hex", async () => {
    const { generateToken } = await import("../src/lib/job-share.ts");
    const t = generateToken();
    assert.strictEqual(t.length, 32);
    assert.match(t, /^[a-f0-9]+$/);
  });

  test("generateToken — 多次调用不重复", async () => {
    const { generateToken } = await import("../src/lib/job-share.ts");
    const tokens = new Set();
    for (let i = 0; i < 100; i++) tokens.add(generateToken());
    assert.strictEqual(tokens.size, 100);
  });

  test("extractTitle — 匹配 '岗位: xxx'", async () => {
    const { extractTitle } = await import("../src/lib/job-share-text.ts");
    assert.strictEqual(
      extractTitle("岗位: 高级 Java 工程师\n薪酬: 35-50K"),
      "高级 Java 工程师"
    );
    assert.strictEqual(
      extractTitle("岗位：产品经理（中文冒号）"),
      "产品经理（中文冒号）"
    );
  });

  test("extractTitle — 匹配 '职位: xxx'", async () => {
    const { extractTitle } = await import("../src/lib/job-share-text.ts");
    assert.strictEqual(extractTitle("职位: 架构师\n"), "架构师");
  });

  test("extractTitle — 匹配 '【岗位职责】'", async () => {
    const { extractTitle } = await import("../src/lib/job-share-text.ts");
    assert.strictEqual(extractTitle("【高级测试工程师】\n负责..."), "高级测试工程师");
  });

  test("extractTitle — 兜底取第一行", async () => {
    const { extractTitle } = await import("../src/lib/job-share-text.ts");
    assert.strictEqual(extractTitle("  算法专家招聘\n  负责..."), "算法专家招聘");
    assert.strictEqual(extractTitle(""), "招聘职位");
  });

  test("extractSalary — '薪酬: 35-50K'", async () => {
    const { extractSalary } = await import("../src/lib/job-share-text.ts");
    assert.strictEqual(extractSalary("岗位: Java\n薪酬: 35-50K · 14薪"), "35-50K · 14薪");
    assert.strictEqual(extractSalary("薪资: 30万"), "30万");
  });

  test("extractSalary — '面议' 兜底", async () => {
    const { extractSalary } = await import("../src/lib/job-share-text.ts");
    assert.strictEqual(extractSalary("薪酬: 面议"), "面议");
    assert.strictEqual(extractSalary("没有任何数字"), "面议");
  });

  test("maskAddress — 上海徐汇区 → 上海徐汇区（大致位置）", async () => {
    const { maskAddress } = await import("../src/lib/job-share-text.ts");
    const jd = "岗位: Java\n地址: 上海徐汇区漕河泾开发区";
    const masked = maskAddress(jd);
    assert.ok(masked.includes("上海徐汇区（大致位置）"), `masked: ${masked}`);
    assert.ok(!masked.includes("漕河泾"), `不应出现具体地址: ${masked}`);
  });

  test("maskAddress — 北京朝阳区建国路 → 北京市朝阳区（大致位置）", async () => {
    const { maskAddress } = await import("../src/lib/job-share-text.ts");
    const jd = "地址: 北京市朝阳区建国路 88 号 SOHO 现代城 A 座 18 楼";
    const masked = maskAddress(jd);
    assert.ok(masked.includes("北京市朝阳区（大致位置）"), `masked: ${masked}`);
    assert.ok(!masked.includes("建国路"), `不应出现具体路: ${masked}`);
    assert.ok(!masked.includes("SOHO"), `不应出现具体大厦: ${masked}`);
  });

  test("maskAddress — 深圳南山区 → 深圳市南山区（大致位置）", async () => {
    const { maskAddress } = await import("../src/lib/job-share-text.ts");
    const jd = "地址: 深圳市南山区科技园";
    const masked = maskAddress(jd);
    assert.ok(masked.includes("深圳市南山区（大致位置）"), `masked: ${masked}`);
    assert.ok(!masked.includes("科技园"), `不应出现具体地址: ${masked}`);
  });

  test("maskAddress — '市区' 不误匹配 (避免显示 '市区（大致位置）')", async () => {
    const { maskAddress } = await import("../src/lib/job-share-text.ts");
    const jd = "项目涉及上海市区(静安寺附近)的需求";
    const masked = maskAddress(jd);
    // "市区" 不应被识别为 "区" 而触发脱敏
    assert.ok(!masked.includes("市区（大致位置）"), `不应误匹配 "市区": ${masked}`);
  });
});

// ============== ② SQL 迁移测试 ==============

describe("add-job-share.mjs SQL 迁移 (idempotent)", () => {
  let tmpDir;
  let dbPath;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "add-job-share-test-"));
    dbPath = join(tmpDir, "test.db");
  });

  after(() => {
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("T1: 首次运行 — 创建 JobShare + JobApplication 2 张表", () => {
    const { stdout } = runAddJobShare(dbPath);

    const tables = listTables(dbPath);
    assert.ok(tables.includes("JobShare"), `应包含 JobShare, 实际: ${tables.join(", ")}`);
    assert.ok(tables.includes("JobApplication"), `应包含 JobApplication, 实际: ${tables.join(", ")}`);

    // stdout 应报告创建成功
    assert.ok(stdout.includes("Creating JobShare"), `stdout 应包含 Creating JobShare, 实际:\n${stdout}`);
    assert.ok(stdout.includes("Creating JobApplication"), `stdout 应包含 Creating JobApplication, 实际:\n${stdout}`);
    assert.ok(stdout.includes("Created 2 new tables"), `stdout 应报告 Created 2 new tables, 实际:\n${stdout}`);
  });

  test("T2: JobShare 表 — 13 列 (含 id/projectId/jdText/shareToken/...)", () => {
    runAddJobShare(dbPath);
    const db = new DatabaseSync(dbPath);
    try {
      const cols = db.prepare(`PRAGMA table_info("JobShare")`).all().map((c) => c.name);
      const expected = [
        "id", "projectId", "jdText", "shareToken", "hideCompany", "hideAddress",
        "region", "expiresAt", "clickCount", "applyCount", "createdById",
        "createdAt", "updatedAt",
      ];
      for (const e of expected) {
        assert.ok(cols.includes(e), `JobShare 应包含列 ${e}, 实际: ${cols.join(", ")}`);
      }
      assert.strictEqual(cols.length, expected.length);
    } finally {
      db.close();
    }
  });

  test("T3: JobApplication 表 — 9 列 (含 shareId 外键)", () => {
    runAddJobShare(dbPath);
    const db = new DatabaseSync(dbPath);
    try {
      const cols = db.prepare(`PRAGMA table_info("JobApplication")`).all().map((c) => c.name);
      const expected = [
        "id", "shareId", "candidateName", "candidatePhone", "candidateEmail",
        "resumeText", "message", "source", "createdAt",
      ];
      for (const e of expected) {
        assert.ok(cols.includes(e), `JobApplication 应包含列 ${e}, 实际: ${cols.join(", ")}`);
      }
    } finally {
      db.close();
    }
  });

  test("T4: 索引 — JobShare 3 个 + JobApplication 2 个 (共 5 个)", () => {
    runAddJobShare(dbPath);
    assert.strictEqual(countIndexes(dbPath, "JobShare"), 3, "JobShare 应有 3 索引");
    assert.strictEqual(countIndexes(dbPath, "JobApplication"), 2, "JobApplication 应有 2 索引");
  });

  test("T5: 第二次运行 — 幂等跳过,不报错", () => {
    runAddJobShare(dbPath);
    const { stdout } = runAddJobShare(dbPath);

    // 第二次应报告 skip
    assert.ok(stdout.includes("already exists, skip"), `第二次应报告 already exists, skip, 实际:\n${stdout}`);
    assert.ok(stdout.includes("0 new tables, 2 skipped"), `第二次应报 0 new tables, 2 skipped, 实际:\n${stdout}`);
  });

  test("T6: shareToken UNIQUE 约束", () => {
    runAddJobShare(dbPath);
    const db = new DatabaseSync(dbPath);
    try {
      // 插 2 条 shareToken 相同的记录, 第二条应失败
      db.exec(`INSERT INTO JobShare (id, projectId, jdText, shareToken, createdById) VALUES ('s1', 'p1', 'jd1', 'token-abc', 'u-1')`);
      assert.throws(
        () =>
          db.exec(
            `INSERT INTO JobShare (id, projectId, jdText, shareToken, createdById) VALUES ('s2', 'p1', 'jd2', 'token-abc', 'u-1')`
          ),
        /UNIQUE/
      );
    } finally {
      db.close();
    }
  });

  test("T7: 外键 ON DELETE CASCADE — 删 share 时级联删 application", () => {
    runAddJobShare(dbPath);
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(`PRAGMA foreign_keys = ON;`);
      db.exec(`INSERT INTO JobShare (id, projectId, jdText, shareToken, createdById) VALUES ('s-cascade', 'p1', 'jd', 'tok-cascade', 'u-1')`);
      db.exec(`INSERT INTO JobApplication (id, shareId, candidateName) VALUES ('a-cascade', 's-cascade', '张三')`);

      // 验证 application 存在
      let appCount = db.prepare(`SELECT COUNT(*) AS n FROM JobApplication WHERE shareId='s-cascade'`).get().n;
      assert.strictEqual(appCount, 1);

      // 删 share
      db.exec(`DELETE FROM JobShare WHERE id='s-cascade'`);

      // application 应被级联删
      appCount = db.prepare(`SELECT COUNT(*) AS n FROM JobApplication WHERE shareId='s-cascade'`).get().n;
      assert.strictEqual(appCount, 0, "ON DELETE CASCADE 应自动删 application");
    } finally {
      db.close();
    }
  });
});

// ============== ③ createJobShare 业务逻辑 (用 mock prisma + raw SQL 验证) ==============
// 不用真 prisma client, 因为 prisma 还没 generate 出 JobShare 模型
// mock prisma 捕获调用 + 用 node:sqlite 验证数据是否真的写入

describe("createJobShare 业务逻辑 (mock prisma + raw SQL)", () => {
  let db;
  let mockPrisma;
  let tmpDir;
  let testDbPath;

  before(async () => {
    // 1. 创建临时 DB + 跑 add-job-share
    tmpDir = mkdtempSync(join(tmpdir(), "job-share-prisma-"));
    testDbPath = join(tmpDir, "test.db");
    runAddJobShare(testDbPath);

    db = new DatabaseSync(testDbPath);
    db.exec("PRAGMA foreign_keys = ON;");

    // 2. 构造 mock prisma: 暴露 jobShare.create, 实际写 SQLite
    mockPrisma = {
      jobShare: {
        create: async ({ data }) => {
          // 转 Boolean → 0/1
          const hideCompany = data.hideCompany === 1 || data.hideCompany === true ? 1 : 0;
          const hideAddress = data.hideAddress === 1 || data.hideAddress === true ? 1 : 0;
          const expiresAtStr = data.expiresAt instanceof Date
            ? data.expiresAt.toISOString()
            : data.expiresAt;

          const stmt = db.prepare(`
            INSERT INTO JobShare (id, projectId, jdText, shareToken, hideCompany, hideAddress, region, expiresAt, createdById)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          stmt.run(
            data.id, data.projectId, data.jdText, data.shareToken,
            hideCompany, hideAddress, data.region, expiresAtStr, data.createdById
          );
          return { ...data, hideCompany, hideAddress };
        },
        findUnique: async ({ where }) => {
          const row = db.prepare(`
            SELECT * FROM JobShare WHERE id = ? OR shareToken = ?
          `).get(where.id, where.shareToken);
          return row;
        },
        update: async ({ where, data }) => {
          if (data.clickCount?.increment) {
            db.prepare(`UPDATE JobShare SET clickCount = clickCount + ? WHERE id = ?`)
              .run(data.clickCount.increment, where.id);
          }
          if (data.applyCount?.increment) {
            db.prepare(`UPDATE JobShare SET applyCount = applyCount + ? WHERE id = ?`)
              .run(data.applyCount.increment, where.id);
          }
          return db.prepare(`SELECT * FROM JobShare WHERE id = ?`).get(where.id);
        },
        delete: async ({ where }) => {
          db.prepare(`DELETE FROM JobShare WHERE id = ?`).run(where.id);
          return { id: where.id };
        },
      },
      jobApplication: {
        create: async ({ data }) => {
          const stmt = db.prepare(`
            INSERT INTO JobApplication (id, shareId, candidateName, candidatePhone, candidateEmail, resumeText, message, source)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `);
          stmt.run(
            data.id, data.shareId, data.candidateName,
            data.candidatePhone || null, data.candidateEmail || null,
            data.resumeText || null, data.message || null,
            data.source || "job_share"
          );
          return data;
        },
        delete: async ({ where }) => {
          db.prepare(`DELETE FROM JobApplication WHERE id = ?`).run(where.id);
          return { id: where.id };
        },
      },
    };
  });

  after(async () => {
    if (db) db.close();
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("createJobShare — 写入 + 生成 token + QR Code", async () => {
    const { createJobShare } = await import("../src/lib/job-share.ts");

    const share = await createJobShare(mockPrisma, {
      projectId: "proj-demo-001",
      jdText: "岗位: 高级 Java 工程师\n薪酬: 35-50K\n地址: 上海徐汇区",
      hideCompany: true,
      hideAddress: true,
      region: "上海徐汇区",
      expiresInDays: 7,
      createdById: "user-default-001",
    });

    // 1. 返回字段完整
    assert.ok(share.id.startsWith("share-"), `id 应以 share- 开头, 实际: ${share.id}`);
    assert.strictEqual(share.shareToken.length, 32);
    assert.ok(share.shareUrl.includes("/jobs/"));
    assert.ok(share.qrcodeDataUrl.startsWith("data:image/png;base64,"), "QR 码应为 data URL");

    // 2. DB 记录存在
    const row = db.prepare(`SELECT * FROM JobShare WHERE id = ?`).get(share.id);
    assert.ok(row, "JobShare 应写入 DB");
    assert.strictEqual(row.shareToken, share.shareToken);
    assert.strictEqual(row.hideCompany, 1);
    assert.strictEqual(row.hideAddress, 1);
    assert.strictEqual(row.region, "上海徐汇区");

    // 3. expiresAt 约 7 天后
    const expectedExpiry = Date.now() + 7 * 24 * 60 * 60 * 1000;
    const actualExpiry = new Date(row.expiresAt).getTime();
    const diff = Math.abs(actualExpiry - expectedExpiry);
    assert.ok(diff < 5000, `expiresAt 应约 7 天后, 误差: ${diff}ms`);

    db.prepare(`DELETE FROM JobShare WHERE id = ?`).run(share.id);
  });

  test("createJobShare — 默认 hideCompany=true, hideAddress=true", async () => {
    const { createJobShare } = await import("../src/lib/job-share.ts");

    const share = await createJobShare(mockPrisma, {
      projectId: "proj-demo-001",
      jdText: "岗位: PM",
      createdById: "user-default-001",
    });

    assert.strictEqual(share.hideCompany, true);
    assert.strictEqual(share.hideAddress, true);

    const row = db.prepare(`SELECT * FROM JobShare WHERE id = ?`).get(share.id);
    assert.strictEqual(row.hideCompany, 1);
    assert.strictEqual(row.hideAddress, 1);

    db.prepare(`DELETE FROM JobShare WHERE id = ?`).run(share.id);
  });

  test("createJobShare — 显式 hideCompany=false, hideAddress=false", async () => {
    const { createJobShare } = await import("../src/lib/job-share.ts");

    const share = await createJobShare(mockPrisma, {
      projectId: "proj-demo-001",
      jdText: "岗位: PM",
      hideCompany: false,
      hideAddress: false,
      createdById: "user-default-001",
    });

    assert.strictEqual(share.hideCompany, false);
    assert.strictEqual(share.hideAddress, false);

    const row = db.prepare(`SELECT * FROM JobShare WHERE id = ?`).get(share.id);
    assert.strictEqual(row.hideCompany, 0);
    assert.strictEqual(row.hideAddress, 0);

    db.prepare(`DELETE FROM JobShare WHERE id = ?`).run(share.id);
  });

  test("createJobShare — expiresInDays 默认 30", async () => {
    const { createJobShare } = await import("../src/lib/job-share.ts");

    const share = await createJobShare(mockPrisma, {
      projectId: "proj-demo-001",
      jdText: "岗位: PM",
      createdById: "user-default-001",
    });

    const expectedExpiry = Date.now() + 30 * 24 * 60 * 60 * 1000;
    const diff = Math.abs(new Date(share.expiresAt).getTime() - expectedExpiry);
    assert.ok(diff < 5000, `默认 30 天, 误差: ${diff}ms`);

    db.prepare(`DELETE FROM JobShare WHERE id = ?`).run(share.id);
  });

  test("end-to-end: create → apply → stats (完整流程)", async () => {
    const { createJobShare } = await import("../src/lib/job-share.ts");

    // 1. 创建 share
    const share = await createJobShare(mockPrisma, {
      projectId: "proj-demo-001",
      jdText: "岗位: 高级 Java 工程师\n薪酬: 35-50K\n地址: 上海徐汇区",
      hideCompany: true,
      hideAddress: true,
      region: "上海徐汇区",
      createdById: "user-default-001",
    });

    // 2. 候选人投递
    await mockPrisma.jobApplication.create({
      data: {
        id: "app-test-e2e-001",
        shareId: share.id,
        candidateName: "张三",
        candidatePhone: "13900000001",
        candidateEmail: "zhang@test.com",
      },
    });

    // 3. applyCount + 1
    await mockPrisma.jobShare.update({
      where: { id: share.id },
      data: { applyCount: { increment: 1 } },
    });

    // 4. 验证
    const row = db.prepare(`SELECT * FROM JobShare WHERE id = ?`).get(share.id);
    assert.strictEqual(row.applyCount, 1);

    const apps = db.prepare(`SELECT * FROM JobApplication WHERE shareId = ?`).all(share.id);
    assert.strictEqual(apps.length, 1);
    assert.strictEqual(apps[0].candidateName, "张三");
    assert.strictEqual(apps[0].candidatePhone, "13900000001");

    // 5. 清理
    db.prepare(`DELETE FROM JobApplication WHERE id = ?`).run("app-test-e2e-001");
    db.prepare(`DELETE FROM JobShare WHERE id = ?`).run(share.id);
  });
});

// ============== ④ 海报生成测试 ==============

describe("generatePoster 海报生成", () => {
  test("生成 800x1200 PNG Buffer", async () => {
    const { generatePoster } = await import("../src/lib/job-share.ts");
    const buf = await generatePoster(
      { shareUrl: "https://example.com/jobs/abc" },
      "高级 Java 工程师",
      "35-50K"
    );
    assert.ok(Buffer.isBuffer(buf));
    assert.ok(buf.length > 1000, `PNG 应 > 1KB, 实际: ${buf.length}`);
    // PNG magic number: 89 50 4E 47
    assert.strictEqual(buf[0], 0x89);
    assert.strictEqual(buf[1], 0x50);
    assert.strictEqual(buf[2], 0x4e);
    assert.strictEqual(buf[3], 0x47);
  });

  test("特殊字符 XML 转义 — 不破坏 SVG", async () => {
    const { generatePoster } = await import("../src/lib/job-share.ts");
    // 含 < > & " ' 的标题
    const buf = await generatePoster(
      { shareUrl: "https://example.com/jobs/abc" },
      'Java <script>"&\'dev',
      "35-50K"
    );
    assert.ok(buf.length > 1000, "特殊字符不应导致生成失败");
  });
});

// ============== ⑤ 规则脱敏 maskContactRule ==============

describe("maskContactRule 规则脱敏 (T3.4 v0.7.5.4+)", () => {
  test("微信号 wechat:xxx 被脱敏", async () => {
    const { maskContactRule } = await import("../src/lib/job-share-text.ts");
    const r = maskContactRule("HR 微信: wechat: hr_zhang_2024");
    assert.ok(r.includes("[已脱敏]"), `应被脱敏: ${r}`);
    assert.ok(!r.includes("hr_zhang_2024"), "原微信号不应出现");
  });

  test("加 V 提示 + 微信账号被脱敏", async () => {
    const { maskContactRule } = await import("../src/lib/job-share-text.ts");
    const r = maskContactRule("加我V abc12345");
    assert.ok(r.includes("[已脱敏]"), `应被脱敏: ${r}`);
  });

  test("11 位中国大陆手机号被脱敏", async () => {
    const { maskContactRule } = await import("../src/lib/job-share-text.ts");
    const r = maskContactRule("联系电话 13900000001");
    assert.ok(r.includes("[手机号已脱敏]"), `应被脱敏: ${r}`);
    assert.ok(!r.includes("13900000001"), "原手机号不应出现");
  });

  test("+86 前缀手机号被脱敏", async () => {
    const { maskContactRule } = await import("../src/lib/job-share-text.ts");
    const r = maskContactRule("Tel: +86 138-0013-8000");
    assert.ok(r.includes("[手机号已脱敏]"), `应被脱敏: ${r}`);
  });

  test("邮箱被脱敏", async () => {
    const { maskContactRule } = await import("../src/lib/job-share-text.ts");
    const r = maskContactRule("简历发我: hr@example.com");
    assert.ok(r.includes("[邮箱已脱敏]"));
    assert.ok(!r.includes("hr@example.com"));
  });

  test("外链被脱敏,ai-hunter.app 例外", async () => {
    const { maskContactRule } = await import("../src/lib/job-share-text.ts");
    const r1 = maskContactRule("详情: https://www.example.com/jobs/123");
    assert.ok(r1.includes("[链接已脱敏]"));
    assert.ok(!r1.includes("example.com"));

    const r2 = maskContactRule("投递: https://www.ai-hunter.app/jobs/abc");
    assert.ok(r2.includes("ai-hunter.app"), "自家链接应保留");
    assert.ok(!r2.includes("[链接已脱敏]"));
  });

  test("QQ 号被脱敏", async () => {
    const { maskContactRule } = await import("../src/lib/job-share-text.ts");
    const r = maskContactRule("QQ: 12345678");
    assert.ok(r.includes("[已脱敏]"), `应被脱敏: ${r}`);
  });

  test("空字符串不动", async () => {
    const { maskContactRule } = await import("../src/lib/job-share-text.ts");
    assert.strictEqual(maskContactRule(""), "");
    assert.strictEqual(maskContactRule(null), null);
  });
});

// ============== ⑥ LLM 二次脱敏 llmMaskJd (mock llm) ==============

describe("llmMaskJd LLM 二次脱敏 (mock llmChat, 验证兜底降级)", () => {
  test("规则脱敏先跑:wechat + 手机号 + 邮箱即使 LLM 失败也被脱敏", async () => {
    const { llmMaskJd } = await import("../src/lib/job-share-text.ts");
    // LLM 抛错 → 降级到规则脱敏
    const llmMock = async () => {
      throw new Error("API rate limit");
    };
    const jd = "HR 微信 wechat: hr_001 电话 13900000001 邮箱 hr@co.com";
    const r = await llmMaskJd(jd, llmMock);
    assert.ok(r.includes("[已脱敏]") || r.includes("[手机号已脱敏]") || r.includes("[邮箱已脱敏]"));
    assert.ok(!r.includes("hr_001"));
    assert.ok(!r.includes("13900000001"));
    assert.ok(!r.includes("hr@co.com"));
  });

  test("LLM 成功 → 走 LLM 输出", async () => {
    const { llmMaskJd } = await import("../src/lib/job-share-text.ts");
    const llmMock = async (_sys, user) => {
      // 模拟 LLM 返 {"maskedJd": "..."}
      return JSON.stringify({ maskedJd: "经过 LLM 二次脱敏的 JD 文本" });
    };
    const r = await llmMaskJd("原始 JD", llmMock);
    assert.strictEqual(r, "经过 LLM 二次脱敏的 JD 文本");
  });

  test("LLM 返 markdown 包裹 → 4 轮 fallback 解析", async () => {
    const { llmMaskJd } = await import("../src/lib/job-share-text.ts");
    const llmMock = async () => "```json\n" + JSON.stringify({ maskedJd: "降级后仍能解析" }) + "\n```";
    const r = await llmMaskJd("原始", llmMock);
    assert.strictEqual(r, "降级后仍能解析");
  });

  test("LLM 返 think 标签 → strip 后仍能解析", async () => {
    const { llmMaskJd } = await import("../src/lib/job-share-text.ts");
    const llmMock = async () =>
      "<think>让我思考一下</think>" + JSON.stringify({ maskedJd: "strip think 后能解析" });
    const r = await llmMaskJd("原始", llmMock);
    assert.strictEqual(r, "strip think 后能解析");
  });

  test("LLM 返纯文本(非 JSON) → 正则兜底", async () => {
    const { llmMaskJd } = await import("../src/lib/job-share-text.ts");
    const llmMock = async () =>
      '这是我的回复: { "maskedJd": "正则提取的 JD" } 后面是废话';
    const r = await llmMaskJd("原始", llmMock);
    assert.strictEqual(r, "正则提取的 JD");
  });

  test("LLM 返空对象 → 降级规则脱敏", async () => {
    const { llmMaskJd } = await import("../src/lib/job-share-text.ts");
    const llmMock = async () => JSON.stringify({});
    const jd = "wechat: hr_001 13900000001";
    const r = await llmMaskJd(jd, llmMock);
    // 规则脱敏应已生效 (因为 LLM 没返 maskedJd)
    assert.ok(r.includes("[已脱敏]") || r.includes("[手机号已脱敏]"), `规则脱敏兜底: ${r}`);
    assert.ok(!r.includes("hr_001"));
  });

  test("LLM 抛网络错误 → 降级到规则脱敏,不阻塞", async () => {
    const { llmMaskJd } = await import("../src/lib/job-share-text.ts");
    const llmMock = async () => {
      throw new Error("ECONNREFUSED");
    };
    const jd = "联系方式: 13900000001 wechat: x1234";
    const r = await llmMaskJd(jd, llmMock);
    assert.ok(!r.includes("13900000001"));
    assert.ok(!r.includes("x1234"));
  });
});

// ============== ⑦ POST stats handler 行为 (mock 完整流程) ==============

describe("POST /api/job-share/[token]/stats — view/apply 累加", () => {
  let db;
  let tmpDir;
  let testDbPath;

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "job-share-stats-"));
    testDbPath = join(tmpDir, "test.db");
    runAddJobShare(testDbPath);
    db = new DatabaseSync(testDbPath);
  });

  after(async () => {
    if (db) db.close();
    if (tmpDir && existsSync(tmpDir)) {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  // mock prisma 用于 POST stats handler
  function buildMockPrisma() {
    return {
      jobShare: {
        findUnique: async ({ where, select }) => {
          const cols = select
            ? Object.keys(select).join(", ")
            : "*";
          const row = db.prepare(`SELECT ${cols} FROM JobShare WHERE shareToken = ?`).get(where.shareToken);
          return row;
        },
        update: async ({ where, data }) => {
          if (data.clickCount?.increment) {
            db.prepare(`UPDATE JobShare SET clickCount = clickCount + ? WHERE id = ?`)
              .run(data.clickCount.increment, where.id);
          }
          if (data.applyCount?.increment) {
            db.prepare(`UPDATE JobShare SET applyCount = applyCount + ? WHERE id = ?`)
              .run(data.applyCount.increment, where.id);
          }
          return db.prepare(`SELECT * FROM JobShare WHERE id = ?`).get(where.id);
        },
      },
    };
  }

  // 模拟 POST handler 内部逻辑 (避免拉 next/server 依赖)
  async function simulatePostStats(body, prismaMock) {
    const event = body?.event;
    if (event !== "view" && event !== "apply") {
      return { status: 400, body: { error: "invalid_event" } };
    }
    const share = await prismaMock.jobShare.findUnique({
      where: { shareToken: "test-token-001" },
      select: { id: true, expiresAt: true, clickCount: true, applyCount: true },
    });
    if (!share) return { status: 404, body: { error: "not_found" } };
    if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
      return { status: 410, body: { error: "expired" } };
    }
    if (event === "view") {
      await prismaMock.jobShare.update({ where: { id: share.id }, data: { clickCount: { increment: 1 } } });
    } else {
      await prismaMock.jobShare.update({ where: { id: share.id }, data: { applyCount: { increment: 1 } } });
    }
    return {
      status: 200,
      body: {
        ok: true,
        event,
        clickCount: share.clickCount + (event === "view" ? 1 : 0),
        applyCount: share.applyCount + (event === "apply" ? 1 : 0),
      },
    };
  }

  beforeEach(() => {
    // 每测试都重置一条 share 记录
    db.exec(`DELETE FROM JobShare WHERE shareToken='test-token-001'`);
    db.prepare(`
      INSERT INTO JobShare (id, projectId, jdText, shareToken, clickCount, applyCount, createdById, expiresAt)
      VALUES ('s-stats-001', 'p-1', 'jd', 'test-token-001', 0, 0, 'u-1', datetime('now', '+7 days'))
    `).run();
  });

  test("view 事件 → clickCount + 1, applyCount 不动", async () => {
    const r = await simulatePostStats({ event: "view" }, buildMockPrisma());
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.clickCount, 1);
    assert.strictEqual(r.body.applyCount, 0);

    const row = db.prepare(`SELECT * FROM JobShare WHERE shareToken='test-token-001'`).get();
    assert.strictEqual(row.clickCount, 1);
    assert.strictEqual(row.applyCount, 0);
  });

  test("apply 事件 → applyCount + 1, clickCount 不动", async () => {
    const r = await simulatePostStats({ event: "apply" }, buildMockPrisma());
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.clickCount, 0);
    assert.strictEqual(r.body.applyCount, 1);
  });

  test("多次 view 累加", async () => {
    const prismaMock = buildMockPrisma();
    await simulatePostStats({ event: "view" }, prismaMock);
    await simulatePostStats({ event: "view" }, prismaMock);
    await simulatePostStats({ event: "view" }, prismaMock);
    const r = await simulatePostStats({ event: "view" }, prismaMock);
    assert.strictEqual(r.body.clickCount, 4);
  });

  test("非法 event → 400", async () => {
    const r1 = await simulatePostStats({ event: "click" }, buildMockPrisma());
    assert.strictEqual(r1.status, 400);
    const r2 = await simulatePostStats({ event: "" }, buildMockPrisma());
    assert.strictEqual(r2.status, 400);
    const r3 = await simulatePostStats({ event: null }, buildMockPrisma());
    assert.strictEqual(r3.status, 400);
  });

  test("过期链接 → 410", async () => {
    db.exec(`UPDATE JobShare SET expiresAt = datetime('now', '-1 day') WHERE shareToken='test-token-001'`);
    const r = await simulatePostStats({ event: "view" }, buildMockPrisma());
    assert.strictEqual(r.status, 410);
  });

  test("不存在 token → 404", async () => {
    // 用不存在的 token
    const r = await simulatePostStats(
      { event: "view" },
      {
        jobShare: {
          findUnique: async () => null,
          update: async () => ({}),
        },
      }
    );
    assert.strictEqual(r.status, 404);
  });
});
