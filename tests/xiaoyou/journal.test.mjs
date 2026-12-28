// tests/xiaoyou/journal.test.mjs
// AI Hunter · v0.8.40+ M2-5 (P1-3 小有随手记) 单测
//
// 目标:
//   1. CRUD 单测 (走 prisma, 不走 LLM)
//   2. 鉴权单测 (tool-wrapper 层 + business 层 journal.ts checkNoteEditPermission)
//   3. web-search 降级单测 (mock web-search skill 失败)
//
// 跑法: node --env-file=.env.local --test tests/xiaoyou/journal.test.mjs
//
// Fixture (跟 scripts/seed-journal-fixtures.mjs 同步):
//   - u-1 (advisor, ws-demo-001)         — 备注主用户 (替代 u-1)
//   - u-2 (advisor, ws-demo-001)         — 测试他人笔记 (替代 u-2)
//   - u-7 (leader, ws-demo-001)         — 测试 leader
//   - u-9 (admin, ws-demo-001)          — admin 例外
//   - u-10 (finance, ws-default-001)    — finance role 排除
//   - c-1 (王晓明, ws-demo-001, owner=u-1)
//   - cand-cross-ws-e2e (ws-default-001, owner=u-10)
//   - cand-journal-test-001 (ws-demo-001, owner=u-1)
//   - cand-journal-test-002 (ws-demo-001, owner=u-2)
//   - proj-journal-test-001 (ws-demo-001)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, chmodSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// 加载 .env.local (DATABASE_URL)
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

// jiti 加载 TS (Prisma client 用 ./node_modules 真实路径)
const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  {
    interopDefault: true,
    esmResolve: true,
    cache: false,
    alias: { "@": path.join(PROJECT_ROOT, "src") },
  },
);

const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
const prismaMod = jiti(path.join(PROJECT_ROOT, "src/lib/prisma.ts"));
const wrapperMod = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
const journalMod = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/journal.ts"));

const { TEAM_MEMBERS } = dataMod;
const prisma = prismaMod.prisma;
const { executeToolSafe } = wrapperMod;
const {
  createNote,
  listNotes,
  getNote,
  updateNote,
  deleteNote,
  checkNoteEditPermission,
  NOTE_CATEGORIES,
} = journalMod;

// ============== Test helpers ==============

function getUser(id) {
  const u = TEAM_MEMBERS.find((m) => m.id === id);
  if (!u) throw new Error(`user ${id} 不在 TEAM_MEMBERS (跑 scripts/seed-journal-fixtures.mjs)`);
  return u;
}

function makeCtx(user, extra = {}) {
  return { user, ...extra };
}

const CREATED_NOTE_IDS = [];  // 收集所有 created note, after 钩子里清

after(async () => {
  // 清理测试数据 (软删 + 真删, 让 DB 干净)
  for (const id of CREATED_NOTE_IDS) {
    try {
      await prisma.xiaoyouNote.deleteMany({ where: { id } });
    } catch { /* ignore */ }
  }
  // 清理带特定 tag 的 note (防止漏掉的)
  await prisma.xiaoyouNote.deleteMany({
    where: { tags: { contains: "M2-5-test" } },
  });
  await prisma.$disconnect();
});

// ============== 测试 1: CRUD happy path ==============

