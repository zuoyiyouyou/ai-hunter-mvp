// AI Hunter · 项目成员可见性 + 成员角色可编辑 (2026-12-24)
// 运行: node --test tests/project-member-visibility.test.mjs
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("项目成员可见性 + 成员可编辑", () => {
  test("1) 统一可见性 helper: 成员/owner/主顾问可见, admin 例外", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, "src/lib/project-visibility.ts")), "应有 project-visibility.ts");
    const src = read("src/lib/project-visibility.ts");
    assert.ok(src.includes("getProjectAccess"), "应有 getProjectAccess");
    assert.ok(src.includes("visibleProjectWhere"), "应有 visibleProjectWhere");
    assert.ok(src.includes("projectMember"), "应查 ProjectMember");
    assert.ok(src.includes("ownerId") && src.includes("mainConsultantId"), "应包含 owner/mainConsultant");
    assert.ok(src.includes("admin"), "admin 例外");
  });

  test("2) 项目列表/详情/成员/候选人/看板 都做成员可见校验", () => {
    const list = read("src/app/api/advisor/projects/route.ts");
    assert.ok(list.includes("visibleProjectWhere"), "项目列表应按成员可见范围过滤");
    const detail = read("src/app/api/advisor/projects/[id]/route.ts");
    assert.ok(detail.includes("getProjectAccess"), "项目详情应校验可见性");
    assert.ok(detail.includes("canManage"), "详情接口应返回 canManage");
    const members = read("src/app/api/projects/[id]/members/route.ts");
    assert.ok(members.includes("getProjectAccess"), "成员列表应校验可见性");
    const cands = read("src/app/api/projects/[id]/candidates/route.ts");
    assert.ok(cands.includes("getProjectAccess"), "项目候选人应校验可见性");
    const kanban = read("src/app/api/projects/[id]/kanban/route.ts");
    assert.ok(kanban.includes("getProjectAccess"), "看板接口应校验可见性");
  });

  test("3) 项目看板/适配页 server 页面做成员可见性检查", () => {
    const pipe = read("src/app/advisor/projects/[id]/pipeline/page.tsx");
    assert.ok(pipe.includes("getProjectAccess"), "Pipeline 页应校验项目可见性");
    const fit = read("src/app/advisor/projects/[id]/fit/page.tsx");
    assert.ok(fit.includes("getProjectAccess"), "岗位适配页应校验项目可见性");
  });

  test("4) 详情页成员角色可编辑 (下拉直接改 role)", () => {
    const detail = stripComments(read("src/app/advisor/projects/[id]/page.tsx"));
    assert.ok(detail.includes("handleUpdateMemberRole"), "应有更新成员角色方法");
    assert.ok(detail.includes("setCanManageFlag"), "canManage 应来自后端");
    assert.ok(detail.includes("aria-label={`${m.user.name} 的项目角色`}"), "成员角色应可编辑");
  });

  test("5) 工作台/候选人页项目下拉按可见项目过滤", () => {
    const adv = read("src/app/advisor/page.tsx");
    assert.ok(adv.includes("members: { some: { userId } }"), "工作台我的项目应包含 ProjectMember");
    const candPage = read("src/app/advisor/candidates/page.tsx");
    assert.ok(candPage.includes("visibleProjectWhere"), "候选人页项目下拉应只列可见项目");
  });
});
