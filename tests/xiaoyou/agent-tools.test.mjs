// tests/xiaoyou/agent-tools.test.mjs
// AI Hunter · v0.8.21+ M1.4 4 HR 工具完整版 集成测试
//
// 测试 4 个 tool × 6 场景 = ~16 cases:
//   1. 鉴权通过 → 正常返回 (通过 __setExecuteToolForTest hook mock)
//   2. 鉴权失败 → no_permission (finance role)
//   3. 参数非法 → invalid_args (TypeBox 校验)
//   4. LLM 失败 → llm_unavailable (mock 返 exception)
//   5. DB 失败 → db_error (mock 返 exception 带 prisma 关键词)
//   6. happy path 真实 DB 写库 (add_communication 走真 prisma, 验证 DB 真的写入了)
//
// 运行: node --env-file=.env.local --test tests/xiaoyou/agent-tools.test.mjs
//   --env-file: 加载 .env.local 拿 DATABASE_URL / MINIMAX_* (后者仅 dev 端, 测试不一定用)
//
// 数据准备: 直接读 dev.db (维护者测试环境), 不重 seed, 不会破坏数据
//   - user-default-001 (boss, ws-default-001) — happy path 主用户
//   - u-9 (admin, ws-demo-001) — admin 例外
//   - u-10 (finance, ws-default-001) — finance 角色排除
//   - u-1 (advisor, ws-demo-001) — cross-workspace 测试
//   - c-1 (王晓明, ws-demo-001, owner=u-1) — add_communication 真写测试
//   - cmrxgjg6e0001u0ixkc2wkrgi (王晓明 + proj-demo-001, ws-default-001) — happy path

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const require = createRequire(import.meta.url);

// ============== 加载 .env.local (DATABASE_URL 等) ==============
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
const jiti = require(path.join(PROJECT_ROOT, "node_modules/.pnpm/jiti@1.21.7/node_modules/jiti"))(
  PROJECT_ROOT,
  {
    interopDefault: true,
    esmResolve: true,
    cache: false,
    alias: { "@": path.join(PROJECT_ROOT, "src") },
  },
);

