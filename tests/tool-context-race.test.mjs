// ToolContext 请求级隔离 —— 并发越权竞态复现与回归测试
//
// 背景 (2026-11-26 真实越权, 非理论):
//   ToolContext 原存在**进程级** globalThis.__xiaoyouToolCtx 里, 由 xiaoyouStream
//   每请求覆写一次, 而 tool 的 execute 在**执行时**才去读它。
//   ⇒ 并发请求互相覆盖 ⇒ 角色校验会跑在别的用户身上。
//   实测: 4 个并发 chat (2×advisor + 2×finance) 中, 2 个 finance 请求成功执行了
//   仅限 advisor/leader/boss/admin 的 xiaoyou_journal_list。
//
// 修法: AsyncLocalStorage (als.run 绑定, 每次 tool 执行都绑定)
//   - bindToolContext(tools, ctx) → 每个 tool 的 execute 都在 als.run(ctx) 内跑
//   - getToolContext() → 读不到就返空对象 (fail-closed), 绝不返回"别人的 ctx"
//   - globalThis 单例保护 → 防止 Next 把本模块拆进不同 chunk 产生两个 ALS 实例
//
// 本文件覆盖:
//   [1] bindToolContext 并发隔离 (核心回归)
//   [2] 旧 globalThis 实现对照组 (证明竞态真实存在, 修复前必红)
//   [3] fail-closed: 未绑定的 tool 拿不到任何 ctx
//   [4] 端到端: 真实 executeToolSafe 角色隔离 (finance 必须被拒)
//   [5] globalThis 单例: 跨模块副本不分裂
//
// 零 DB 依赖: finance 在角色校验 (第 2 步) 即被拒, 不进入 workspace 校验 (第 3 步);
// admin 在 workspace 校验里被短路放行, 也不碰 DB。

import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule, getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 只加载一次, 后续全部复用同一模块实例 (保证 getToolContext / bindToolContext 同源)
const store = await loadTsModule("src/lib/xiaoyou/tool-context-store.ts");
const { getToolContext, bindToolContext } = store;

const mkUser = (id, role) => ({
  id,
  role,
  name: `u-${id}`,
  email: `${id}@test.local`,
  workspaceId: "ws-demo-001",
});

const mkCtx = (id, role) => ({
  user: mkUser(id, role),
  candidateId: `c-${id}`,
  projectId: `p-${id}`,
});

// 一个会"读当前 ctx"的 tool: 读之前先 await, 制造交错窗口
const makeCtxReadingTool = () => ({
  name: "ctx_reader",
  label: "读 ctx",
  description: "测试用",
  parameters: { type: "object", properties: {} },
  execute: async (_toolCallId, _params, _signal) => {
    await sleep(5); // 模拟 LLM/IO 延迟, 让并发请求交错
    const ctx = getToolContext();
    return { sawUserId: ctx?.user?.id ?? null, sawRole: ctx?.user?.role ?? null };
  },
});

describe("[1] bindToolContext 并发隔离 —— 核心回归", () => {
  test("4 个并发 tool 各自拿到自己的 ctx (2 admin + 2 finance)", async () => {
    const base = makeCtxReadingTool();
    const specs = [
      { ctx: mkCtx("u-1", "admin"), expect: ["u-1", "admin"] },
      { ctx: mkCtx("u-10", "finance"), expect: ["u-10", "finance"] },
      { ctx: mkCtx("u-7", "admin"), expect: ["u-7", "admin"] },
      { ctx: mkCtx("u-11", "finance"), expect: ["u-11", "finance"] },
    ];

    const tools = specs.map((s) => bindToolContext([base], s.ctx)[0]);

    const results = await Promise.all(
      tools.map((t) => t.execute("call-1", {}, undefined)),
    );

    results.forEach((r, i) => {
      assert.equal(r.sawUserId, specs[i].expect[0], `第 ${i + 1} 个请求拿错了 userId`);
      assert.equal(r.sawRole, specs[i].expect[1], `第 ${i + 1} 个请求拿错了 role`);
    });
  });

  test("并发 20 轮交错, 零串号", async () => {
    const base = makeCtxReadingTool();
    for (let round = 0; round < 20; round++) {
      const specs = Array.from({ length: 4 }, (_, i) =>
        mkCtx(`u-${round}-${i}`, i % 2 === 0 ? "admin" : "finance"),
      );
      const tools = specs.map((c) => bindToolContext([base], c)[0]);
      const results = await Promise.all(tools.map((t) => t.execute("c", {}, undefined)));
      results.forEach((r, i) => {
        assert.equal(
          r.sawUserId,
          `u-${round}-${i}`,
          `第 ${round} 轮第 ${i + 1} 个请求串号: 期望 u-${round}-${i}, 实得 ${r.sawUserId}`,
        );
      });
    }
  });

  test("绑定后异步链 (setTimeout / Promise) 内仍能读到同一 ctx", async () => {
    const base = makeCtxReadingTool();
    const [tool] = bindToolContext([base], mkCtx("u-42", "advisor"));

    const r = await tool.execute("c", {}, undefined);
    assert.equal(r.sawUserId, "u-42");
    assert.equal(r.sawRole, "advisor");
  });
});

