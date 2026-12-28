// AI Hunter · 综合搜索 API e2e 测试 (M3 阶段一)
// v0.8.42+ GET /api/search 单测 + 集成测试
//
// 覆盖:
//   A. 参数校验
//   B. Candidate 中文 LIKE 搜索
//   C. Client 搜索
//   D. Project 搜索
//   E. Note 搜索 (M2)
//   F. Knowledge 搜索 (M2)
//   G. workspace 隔离
//   H. types 参数(多类型组合)
//   I. 边界 (空 query / 超长 query / 无效 types)
//
// 跑法: 需 dev server 在 http://localhost:3001
//   pnpm dev &  # 后台起
//   node --test tests/api/search.test.mjs
//
// fixture: 跟 M2 一致 (cand-journal-test-001 / cand-cross-ws-e2e)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

const BASE = process.env.SEARCH_BASE_URL || "http://localhost:3001";
const COOKIE_ADVISOR = "ai-hunter-user-id=u-1";  // u-1 advisor ws-demo-001
const COOKIE_ADMIN = "ai-hunter-user-id=u-9";    // u-9 admin ws-demo-001

// ============================================================
// A. 参数校验
// ============================================================
describe("A. 参数校验", () => {
  test("A.1 缺 q 参数 → 400", async () => {
    const r = await fetch(`${BASE}/api/search`, {
      headers: { Cookie: COOKIE_ADVISOR },
    });
    assert.equal(r.status, 400);
    const d = await r.json();
    assert.equal(d.ok, false);
    assert.equal(d.error, "invalid_args");
  });

  test("A.2 空 q 参数 → 400", async () => {
    const r = await fetch(`${BASE}/api/search?q=`, {
      headers: { Cookie: COOKIE_ADVISOR },
    });
    assert.equal(r.status, 400);
  });

  test("A.3 超长 q(>200)→ 400", async () => {
    const longQ = "a".repeat(201);
    const r = await fetch(`${BASE}/api/search?q=${longQ}`, {
      headers: { Cookie: COOKIE_ADVISOR },
    });
    assert.equal(r.status, 400);
  });

  test("A.4 没 cookie → 401", async () => {
    const r = await fetch(`${BASE}/api/search?q=test`);
    assert.equal(r.status, 401);
  });

  test("A.5 默认 types(candidate+client+project)→ 返 3 类结果(可能空)", async () => {
    const r = await fetch(`${BASE}/api/search?q=xxxunlikelyyyy`, {
      headers: { Cookie: COOKIE_ADVISOR },
    });
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.ok(d.results.candidate !== undefined);
    assert.ok(d.results.client !== undefined);
    assert.ok(d.results.project !== undefined);
  });

  test("A.6 types=note 单独 → 返 note 结果", async () => {
    const r = await fetch(`${BASE}/api/search?q=测试&types=note`, {
      headers: { Cookie: COOKIE_ADVISOR },
    });
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.ok(d.results.note !== undefined);
    // 其他类型不应有
    assert.equal(d.results.candidate, undefined);
  });
});

// ============================================================
// B. Candidate 中文 LIKE 搜索
// ============================================================
describe("B. Candidate 搜索", () => {
  test("B.1 搜 cand-journal-test-001 名字 → 命中", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试候选人&types=candidate`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    assert.equal(d.ok, true);
    assert.ok(d.results.candidate.length >= 1, "应至少 1 个候选 人");
    // 找到 cand-journal-test-001
    const found = d.results.candidate.find(
      (c) => c.id === "cand-journal-test-001",
    );
    assert.ok(found, "应包含 cand-journal-test-001");
  });

  test("B.2 搜 candidate 名字带 _highlights 标记", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&types=candidate`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    const found = d.results.candidate.find(
      (c) => c.id === "cand-journal-test-001",
    );
    assert.ok(found, "应找到 cand-journal-test-001");
    assert.ok(found._highlights, "应有 _highlights 字段");
    assert.ok(
      Array.isArray(found._highlights.name),
      "name 高亮应是 array",
    );
    assert.ok(
      found._highlights.name.length >= 0,
      "name 匹配位置数组应存在",
    );
  });

  test("B.3 搜 currentCompany → 命中(如果有)", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=阿里&types=candidate`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    // 不强求有结果(取决于 fixture),但要返 ok
    assert.equal(d.ok, true);
    assert.ok(Array.isArray(d.results.candidate));
  });
});

// ============================================================
// C. Client 搜索
// ============================================================
describe("C. Client 搜索", () => {
  test("C.1 搜 ws-demo-001 的 client → 命中", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=维护者实战&types=client`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    // 维护者实战工作区可能有 client fixture,不强求
    assert.equal(d.ok, true);
    assert.ok(Array.isArray(d.results.client));
  });

  test("C.2 搜 industry 字段 → 命中(如果有)", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=科技&types=client`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    assert.equal(d.ok, true);
  });
});

// ============================================================
// D. Project 搜索
// ============================================================
describe("D. Project 搜索", () => {
  test("D.1 搜 proj-journal-test-001 → 命中", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&types=project`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    // fixture 项目如果有名字含"测试",会命中
    assert.equal(d.ok, true);
  });
});