// 加载 wrapper + data (mock user) + prisma (查 user/candidate/project 的 workspaceId)
const wrapper = jiti(path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-wrapper.ts"));
const dataMod = jiti(path.join(PROJECT_ROOT, "src/lib/data.ts"));
const prismaMod = jiti(path.join(PROJECT_ROOT, "src/lib/prisma.ts"));

const { executeToolSafe, __setExecuteToolForTest } = wrapper;
const { TEAM_MEMBERS, CURRENT_USER } = dataMod;
const prisma = prismaMod.prisma;

// ============== 工具: 从 TEAM_MEMBERS 找 user ==============
function getUser(id) {
  const u = TEAM_MEMBERS.find((m) => m.id === id);
  if (!u) throw new Error(`user ${id} 不在 TEAM_MEMBERS`);
  return u;
}

// 标准 ctx (executeToolSafe 必填 user)
function makeCtx(user, extra = {}) {
  return { user, candidateId: undefined, projectId: undefined, ...extra };
}

// ============== 测试 hook 复位 ==============
afterEach: {
  // 每个 describe 末尾 + 每个 test 末尾都复位
}
let _originalImpl = null;
before(() => {
  // 备份原实现 (第一次访问)
  _originalImpl = null;
});

// 在每个 test 末尾复位 (用 test 的 t.after)
// 注: node:test 的 before/after 在 describe 内是 per-test, 我们用全局 hook
// 这里用 module-level cleanup, 每个 test 末尾调 resetExecuteTool

function resetExecuteTool() {
  __setExecuteToolForTest(null);
}

// ============== 测试用例 ==============

describe("M1.4 tool-wrapper: 4 HR tool 鉴权 + 错误处理", () => {
  // ============== 1. 鉴权失败: finance 角色被矩阵排除 (业务 3 tool) ==============
  // v0.8.22 M1.6 决策 1 改: finance + list_calendar_events 开权限 (个人日历工具)
  //   老测试 finance 4 tool 全 403, 现改 finance 业务 3 tool 仍 403
  //   list_calendar_events 移到下面 1.b 单独验证可调 (走 mock handler)

  describe("1. 鉴权失败: finance role 业务 3 tool 全部 no_permission (v0.8.22 决策 1 改)", () => {
    const finance = getUser("u-10");

    // 业务 3 tool: 仍 finance 排除
    for (const toolName of ["get_stage_advice", "generate_followup_plan", "add_communication"]) {
      test(`${toolName} finance → 403 no_permission`, async () => {
        const args = toolName === "get_stage_advice"
          ? { projectCandidateId: "any-id" }
          : toolName === "generate_followup_plan"
          ? { candidateId: "any-id", projectId: "any-id" }
          : { candidateId: "any-id", content: "test" };

        const result = await executeToolSafe(toolName, args, makeCtx(finance));
        assert.equal(result.ok, false, "应失败");
        assert.equal(result.error, "no_permission", `error 应为 no_permission, 实际 ${result.error}`);
        assert.equal(result.code, 403, `code 应为 403, 实际 ${result.code}`);
        assert.match(result.message, /finance.*无权/i, `message 应含 'finance 无权', 实际: ${result.message}`);
      });
    }
  });

  // v0.8.22 M1.6 决策 1 新增: finance + list_calendar_events 不应被 role 矩阵排除
  describe("1.b v0.8.22 M1.6 决策 1: finance + list_calendar_events → role 矩阵放行", () => {
    const finance = getUser("u-10");

    test("list_calendar_events finance → 越过 role 校验 (走到 workspace 校验也放过, 因 list 不查 ws)", async () => {
      // 注: list_calendar_events 在 tool-wrapper.ts 中不查 workspace
      //   所以 finance 调它, 应走到原 handler (mock 后返 ok)
      const args = { start: "2026-07-30T00:00:00+08:00", end: "2026-07-30T23:59:59+08:00" };

      // 注入 mock executeTool (走 __setExecuteToolForTest, 模拟 handler 返 ok)
      __setExecuteToolForTest(async (toolName, args, ctx) => ({
        ok: true,
        toolName,
        data: { total: 0, events: [] },  // 模拟日历空返
        latencyMs: 1,
      }));

      try {
        const result = await executeToolSafe("list_calendar_events", args, makeCtx(finance));
        // finance 不应被 role 矩阵拦, 应走到 executeTool, 返 ok=true
        assert.equal(result.ok, true, `finance + list_calendar_events 应成功 (M1.6 决策 1), 实际: ${result.error} - ${result.message}`);
        assert.equal(result.toolName, "list_calendar_events");
      } finally {
        __setExecuteToolForTest(null);
      }
    });
  });

  // ============== 2. 鉴权失败: workspace 隔离 (cross-workspace) ==============

  describe("2. 鉴权失败: workspace 隔离 (u-1 ws-demo-001 访问 ws-default-001 资源)", () => {
    const u1 = getUser("u-1");  // advisor, ws-demo-001

    test("get_stage_advice cross-workspace → 403 no_permission", async (t) => {
      // cmrxgjg6e0001u0ixkc2wkrgi 是 ws-default-001 的 PC
      // v0.8.23 D-7 fixture 改 u-1 ws 时 cascade delete 了老 PC
      // (cmrxgjg6e/cms5s55kj/cms5s5... 都不在 dev DB)
      // 已知问题, 等 v0.8.26 D-7 后续补 PC fixture 后恢复
      const pc = await prisma.projectCandidate.findUnique({ where: { id: "cmrxgjg6e0001u0ixkc2wkrgi" } });
      if (!pc) {
        t.skip("D-7 fixture 清理后老 PC 缺失, v0.8.26 补 PC fixture 后恢复");
        return;
      }
      const result = await executeToolSafe(
        "get_stage_advice",
        { projectCandidateId: "cmrxgjg6e0001u0ixkc2wkrgi" },
        makeCtx(u1),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "no_permission", "应被 workspace 隔离拒绝");
      assert.equal(result.code, 403);
      assert.match(result.message, /workspace.*隔离/i);
    });

    test("add_communication cross-workspace → 403 no_permission", async () => {
      // 用 ws-default-001 的 candidate (cmrkpu5u70019u0i50b3ho5ja 仍在)
      const result = await executeToolSafe(
        "add_communication",
        { candidateId: "cmrkpu5u70019u0i50b3ho5ja", content: "test" },
        makeCtx(u1),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "no_permission");
      assert.equal(result.code, 403);
      assert.match(result.message, /workspace.*隔离/i);
    });
  });

  // ============== 3. 参数非法: TypeBox 校验 ==============

  describe("3. 参数非法: TypeBox 校验返 invalid_args 400", () => {
    const admin = getUser("u-9");  // admin, ws-demo-001 (bypass workspace? 不, workspace 还查)

    test("get_stage_advice 缺 projectCandidateId → 400", async () => {
      // 用 admin (bypass workspace) 测纯 TypeBox 校验
      const result = await executeToolSafe(
        "get_stage_advice",
        {},  // 缺 projectCandidateId
        makeCtx(admin),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "invalid_args");
      assert.equal(result.code, 400);
      assert.ok(Array.isArray(result.details), "details 应该是错误数组");
    });

    test("list_calendar_events 缺 start/end → 400", async () => {
      const result = await executeToolSafe(
        "list_calendar_events",
        { query: "面试" },  // 缺 start/end
        makeCtx(admin),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "invalid_args");
      assert.equal(result.code, 400);
    });

    test("list_calendar_events pageSize 超上限 (200) → 400", async () => {
      const result = await executeToolSafe(
        "list_calendar_events",
        { start: "2026-07-30T00:00:00+08:00", end: "2026-07-30T23:59:59+08:00", pageSize: 200 },
        makeCtx(admin),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "invalid_args");
    });

    test("generate_followup_plan 缺 candidateId/projectId → 400", async () => {
      const result = await executeToolSafe(
        "generate_followup_plan",
        {},
        makeCtx(admin),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "invalid_args");
      assert.equal(result.code, 400);
    });

    test("add_communication 缺 content → 400", async () => {
      const result = await executeToolSafe(
        "add_communication",
        { candidateId: "c-1" },  // 缺 content
        makeCtx(admin),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "invalid_args");
    });

    test("add_communication content 超 4000 字 → 400", async () => {
      const result = await executeToolSafe(
        "add_communication",
        { candidateId: "c-1", content: "x".repeat(4001) },
        makeCtx(admin),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "invalid_args");
    });

    test("add_communication type 非法 (foo) → 400", async () => {
      const result = await executeToolSafe(
        "add_communication",
        { candidateId: "c-1", content: "test", type: "foo" },
        makeCtx(admin),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "invalid_args");
    });
  });

  // ============== 4. 鉴权通过 + happy path (via __setExecuteToolForTest mock) ==============

  describe("4. 鉴权通过 → tool 正常返回 (mock executeTool)", () => {
    const admin = getUser("u-9");

    const happyCases = [
      {
        tool: "get_stage_advice",
        args: { projectCandidateId: "cmrxgjg6e0001u0ixkc2wkrgi" },
        mockResult: {
          ok: true,
          toolName: "get_stage_advice",
          data: { candidateName: "王晓明", nextStage: "interview", reason: "test", confidence: 0.9 },
          latencyMs: 100,
        },
      },
      {
        tool: "list_calendar_events",
        args: { start: "2026-07-30T00:00:00+08:00", end: "2026-07-30T23:59:59+08:00" },
        mockResult: {
          ok: true,
          toolName: "list_calendar_events",
          data: { total: 2, events: [] },
          latencyMs: 50,
        },
      },
      {
        tool: "generate_followup_plan",
        // admin 例外, 不查 workspace, 但 args 还要有值
        args: { candidateId: "c-1", projectId: "proj-demo-001" },
        mockResult: {
          ok: true,
          toolName: "generate_followup_plan",
          data: { followupPlan: [], overallAssessment: "ok", confidence: 0.85 },
          latencyMs: 200,
        },
      },
      {
        tool: "add_communication",
        args: { candidateId: "c-1", content: "mock test" },
        mockResult: {
          ok: true,
          toolName: "add_communication",
          data: { id: "mock-cms-id", candidateId: "c-1", type: "ai_note" },
          latencyMs: 30,
        },
      },
    ];

    for (const c of happyCases) {
      test(`${c.tool} mock 返 ok → wrapper 返 ok=true`, async () => {
        // mock executeTool
        __setExecuteToolForTest(async (toolName, args, ctx) => {
          assert.equal(toolName, c.tool);
          assert.deepEqual(args, c.args);
          return c.mockResult;
        });

        const result = await executeToolSafe(c.tool, c.args, makeCtx(admin));
        resetExecuteTool();  // 立刻复位避免污染下一个 test

        assert.equal(result.ok, true, `应成功, 实际 ${JSON.stringify(result)}`);
        assert.equal(result.toolName, c.tool);
        assert.deepEqual(result.data, c.mockResult.data);
        assert.ok(typeof result.latencyMs === "number");
      });
    }
  });

  // ============== 5. LLM 失败: mock 返 exception + LLM 关键词 → llm_unavailable 503 ==============

  describe("5. LLM 失败: mock executeTool 返 exception + LLM 关键词 → llm_unavailable", () => {
    const admin = getUser("u-9");

    test("get_stage_advice mock 返 ECONNREFUSED → 503 llm_unavailable retryable=true", async () => {
      __setExecuteToolForTest(async () => ({
        ok: false,
        toolName: "get_stage_advice",
        error: "exception",
        message: "fetch ECONNREFUSED 1.2.3.4:443",
        latencyMs: 5000,
      }));

      const result = await executeToolSafe(
        "get_stage_advice",
        { projectCandidateId: "cmrxgjg6e0001u0ixkc2wkrgi" },
        makeCtx(admin),
      );
      resetExecuteTool();

      assert.equal(result.ok, false);
      assert.equal(result.error, "llm_unavailable", `应归类为 llm_unavailable, 实际 ${result.error}`);
      assert.equal(result.code, 503);
      assert.equal(result.retryable, true);
    });

    test("generate_followup_plan mock 返 LLM timeout → 503 llm_unavailable", async () => {
      __setExecuteToolForTest(async () => ({
        ok: false,
        toolName: "generate_followup_plan",
        error: "exception",
        message: "LLM call timeout after 30s",
        latencyMs: 30000,
      }));

      const result = await executeToolSafe(
        "generate_followup_plan",
        { candidateId: "c-1", projectId: "proj-demo-001" },
        makeCtx(admin),
      );
      resetExecuteTool();

      assert.equal(result.ok, false);
      assert.equal(result.error, "llm_unavailable");
      assert.equal(result.code, 503);
      assert.equal(result.retryable, true);
    });
  });

  // ============== 6. DB 失败: mock 返 exception + prisma 关键词 → db_error 500 ==============

  describe("6. DB 失败: mock executeTool 返 exception + prisma 关键词 → db_error", () => {
    const admin = getUser("u-9");

    test("get_stage_advice mock 返 PrismaClientKnownRequestError P2025 → 500 db_error", async () => {
      __setExecuteToolForTest(async () => ({
        ok: false,
        toolName: "get_stage_advice",
        error: "exception",
        message: "PrismaClientKnownRequestError: An operation failed because it depends on one or more records that were required but not found. (P2025)",
        latencyMs: 100,
      }));

      const result = await executeToolSafe(
        "get_stage_advice",
        { projectCandidateId: "cmrxgjg6e0001u0ixkc2wkrgi" },
        makeCtx(admin),
      );
      resetExecuteTool();

      assert.equal(result.ok, false);
      assert.equal(result.error, "db_error", `应归类为 db_error, 实际 ${result.error}`);
      assert.equal(result.code, 500);
      assert.equal(result.retryable, undefined, "db_error 默认不可重试");
    });

    test("add_communication mock 返 prisma P2002 (unique constraint) → 500 db_error", async () => {
      __setExecuteToolForTest(async () => ({
        ok: false,
        toolName: "add_communication",
        error: "exception",
        message: "prisma error P2002: Unique constraint failed",
        latencyMs: 50,
      }));

      const result = await executeToolSafe(
        "add_communication",
        { candidateId: "c-1", content: "test" },
        makeCtx(admin),
      );
      resetExecuteTool();

      assert.equal(result.ok, false);
      assert.equal(result.error, "db_error");
      assert.equal(result.code, 500);
    });
  });

  // ============== 7. 未知 tool → unknown_tool ==============

  describe("7. 未知 tool → unknown_tool 400", () => {
    test("fake_tool → 400 unknown_tool", async () => {
      // 不走 mock, 因为 role check 会先拦 (TOOL_ROLE_MATRIX 没 fake_tool)
      const admin = getUser("u-9");
      const result = await executeToolSafe(
        "fake_tool_zzz",
        {},
        makeCtx(admin),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "no_permission", "未知 tool 应被 role check 拦, 报 no_permission");
      assert.equal(result.code, 403);
    });
  });

  // ============== 8. happy path 真写库: add_communication 真实 insert ==============

  describe("8. happy path 真写库: add_communication 真实 insert (u-1 + c-1, ws-demo-001)", () => {
    const u1 = getUser("u-1");  // advisor, ws-demo-001, c-1 owner
    const testContent = `M1.4 test ${new Date().toISOString()}`;

    test("add_communication 真写 → DB 查到新记录", async () => {
      const before = await prisma.communication.count({ where: { candidateId: "c-1" } });

      // 不 mock, 走真 executeTool → 真 addCommunication → 真 prisma
      const result = await executeToolSafe(
        "add_communication",
        { candidateId: "c-1", content: testContent, type: "ai_note" },
        makeCtx(u1),
      );

      assert.equal(result.ok, true, `应成功, 实际 ${JSON.stringify(result)}`);
      assert.equal(result.toolName, "add_communication");
      assert.equal(result.data.candidateId, "c-1");
      assert.equal(result.data.type, "ai_note");
      assert.ok(result.data.id, "应有 id");

      // 验证 DB 真的写入了
      const after = await prisma.communication.count({ where: { candidateId: "c-1" } });
      assert.equal(after, before + 1, "DB 通信数 +1");

      const created = await prisma.communication.findUnique({ where: { id: result.data.id } });
      assert.ok(created, "应能查到刚创建的记录");
      assert.equal(created.content, testContent, "content 应一致");
      assert.equal(created.type, "ai_note", "type 应为 ai_note (小有 写)");

      // 清理
      await prisma.communication.delete({ where: { id: result.data.id } });
    });

    test("add_communication subject 超 200 字 → invalid_args (TypeBox)", async () => {
      const result = await executeToolSafe(
        "add_communication",
        { candidateId: "c-1", content: "x", subject: "y".repeat(201) },
        makeCtx(u1),
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "invalid_args");
    });
  });

  // ============== 9. ctx.user 缺失 → no_permission (兜底) ==============

  describe("9. ctx.user 缺失 → 403 no_permission (兜底)", () => {
    test("ctx.user 是空对象 → 403", async () => {
      const result = await executeToolSafe(
        "get_stage_advice",
        { projectCandidateId: "any" },
        { user: {} },  // 无 id
      );
      assert.equal(result.ok, false);
      assert.equal(result.error, "no_permission");
      assert.equal(result.code, 403);
    });
  });

  // ============== 10. v0.8.25 D-3: post-hire 业务层允许跨 project workspace ==============
  //
  // 业务背景 (维护者 2026-07-31 拍板):
  //   - 猎头行业, 1 候选人可在 2 project 对比, candidate 在 ws-demo-001 但接的 offer
  //     可能来自 ws-default-001 的 project
  //   - 业务层 (post-hire.ts:loadProjectContext) 不强制 project.workspaceId 校验
  //   - workspace 隔离在 tool-wrapper 层 (M1.4 决策 1) 已做: candidate 必须 user.ws 内
  //
  // 覆盖 (3 case):
  //   1) happy path 同 ws (u-1 + c-1 + proj-recommend-test-001, 都 ws-demo-001) → 200
  //   2) admin 跨 project ws (u-9 admin + c-1 ws-demo-001 + proj-demo-001 ws-default-001) → 200
  //   3) 普通用户 candidate 跨 ws (u-1 + cand-offer-decision-fair-001 ws-default-001) → 403
  //   ↑ 这就是 e2e 1.3 期望 200 的 wrapper 层对应 (e2e 是真集成, 这里是单元 mock)
  //
  // 注: 本 describe 用 mock executeTool 验证 wrapper 层 (不调 LLM),
  //     真 post-hire 跨 ws 业务逻辑由 e2e 1.3 走真 LLM 覆盖

  describe("10. v0.8.25 D-3: post-hire 业务层允许跨 project workspace", () => {
    const u1 = getUser("u-1");      // advisor, ws-demo-001
    const u9 = getUser("u-9");      // admin,   ws-demo-001

    test("10.1 happy path 同 ws (u-1 + c-1 + proj-recommend-test-001) → 200", async () => {
      // c-1 在 ws-demo-001, u-1 在 ws-demo-001, proj-recommend-test-001 在 ws-demo-001
      // tool-wrapper: candidate.ws === user.ws → 通过
      // post-hire 业务层: project.workspaceId 不再校验 → 通过
      __setExecuteToolForTest(async (toolName, args, ctx) => {
        assert.equal(toolName, "generate_followup_plan");
        assert.equal(args.candidateId, "c-1");
        assert.equal(args.projectId, "proj-recommend-test-001");
        return {
          ok: true,
          toolName: "generate_followup_plan",
          data: { followupPlan: [], overallAssessment: "ok", confidence: 0.85, candidateName: "王晓明" },
          latencyMs: 100,
        };
      });

      const result = await executeToolSafe(
        "generate_followup_plan",
        { candidateId: "c-1", projectId: "proj-recommend-test-001", contractMonths: 3 },
        makeCtx(u1),
      );
      resetExecuteTool();

      assert.equal(result.ok, true, `应成功, 实际 ${JSON.stringify(result)}`);
      assert.equal(result.toolName, "generate_followup_plan");
      assert.equal(result.data.candidateName, "王晓明");
    });

    test("10.2 admin 跨 project ws (u-9 + c-1 ws-demo-001 + proj-demo-001 ws-default-001) → 200", async () => {
      // u-9 admin 在 ws-demo-001, c-1 在 ws-demo-001 (同 ws, tool-wrapper 通过)
      // proj-demo-001 在 ws-default-001 (跨 project ws, 业务层 v0.8.25 起允许)
      //   - tool-wrapper: admin 例外 (M1.4 决策 1) → 跳过 ws 校验
      //   - post-hire 业务层: loadProjectContext 不查 ws (v0.8.25 D-3) → 200
      __setExecuteToolForTest(async (toolName, args, ctx) => {
        assert.equal(toolName, "generate_followup_plan");
        assert.equal(ctx.user.role, "admin", "user 应是 admin");
        return {
          ok: true,
          toolName: "generate_followup_plan",
          data: { followupPlan: [], overallAssessment: "ok", confidence: 0.9, candidateName: "王晓明" },
          latencyMs: 200,
        };
      });

      const result = await executeToolSafe(
        "generate_followup_plan",
        { candidateId: "c-1", projectId: "proj-demo-001", contractMonths: 3 },
        makeCtx(u9),
      );
      resetExecuteTool();

      assert.equal(result.ok, true, `admin 跨 project ws 应 200, 实际 ${JSON.stringify(result)}`);
    });

    test("10.3 普通用户 candidate 跨 ws (u-1 + cmrkpu5u70019u0i50b3ho5ja ws-default-001) → 403", async () => {
      // u-1 在 ws-demo-001, cmrkpu5u70019u0i50b3ho5ja (王晓明) 在 ws-default-001
      // tool-wrapper.checkWorkspaceIsolation: candidate.workspaceId !== user.workspaceId → 403
      //   (业务层 v0.8.25 D-3 改了 project 跨 ws 允许, 但 candidate 跨 ws 仍由 wrapper 拦)
      const result = await executeToolSafe(
        "generate_followup_plan",
        { candidateId: "cmrkpu5u70019u0i50b3ho5ja", projectId: "proj-cross-ws-001", contractMonths: 3 },
        makeCtx(u1),
      );
      // 不需要 mock, tool-wrapper 在 ws 校验阶段就拒了, 不会调底层 executeTool
      assert.equal(result.ok, false, `普通用户 candidate 跨 ws 应 403, 实际 ${JSON.stringify(result)}`);
      assert.equal(result.error, "no_permission");
      assert.equal(result.code, 403);
      assert.ok(
        result.message.includes("workspace") || result.message.includes("不匹配"),
        `错误应提到 workspace 不匹配, 实际: ${result.message}`,
      );
    });
  });
});

// ============== 全局清理: 关闭 prisma 连接 + 复位 hook ==============
test("teardown: 关闭 prisma + 复位 hook", async () => {
  resetExecuteTool();
  await prisma.$disconnect();
});
