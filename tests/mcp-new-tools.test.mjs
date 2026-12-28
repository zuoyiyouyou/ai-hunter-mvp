// AI Hunter · MCP 2026-12-22 新增 5 工具契约 (不连库, 只验注册形态与入参 schema)
//   update_candidate_stage / list_invoices / invoice_action / allocate_invoice / list_contracts
// 运行: node --test tests/mcp-new-tools.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { loadTsModule } from "./_jiti-helper.mjs";

let registry;
async function getRegistry() {
  if (registry) return registry;
  const M = await loadTsModule("src/lib/mcp-server.ts");
  const server = M.createMcpServer({ id: "u-test", role: "admin" });
  registry = server._registeredTools || {};
  return registry;
}

describe("MCP 新增 5 工具 · 注册与契约 (2026-12-22)", () => {
  test("5 个工具都注册且描述非空", async () => {
    const reg = await getRegistry();
    for (const n of ["update_candidate_stage", "list_invoices", "invoice_action", "allocate_invoice", "list_contracts"]) {
      const t = reg[n];
      assert.ok(t, "缺 tool: " + n);
      assert.ok((t.description || "").length > 10, n + " 描述过短");
    }
  });

  test("update_candidate_stage: 必填 candidateId/projectId/stage; outcome/stage 枚举正确", async () => {
    const reg = await getRegistry();
    const shape = reg.update_candidate_stage.inputSchema.shape;
    assert.equal(shape.candidateId.isOptional(), false);
    assert.equal(shape.projectId.isOptional(), false);
    assert.equal(shape.stage.isOptional(), false);
    assert.equal(shape.stage.safeParse("interview").success, true);
    assert.equal(shape.stage.safeParse("bogus").success, false);
    assert.equal(shape.outcome.safeParse("client_rejected").success, true);
    assert.equal(shape.outcome.safeParse("").success, true, "允许传空串清空结局");
    assert.equal(shape.outcome.safeParse("bogus").success, false);
    for (const f of ["note", "outcomeReason", "onboardDate", "probationEndDate"]) {
      assert.equal(shape[f].isOptional(), true, f + " 应可选");
    }
    assert.equal(shape.workspaceId.safeParse("").success, false, "workspaceId 不收空串");
  });

  test("invoice_action: action 四选一; invoiceId 必填; workspaceId 拒空串", async () => {
    const reg = await getRegistry();
    const shape = reg.invoice_action.inputSchema.shape;
    assert.equal(shape.invoiceId.isOptional(), false);
    for (const a of ["approve", "issue", "mark-paid", "cancel"]) {
      assert.equal(shape.action.safeParse(a).success, true, "应接受 " + a);
    }
    assert.equal(shape.action.safeParse("bogus").success, false);
    assert.equal(shape.workspaceId.safeParse("").success, false);
  });

  test("allocate_invoice: invoiceId 必填, percent 0-100, payStep 1-3", async () => {
    const reg = await getRegistry();
    const shape = reg.allocate_invoice.inputSchema.shape;
    assert.equal(shape.invoiceId.isOptional(), false);
    assert.equal(shape.percent.safeParse(120).success, false);
    assert.equal(shape.percent.safeParse(30).success, true);
    assert.equal(shape.payStep.safeParse(0).success, false);
    assert.equal(shape.payStep.safeParse(2).success, true);
    assert.equal(shape.workspaceId.safeParse("").success, false);
  });

  test("只读工具 list_invoices / list_contracts: 筛选参数可选, 带 workspaceId", async () => {
    const reg = await getRegistry();
    for (const n of ["list_invoices", "list_contracts"]) {
      const shape = reg[n].inputSchema.shape;
      for (const f of ["clientId", "status", "limit", "workspaceId"]) {
        assert.ok(shape[f], n + " 缺入参 " + f);
        assert.equal(shape[f].isOptional(), true, n + "." + f + " 应可选");
      }
    }
  });
});
