// admin 项目详情页 · 500 回归测试 (2026-12-14)
//
// 起因 (维护者): 「职位详情页好像没有编辑入口, 检查看看」→ 顺着查所有"职位详情"页面时,
//   发现 **admin 侧的项目详情页直接 500**, 整页只剩错误边界(「重试」「返回首页」)。
//
// 根因 (生产 + 本地均复现):
//   src/app/admin/projects/[id]/page.tsx 查项目负责人时写了
//     select: { id, name, role, title, initials: true, avatar: true }
//   但 User 表**没有 initials 这一列** —— initials 只是 admin-auth 在内存里算的展示字段
//   ((name||id).slice(0,1))。Prisma 抛:
//     Unknown field `initials` for select statement on model User
//   ⇒ 整个 server component 抛错 ⇒ 500。
//
// 本文件锁:
//   1) User 模型确实没有 initials 列 (根因事实, 变了才允许放宽);
//   2) 页面不再 select 不存在的字段;
//   3) 头像文字改为从 name 派生, 不再读 owner.initials;
//   4) 全库不再有 `initials: true` 这种 select (防复制粘贴到别处)。
//
// 运行: node --test tests/admin-project-detail-owner.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const SRC = path.join(PROJECT_ROOT, "src");
const PAGE_REL = "app/admin/projects/[id]/page.tsx";
const read = (rel) => readFileSync(path.join(SRC, rel), "utf8");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

/** 只剥注释, 保留代码 (注释里会出现 initials 的说明文字) */
function stripComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("admin 项目详情页 · 负责人查询 500 (2026-12-14)", () => {
  test("1) User 模型没有 initials 列 (根因)", () => {
    const schema = readFileSync(path.join(PROJECT_ROOT, "prisma/schema.prisma"), "utf8");
    const m = schema.match(/model User \{[\s\S]*?\n\}/);
    assert.ok(m, "应能在 schema 里找到 model User");
    const body = m[0];
    assert.ok(!/^\s*initials\s+\w/m.test(body), "User 不应有 initials 列; 若已新增, 本测试需按新事实调整");
    // 页面依赖的三个列必须存在
    for (const field of ["name", "avatar", "title"]) {
      assert.ok(new RegExp(`^\\s*${field}\\s`, "m").test(body), `User 应有 ${field} 列`);
    }
  });

  test("2) 项目详情只剩一个页面: 旧 /admin/projects/[id] 已 307 并入 /advisor/projects/[id]", () => {
    // 2026-12-15 多角色优化: 两个项目详情页合并成一个 (顾问端), admin 详情页改为跳转
    const adminCode = stripComments(read(PAGE_REL));
    assert.ok(/redirect\(`\/advisor\/projects\/\$\{encodeURIComponent\(id\)\}`\)/.test(adminCode), "旧 admin 详情页应 307 跳转到 /advisor/projects/<id>");
    const canonical = stripComments(read("app/advisor/projects/[id]/page.tsx"));
    assert.ok(!/initials\s*:\s*true/.test(canonical), "唯一详情页也不得 select initials (User 表没有这列)");
    assert.ok(/owner\?\.name/.test(canonical), "负责人姓名来自 project.owner?.name");
  });

  test("3) 详情页不读 owner.initials (运行时是 undefined)", () => {
    for (const rel of [PAGE_REL, "app/advisor/projects/[id]/page.tsx"]) {
      const code = stripComments(read(rel));
      assert.ok(!/owner\.initials/.test(code), `${rel} 不能再读 owner.initials`);
    }
  });

  test("4) 全库不再有 `initials: true` 的 select (防复制到别处)", () => {
    const hits = [];
    for (const f of walk(SRC)) {
      const code = stripComments(readFileSync(f, "utf8"));
      if (/initials\s*:\s*true/.test(code)) hits.push(path.relative(SRC, f));
    }
    assert.deepEqual(hits, [], `这些文件仍在 select initials: ${hits.join(", ")}`);
  });
});
