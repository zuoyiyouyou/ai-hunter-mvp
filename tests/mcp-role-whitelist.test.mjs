// MCP 角色白名单回归测试 (2026-12-31)
//
// 背景: /api/mcp 原来是 admin only, 工具内部不做 role 拦截 —— 端点一放开就等于全给。
//   本次要让交付主管 (leader) 也能接入 MCP, 但只给 14 个业务工具,
//   财务类 (发票/合同/业绩) 与运维类 (模型 Key/飞书日历) 不注册、tools/list 里也不可见。
//
// 本文件锁:
//   1) admin 不裁剪 → 20 个工具; leader → 14 个业务工具; 其它角色 → 0;
//   2) leader 白名单里不含 list_invoices / invoice_action / allocate_invoice /
//      list_contracts / get_llm_config / search_calendar;
//   3) 路由鉴权从 requireAdmin 改为 admin/leader 白名单 + getUserRoles 多角色判定;
//   4) ?info=1 按调用方角色列工具, 返回体带 role 字段。
//
// 运行: node --test tests/mcp-role-whitelist.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, loadTsModule } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const SERVER = "src/lib/mcp-server.ts";
const ROUTE = "src/app/api/mcp/route.ts";

const FINANCE_AND_OPS = [
  "list_invoices",
  "invoice_action",
  "allocate_invoice",
  "list_contracts",
  "get_llm_config",
  "search_calendar",
];

describe("MCP · 角色工具白名单 (2026-12-31)", () => {
  test("1) admin 20 个 / leader 14 个 / 其它角色 0 个", async () => {
    const m = await loadTsModule(SERVER);
    const admin = m.listRegisteredTools("admin").map((x) => x.name);
    const leader = m.listRegisteredTools("leader").map((x) => x.name);
    const advisor = m.listRegisteredTools("advisor").map((x) => x.name);

    assert.equal(admin.length, 20, "admin 应拿到全部 20 个工具");
    assert.equal(leader.length, 14, "leader 应只有 14 个业务工具");
    assert.equal(advisor.length, 0, "advisor 不应拿到任何工具");

    for (const n of [
      "parse_jd", "parse_resume", "check_duplicate", "recommend", "score_profile",
      "offer_advisor", "schedule_interview", "plan_post_hire", "evaluate_interview",
      "create_client", "create_project", "ingest_candidate",
      "add_candidate_to_project", "update_candidate_stage",
    ]) {
      assert.ok(leader.includes(n), "leader 应拿到 " + n);
    }
  });

  test("2) leader 看不到财务与运维类工具", async () => {
    const m = await loadTsModule(SERVER);
    const leader = m.listRegisteredTools("leader").map((x) => x.name);
    for (const n of FINANCE_AND_OPS) {
      assert.ok(!leader.includes(n), "leader 不应拿到 " + n);
    }
    const admin = m.listRegisteredTools("admin").map((x) => x.name);
    for (const n of FINANCE_AND_OPS) {
      assert.ok(admin.includes(n), "admin 应保留 " + n);
    }
  });

  test("3) 路由鉴权: admin/leader 白名单 + 多角色判定 + info 带 role", () => {
    const src = read(ROUTE);
    assert.ok(src.includes("MCP_ALLOWED_ROLES"), "应有 admin/leader 白名单常量");
    assert.ok(src.includes('"admin", "leader"'), "白名单应含 admin 与 leader");
    assert.ok(src.includes("getUserRoles"), "应按 UserRole 多角色判定");
    assert.ok(!src.includes("requireAdmin"), "不再一刀切 requireAdmin");
    assert.ok(src.includes("listRegisteredTools(caller.role)"), "?info=1 应按调用方角色列工具");
    assert.ok(src.includes("role: caller.role"), "返回体应带 role");
  });

  test("4) 注册层按角色裁剪 + 规范", () => {
    const src = read(SERVER);
    assert.ok(src.includes("allowedToolNamesForRole"), "应有按角色判定的函数");
    assert.ok(src.includes("if (!allow.has(name)) return undefined"), "不在白名单的 tool 不应注册");
    assert.equal((src.match(/^tool\($/gm) || []).length, 20, "20 处注册都应走 tool() 包装");
    assert.equal((src.match(/^server\.tool\($/gm) || []).length, 0, "不应残留直接 server.tool() 注册");
  });
});
