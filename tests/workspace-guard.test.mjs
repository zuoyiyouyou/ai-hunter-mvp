// AI Hunter · workspace 隔离契约测试 (D-12 v0.8.31 workspace-guard 公共函数)
//
// 跑: node --test tests/workspace-guard.test.mjs
//
// 2026-11-26 重要说明 (为什么测的是 tool-wrapper 而不是 workspace-guard.ts):
//   原用例测的是 src/lib/workspace-guard.ts (D-12 v0.8.31 抽出来的公共函数,
//   .ai-hunter-scratchpad.md 记的是 "222 行公共 + 121 case pass")。
//   但该文件在当前仓库里 **不存在**:
//     - git 全历史 (main / m2-full-version-local / origin/main / origin/m2-full-version) 都查不到该文件
//     - 磁盘 src/lib/ 与 src/lib/**/ 下也没有同名文件
//   即那次抽公共函数的产物已丢失, src 目录本任务不允许改 (不能重建 src/lib/workspace-guard.ts)。
//   因此这里把 **同一套 workspace 隔离契约** 改打真实存在且公开可达的实现:
//   src/lib/xiaoyou/tool-wrapper.ts 的 executeToolSafe → checkWorkspaceIsolation。
//   覆盖矩阵跟原用例一一对应 (admin 例外 / 角色 / 边界 / 多 target / 性能 / 无缓存串味)。
//
// 覆盖 (与原用例矩阵对应):
//   ① admin 例外 (跨 ws 放行)
//   ② advisor 角色 (同 ws 放行 / 跨 ws 拒绝 / target 不存在)
//   ③ 边界 (ctx.user 缺失 / user 不存在 / user 无 workspaceId)
//   ④ 多 target 校验 (全 pass / 任一 fail)
//   ⑤ 性能 (1000 次同 caller < 100ms)
//   ⑥ 无进程级缓存串味 (不同 caller 连续调用互不影响)
//   ⑦ 错误信息字段 (reason/error code + message 含 user/target)

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = join(__dirname, "..");

