// AI Hunter · 项目预计到岗日期 + 项目成员 BD 角色 (2026-12-22, 品聘借鉴)
//
// 品聘 JobOrder 有 startDate (预计到岗)；项目成员角色分 BD / Main Consultant / Consultant。
// 运行: node --test tests/project-date-needed-bd-role.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("项目预计到岗 + 成员 BD 角色 (2026-12-22)", () => {
  test("1) 项目创建/PATCH API 支持 dateNeeded", () => {
    const create = stripComments(read("src/app/api/advisor/projects/route.ts"));
    assert.ok(create.includes("dateNeeded"), "创建接口应接受 dateNeeded");
    const patch = stripComments(read("src/app/api/advisor/projects/[id]/route.ts"));
    assert.ok(patch.includes("body.dateNeeded"), "PATCH 应处理 dateNeeded");
    assert.ok(patch.includes("invalid_date_needed"), "非法日期应 400");
  });

  test("2) 新建/编辑/详情页: 预计到岗字段", () => {
    const nw = stripComments(read("src/app/projects/new/page.tsx"));
    assert.ok(nw.includes("dateNeeded"), "新建页应有 dateNeeded 状态");
    assert.ok(nw.includes('label="预计到岗"'), "新建页应展示预计到岗字段");
    const edit = stripComments(read("src/app/advisor/projects/[id]/edit/page.tsx"));
    assert.ok(edit.includes("dateNeeded"), "编辑页应回填 dateNeeded");
    assert.ok(edit.includes('label="预计到岗日期"'), "编辑页应有预计到岗日期字段");
    const detail = stripComments(read("src/app/advisor/projects/[id]/page.tsx"));
    assert.ok(detail.includes("project.dateNeeded"), "项目详情页应展示预计到岗");
  });

  test("3) 项目成员: BD 角色 (API + 详情页)", () => {
    const members = stripComments(read("src/app/api/projects/[id]/members/route.ts"));
    assert.ok(members.includes('"bd"'), "members API VALID_ROLES 应含 bd");
    const detail = stripComments(read("src/app/advisor/projects/[id]/page.tsx"));
    assert.ok(detail.includes('bd: "BD"'), "详情页 ROLE_LABEL 应有 bd");
    assert.ok(detail.includes('<option value="bd">BD</option>'), "成员角色下拉应有 BD 选项");
  });
});