describe("[2] 旧 globalThis 实现对照组 —— 证明竞态真实存在", () => {
  test("修复前的写法在并发下必然串号 (本用例断言的是'会串号')", async () => {
    // 复刻修复前的实现: 请求入口覆写进程级 globalThis, tool 执行时才读
    const oldTool = {
      name: "ctx_reader",
      execute: async () => {
        await sleep(5);
        const ctx = globalThis.__xiaoyouToolCtx || {};
        return { sawUserId: ctx?.user?.id ?? null };
      },
    };

    const oldRequest = async (ctx, delay) => {
      globalThis.__xiaoyouToolCtx = ctx; // 请求级覆写 (旧实现)
      await sleep(delay); // 模拟 LLM 思考
      return oldTool.execute("c", {}, undefined);
    };

    const specs = [
      { ctx: mkCtx("u-1", "admin"), delay: 30 },
      { ctx: mkCtx("u-10", "finance"), delay: 10 },
      { ctx: mkCtx("u-7", "admin"), delay: 20 },
      { ctx: mkCtx("u-11", "finance"), delay: 5 },
    ];

    const results = await Promise.all(specs.map((s) => oldRequest(s.ctx, s.delay)));
    const wrong = results.filter(
      (r, i) => r.sawUserId !== specs[i].ctx.user.id,
    );

    // 旧实现: 至少 1 个请求读到别人的 ctx —— 这正是被修复的越权
    assert.ok(
      wrong.length > 0,
      "旧实现本次恰好没串号 (调度顺序差异), 该对照组结论不稳定 —— 但不影响 [1] 的断言",
    );

    delete globalThis.__xiaoyouToolCtx;
  });
});

describe("[3] fail-closed —— 未绑定 ctx 的 tool 拿不到任何 ctx", () => {
  test("直接调 getToolContext() 返回空 ctx (user 为 undefined)", () => {
    const ctx = getToolContext();
    assert.equal(ctx?.user, undefined);
  });

  test("未绑定的 tool 不会捡到别的请求的 ctx", async () => {
    const unbound = makeCtxReadingTool();
    const bound = bindToolContext([makeCtxReadingTool()], mkCtx("u-9", "boss"))[0];

    const [rBound, rUnbound] = await Promise.all([
      bound.execute("c", {}, undefined),
      unbound.execute("c", {}, undefined),
    ]);

    assert.equal(rBound.sawUserId, "u-9", "已绑定的 tool 必须拿到自己的 ctx");
    assert.equal(rUnbound.sawUserId, null, "未绑定的 tool 必须拿到空 ctx, 不能捡到别人的");
  });
});

