// 网页端与 MCP 口径对齐 回归测试 (2026-12-31)
//
// 维护者口径 (与 MCP 完全一致):
//   1) 候选人数据: 全工作区可读 (不再按 ownerId + 上下级 scope 过滤);
//   2) 项目: 按成员 (ownerId / mainConsultantId / ProjectMember / isShared 共享给全员), admin 例外;
//   3) 面试记录: 跟随「可见项目」;
//   4) 角色守卫: /boss 只给 boss|admin, /advisor/invoices 只给 finance|admin|boss。
//
// 本文件锁: 候选人 4 个页面/接口 + 简历接口 + 面试页 + boss 页 + 发票页 的过滤口径,
//   以及 MCP canAccessProject 的 isShared 分支。
//
// 运行: node --test tests/web-mcp-scope-alignment.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
// 断言「不再调用旧 scope」时先去掉注释 (头部注释会说明历史口径)
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const CAND_LIST_PAGE = "app/advisor/candidates/page.tsx";
const CAND_DETAIL_PAGE = "app/advisor/candidates/[id]/page.tsx";
const CAND_LIST_API = "app/api/candidates/route.ts";
const CAND_ITEM_API = "app/api/candidates/[id]/route.ts";
const CAND_HOVER_API = "app/api/candidates/[id]/hover/route.ts";
const CAND_RESUME_API = "app/api/advisor/candidates/[id]/resume-sections/route.ts";
const ADVISOR_CAND_API = "app/api/advisor/candidates/route.ts";
const INTERVIEWS_PAGE = "app/interviews/page.tsx";
const BOSS_PAGE = "app/boss/page.tsx";
const INVOICES_PAGE = "app/advisor/invoices/page.tsx";
const MCP_SERVER = "lib/mcp-server.ts";

describe("网页端与 MCP 口径对齐 (2026-12-31)", () => {
  test("1) 候选人页面/接口按 workspace 隔离, 不再按 owner 上下级 scope", () => {
    const list = read(CAND_LIST_PAGE);
    assert.ok(list.includes("resolveDefaultWorkspaceId()"), "列表页应解析 workspace");
    assert.ok(list.includes("const where: any = { workspaceId: listWorkspaceId };"), "列表页按 workspaceId 过滤");
    assert.ok(!stripComments(list).includes("getScopedUserIds"), "列表页不应再调用上下级 scope");

    const detail = read(CAND_DETAIL_PAGE);
    assert.ok(detail.includes("resolveDefaultWorkspaceId()"), "详情页应解析 workspace");
    assert.ok(detail.includes("const where = { id: params.id, workspaceId: detailWorkspaceId };"), "详情页按 workspaceId 过滤");
    assert.ok(!stripComments(detail).includes("getScopedUserIds"), "详情页不应再调用上下级 scope");
  });

  test("2) 候选人 API (列表/详情/悬停/简历) 同口径按 workspaceId 过滤", () => {
    const items = [
      [CAND_LIST_API, "workspaceId: listWs"],
      [CAND_ITEM_API, "workspaceId: itemWs"],
      [CAND_HOVER_API, "workspaceId: hoverWs"],
      [CAND_RESUME_API, "workspaceId: sectionsWorkspaceId"],
    ];
    for (const [rel, anchor] of items) {
      const src = read(rel);
      assert.ok(src.includes("requireUser") || src.includes("getSessionFromCookiesAsync") || src.includes("requireNonAdmin"), rel + " 仍需鉴权");
      assert.ok(src.includes("resolveDefaultWorkspaceId()"), rel + " 应解析 workspace");
      assert.ok(src.includes(anchor), rel + " 应按 workspaceId 过滤");
      assert.ok(!stripComments(src).includes("getScopedUserIds"), rel + " 不应再调用上下级 scope");
    }
  });

  test("3) /api/advisor/candidates 改为 workspace 范围", () => {
    const src = read(ADVISOR_CAND_API);
    assert.ok(src.includes("resolveDefaultWorkspaceId()"), "应解析 workspace");
    assert.ok(src.includes("where: { workspaceId }"), "按 workspaceId 查候选人");
    assert.ok(src.includes('scope: "workspace"'), "scope 标记为 workspace");
    assert.ok(!stripComments(src).includes("getScopedUserIds"), "不应再调用上下级 scope");
  });

  test("4) 面试页跟随可见项目 (visibleProjectWhere -> ProjectCandidate)", () => {
    const src = read(INTERVIEWS_PAGE);
    assert.ok(src.includes("visibleProjectWhere"), "应使用共享的项目可见性 helper");
    assert.ok(src.includes("projectCandidateId: { in: visiblePcIds }"), "面试按可见项目的 projectCandidate 过滤");
    const totalIdx = src.indexOf("const totalAll = await prisma.interview.count({");
    assert.ok(totalIdx > 0, "totalAll 应同步过滤");
    assert.ok(src.slice(totalIdx, totalIdx + 200).includes("projectCandidateId: { in: visiblePcIds }"), "totalAll 与列表同范围");
  });

  test("5) /boss 与 /advisor/invoices 加角色守卫", () => {
    const boss = read(BOSS_PAGE);
    assert.ok(boss.includes("getUserRoles("), "boss 页应取多角色");
    assert.ok(boss.includes('roles.includes("boss") || roles.includes("admin")'), "boss 页放行 boss|admin");
    assert.ok(boss.includes('redirect("/")'), "非授权角色跳首页");

    const inv = read(INVOICES_PAGE);
    assert.ok(inv.includes("getUserRoles("), "发票页应取多角色");
    assert.ok(
      inv.includes('invRoles.includes("finance") || invRoles.includes("admin") || invRoles.includes("boss")'),
      "发票页放行 finance|admin|boss",
    );
    assert.ok(inv.includes('redirect("/")'), "非授权角色跳首页");
  });

  test("6) MCP 项目可见性与网页同口径 (含 isShared 共享给全员)", () => {
    const src = read(MCP_SERVER);
    assert.ok(src.includes("isShared: true"), "canAccessProject 应 select isShared");
    assert.ok(src.includes("return !!p.isShared;"), "isShared 项目视为可见");
  });
});
