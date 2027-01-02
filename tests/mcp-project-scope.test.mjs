// MCP 项目可见范围回归测试 (2026-12-31)
//
// 维护者口径:
//   1) 候选人数据不限制 (全库可读, 整库查重保留) —— 不加 owner 范围;
//   2) 别人的项目: 只有「项目成员」可读/可写;
//   3) 面试记录跟随项目成员关系;
//   4) admin 例外 (但必须先确认项目在该 workspace)。
//
// 「成员」= ownerId === me || mainConsultantId === me || ProjectMember 存在
// (只看 ProjectMember 会把自己创建/主带的项目挡掉)。
//
// 运行: node --test tests/mcp-project-scope.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const SERVER = readFileSync(path.join(PROJECT_ROOT, "src/lib/mcp-server.ts"), "utf8");

describe("MCP · 项目可见范围 (2026-12-31)", () => {
  test("1) 成员口径含创建者 / 主顾问 / ProjectMember", () => {
    assert.ok(SERVER.includes("export async function canAccessProject"), "应有 canAccessProject");
    assert.ok(SERVER.includes("export async function assertProjectAccess"), "应有 assertProjectAccess");
    assert.ok(SERVER.includes("p.ownerId === me"), "创建者应视为成员");
    assert.ok(SERVER.includes("p.mainConsultantId === me"), "主顾问应视为成员");
    assert.ok(SERVER.includes("members: { where: { userId: me }"), "应查 ProjectMember");
    assert.ok(SERVER.includes("isShared: true"), "应 select isShared");
    assert.ok(SERVER.includes("return !!p.isShared;"), "isShared 共享给全员的项目 = 可见 (与网页 visibleProjectWhere 同口径)");
  });

  test("2) admin 例外必须在 workspace 校验之后 (防跨 workspace 放行)", () => {
    const fnStart = SERVER.indexOf("export async function canAccessProject");
    const fnEnd = SERVER.indexOf("export async function assertProjectAccess");
    assert.ok(fnStart > 0 && fnEnd > fnStart, "应能定位 canAccessProject 函数体");
    const body = SERVER.slice(fnStart, fnEnd);
    const findIdx = body.indexOf("prisma.project.findFirst");
    const adminIdx = body.indexOf("if (sessionUser?.role ===");
    assert.ok(findIdx > 0, "应先按 workspace 查项目");
    assert.ok(adminIdx > 0, "应有 admin 例外");
    assert.ok(findIdx < adminIdx, "admin 例外必须写在 findFirst 之后, 否则会跳过 workspace 校验");
    assert.ok(body.indexOf("if (!p) return false;") < adminIdx, "项目不存在时应先返回 false");
  });

  test("3) 不碰候选人范围 (不调用上下级范围函数, 查重仍整库)", () => {
    const noComments = SERVER.split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");
    assert.ok(!noComments.includes("getScopedUserIds("), "候选人不受限, 不应调用上下级范围函数");
    assert.ok(SERVER.includes("dedupCandidate(input, { workspaceId: callerWs.workspaceId })"), "查重仍为整库(按 workspace)");
  });

  test("4) 涉及项目的工具都接入了校验", () => {
    const calls = SERVER.split("await assertProjectAccess(").length - 1;
    assert.ok(calls >= 8, "至少 8 处校验, 实际 " + calls);
    for (const anchor of [
      "await assertProjectAccess(sessionUser, args.projectId, ws);",
      "await assertProjectAccess(sessionUser, args.projectId, ctx.workspaceId);",
      "args.defaultProjectId",
    ]) {
      assert.ok(SERVER.includes(anchor), "缺少校验锚点: " + anchor);
    }
  });
});