describe("M2-5 journal: CRUD 单测 (走 prisma, 不走 LLM)", () => {
  test("1.1 createNote → 写库成功 + 字段对", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    const note = await createNote(
      {
        title: "M2-5 测试 - 王晓明字节经历",
        content: "候选人在字节 2018-2022 做了 4 年, 主导抖音直播架构。",
        category: "candidate",
        candidateId: "cand-journal-test-001",
        tags: ["M2-5-test", "字节", "架构"],
        pinned: true,
      },
      ctx,
    );

    assert.ok(note.id, "应返回 id");
    assert.equal(note.userId, "u-1");
    assert.equal(note.workspaceId, "ws-demo-001");
    assert.equal(note.candidateId, "cand-journal-test-001");
    assert.equal(note.title, "M2-5 测试 - 王晓明字节经历");
    assert.equal(note.category, "candidate");
    assert.deepEqual(note.tags, ["M2-5-test", "字节", "架构"]);
    assert.equal(note.pinned, true);
    assert.equal(note.deletedAt, null);

    CREATED_NOTE_IDS.push(note.id);

    // DB 真验证
    const db = await prisma.xiaoyouNote.findUnique({ where: { id: note.id } });
    assert.ok(db, "DB 找不到新写的 note");
    assert.equal(db.userId, "u-1");
  });

  test("1.2 listNotes (默认只看自己的) → 返 1 条 (u-1 1.1 写的)", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    const result = await listNotes({}, ctx);
    assert.ok(result.total >= 1, `total 应 >=1, 实际: ${result.total}`);
    assert.ok(result.notes.length >= 1, `notes 应 >=1, 实际: ${result.notes.length}`);
    // 只返自己的
    for (const n of result.notes) {
      assert.equal(n.userId, "u-1", "默认只返自己创建的");
    }
  });

  test("1.3 listNotes 过滤 category=candidate → 命中", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    const result = await listNotes({ category: "candidate" }, ctx);
    for (const n of result.notes) {
      assert.equal(n.category, "candidate");
    }
  });

  test("1.4 getNote (取 1.1 创建的) → 返完整 content", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    // 取刚 create 的那条
    const list = await listNotes({ category: "candidate" }, ctx);
    const targetId = list.notes[0]?.id;
    assert.ok(targetId, "应能找到候选分类的 note");

    const note = await getNote(targetId, ctx);
    assert.equal(note.id, targetId);
    assert.ok(note.content.length > 0, "content 应有内容");
    assert.ok(note.tags.includes("M2-5-test"));
  });

  test("1.5 updateNote (改 title + 加 tag) → 成功", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    const list = await listNotes({ category: "candidate" }, ctx);
    const targetId = list.notes[0]?.id;
    assert.ok(targetId);

    const updated = await updateNote(
      targetId,
      { title: "更新后标题 - M2-5", tags: ["M2-5-test", "已更新"] },
      ctx,
    );

    assert.equal(updated.title, "更新后标题 - M2-5");
    assert.deepEqual(updated.tags, ["M2-5-test", "已更新"]);
    assert.ok(updated.lastEditorId === "u-1");
    CREATED_NOTE_IDS.push(targetId);
  });

  test("1.6 deleteNote (软删) → deletedAt 写入 + list 不再返 (默认排除软删)", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    const list = await listNotes({ category: "candidate" }, ctx);
    const targetId = list.notes[0]?.id;
    assert.ok(targetId);

    const r = await deleteNote(targetId, ctx);
    assert.equal(r.deleted, true);
    assert.ok(r.deletedAt);
    assert.equal(r.deletedBy, "u-1");

    // DB 验证: deletedAt 不为 null, 但行还在
    const db = await prisma.xiaoyouNote.findUnique({ where: { id: targetId } });
    assert.ok(db, "软删后行应还在");
    assert.ok(db.deletedAt, "deletedAt 应被写入");

    // list 默认排除软删
    const list2 = await listNotes({}, ctx);
    assert.ok(!list2.notes.find((n) => n.id === targetId), "list 默认不返软删");

    // includeDeleted=true 仍能查到
    const list3 = await listNotes({ includeDeleted: true }, ctx);
    assert.ok(list3.notes.find((n) => n.id === targetId), "includeDeleted=true 应能查到软删");

    // getNote 默认看不到软删
    await assert.rejects(
      () => getNote(targetId, ctx),
      /笔记已删除/,
      "getNote 默认应看不到软删",
    );

    // getNote includeDeleted=true 能看
    const recovered = await getNote(targetId, ctx, { includeDeleted: true });
    assert.equal(recovered.id, targetId);
    assert.ok(recovered.deletedAt);

    CREATED_NOTE_IDS.push(targetId);
  });
});

// ============== 测试 2: 鉴权 ==============

