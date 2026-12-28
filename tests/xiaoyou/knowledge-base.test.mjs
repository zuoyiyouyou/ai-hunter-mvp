// AI Hunter · M2-6 P1-4 猎头知识库 — 单元测试
// 跑法: node --env-file=.env.local --test tests/xiaoyou/knowledge-base.test.mjs
//
// 覆盖:
//   1. CRUD: createKnowledge / getKnowledge / listKnowledge / deleteKnowledge
//   2. 版本控制: updateKnowledge 自动 +version, version 历史完整
//   3. 搜索: searchKnowledge 中文 LIKE 命中, preview 含高亮
//   4. 鉴权:
//      - finance 全部 7 tool 403
//      - advisor 不能 update 不能 delete
//      - advisor 能 create + read
//      - leader 能 update, 不能 delete
//      - 跨 workspace 不可见
//   5. web-search 富化:
//      - 成功路径: enriched, metadata.enrichmentStatus="enriched"
//      - 失败降级: webSearch 返 null → metadata.enrichmentStatus="skipped"
//
// 数据准备: 走真实 prisma (test.db), 测前清空 KnowledgeEntry 表, 测后清理
//   - 跟 agent-tools.test.mjs 同样的 test.db
//   - 必跑: scripts/seed-test-fixtures.mjs (建 5 user + 2 workspace)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// ============== .env.local 加载 ==============
try {
  for (const line of readFileSync(path.join(PROJECT_ROOT, ".env.local"), "utf-8").split("\n")) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch {}

// 2026-11-26 修: 本地测试统一打 prisma/dev.db (dev server 用的同一个库)
//   .env.local 里 DATABASE_URL=file:./prisma/dev.db 是「相对 schema 目录」解析的
//   (prisma/schema.prisma → prisma/prisma/dev.db), 跟 dev server 实际连的
//   <root>/prisma/dev.db 不是同一个文件 → 查不到 fixture / 写不到 dev server 看到的库。
//   始终指向本地文件库 (不会碰远端/生产库); 需要换库用 TEST_DATABASE_URL 覆盖。
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || `file:${path.join(PROJECT_ROOT, "prisma", "dev.db")}`;

// ============== jiti 加载 TS ==============
const jitiMod = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"));
const jiti = jitiMod(PROJECT_ROOT, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@": path.join(PROJECT_ROOT, "src") },
});

const kbMod = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/knowledge-base.ts"));
const wrapperMod = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
const prismaMod = jiti(path.join(PROJECT_ROOT, "src/lib/prisma.ts"));

const { executeToolSafe, __setExecuteToolForTest } = wrapperMod;
const { TEAM_MEMBERS } = dataMod;
const prisma = prismaMod.prisma;

// ============== 用户 helper ==============
function getUser(id) {
  const u = TEAM_MEMBERS.find((m) => m.id === id);
  if (!u) throw new Error(`user ${id} 不在 TEAM_MEMBERS`);
  return u;
}
function makeCtx(user, extra = {}) {
  return { user, ...extra };
}

// ============== 清理 ==============
async function clearKnowledge() {
  await prisma.knowledgeVersion.deleteMany({});
  await prisma.knowledgeEntry.deleteMany({});
}

before(async () => {
  // 验证 test.db 存在 + 有必要 fixture
  const users = await prisma.user.count();
  if (users < 5) {
    throw new Error("test.db 缺少 fixture, 请跑: DATABASE_URL=file:~/ai-hunter-mvp/prisma/test.db node scripts/seed-test-fixtures.mjs");
  }
  await clearKnowledge();
});

after(async () => {
  await clearKnowledge();
  await prisma.$disconnect();
});

// ========================================================
// 1. CRUD
// ========================================================