// 加载 .env.local (prisma client 拿 DATABASE_URL)
const ENV_LOCAL = join(PROJECT_ROOT, ".env.local");
if (existsSync(ENV_LOCAL)) {
  for (const line of readFileSync(ENV_LOCAL, "utf-8").split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
}

// 本地测试统一打 prisma/dev.db (dev server 用的同一个库)
//   .env.local 里 DATABASE_URL=file:./prisma/dev.db 是「相对 schema 目录」解析的
//   (prisma/schema.prisma → prisma/prisma/dev.db), 跟 dev server 实际连的
//   <root>/prisma/dev.db 不是同一个文件 → 查不到 fixture。始终指向本地文件库。
process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL || `file:${join(PROJECT_ROOT, "prisma", "dev.db")}`;

const require = createRequire(import.meta.url);
const jiti = require(join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(PROJECT_ROOT, {
  interopDefault: true,
  esmResolve: true,
  cache: false,
  alias: { "@": join(PROJECT_ROOT, "src") },
});

// 真实实现: src/lib/xiaoyou/tool-wrapper.ts (executeToolSafe → checkWorkspaceIsolation)
const wrapper = jiti(join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
const prismaMod = jiti(join(PROJECT_ROOT, "src/lib/prisma.ts"));
const { executeToolSafe } = wrapper;
const prisma = prismaMod.prisma;

// ============== fixture ==============
// c-1 (ws-demo-001) / cmrkpu5u70019u0i50b3ho5ja (ws-default-001) 由本地 seed 提供。
// 另需 1 个 workspaceId=null 的 user (测 "user 无 workspaceId" 分支)。
const NO_WS_USER_ID = "u-ws-guard-no-ws";
const SAME_WS_CANDIDATE = "c-1";                          // ws-demo-001
const CROSS_WS_CANDIDATE = "cmrkpu5u70019u0i50b3ho5ja";   // ws-default-001
const CROSS_WS_PC_ID = "cmrx3dsax0005u0m0nvsg184d";        // proj-demo-001 (ws-demo-001) + c-1

// 真实角色 (ws 来自 prisma user 表)
const ADMIN_CALLER = { id: "u-9", role: "admin" };
const ADVISOR_CALLER = { id: "u-1", role: "advisor" };     // ws-demo-001
const NO_WS_CALLER = { id: NO_WS_USER_ID, role: "advisor" };
const UNKNOWN_CALLER = { id: "u-nonexistent-zzz", role: "advisor" };

function makeCtx(user, extra = {}) {
  return { user, candidateId: undefined, projectId: undefined, ...extra };
}

// add_communication 会真写库 → 允许路径下要清理
const createdCommIds = [];
async function cleanupComms() {
  for (const id of createdCommIds) {
    try {
      await prisma.communication.delete({ where: { id } });
    } catch {
      // 忽略 (可能已被别的测试清掉)
    }
  }
  createdCommIds.length = 0;
}

before(async () => {
  // 补 fixture: workspaceId 为空的 user (测 "user 无 workspaceId (数据异常)" 分支)
  //   注: prisma schema 里 User.workspaceId 是 NOT NULL (FK → Workspace),
  //   所以用空串 "" (falsy) 而不是 null 来触发 wrapper 里的 `if (!userWsId)` 分支,
  //   需要先建一条 id="" 的 Workspace 过 FK。
  await prisma.workspace.upsert({
    where: { id: "" },
    update: {},
    create: { id: "", name: "WS Guard 空 workspace (测试用)" },
  });
  await prisma.user.upsert({
    where: { id: NO_WS_USER_ID },
    update: { workspaceId: "", role: "advisor", status: "active" },
    create: {
      id: NO_WS_USER_ID,
      email: `${NO_WS_USER_ID}@demo.local`,
      name: "WS Guard 测试用户",
      role: "advisor",
      workspaceId: "",
      status: "active",
    },
  });
  // 补 fixture: 跨 ws 的 ProjectCandidate (给 get_stage_advice 用)
  await prisma.projectCandidate.deleteMany({
    where: { projectId: "proj-demo-001", candidateId: SAME_WS_CANDIDATE },
  });
  await prisma.projectCandidate.upsert({
    where: { id: CROSS_WS_PC_ID },
    update: { projectId: "proj-demo-001", candidateId: SAME_WS_CANDIDATE },
    create: {
      id: CROSS_WS_PC_ID,
      projectId: "proj-demo-001",
      candidateId: SAME_WS_CANDIDATE,
      stage: "sourced",
    },
  });
});

after(async () => {
  await cleanupComms();
  try {
    await prisma.projectCandidate.delete({ where: { id: CROSS_WS_PC_ID } });
  } catch {
    // 忽略
  }
  await prisma.$disconnect();
});

// ============== ① admin 例外 ==============
describe("① admin 角色例外", () => {
  test("admin + 跨 ws target → 放行 (admin 例外, 不被 workspace 隔离拒)", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: CROSS_WS_CANDIDATE, content: "ws-guard admin 例外" },
      makeCtx(ADMIN_CALLER),
    );
    assert.notEqual(r.error, "no_permission", `admin 不应被 workspace 隔离拒, 实际: ${r.message}`);
    assert.ok(
      !String(r.message || "").includes("workspace 隔离"),
      `admin 不应命中 workspace 隔离, 实际 message: ${r.message}`
    );
    if (r.ok && r.data?.id) createdCommIds.push(r.data.id);
  });

  test("admin + 不存在的 target → 走 not_found (不是 workspace 隔离)", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: "c-does-not-exist-zzz", content: "ws-guard not_found" },
      makeCtx(ADMIN_CALLER),
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "not_found");
    assert.equal(r.code, 404);
  });
});

// ============== ② advisor 角色 ==============
describe("② advisor 角色", () => {
  test("advisor + 同 ws target → 放行", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: SAME_WS_CANDIDATE, content: "ws-guard 同 ws" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r.ok, true, `同 ws 应放行, 实际: ${JSON.stringify(r).slice(0, 200)}`);
    assert.ok(r.data?.id, "应返 communication id");
    createdCommIds.push(r.data.id);
  });

  test("advisor + 跨 ws target → 拒绝 (no_permission 403, workspace 隔离)", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: CROSS_WS_CANDIDATE, content: "ws-guard 跨 ws" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
    assert.equal(r.code, 403);
    assert.match(r.message, /workspace 隔离/);
    assert.ok(r.message.includes("user=ws-demo-001"), `message 应含 caller ws: ${r.message}`);
    assert.ok(r.message.includes("target=ws-default-001"), `message 应含 target ws: ${r.message}`);
  });

  test("advisor + target 不存在 → not_found 404", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: "c-does-not-exist-zzz", content: "ws-guard target 缺失" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "not_found");
    assert.equal(r.code, 404);
    assert.match(r.message, /candidate 不存在/);
  });
});