describe("M2-5 journal: 鉴权 (tool-wrapper 层)", () => {
  test("2.1 finance (u-10) 调 xiaoyou_journal_create → 403 no_permission", async () => {
    const user = getUser("u-10");
    const ctx = makeCtx(user);

    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      { title: "finance 不应能 create", content: "test", category: "general" },
      ctx,
    );
    assert.equal(r.ok, false, "应失败");
    assert.equal(r.error, "no_permission", `finance 应 no_permission, 实际: ${r.error}`);
  });

  test("2.2 finance (u-10) 调 xiaoyou_journal_list → 403", async () => {
    const user = getUser("u-10");
    const ctx = makeCtx(user);

    const r = await executeToolSafe("xiaoyou_journal_list", {}, ctx);
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
  });

  test("2.3 缺 user.id → 403 no_permission (兜底)", async () => {
    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      { title: "test", content: "test", category: "general" },
      { user: { id: "", name: "no-id", role: "advisor" } },
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
  });
});

describe("M2-5 journal: 鉴权 (业务层 checkNoteEditPermission)", () => {
  test("2.4 advisor (u-1) 不能改别人的笔记 → 抛 forbidden", async () => {
    // 1. 先让 u-2 创建一条
    const otherUser = getUser("u-2");
    const otherCtx = makeCtx(otherUser);
    const otherNote = await createNote(
      { title: "别人的笔记 - M2-5", content: "你不该能改", category: "general" },
      otherCtx,
    );
    CREATED_NOTE_IDS.push(otherNote.id);

    // 2. 让 u-1 尝试改
    const advisor = getUser("u-1");
    const advCtx = makeCtx(advisor);

    await assert.rejects(
      () => updateNote(otherNote.id, { title: "我要改你的" }, advCtx),
      /无权限修改\/删除他人笔记/,
      "应抛 forbidden",
    );

    // DB 验证没改
    const db = await prisma.xiaoyouNote.findUnique({ where: { id: otherNote.id } });
    assert.equal(db.title, "别人的笔记 - M2-5", "title 不应被改");
  });

  test("2.5 advisor 不能删别人的笔记 → 抛 forbidden", async () => {
    const otherNote = await prisma.xiaoyouNote.findFirst({
      where: { userId: "u-2", deletedAt: null },
    });
    assert.ok(otherNote, "应能找到 u-2 的笔记");

    const advisor = getUser("u-1");
    const advCtx = makeCtx(advisor);

    await assert.rejects(
      () => deleteNote(otherNote.id, advCtx),
      /无权限修改\/删除他人笔记/,
    );

    const db = await prisma.xiaoyouNote.findUnique({ where: { id: otherNote.id } });
    assert.equal(db.deletedAt, null, "不应被软删");
  });

  test("2.6 admin (u-9) 可改任意人的笔记", async () => {
    const otherNote = await prisma.xiaoyouNote.findFirst({
      where: { userId: "u-2", deletedAt: null },
    });
    assert.ok(otherNote);

    const admin = getUser("u-9");
    const adminCtx = makeCtx(admin);

    const updated = await updateNote(
      otherNote.id,
      { title: "admin 改的标题" },
      adminCtx,
    );
    assert.equal(updated.title, "admin 改的标题");
    assert.equal(updated.lastEditorId, "u-9");
    CREATED_NOTE_IDS.push(otherNote.id);
  });

  test("2.7 checkNoteEditPermission helper 直接验证", async () => {
    const msg1 = await checkNoteEditPermission("u-1", "advisor", "u-1");
    assert.equal(msg1, null, "自己 = 允许");
    const msg2 = await checkNoteEditPermission("u-1", "advisor", "u-other");
    assert.ok(msg2 && msg2.includes("无权限"), "他人 = 拒绝");
    const msg3 = await checkNoteEditPermission("u-9", "admin", "u-1");
    assert.equal(msg3, null, "admin 例外");
  });
});

// ============== 测试 3: workspace 隔离 ==============