describe("1. CRUD: create / get / list / delete", () => {
  test("1.1 createKnowledge → 200 + 自动 version=1", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.createKnowledge({
      category: "salary",
      title: "Java P7 北京 5-8 年 大厂",
      content: "字节/阿里 P7 5-8 年经验 60-80W\n\n包含 base + 期权 + 签字费",
      tags: ["java", "P7", "北京", "薪酬"],
      source: "BOSS 直聘 + 猎头圈内部数据",
      confidence: 85,
    }, makeCtx(admin));

    assert.equal(r.ok, true, `应成功: ${JSON.stringify(r)}`);
    assert.equal(r.toolName, "xiaoyou_knowledge_create");
    assert.equal(r.data.category, "salary");
    assert.equal(r.data.title, "Java P7 北京 5-8 年 大厂");
    assert.equal(r.data.version, 1, "首次创建 version 应为 1");
    assert.equal(r.data.confidence, 85);
    assert.deepEqual(r.data.tags, ["java", "P7", "北京", "薪酬"]);
    assert.equal(r.data.enrichmentStatus, null, "未开 enrichWithWebSearch, status 应 null");
    assert.ok(r.data.id, "应返回 id");
    assert.ok(r.data.versionId, "应返回 versionId");
  });

  test("1.2 getKnowledge → 200 + 1 个 version", async () => {
    const admin = getUser("u-9");
    // 先创建一个
    const create = await kbMod.createKnowledge({
      category: "company",
      title: "字节跳动 晋升通道",
      content: "字节 2-1 → 2-2 → 3-1 → 3-2\n晋升周期 12-18 月",
      tags: ["字节", "晋升"],
    }, makeCtx(admin));
    assert.equal(create.ok, true);

    const r = await kbMod.getKnowledge(create.data.id, makeCtx(admin));
    assert.equal(r.ok, true);
    assert.equal(r.data.id, create.data.id);
    assert.equal(r.data.title, "字节跳动 晋升通道");
    assert.equal(r.data.version, 1);
    assert.equal(r.data.versionCount, 1, "应有 1 个 version");
    assert.equal(r.data.versions.length, 1);
    assert.equal(r.data.versions[0].version, 1);
    assert.equal(r.data.versions[0].changeNote, "init version");
  });

  test("1.3 listKnowledge → 默认过滤软删 + 按 category 过滤", async () => {
    const admin = getUser("u-9");
    // 清空 + 创 3 个不同 category
    await clearKnowledge();
    await kbMod.createKnowledge({ category: "salary", title: "Java P7", content: "x" }, makeCtx(admin));
    await kbMod.createKnowledge({ category: "company", title: "字节晋升", content: "y" }, makeCtx(admin));
    await kbMod.createKnowledge({ category: "trend", title: "AI 工程师供需", content: "z" }, makeCtx(admin));

    // 不带过滤: 3 条
    const all = await kbMod.listKnowledge({}, makeCtx(admin));
    assert.equal(all.ok, true);
    assert.equal(all.data.total, 3);

    // 按 category=salary: 1 条
    const onlySalary = await kbMod.listKnowledge({ category: "salary" }, makeCtx(admin));
    assert.equal(onlySalary.data.total, 1);
    assert.equal(onlySalary.data.items[0].category, "salary");
  });

  test("1.4 deleteKnowledge → 软删 (deletedAt + deletedById)", async () => {
    const admin = getUser("u-9");
    await clearKnowledge();
    const create = await kbMod.createKnowledge({
      category: "general", title: "测试删除", content: "soft delete test",
    }, makeCtx(admin));
    assert.equal(create.ok, true);

    const del = await kbMod.deleteKnowledge(create.data.id, makeCtx(admin));
    assert.equal(del.ok, true);
    assert.ok(del.data.deletedAt, "应返回 deletedAt");
    assert.equal(del.data.deletedById, "u-9", "应记录 deletedById");
    assert.equal(del.data.alreadyDeleted, false);

    // 再次删: 返 alreadyDeleted=true
    const del2 = await kbMod.deleteKnowledge(create.data.id, makeCtx(admin));
    assert.equal(del2.ok, true);
    assert.equal(del2.data.alreadyDeleted, true);

    // list 默认过滤: 0 条
    const list = await kbMod.listKnowledge({}, makeCtx(admin));
    assert.equal(list.data.total, 0, "软删后默认列表应过滤掉");

    // includeDeleted=true: 仍能查到
    const listAll = await kbMod.listKnowledge({ includeDeleted: true }, makeCtx(admin));
    assert.equal(listAll.data.total, 1);
  });

  test("1.5 createKnowledge 缺 title → invalid_args 400", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.createKnowledge({
      category: "salary", title: "", content: "x",
    }, makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "missing_title");
  });

  test("1.6 createKnowledge content 超 50000 字 → invalid_args 400", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.createKnowledge({
      category: "salary", title: "test", content: "x".repeat(50001),
    }, makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "content_too_long");
  });

  test("1.7 createKnowledge category 非法 → invalid_category 400", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.createKnowledge({
      category: "fake_category", title: "test", content: "x",
    }, makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_category");
  });

  test("1.8 getKnowledge 不存在 → not_found", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.getKnowledge("non-existent-id", makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "not_found");
  });
});

