// AI Hunter · 发票 ↔ Offer 多对多关联 + 业绩分配 (2026-12-22, 品聘借鉴 · 第二轮)
//
// 断言:
//   - 发票 POST 逐条建 InvoiceOffer, Offer.invoiceId 只在为空时补 (不覆盖已有主关联)
//   - 发票 GET / 页面 include offerLinks + allocations 并展示候选人 + 分配摘要
//   - Offer GET include invoiceLinks (含发票 kind)
// 运行: node --test tests/invoice-offer-links-allocations.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("发票 ↔ Offer 多对多关联 + 业绩分配 (2026-12-22)", () => {
  test("1) 发票 POST: 建 InvoiceOffer, Offer 主关联只在为空时补", () => {
    const code = stripComments(read("src/app/api/advisor/invoices/route.ts"));
    assert.ok(code.includes("invoiceOffer.create"), "POST 应创建 InvoiceOffer 关联");
    assert.ok(code.includes("invoiceId: null"), "Offer.invoiceId 只在为空时补");
    assert.ok(code.includes("data: { invoiceId: invoice.id }"), "主关联补写不应连带覆盖 status");
    assert.ok(code.includes('status: "invoiced"'), "Offer 状态仍更新为 invoiced");
    assert.ok(
      !code.includes('data: { invoiceId: invoice.id, status: "invoiced" }'),
      "不应无条件覆盖已有 offer 主关联 (原逻辑已移除)"
    );
  });

  test("2) 发票 GET: include offerLinks + allocations", () => {
    const code = stripComments(read("src/app/api/advisor/invoices/route.ts"));
    assert.ok(code.includes("offerLinks:"), "GET 应 include offerLinks");
    assert.ok(code.includes("allocations: true"), "GET 应 include allocations");
    assert.ok(code.includes("candidate: { select: { id: true, name: true } }"), "offerLinks 应带候选人名称");
    assert.ok(code.includes("project: { select: { id: true, title: true } }"), "offerLinks 应带项目标题");
  });

  test("3) Offer GET: include invoiceLinks (含发票 kind)", () => {
    const code = stripComments(read("src/app/api/advisor/offers/[id]/route.ts"));
    assert.ok(code.includes("invoiceLinks:"), "Offer GET 应 include invoiceLinks");
    assert.ok(
      code.includes("invoice: { select: { id: true, status: true, amount: true, kind: true } }"),
      "invoiceLinks 应带发票 id/status/amount/kind"
    );
  });

  test("4) 发票页面: 展示关联候选人与分配摘要", () => {
    const page = stripComments(read("src/app/advisor/invoices/page.tsx"));
    assert.ok(page.includes("offerLinks:"), "列表查询应 include offerLinks");
    assert.ok(page.includes("allocations: true"), "列表查询应 include allocations");
    assert.ok(page.includes("candidate?.name"), "应从 offerLinks 取候选人名称");
    assert.ok(page.includes("候选人："), "应展示关联候选人");
    assert.ok(page.includes("分配："), "应展示分配摘要");
    assert.ok(page.includes("percent"), "分配 percent 有值应显示 %");
    assert.ok(page.includes("amount"), "分配无 percent 应回退显示 amount");
    assert.ok(page.includes("adv-sub"), "复用现有 adv-sub 样式 (不新增 CSS)");
  });
});
