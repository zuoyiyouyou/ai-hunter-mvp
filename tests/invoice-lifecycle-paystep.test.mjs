// AI Hunter · 发票流转闭环 + 业绩分步发放 (2026-12-22 品聘借鉴)
//
// 1) PATCH /api/advisor/invoices/[id] : approve / issue / mark-paid / cancel
// 2) POST/PATCH allocations: payStep 1/2/3 + paidAt
// 3) 发票页: 状态视图筛选 + InvoiceActions 操作
//
// 运行: node --test tests/invoice-lifecycle-paystep.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const ITEM = "src/app/api/advisor/invoices/[id]/route.ts";
const ALLOC = "src/app/api/advisor/invoices/[id]/allocations/route.ts";
const ALLOC_ITEM = "src/app/api/advisor/invoices/[id]/allocations/[aid]/route.ts";
const PAGE = "src/app/advisor/invoices/page.tsx";
const ACTIONS = "src/app/advisor/invoices/InvoiceActions.tsx";

describe("发票流转闭环 + 业绩分步发放 (2026-12-22)", () => {
  test("1) 发票 PATCH 流转路由: approve/issue/mark-paid/cancel + 鉴权/状态校验", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, ITEM)), "应新建 invoices/[id]/route.ts");
    const code = stripComments(read(ITEM));
    for (const k of ['"approve"', '"issue"', '"mark-paid"', '"cancel"']) {
      assert.ok(code.includes(k), "应支持 action " + k);
    }
    assert.ok(code.includes("FINANCE_ROLES") && code.includes("COLLECT_ROLES"), "审批/开票与收款权限应区分");
    assert.ok(code.includes("invalid_action"), "非法 action 应 400");
    assert.ok(code.includes("not_approved"), "未审批不能开票");
    assert.ok(code.includes("invalid_state"), "状态不符应 409");
    assert.ok(code.includes("financeApprovedAt"), "审批写 financeApprovedAt");
    assert.ok(code.includes("issuedAt"), "开票写 issuedAt");
    assert.ok(code.includes("paidAmount"), "收款写 paidAmount");
    assert.ok(code.includes("fullyPaid"), "部分收款保持 issued");
  });

  test("2) 业绩分步发放 API: payStep 1/2/3 + paidAt", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, ALLOC)), "应新建 allocations POST 路由");
    const post = stripComments(read(ALLOC));
    assert.ok(post.includes("payStep"), "应接受 payStep");
    assert.ok(post.includes("invalid_pay_step"), "payStep 非法应 400");
    assert.ok(post.includes("paidAt"), "应接受 paidAt");
    assert.ok(post.includes("missing_percent_or_amount"), "percent/amount 至少一个");
    assert.ok(post.includes("invoiceAllocation.create"), "应写入 InvoiceAllocation");
    assert.ok(existsSync(path.join(PROJECT_ROOT, ALLOC_ITEM)), "应新建 allocations/[aid] PATCH 路由");
    const patch = stripComments(read(ALLOC_ITEM));
    assert.ok(patch.includes("markPaid"), "支持 markPaid 一键标记已发");
    assert.ok(patch.includes("paidAt: null"), "可清空发放日期");
  });

  test("3) 发票页: 视图筛选 + InvoiceActions 操作/分配", () => {
    const page = stripComments(read(PAGE));
    assert.ok(page.includes("InvoiceActions"), "页面应使用 InvoiceActions");
    assert.ok(page.includes("已开票未到款"), "应有 已开票未到款 视图筛选");
    assert.ok(page.includes("已收款"), "应有 已收款 筛选");
    assert.ok(page.includes("statusFilter"), "支持 ?status= 过滤");
    assert.ok(page.includes("payStep"), "分配摘要带期次");
    assert.ok(page.includes("issuedAt"), "显示开票时间");
    const act = stripComments(read(ACTIONS));
    assert.ok(act.includes("审批") && act.includes("开票") && act.includes("登记收款"), "操作按钮齐全");
    assert.ok(act.includes("/allocations"), "分配走 allocations API");
    assert.ok(act.includes("标记已发"), "可分步标记发放");
  });
});