// ========================================================
// 2. 版本控制
// ========================================================

describe("2. 版本控制: updateKnowledge 自动 +version + history", () => {
  test("2.1 updateKnowledge 一次 → version=2, history=2 条", async () => {
    const admin = getUser("u-9");
    await clearKnowledge();
    const create = await kbMod.createKnowledge({
      category: "salary", title: "Java P7 北京", content: "v1 60-70W",
    }, makeCtx(admin));
    assert.equal(create.ok, true);

    const upd = await kbMod.updateKnowledge(create.data.id, {
      changeNote: "更新 2026 Q2 数据",
      content: "v2 70-85W (含期权)",
      confidence: 90,
    }, makeCtx(admin));
    assert.equal(upd.ok, true, `update 应成功: ${JSON.stringify(upd)}`);
    assert.equal(upd.data.version, 2, "新 version 应为 2");
    assert.equal(upd.data.previousVersion, 1);
    assert.equal(upd.data.content, "v2 70-85W (含期权)");
    assert.equal(upd.data.confidence, 90);

    // history
    const hist = await kbMod.getKnowledgeHistory(create.data.id, makeCtx(admin));
    assert.equal(hist.ok, true);
    assert.equal(hist.data.currentVersion, 2);
    assert.equal(hist.data.totalVersions, 2);
    assert.equal(hist.data.versions[0].version, 2, "最新 version 在最前");
    assert.equal(hist.data.versions[0].changeNote, "更新 2026 Q2 数据");
    assert.equal(hist.data.versions[1].version, 1);
    assert.equal(hist.data.versions[1].changeNote, "init version");
  });

  test("2.2 updateKnowledge 多次 → version 顺序递增", async () => {
    const admin = getUser("u-9");
    await clearKnowledge();
    const create = await kbMod.createKnowledge({
      category: "channel", title: "Boss 高级搜索", content: "v1",
    }, makeCtx(admin));

    for (let i = 2; i <= 5; i++) {
      const u = await kbMod.updateKnowledge(create.data.id, {
        changeNote: `update ${i}`,
        content: `v${i} content`,
      }, makeCtx(admin));
      assert.equal(u.ok, true);
      assert.equal(u.data.version, i);
    }

    const hist = await kbMod.getKnowledgeHistory(create.data.id, makeCtx(admin));
    assert.equal(hist.data.totalVersions, 5);
    assert.deepEqual(hist.data.versions.map((v) => v.version), [5, 4, 3, 2, 1]);
  });

  test("2.3 updateKnowledge 缺 changeNote → missing_change_note", async () => {
    const admin = getUser("u-9");
    await clearKnowledge();
    const create = await kbMod.createKnowledge({
      category: "general", title: "test", content: "x",
    }, makeCtx(admin));

    const r = await kbMod.updateKnowledge(create.data.id, {
      content: "new", changeNote: "",
    }, makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "missing_change_note");
  });

  test("2.4 updateKnowledge 无任何字段改动 → no_changes", async () => {
    const admin = getUser("u-9");
    await clearKnowledge();
    const create = await kbMod.createKnowledge({
      category: "general", title: "test", content: "x",
    }, makeCtx(admin));

    const r = await kbMod.updateKnowledge(create.data.id, {
      changeNote: "no change",
    }, makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_changes");
  });

  test("2.5 updateKnowledge 软删 entry → not_found", async () => {
    const admin = getUser("u-9");
    await clearKnowledge();
    const create = await kbMod.createKnowledge({
      category: "general", title: "test", content: "x",
    }, makeCtx(admin));
    await kbMod.deleteKnowledge(create.data.id, makeCtx(admin));

    const r = await kbMod.updateKnowledge(create.data.id, {
      changeNote: "after delete", content: "new",
    }, makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "not_found");
  });
});

// ========================================================
// 3. 搜索
// ========================================================

describe("3. 搜索: 中文 LIKE 全文命中 + 高亮", () => {
  before(async () => {
    const admin = getUser("u-9");
    await clearKnowledge();
    await kbMod.createKnowledge({
      category: "salary",
      title: "Java P7 北京 5-8 年",
      content: "字节跳动 P7 5-8 年经验 大厂薪酬范围 60-80W",
      tags: ["java", "P7", "北京"],
    }, makeCtx(admin));
    await kbMod.createKnowledge({
      category: "company",
      title: "字节跳动 晋升通道",
      content: "字节 P7 → 2-2 → 3-1, 12-18 月",
      tags: ["字节", "晋升"],
    }, makeCtx(admin));
    await kbMod.createKnowledge({
      category: "trend",
      title: "AI 工程师供需 2026",
      content: "供需比 1:8, 资深 P7 紧缺",
      tags: ["AI", "P7"],
    }, makeCtx(admin));
  });

  test("3.1 searchKnowledge query='Java' → 命中 1 条", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.searchKnowledge({ query: "Java" }, makeCtx(admin));
    assert.equal(r.ok, true);
    assert.equal(r.data.searchMode, "like-substring");
    assert.ok(r.data.total >= 1);
    assert.ok(r.data.items[0].titleHighlight.includes("<mark>Java</mark>") ||
              r.data.items[0].preview.includes("<mark>Java</mark>"),
              "应含 <mark> 高亮");
  });

  test("3.2 searchKnowledge query='P7' → 命中多条 (Java + AI + 字节晋升 content)", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.searchKnowledge({ query: "P7" }, makeCtx(admin));
    assert.equal(r.ok, true);
    // 至少 2 条 (Java salary + 字节晋升 content + AI trend)
    assert.ok(r.data.total >= 2, `P7 应至少 2 条, 实际 ${r.data.total}`);
  });

  test("3.3 searchKnowledge category + query 组合 → 仅命中该 category", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.searchKnowledge({
      query: "P7", category: "salary",
    }, makeCtx(admin));
    assert.equal(r.ok, true);
    assert.ok(r.data.total >= 1);
    r.data.items.forEach((it) => {
      assert.equal(it.category, "salary");
    });
  });

  test("3.4 searchKnowledge 缺 query → missing_query 400", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.searchKnowledge({}, makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "missing_query");
  });

  test("3.5 searchKnowledge 默认过滤软删", async () => {
    const admin = getUser("u-9");
    // 软删第 1 条
    const list = await kbMod.listKnowledge({ category: "salary" }, makeCtx(admin));
    if (list.data.total > 0) {
      await kbMod.deleteKnowledge(list.data.items[0].id, makeCtx(admin));
    }
    const r = await kbMod.searchKnowledge({ query: "P7" }, makeCtx(admin));
    r.data.items.forEach((it) => {
      assert.equal(it.deletedAt, null, "软删不应被搜到");
    });
  });
});