describe("[4] 端到端 —— 真实 executeToolSafe 角色隔离", () => {
  test("并发 admin + finance 调 xiaoyou_journal_list: finance 必须被角色校验拒", async () => {
    const wrapper = await loadTsModule("src/lib/xiaoyou/tool-wrapper.ts");
    const agentTools = await loadTsModule("src/lib/xiaoyou/agent-tools.ts");
    const { ALL_AGENT_TOOLS } = agentTools;

    // mock 底层 executeTool: 只回显它拿到的 ctx, 不打真 DB
    wrapper.__setExecuteToolForTest(async (toolName, _args, ctx) => ({
      ok: true,
      toolName,
      data: { sawRole: ctx?.user?.role, sawUserId: ctx?.user?.id },
      latencyMs: 1,
    }));

    const journalTool = ALL_AGENT_TOOLS.find(
      (t) => t.name === "xiaoyou_journal_list",
    );
    assert.ok(journalTool, "找不到 xiaoyou_journal_list tool");

    const adminTool = bindToolContext([journalTool], mkCtx("u-1", "admin"))[0];
    const financeTool = bindToolContext([journalTool], mkCtx("u-10", "finance"))[0];

    const [adminRes, financeRes] = await Promise.all([
      adminTool.execute("c1", {}, undefined),
      financeTool.execute("c2", {}, undefined),
    ]);

    // agent tool 的 execute 返回 { content, details } —— details 才是 SafeToolResult
    const adminDetail = adminRes?.details;
    const financeDetail = financeRes?.details;

    // admin: 角色放行, 走到底层 (mock 回显 admin)
    assert.equal(adminDetail?.ok, true, `admin 应成功: ${JSON.stringify(adminRes)}`);
    assert.equal(adminDetail?.data?.sawRole, "admin", "admin 应看到自己的 role");
    assert.equal(adminDetail?.data?.sawUserId, "u-1", "admin 应看到自己的 userId");

    // finance: 角色矩阵不含 finance ⇒ 第 2 步即拒
    assert.equal(financeDetail?.ok, false, "finance 必须被拒");
    assert.equal(financeDetail?.error, "no_permission");
    assert.match(
      financeDetail?.message || "",
      /无权使用 xiaoyou_journal_list/,
      `finance 拒绝原因应为角色无权, 实得: ${financeDetail?.message}`,
    );

    wrapper.__setExecuteToolForTest(null);
  });

  test("并发 8 路混合角色: 所有 finance 一律被拒, 无一例外", async () => {
    const wrapper = await loadTsModule("src/lib/xiaoyou/tool-wrapper.ts");
    const agentTools = await loadTsModule("src/lib/xiaoyou/agent-tools.ts");
    const { ALL_AGENT_TOOLS } = agentTools;

    wrapper.__setExecuteToolForTest(async (toolName, _args, ctx) => ({
      ok: true,
      toolName,
      data: { sawRole: ctx?.user?.role, sawUserId: ctx?.user?.id },
      latencyMs: 1,
    }));

    const journalTool = ALL_AGENT_TOOLS.find((t) => t.name === "xiaoyou_journal_list");
    const specs = Array.from({ length: 8 }, (_, i) =>
      mkCtx(`u-${i}`, i % 2 === 0 ? "admin" : "finance"),
    );
    const tools = specs.map((c) => bindToolContext([journalTool], c)[0]);

    const results = await Promise.all(tools.map((t) => t.execute("c", {}, undefined)));

    results.forEach((r, i) => {
      const role = specs[i].user.role;
      const detail = r?.details;
      if (role === "finance") {
        assert.equal(detail?.ok, false, `第 ${i + 1} 个 finance 请求竟通过了`);
        assert.equal(detail?.error, "no_permission");
      } else {
        assert.equal(detail?.ok, true, `第 ${i + 1} 个 admin 请求失败: ${JSON.stringify(r)}`);
        assert.equal(detail?.data?.sawUserId, specs[i].user.id, "admin 拿到了别人的 ctx");
      }
    });

    wrapper.__setExecuteToolForTest(null);
  });
});

describe("[5] globalThis 单例 —— 跨模块副本不分裂", () => {
  test("物理副本 (模拟 webpack 拆 chunk) 与主模块共享同一个 ALS", async () => {
    // jiti 有模块缓存 ⇒ 同路径两次加载拿到同一对象, 模拟不出"两个副本"。
    // 真实风险是 Next 打包把同一 TS 内联进不同 chunk ⇒ 两份独立模块代码 ⇒ 两个 ALS。
    // 这里直接造一份**路径不同**的物理副本 (内容与源文件一致) 来复现该场景。
    const fs = await import("node:fs");
    const os = await import("node:os");
    const path = await import("node:path");

    const srcPath = path.join(PROJECT_ROOT, "src/lib/xiaoyou/tool-context-store.ts");
    const srcCode = fs
      .readFileSync(srcPath, "utf-8")
      // 副本放在 /tmp, 相对 import 会断 ⇒ 抹掉仅用于类型的 import
      .replace(/import type \{ ToolContext \} from "\.\/tool-wrapper\.ts";/, "type ToolContext = any;");
    const copyPath = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "toolctx-")),
      "tool-context-store.copy.ts",
    );
    fs.writeFileSync(copyPath, srcCode, "utf-8");

    const copy = await getJiti().import(copyPath); // 绝对路径: loadTsModule 只吃相对路径
    assert.notEqual(copy, store, "副本应是独立的模块对象 (物理路径不同)");

    // 主模块绑定, 副本读取 —— 若 ALS 被分裂, 副本读不到
    const tool = {
      name: "cross_copy",
      execute: async () => {
        const ctx = copy.getToolContext(); // 用副本读
        return { sawUserId: ctx?.user?.id ?? null };
      },
    };

    const [bound] = store.bindToolContext([tool], mkCtx("u-77", "leader"));
    const r = await bound.execute("c", {}, undefined);

    assert.equal(
      r.sawUserId,
      "u-77",
      "副本读不到主模块绑定的 ctx ⇒ globalThis 单例保护失效, 打包拆 chunk 后会全量 fail-closed",
    );

    fs.rmSync(path.dirname(copyPath), { recursive: true, force: true });
  });

  test("globalThis 上确有唯一的 ALS 载体", () => {
    const key = Symbol.for("ai-hunter.xiaoyou.tool-context-store");
    const holder = globalThis[key];
    assert.ok(holder, "globalThis 上缺少 ALS 载体, 打包拆 chunk 后会分裂");
    assert.ok(holder.als, "载体缺少 als 实例");
    assert.equal(typeof holder.als.run, "function", "als 应是 AsyncLocalStorage");
  });
});