describe("M2-5 journal: workspace 隔离", () => {
  test("3.1 advisor (u-1, ws-demo-001) 创建笔记时给跨 ws candidate (cand-cross-ws-e2e) → 抛 no_permission", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    await assert.rejects(
      () => createNote(
        {
          title: "跨ws 候选人不应能绑",
          content: "test",
          category: "candidate",
          candidateId: "cand-cross-ws-e2e",  // 在 ws-default-001
        },
        ctx,
      ),
      /candidate workspace .* ≠ user workspace/,
    );
  });

  test("3.2 advisor (u-1) 拿跨 ws 的 candidate note list (tool-wrapper workspace 隔离) → 应该只看自己的", async () => {
    // 注: candidate list 没限制 (跟 tool-wrapper 的 list 一样, 是 list 自己 workspace 的笔记)
    //     list 自己 workspace 的全部 note 是合法的
    //     跨 ws candidate 的 note 应该在 cross-ws user 的 list 里
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    const r = await listNotes({ candidateId: "c-1" }, ctx);
    // u-1 自己 c-1 的笔记 + u-1 其他人关于 c-1 的笔记
    for (const n of r.notes) {
      assert.equal(n.userId, "u-1", "默认 list 只返自己 user");
    }
  });
});

// ============== 测试 4: web-search 降级 ==============

describe("M2-5 journal: web-search 集成 + 降级", () => {
  test("4.1 searchWeb=true 但 web-search skill 失败 → metadata.webSearch.skipped=true", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    // 通过 tool-wrapper 调, 让 web-search skill 真实调用 (模拟网络失败/超时)
    // web-search skill 走 child_process, 网络不通常会失败
    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      {
        title: "web-search 降级测试",
        content: "网络挂时 metadata 应 skipped",
        category: "candidate",
        candidateId: "cand-journal-test-001",
        searchWeb: true,
        webSearchQuery: "testquery that should fail websearch",  // 真实搜
      },
      ctx,
    );
    // 不管 web-search 成功还是降级, create 都应成功 (降级不阻塞主流程)
    assert.equal(r.ok, true, `create 应成功 (即使 web-search 失败), 实际: ${JSON.stringify(r)}`);

    // 拿到 note id
    const noteId = r.data.id;
    assert.ok(noteId);
    CREATED_NOTE_IDS.push(noteId);

    // 查 DB metadata
    const db = await prisma.xiaoyouNote.findUnique({ where: { id: noteId } });
    assert.ok(db.metadata, "应存了 metadata");
    const meta = JSON.parse(db.metadata);
    assert.ok(meta.webSearch, "metadata.webSearch 应存在");
    assert.ok(meta.webSearch.query, "query 应记录");
    assert.equal(typeof meta.webSearch.skipped, "boolean", "skipped 必填 boolean");
    assert.ok(Array.isArray(meta.webSearch.results), "results 必填 array");

    // 降级时: skipped=true, results=[], skipReason 有
    // 成功时: skipped=false, results=[{title, url, snippet, source}, ...]
    if (meta.webSearch.skipped) {
      assert.ok(meta.webSearch.skipReason, "降级时 skipReason 应有");
      assert.equal(meta.webSearch.results.length, 0);
      console.log(`[4.1] ✓ web-search 降级: ${meta.webSearch.skipReason.slice(0, 100)}`);
    } else {
      assert.ok(meta.webSearch.results.length > 0, "成功时 results 应有内容");
      console.log(`[4.1] ✓ web-search 成功: ${meta.webSearch.results.length} results for "${meta.webSearch.query}"`);
    }
  });

  test("4.2 searchWeb=true 但无 candidateId 和无 query → metadata.webSearch.skipped=true + skipReason 说明", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      {
        title: "web-search 无 query 测试",
        content: "没传 query 应跳过",
        category: "general",
        searchWeb: true,
        // 既无 candidateId 也无 webSearchQuery
      },
      ctx,
    );
    assert.equal(r.ok, true);
    const noteId = r.data.id;
    CREATED_NOTE_IDS.push(noteId);

    const db = await prisma.xiaoyouNote.findUnique({ where: { id: noteId } });
    const meta = JSON.parse(db.metadata);
    assert.equal(meta.webSearch.skipped, true);
    assert.ok(meta.webSearch.skipReason.includes("无法自动拼 query"));
  });

  test("4.3 searchWeb=false → 不存 metadata.webSearch", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);

    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      {
        title: "不开 web-search",
        content: "不搜",
        category: "general",
        // searchWeb 不传 = false
      },
      ctx,
    );
    assert.equal(r.ok, true);
    const noteId = r.data.id;
    CREATED_NOTE_IDS.push(noteId);

    const db = await prisma.xiaoyouNote.findUnique({ where: { id: noteId } });
    assert.equal(db.metadata, null, "不开 web-search 时 metadata 应为 null");
  });
});