// ========================================================
// 4. 鉴权
// ========================================================

describe("4. 鉴权: 角色 + workspace 隔离", () => {
  before(async () => {
    await clearKnowledge();
    const admin = getUser("u-9");
    await kbMod.createKnowledge({
      category: "salary", title: "测试鉴权 entry", content: "x",
    }, makeCtx(admin));
  });

  test("4.1 finance (u-10) 7 tool 全 403 no_permission (走 wrapper TOOL_ROLE_MATRIX)", async () => {
    const finance = getUser("u-10");
    for (const toolName of [
      "xiaoyou_knowledge_create", "xiaoyou_knowledge_update", "xiaoyou_knowledge_delete",
      "xiaoyou_knowledge_list", "xiaoyou_knowledge_get", "xiaoyou_knowledge_search",
      "xiaoyou_knowledge_history",
    ]) {
      const args = toolName === "xiaoyou_knowledge_create"
        ? { category: "salary", title: "x", content: "y" }
        : toolName === "xiaoyou_knowledge_update"
        ? { id: "any", changeNote: "x" }
        : toolName === "xiaoyou_knowledge_list"
        ? {}
        : toolName === "xiaoyou_knowledge_search"
        ? { query: "x" }
        : { id: "any" };

      const result = await executeToolSafe(toolName, args, makeCtx(finance));
      assert.equal(result.ok, false, `${toolName} 应失败`);
      assert.equal(result.error, "no_permission", `${toolName} 应 no_permission, 实际 ${result.error}`);
      assert.equal(result.code, 403);
    }
  });

  test("4.2 advisor (u-1) create OK + read OK + update 403 + delete 403", async () => {
    const advisor = getUser("u-1");
    const admin = getUser("u-9");

    // create OK
    const c = await executeToolSafe("xiaoyou_knowledge_create",
      { category: "salary", title: "advisor test", content: "test" },
      makeCtx(advisor));
    assert.equal(c.ok, true, `advisor create 应成功: ${JSON.stringify(c)}`);

    // read OK
    const g = await executeToolSafe("xiaoyou_knowledge_get", { id: c.data.id }, makeCtx(advisor));
    assert.equal(g.ok, true);

    // update 403
    const u = await executeToolSafe("xiaoyou_knowledge_update",
      { id: c.data.id, changeNote: "test", content: "new" },
      makeCtx(advisor));
    assert.equal(u.ok, false);
    assert.equal(u.error, "no_permission", "advisor 不能 update");
    assert.match(u.message, /advisor.*无权/);

    // delete 403
    const d = await executeToolSafe("xiaoyou_knowledge_delete", { id: c.data.id }, makeCtx(advisor));
    assert.equal(d.ok, false);
    assert.equal(d.error, "no_permission", "advisor 不能 delete");
  });

  test("4.3 leader (u-7) update OK + delete 403", async () => {
    const leader = getUser("u-7");
    const admin = getUser("u-9");
    // 先 create 一个 (admin)
    const c = await kbMod.createKnowledge({
      category: "salary", title: "leader test", content: "v1",
    }, makeCtx(admin));

    // leader update OK
    const u = await executeToolSafe("xiaoyou_knowledge_update",
      { id: c.data.id, changeNote: "leader 更新", content: "v2" },
      makeCtx(leader));
    assert.equal(u.ok, true, `leader update 应成功: ${JSON.stringify(u)}`);
    assert.equal(u.data.version, 2);

    // leader delete 403
    const d = await executeToolSafe("xiaoyou_knowledge_delete", { id: c.data.id }, makeCtx(leader));
    assert.equal(d.ok, false);
    assert.equal(d.error, "no_permission", "leader 不能 delete");
  });

  test("4.4 boss (u-8) update OK + delete OK", async () => {
    const boss = getUser("u-8");
    const admin = getUser("u-9");
    const c = await kbMod.createKnowledge({
      category: "general", title: "boss test", content: "v1",
    }, makeCtx(admin));

    const u = await executeToolSafe("xiaoyou_knowledge_update",
      { id: c.data.id, changeNote: "boss 更新", content: "v2" },
      makeCtx(boss));
    assert.equal(u.ok, true);

    const d = await executeToolSafe("xiaoyou_knowledge_delete", { id: c.data.id }, makeCtx(boss));
    assert.equal(d.ok, true);
  });

  test("4.5 跨 workspace: u-1 (ws-demo-001) 不能看 u-9 创建的 ws-default-001 entry", async () => {
    // u-9 admin, 在 test seed 里被 upsert 到 ws-demo-001, 但 admin 可跨 ws
    // 这里测核心: advisor u-1 (ws-demo-001) 看 ws-default-001 的 entry 应 forbidden
    // 创建 admin 临时插入一个 ws-default-001 的 entry (用 prisma 直接 insert 绕开 createKnowledge)
    await prisma.knowledgeEntry.create({
      data: {
        id: "cross-ws-test-entry",
        workspaceId: "ws-default-001",
        category: "salary",
        title: "跨 ws 测试",
        content: "test",
        tags: "[]",
        confidence: 80,
        version: 1,
        createdById: "u-9",
      },
    });

    const advisor = getUser("u-1");
    const g = await executeToolSafe("xiaoyou_knowledge_get", { id: "cross-ws-test-entry" }, makeCtx(advisor));
    assert.equal(g.ok, false);
    // wrapper 把 forbidden 归类为 no_permission (跟 add_communication 一致)
    assert.equal(g.error, "no_permission", "跨 workspace get 应 no_permission (wrapper 归类)");
    assert.equal(g.code, 403);
    assert.match(g.message, /workspace/);

    const list = await executeToolSafe("xiaoyou_knowledge_list", {}, makeCtx(advisor));
    assert.equal(list.ok, true);
    assert.equal(list.data.items.find((it) => it.id === "cross-ws-test-entry"), undefined,
      "跨 ws entry 不应在 list 里");

    // 清理
    await prisma.knowledgeEntry.delete({ where: { id: "cross-ws-test-entry" } });
  });
});

