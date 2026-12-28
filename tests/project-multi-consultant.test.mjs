// AI Hunter · 项目顾问可多选 (2026-12-24)
// 运行: node --test tests/project-multi-consultant.test.mjs
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

describe("项目顾问可多选 (2026-12-24)", () => {
  test("1) 编辑页: 顾问多选控件 + 提交 consultantIds", () => {
    const src = read("src/app/advisor/projects/[id]/edit/page.tsx");
    assert.ok(src.includes("consultantIds"), "编辑页应有 consultantIds 状态");
    assert.ok(src.includes("顾问（可多选）"), "编辑页应展示多选顾问字段");
    assert.ok(src.includes("toggleConsultant"), "应有切换顾问的 handler");
    assert.ok(src.includes("aria-pressed={active}"), "顾问按钮应可多选切换");
    assert.ok(src.includes("consultantIds,"), "保存应提交 consultantIds");
    assert.ok(src.includes("role === \"owner\""), "回显应包含成员表 role=owner 的顾问");
  });

  test("2) PATCH API: 接收 consultantIds 并同步 ProjectMember", () => {
    const api = read("src/app/api/advisor/projects/[id]/route.ts");
    assert.ok(api.includes("body.consultantIds"), "PATCH 应处理 consultantIds");
    assert.ok(api.includes("consultantIdsToSync"), "应把顾问列表同步到成员表");
    assert.ok(api.includes('role: "owner"'), "顾问应以 ProjectMember role=owner 存储");
    assert.ok(api.includes("invalid_consultantIds"), "应校验参数类型");
  });

  test("3) 项目详情页: 头部展示多位顾问", () => {
    const page = read("src/app/advisor/projects/[id]/page.tsx");
    assert.ok(page.includes("consultantNames"), "详情页应计算多位顾问姓名");
    assert.ok(page.includes('m.role === "owner"'), "详情页应包含成员表 owner 角色顾问");
    assert.ok(page.includes("顾问: {consultantNames.join"), "头部应展示多位顾问");
  });

  test("4) checkProjectEditor: 成员表 owner(主顾问) 也可编辑项目/管成员", () => {
    const auth = read("src/lib/admin-auth.ts");
    assert.ok(auth.includes("ownMembership"), "应查 ProjectMember owner 角色");
    assert.ok(auth.includes('ownMembership.role === "owner"'), "owner 角色成员应有编辑权限");
  });
});