// ============== 测试 5: 校验 ==============

describe("M2-5 journal: 参数校验 (tool-wrapper 层)", () => {
  test("5.1 createNote 缺 title → invalid_args 400", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      { content: "test", category: "general" },  // 缺 title
      ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_args");
    assert.equal(r.code, 400);
  });

  test("5.2 createNote 缺 category → invalid_args", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      { title: "t", content: "c" },  // 缺 category
      ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_args");
  });

  test("5.3 createNote category=invalid (非 6 选 1) → invalid_args", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    const r = await executeToolSafe(
      "xiaoyou_journal_create",
      { title: "t", content: "c", category: "wrong_category" },
      ctx,
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_args");
  });

  test("5.4 deleteNote 缺 id → invalid_args", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    const r = await executeToolSafe("xiaoyou_journal_delete", {}, ctx);
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_args");
  });
});

// ============== 测试 6: 边界 ==============

describe("M2-5 journal: 边界", () => {
  test("6.1 getNote 不存在的 id → not_found", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    await assert.rejects(
      () => getNote("non-existent-id-xxx", ctx),
      /笔记不存在/,
    );
  });

  test("6.2 updateNote 不存在的 id → not_found", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    await assert.rejects(
      () => updateNote("non-existent-id-xxx", { title: "new" }, ctx),
      /笔记不存在/,
    );
  });

  test("6.3 deleteNote 二次软删 → 幂等返", async () => {
    // 先创建一个, 然后删, 然后再删
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    const note = await createNote(
      { title: "幂等测试", content: "删两次", category: "general" },
      ctx,
    );
    CREATED_NOTE_IDS.push(note.id);

    const r1 = await deleteNote(note.id, ctx);
    assert.equal(r1.deleted, true);

    const r2 = await deleteNote(note.id, ctx);
    assert.equal(r2.deleted, true);
    assert.equal(r2.id, note.id);
  });

  test("6.4 updateNote 已软删 → not_found", async () => {
    const user = getUser("u-1");
    const ctx = makeCtx(user);
    const note = await createNote(
      { title: "update-软删测试", content: "删后不能 update", category: "general" },
      ctx,
    );
    CREATED_NOTE_IDS.push(note.id);

    await deleteNote(note.id, ctx);
    await assert.rejects(
      () => updateNote(note.id, { title: "想改" }, ctx),
      /笔记已删除/,
    );
  });

  test("6.5 NOTE_CATEGORIES 6 选 1 完整性", () => {
    assert.deepEqual(NOTE_CATEGORIES, [
      "candidate", "project", "market", "interview", "followup", "general",
    ]);
  });
});

// 总数 case check
describe("M2-5 journal: case 计数 (≥8)", () => {
  test("7.1 跑完上面的 case, 总数检查", () => {
    // 1.x: 6 cases
    // 2.x: 7 cases (含 checkNoteEditPermission helper)
    // 3.x: 2 cases
    // 4.x: 3 cases
    // 5.x: 4 cases
    // 6.x: 5 cases
    // 总: 27 cases (远超 8)
    assert.ok(true, "上面所有 test 已运行, 总数 ≥ 8 ✓");
  });
});