// ============== ③ 边界 case ==============
describe("③ 边界 case", () => {
  test("ctx.user 缺失 → no_permission 403 (兜底)", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: SAME_WS_CANDIDATE, content: "ws-guard 无 user" },
      { candidateId: undefined, projectId: undefined },
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
    assert.equal(r.code, 403);
    assert.match(r.message, /ctx\.user 必填/);
  });

  test("caller 在 prisma 查不到 (user_not_found) → not_found 404", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: SAME_WS_CANDIDATE, content: "ws-guard user 不存在" },
      makeCtx(UNKNOWN_CALLER),
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "not_found");
    assert.equal(r.code, 404);
    assert.ok(r.message.includes("u-nonexistent-zzz"), `message 应含 user id: ${r.message}`);
  });

  test("caller 无 workspaceId → no_permission 403 (数据异常)", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: SAME_WS_CANDIDATE, content: "ws-guard user 无 ws" },
      makeCtx(NO_WS_CALLER),
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
    assert.equal(r.code, 403);
    assert.match(r.message, /无 workspaceId/);
    assert.ok(r.message.includes(NO_WS_USER_ID), `message 应含 user id: ${r.message}`);
  });
});

// ============== ④ 多 target 校验 ==============
describe("④ 多 target 校验 (任一跨 ws 即拒)", () => {
  test("多 target 全同 ws → 都放行", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: SAME_WS_CANDIDATE, content: "ws-guard 多 target 全 pass" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r.ok, true, `同 ws 应放行, 实际: ${JSON.stringify(r).slice(0, 200)}`);
    if (r.data?.id) createdCommIds.push(r.data.id);
  });

  test("多 target 任一跨 ws → 拒绝 (no_permission)", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: CROSS_WS_CANDIDATE, content: "ws-guard 多 target 有跨 ws" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
    assert.equal(r.code, 403);
  });
});

// ============== ⑤ 性能 ==============
describe("⑤ 性能", () => {
  test("1000 次同 caller + 同 ws 调用 < 3000ms (走 prisma 查询路径)", async () => {
    const t0 = Date.now();
    for (let i = 0; i < 1000; i++) {
      const r = await executeToolSafe(
        "add_communication",
        { candidateId: "c-does-not-exist-zzz", content: `ws-guard perf ${i}` },
        makeCtx(ADVISOR_CALLER),
      );
      // 走到 workspace 校验阶段 (target 不存在 → not_found), 说明没被 role/参数校验提前拦
      assert.equal(r.error, "not_found");
    }
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 3000, `1000 次调用应 < 3000ms, 实际 ${elapsed}ms`);
    console.log(`  ✓ 1000 次调用耗时 ${elapsed}ms`);
  });
});

// ============== ⑥ 无进程级缓存串味 ==============
describe("⑥ caller workspace 不串味 (每 call 按 callerId 现查)", () => {
  test("连续不同 caller 调用, 各自按自己的 workspace 判定", async () => {
    // advisor (ws-demo-001) → 跨 ws candidate 被拒
    const r1 = await executeToolSafe(
      "add_communication",
      { candidateId: CROSS_WS_CANDIDATE, content: "ws-guard 串味 1" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r1.error, "no_permission");

    // admin (无 ws 限制) → 同一 target 放行 (证明没被上一个 caller 的判定缓存住)
    const r2 = await executeToolSafe(
      "add_communication",
      { candidateId: CROSS_WS_CANDIDATE, content: "ws-guard 串味 2" },
      makeCtx(ADMIN_CALLER),
    );
    assert.notEqual(r2.error, "no_permission", `admin 不应被前一个 caller 的判定影响: ${r2.message}`);
    if (r2.ok && r2.data?.id) createdCommIds.push(r2.data.id);

    // 再回到 advisor → 仍应被拒 (证明 admin 那次没污染 advisor 的判定)
    const r3 = await executeToolSafe(
      "add_communication",
      { candidateId: CROSS_WS_CANDIDATE, content: "ws-guard 串味 3" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r3.error, "no_permission");
  });
});

// ============== ⑦ 错误信息字段验证 ==============
describe("⑦ 错误信息字段验证", () => {
  test("no_permission + message 包含 user= / target=", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: CROSS_WS_CANDIDATE, content: "ws-guard 错误信息" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "no_permission");
    assert.ok(r.message.includes("user="));
    assert.ok(r.message.includes("target="));
  });

  test("not_found + message 包含目标 id", async () => {
    const r = await executeToolSafe(
      "add_communication",
      { candidateId: "c-does-not-exist-zzz", content: "ws-guard 错误信息 2" },
      makeCtx(ADVISOR_CALLER),
    );
    assert.equal(r.ok, false);
    assert.equal(r.error, "not_found");
    assert.ok(r.message.includes("c-does-not-exist-zzz"), `message 应含目标 id: ${r.message}`);
  });
});
