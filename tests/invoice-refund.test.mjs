// AI Hunter · 优化项 2: 保证期未通过 ↔ 财务退款/业绩回冲联动 (2026-12-27)
//
// 源码断言:
//   1) invoices/[id] PATCH: action "refund" (仅 paid / invalid_refund_amount / refundAmount/refundedAt/refundNote)
//   2) 发票页: 已退款 / 部分退款 Tag + refundAmount
//   3) InvoiceActions: 登记退款面板 + action refund
//   4) src/lib/probation-refund.ts: createProbationFailedRefundTask (关联发票 + 幂等 + Task 创建)
//   5) 规范: 无 #hex / rgb( / emoji / import css
// 运行: node --test tests/invoice-refund.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const ITEM = "src/app/api/advisor/invoices/[id]/route.ts";
const PAGE = "src/app/advisor/invoices/page.tsx";
const ACTIONS = "src/app/advisor/invoices/InvoiceActions.tsx";
const HELPER = "src/lib/probation-refund.ts";

describe("优化项 2: 保证期未通过 ↔ 财务退款/业绩回冲联动 (2026-12-27)", () => {
  test("1) invoices/[id] PATCH: refund action + 校验 (仅 paid / 金额边界)", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, ITEM)), "应存在 invoices/[id]/route.ts");
    const code = stripComments(read(ITEM));
    assert.ok(code.includes('action === "refund"') || code.includes('"refund"'), "应支持 refund action");
    assert.ok(code.includes("refundAmount"), "应写入 refundAmount");
    assert.ok(code.includes("refundedAt"), "应写入 refundedAt");
    assert.ok(code.includes("refundNote"), "应写入 refundNote");
    assert.ok(code.includes("invalid_refund_amount"), "非法退款金额应 400 invalid_refund_amount");
    assert.ok(code.includes("invalid_state"), "状态不符应报 invalid_state");
    assert.ok(code.includes('inv.status !== "paid"'), "仅 paid 状态允许登记退款");
    assert.ok(code.includes("<= 0") && code.includes("> invoiceAmount"), "应校验 0 < refundAmount <= invoice.amount");
    assert.ok(code.includes("COLLECT_ROLES"), "退款权限应复用 finance/admin/boss 角色集");
    assert.ok(code.includes("Number.isFinite"), "退款金额必须是有限数字");
  });

  test("2) 发票页: 已退款 / 部分退款 Tag + 透传退款字段", () => {
    const page = stripComments(read(PAGE));
    assert.ok(page.includes("refundAmount"), "页面应读取/透传 refundAmount");
    assert.ok(page.includes("已退款"), "应展示 已退款");
    assert.ok(page.includes("部分退款"), "应展示 部分退款");
    assert.ok(page.includes('"danger"'), "全额退款用 danger tone");
    assert.ok(page.includes('"warn"'), "部分退款用 warn tone");
    assert.ok(page.includes("refundNote"), "应读取/透传 refundNote");
    assert.ok(page.includes("refundedAt"), "应读取/透传 refundedAt");
  });

  test("3) InvoiceActions: 登记退款面板 + 已退款展示", () => {
    const act = stripComments(read(ACTIONS));
    assert.ok(act.includes("登记退款"), "应有 登记退款 按钮");
    assert.ok(act.includes('action: "refund"'), "提交应调用 action refund");
    assert.ok(act.includes("refundAmount"), "应提交 refundAmount");
    assert.ok(act.includes("refundNote"), "应提交退款备注");
    assert.ok(act.includes('invoice.status === "paid"'), "仅 paid 状态展示登记退款");
    assert.ok(act.includes("已退款"), "已有退款时应展示已退款信息");
  });

  test("4) probation-refund.ts: 创建保证期未通过退款 Task (关联发票 + 幂等)", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, HELPER)), "应新建 src/lib/probation-refund.ts");
    const code = stripComments(read(HELPER));
    assert.ok(code.includes("createProbationFailedRefundTask"), "应导出 createProbationFailedRefundTask");
    assert.ok(code.includes("保证期未通过"), "标题/查找以 保证期未通过 开头");
    assert.ok(code.includes("projectId_candidateId"), "应查 ProjectCandidate (projectId_candidateId)");
    assert.ok(code.includes("offer.findMany"), "应查该项目下该候选人的 Offer");
    assert.ok(code.includes("invoiceOffer.findMany"), "应查 InvoiceOffer 多对多关联");
    assert.ok(code.includes("invoice.findMany"), "应查关联 Invoice");
    assert.ok(code.includes("invoiceNumber"), "描述应含发票号");
    assert.ok(code.includes("refundAmount"), "描述应含是否已登记退款 (refundAmount)");
    assert.ok(code.includes("未找到关联已开发票"), "无关联发票应提示人工核对");
    assert.ok(code.includes("NEEDS-ACTION"), "幂等检查未完成状态 + 新 Task 状态 NEEDS-ACTION");
    assert.ok(code.includes("IN-PROCESS"), "幂等检查应包含 IN-PROCESS");
    assert.ok(code.includes("task.findFirst") || code.includes("findFirst"), "应查已有未完成 Task 做幂等");
    assert.ok(code.includes("task.create"), "应创建 Task");
    assert.ok(code.includes("mainConsultantId") && code.includes("ownerId"), "assignee 取 mainConsultantId || ownerId");
    assert.ok(code.includes("priority: 3"), "priority = 3");
    assert.ok(code.includes("catch"), "全程 try/catch 不抛出");
  });

  test("5) 规范: 四个改动文件无 #hex / rgb( / emoji / import css", () => {
    const files = [ITEM, PAGE, ACTIONS, HELPER];
    const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    for (const rel of files) {
      const code = stripComments(read(rel));
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(code), rel + " 不应含 #hex 颜色");
      assert.ok(!/rgba?\(/.test(code), rel + " 不应含 rgb() 颜色");
      assert.ok(!emojiRe.test(code), rel + " 不应含 emoji");
      assert.ok(!/import\s+[^;]*\.css/.test(code), rel + " 不应 import css");
    }
  });
});
