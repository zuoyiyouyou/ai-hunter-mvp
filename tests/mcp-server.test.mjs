// AI Hunter · MCP Server v0.1 测试
// 覆盖: 20 tool 列表 (10 只读 + 4 写入 + evaluate_interview + 2026-12-22 新增 5 个) + 鉴权 (admin only)
// 备注: DB 依赖的 tool (check_duplicate / score_profile / offer_advisor) 不在本套件:
//       prisma dev.db 与 prisma schema 可能不同步(项目历史问题,非 MCP 任务范围).
//       DB 路径在 dev server smoke 阶段手动 curl 验证.
//
// 前置: dev server 必须在 localhost:3001 跑
//   DATABASE_URL=file:./prisma/dev.db PORT=3001 pnpm dev
//
// 运行: MCP_BASE_URL=http://localhost:3001 node --test tests/mcp-server.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE = process.env.MCP_BASE_URL || process.env.TEST_BASE_URL || process.env.BASE_URL || "http://localhost:3001";

/**
 * 鉴权头 — 2026-11-26 越权收口后, 全站 middleware 只认 cookie (ai-hunter-session / ai-hunter-user-id),
 * 光带 x-user-id header 会被 middleware 直接 401 拦掉 (route 里的 requireAdmin 才轮得到 x-user-id)。
 * 所以这里 header + cookie 双带: header 满足 route 文档里的 x-user-id 约定, cookie 过 middleware。
 */
const ADMIN_AUTH = { "x-user-id": "u-9", Cookie: "ai-hunter-user-id=u-9" };
const NON_ADMIN_AUTH = { "x-user-id": "u-not-admin", Cookie: "ai-hunter-user-id=u-not-admin" };

/** helper: 建 client + transport, 用完自动关 */
async function withClient(headers, fn) {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/api/mcp`), {
    requestInit: {
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
    },
  });
  const client = new Client(
    { name: "ai-hunter-mcp-test", version: "0.1.0" },
    { capabilities: {} }
  );
  try {
    await client.connect(transport);
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }
}

// ===== 测试套件 1: 工具列表 =====

describe("MCP server · 工具列表", () => {
  test("admin 连接后能列出 20 个 tools (10 只读 + 4 写入 + evaluate_interview + 5 个新增)", async () => {
    await withClient(ADMIN_AUTH, async (client) => {
      const result = await client.listTools();
      const tools = result.tools;
      assert.ok(Array.isArray(tools), "tools 应是数组");
      assert.strictEqual(tools.length, 20, `应有 20 个 tool (10 只读 + 4 写入 + evaluate_interview + 5 个新增), 实际 ${tools.length}`);

      const expected = [
        "parse_jd",          // D1 #1
        "parse_resume",      // D1 #2
        "check_duplicate",   // D1 #3
        "recommend",         // D1 #4
        "score_profile",     // D1 #5
        "offer_advisor",     // D1 #6
        "schedule_interview",// D1 #7
        "plan_post_hire",    // D1 #8
        "search_calendar",   // D1 #9
        "get_llm_config",    // D1 #10
        // 2026-12-14 新增: 写入类 (外部 Agent 反馈「MCP 没有建客户/建项目/录候选人」)
        "create_client",            // 建客户
        "create_project",           // 建项目
        "ingest_candidate",         // 录候选人 (带查重)
        "add_candidate_to_project", // 把候选人加入项目
        "evaluate_interview",       // 2026-12-17: 面试纪要 AI 评估
        // 2026-12-22: 阶段/结局/入职更新 + 发票/合同 (品聘借鉴)
        "update_candidate_stage",
        "list_invoices",
        "invoice_action",
        "allocate_invoice",
        "list_contracts",
      ];
      for (const name of expected) {
        assert.ok(
          tools.some((t) => t.name === name),
          `缺少 tool: ${name}`
        );
      }
    });
  });

  test("每个 tool 都有 name + description + inputSchema (object)", async () => {
    await withClient(ADMIN_AUTH, async (client) => {
      const result = await client.listTools();
      for (const t of result.tools) {
        assert.ok(t.name, `${t.name} 缺 name`);
        assert.ok(t.description && t.description.length > 0, `${t.name} 缺 description`);
        assert.ok(t.inputSchema, `${t.name} 缺 inputSchema`);
        assert.strictEqual(
          t.inputSchema.type,
          "object",
          `${t.name} schema 应是 object 类型`
        );
      }
    });
  });

  test("GET /api/mcp?info=1 返 tool 元信息 (2026-12-04 起需 admin)", async () => {
    // 2026-12-04 安全收口: ?info=1 分支原来在 authGuard 之前 return ⇒ 无鉴权即可拿 tool 清单。
    //   现在先过 authGuard (admin only), 与 POST/DELETE 口径一致。
    //   这个用例原先用普通顾问 cookie 验证「无需 admin」, 改为用 ADMIN_AUTH 验证「admin 可拿」。
    const res = await fetch(`${BASE}/api/mcp?info=1`, {
      headers: ADMIN_AUTH,
    });
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.ok, true);
    assert.strictEqual(data.toolCount, 20);
    assert.ok(Array.isArray(data.tools));
    assert.strictEqual(data.endpoint, "/api/mcp");
    // 2026-11-26 越权收口: 生产只认 HMAC session cookie,
    //   x-user-id header 仅 NODE_ENV=development 生效 ⇒ 接口自述同步改了
    assert.strictEqual(data.authHeader, "Cookie: ai-hunter-session=<HMAC session token>");
    assert.strictEqual(
      data.authHeaderDevOnly,
      "x-user-id: u-9 (仅 NODE_ENV=development 生效)",
    );
  });

  test("GET /api/mcp?info=1 非 admin 返 403 (2026-12-04 收口)", async () => {
    const res = await fetch(`${BASE}/api/mcp?info=1`, {
      headers: NON_ADMIN_AUTH,
    });
    assert.ok(res.status === 401 || res.status === 403, `期望 401/403, 实得 ${res.status}`);
  });
});

// ===== 测试套件 2: 鉴权 =====

describe("MCP server · 鉴权 (admin only)", () => {
  test("非 admin 用户 (u-not-admin) → listTools 时被 403 拒", async () => {
    await assert.rejects(
      () =>
        withClient(NON_ADMIN_AUTH, async (client) => {
          await client.listTools();
        }),
      /403|forbidden|admin|权限/i,
      "非 admin 应被拒绝"
    );
  });

  test("完全无 auth header → fallback to advisor 也被 403 拒", async () => {
    await assert.rejects(
      () =>
        withClient({}, async (client) => {
          await client.listTools();
        }),
      /401|403|forbidden|unauthorized|admin|权限/i,
      "无 auth 应被拒 (fallback advisor 也非 admin)"
    );
  });

  test("admin (u-9) 鉴权通过 → listTools 不抛错, 返回 20 tool", async () => {
    await withClient(ADMIN_AUTH, async (client) => {
      const result = await client.listTools();
      assert.strictEqual(result.tools.length, 20);
    });
  });
});