// ========================================================
// 5. web-search 富化
// ========================================================

describe("5. web-search 富化: 成功 + 降级 skipped", () => {
  test("5.1 enrichWithWebSearch=true + DuckDuckGo 可达 → enrichmentStatus='enriched'", async () => {
    // 这个测试依赖网络, 跑超时/失败不视为测试失败 (有 5.2 兜底)
    const admin = getUser("u-9");
    await clearKnowledge();

    const r = await kbMod.createKnowledge({
      category: "salary",
      title: "Java 高级工程师 北京 5-8 年 大厂",
      content: "原内容: 60-80W",
      enrichWithWebSearch: true,
    }, makeCtx(admin));

    assert.equal(r.ok, true, `应成功: ${JSON.stringify(r)}`);
    assert.ok(["enriched", "skipped"].includes(r.data.enrichmentStatus),
      `enrichmentStatus 应是 enriched 或 skipped, 实际 ${r.data.enrichmentStatus}`);
    if (r.data.enrichmentStatus === "enriched") {
      // 验证 content 含 web search 补充资料
      assert.match(r.data.content, /补充资料 \(web search\)/, "成功路径 content 应含补充资料");
      assert.ok(r.data.metadata?.enrichmentSources?.length > 0, "应有 enrichmentSources");
    } else {
      // skipped: 验证 metadata 记录了原因
      assert.ok(r.data.metadata, "skipped 也应有 metadata 记录原因");
      assert.equal(r.data.metadata.enrichmentStatus, "skipped");
    }
  });

  test("5.2 enrichWithWebSearch 失败时 webSearch 直接返 null → metadata status='skipped'", async () => {
    // 通过不可达 query 触发降级 (webSearch mock 返 null)
    const admin = getUser("u-9");
    await clearKnowledge();

    // 替换 webSearch 让它返 null
    // 2026-11-26 修: 不能直接改模块导出 (kbMod.webSearch = ...) ——
    //   ESM namespace / jiti re-export 的导出是只读 getter, 赋值会抛
    //   "Cannot set property webSearch of #<Object> which has only a getter"。
    //   src/lib/xiaoyou/knowledge-base-handlers.ts 提供了专门的测试 hook:
    //   _setWebSearchOverride / _resetWebSearchOverride (见该文件注释)。
    kbMod._setWebSearchOverride(async () => null);

    try {
      const r = await kbMod.createKnowledge({
        category: "salary",
        title: "test skipped",
        content: "原内容",
        enrichWithWebSearch: true,
      }, makeCtx(admin));

      assert.equal(r.ok, true);
      assert.equal(r.data.enrichmentStatus, "skipped");
      assert.equal(r.data.content, "原内容", "skipped 时 content 应等于原内容");
      assert.equal(r.data.metadata?.enrichmentStatus, "skipped");
      assert.match(r.data.metadata?.reason || "", /网络|超时|解析|webSearch 返回空/);
    } finally {
      kbMod._resetWebSearchOverride();
    }
  });

  test("5.3 enrichWithWebSearch 未传 → 不富化, content 等于原内容", async () => {
    const admin = getUser("u-9");
    await clearKnowledge();

    const r = await kbMod.createKnowledge({
      category: "salary",
      title: "no enrich",
      content: "原内容 only",
    }, makeCtx(admin));

    assert.equal(r.ok, true);
    assert.equal(r.data.enrichmentStatus, null);
    assert.equal(r.data.content, "原内容 only");
    assert.equal(r.data.metadata, null);
  });

  test("5.4 deriveSearchQuery 推导正确 (title + category + year)", () => {
    assert.equal(kbMod.deriveSearchQuery("Java P7 北京", "salary").includes("Java P7 北京"), true);
    assert.equal(kbMod.deriveSearchQuery("Java P7 北京", "salary").includes("薪酬"), true);
    assert.equal(kbMod.deriveSearchQuery("字节跳动", "company").includes("组织架构"), true);
    assert.equal(kbMod.deriveSearchQuery("Boss", "channel").includes("boolean"), true);
  });
});

