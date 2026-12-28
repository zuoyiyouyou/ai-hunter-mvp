// AI Hunter · 合同模块 CRUD + 到期提示 (2026-12-22 品聘借鉴)
//
// 1) /api/advisor/contracts GET/POST + [id] PATCH (创建人/admin 才可改)
// 2) 客户详情页接入 ContractSection: 列表 + 新增/编辑弹窗 + 已到期/临期提示
//
// 运行: node --test tests/contract-crud.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const ROUTE = "src/app/api/advisor/contracts/route.ts";
const ITEM = "src/app/api/advisor/contracts/[id]/route.ts";
const PAGE = "src/app/advisor/clients/[id]/page.tsx";
const SECTION = "src/app/advisor/clients/[id]/ContractSection.tsx";

describe("合同模块 CRUD (2026-12-22)", () => {
  test("1) contracts API: GET 列表 + POST 校验", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, ROUTE)), "应新建 contracts/route.ts");
    const code = stripComments(read(ROUTE));
    assert.ok(code.includes("clientId"), "应接受 clientId");
    assert.ok(code.includes("client_not_found"), "客户不存在应 404");
    assert.ok(code.includes("invalid_amount"), "金额非法应 400");
    assert.ok(code.includes("invalid_status"), "状态非法应 400");
    assert.ok(code.includes("invalid_range"), "起止日期倒挂应 400");
    assert.ok(code.includes("createdById: me.id"), "记录创建人");
    assert.ok(code.includes("resolveDefaultWorkspaceId"), "写 workspaceId");
    assert.ok(code.includes("status: 201"), "成功应 201");
  });

  test("2) contract [id] PATCH: 权限 + 字段校验", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, ITEM)), "应新建 contracts/[id]/route.ts");
    const code = stripComments(read(ITEM));
    assert.ok(code.includes("export async function PATCH"), "应有 PATCH");
    assert.ok(code.includes("createdById"), "权限看创建人");
    assert.ok(code.includes("forbidden"), "非创建人/非 admin 应 403");
    assert.ok(code.includes("invalid_status") && code.includes("invalid_date"), "状态/日期校验");
    assert.ok(code.includes("invalid_range"), "起止日期区间校验");
  });

  test("3) 客户详情页: 接入 ContractSection + 到期提示", () => {
    const page = stripComments(read(PAGE));
    assert.ok(page.includes("ContractSection"), "详情页应引 ContractSection");
    assert.ok(page.includes("clientProjects"), "应查客户项目列表传给合同表单");
    const sec = stripComments(read(SECTION));
    assert.ok(sec.includes("新增合同"), "应有新增合同按钮");
    assert.ok(sec.includes("/api/advisor/contracts"), "请求 contracts API");
    assert.ok(sec.includes("已到期"), "到期显示已到期");
    assert.ok(sec.includes("daysLeft"), "计算剩余天数");
    assert.ok(sec.includes("还剩"), "临期显示剩余天数");
  });
});
