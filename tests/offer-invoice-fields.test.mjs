// AI Hunter · Offer / 发票字段补强 (2026-12-22, 品聘借鉴)
//
// 品聘 OfferSign 有承诺费用 / 费率 / 薪资结构；发票有付款方式(全款/首款/尾款)与预计收款日。
// 运行: node --test tests/offer-invoice-fields.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("Offer / 发票字段补强 (2026-12-22)", () => {
  test("1) Offer 创建/编辑 API: fee / feeRate / salaryStructure", () => {
    const create = stripComments(read("src/app/api/advisor/offers/route.ts"));
    assert.ok(create.includes("invalid_fee"), "承诺费用非法应 400 invalid_fee");
    assert.ok(create.includes("invalid_fee_rate"), "费率非法应 400 invalid_fee_rate");
    assert.ok(create.includes("salaryStructure"), "应接受 salaryStructure");
    assert.ok(create.includes("fee,") && create.includes("feeRate,"), "create data 应写入 fee/feeRate");
    const edit = stripComments(read("src/app/api/advisor/offers/[id]/route.ts"));
    assert.ok(edit.includes("body.fee") && edit.includes("body.feeRate"), "PATCH 应支持 fee/feeRate");
    assert.ok(edit.includes("data.salaryStructure"), "PATCH 应支持 salaryStructure");
  });

  test("2) Offer 表单: 承诺费用 / 费率 / 薪资结构 输入", () => {
    const code = stripComments(read("src/app/advisor/offers/OfferCreateButton.tsx"));
    assert.ok(code.includes("承诺费用"), "表单应有承诺费用");
    assert.ok(code.includes("费率（%）"), "表单应有费率");
    assert.ok(code.includes("薪资结构"), "表单应有薪资结构");
    assert.ok(code.includes("payload.fee ="), "提交应带 fee");
    assert.ok(code.includes("payload.feeRate ="), "提交应带 feeRate");
    assert.ok(code.includes("payload.salaryStructure ="), "提交应带 salaryStructure");
    const page = stripComments(read("src/app/advisor/offers/page.tsx"));
    assert.ok(page.includes("o.fee != null"), "Offer 列表应展示承诺费用");
  });

  test("3) 发票 API: kind / dueDate", () => {
    const code = stripComments(read("src/app/api/advisor/invoices/route.ts"));
    assert.ok(code.includes("invalid_due_date"), "dueDate 非法应 400");
    assert.ok(code.includes("body.kind"), "应接受 kind");
    assert.ok(code.includes("kind,") && code.includes("dueDate,"), "create data 应写入 kind/dueDate");
    const page = stripComments(read("src/app/advisor/invoices/page.tsx"));
    assert.ok(page.includes("inv.kind"), "发票列表应展示付款方式");
    assert.ok(page.includes("inv.dueDate"), "发票列表应展示预计收款日");
  });
});