// ========================================================
// 6. executeKnowledgeTool 路由
// ========================================================

describe("6. executeKnowledgeTool 路由", () => {
  test("6.1 未知 tool → unknown_tool", async () => {
    const admin = getUser("u-9");
    const r = await kbMod.executeKnowledgeTool("fake_kb_tool", {}, makeCtx(admin));
    assert.equal(r.ok, false);
    assert.equal(r.error, "unknown_tool");
  });

  test("6.2 7 个 tool 路由都可达", async () => {
    const admin = getUser("u-9");
    await clearKnowledge();

    const c = await kbMod.executeKnowledgeTool("xiaoyou_knowledge_create",
      { category: "salary", title: "route test", content: "x" }, makeCtx(admin));
    assert.equal(c.ok, true);
    const id = c.data.id;

    const l = await kbMod.executeKnowledgeTool("xiaoyou_knowledge_list", {}, makeCtx(admin));
    assert.equal(l.ok, true);

    const g = await kbMod.executeKnowledgeTool("xiaoyou_knowledge_get", { id }, makeCtx(admin));
    assert.equal(g.ok, true);

    const u = await kbMod.executeKnowledgeTool("xiaoyou_knowledge_update",
      { id, changeNote: "route update", content: "y" }, makeCtx(admin));
    assert.equal(u.ok, true);

    const h = await kbMod.executeKnowledgeTool("xiaoyou_knowledge_history", { id }, makeCtx(admin));
    assert.equal(h.ok, true);
    assert.equal(h.data.totalVersions, 2);

    const s = await kbMod.executeKnowledgeTool("xiaoyou_knowledge_search", { query: "route" }, makeCtx(admin));
    assert.equal(s.ok, true);

    const d = await kbMod.executeKnowledgeTool("xiaoyou_knowledge_delete", { id }, makeCtx(admin));
    assert.equal(d.ok, true);
  });
});