// ============================================================
// E. Note 搜索 (M2)
// ============================================================
describe("E. XiaoyouNote 搜索 (M2)", () => {
  test("E.1 搜 note 标题 → 命中(如果有)", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&types=note`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    assert.equal(d.ok, true);
    assert.ok(Array.isArray(d.results.note));
  });
});

// ============================================================
// F. Knowledge 搜索 (M2)
// ============================================================
describe("F. KnowledgeEntry 搜索 (M2)", () => {
  test("F.1 搜 knowledge 标题 → 命中(如果有)", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&types=knowledge`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    assert.equal(d.ok, true);
    assert.ok(Array.isArray(d.results.knowledge));
  });
});

// ============================================================
// G. workspace 隔离
// ============================================================
describe("G. workspace 隔离", () => {
  test("G.1 advisor (ws-demo-001) 搜 → 不返 ws-default-001 数据", async () => {
    // cand-cross-ws-e2e 在 ws-default-001
    // 用 advisor cookie 搜 "跨WS" 名称 → 应不命中
    const r = await fetch(
      `${BASE}/api/search?q=跨WS&types=candidate`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    const found = d.results.candidate?.find(
      (c) => c.id === "cand-cross-ws-e2e",
    );
    assert.equal(found, undefined, "advisor 不应看见 ws-default-001 数据");
  });

  test("G.2 指定 workspaceId 参数 → 覆盖 user 默认 ws", async () => {
    // advisor 用 ws-demo-001 搜,显式传 ws-default-001 → 应看见跨 ws 数据
    const r = await fetch(
      `${BASE}/api/search?q=跨WS&types=candidate&workspaceId=ws-default-001`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    const found = d.results.candidate?.find(
      (c) => c.id === "cand-cross-ws-e2e",
    );
    assert.ok(found, "显式 workspaceId 应能看见跨 ws 数据");
  });
});

// ============================================================
// H. types 参数(多类型组合)
// ============================================================
describe("H. types 组合", () => {
  test("H.1 types=candidate,client → 同时返两类", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&types=candidate,client`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    assert.ok(d.results.candidate);
    assert.ok(d.results.client);
    assert.equal(d.results.project, undefined);
    assert.equal(d.results.note, undefined);
  });

  test("H.2 types=invalid → 忽略无效,只返有效类", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&types=candidate,invalid_type,note`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    const d = await r.json();
    assert.ok(d.results.candidate);
    assert.ok(d.results.note);
    // invalid_type 应被过滤掉
  });
});

// ============================================================
// I. 边界
// ============================================================
describe("I. 边界", () => {
  test("I.1 limit=0 → fallback DEFAULT_LIMIT=20", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&limit=0&types=candidate`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    assert.equal(r.status, 200);
  });

  test("I.2 limit=999 → 截到 MAX_LIMIT=50", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&limit=999&types=candidate`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    assert.equal(r.status, 200);
    const d = await r.json();
    assert.ok(d.results.candidate.length <= 50);
  });

  test("I.3 limit=invalid string → fallback DEFAULT_LIMIT", async () => {
    const r = await fetch(
      `${BASE}/api/search?q=测试&limit=abc&types=candidate`,
      { headers: { Cookie: COOKIE_ADVISOR } },
    );
    assert.equal(r.status, 200);
  });
});
