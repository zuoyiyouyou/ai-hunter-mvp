// 项目编辑入口 回归测试 (2026-12-14)
//
// 起因 (维护者): 「项目缺少编辑入口，看怎么完善」
//
// 实测确认的现状:
//   - `PATCH /api/advisor/projects/[id]` **早就存在且可用**
//     (接受 title / jdText / profileRaw / budget / feePercent / stage / mainConsultantId,
//      鉴权走 checkProjectEditor), 但**没有任何界面调用它** —— 缺的是 UI, 不是接口。
//   - `checkProjectEditor` **明确允许 admin** (admin 例外直接 allowed)。
//
// 本文件锁:
//   1) 编辑页存在, 且走 PATCH, 字段齐全;
//   2) 详情页头部有「编辑项目」按钮, 且**不按角色隐藏** (尤其不能排除 admin);
//   3) 我的项目卡片上有编辑入口, 且在 <Link> 之外 (避免嵌套交互元素);
//   4) 项目详情页不再把内部 ID / 原始枚举值直接显示给用户。
//
// 运行: node --test tests/project-edit-entry.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

describe("项目编辑入口 (2026-12-14)", () => {
  test("1) 编辑页存在, 走 PATCH, 覆盖 PATCH 支持的全部字段", () => {
    const src = read("app/advisor/projects/[id]/edit/page.tsx");
    assert.ok(
      src.includes("/api/advisor/projects/"),
      "应调 /api/advisor/projects/[id]",
    );
    assert.ok(src.includes('method: "PATCH"'), "保存应走 PATCH");
    for (const field of ["title", "jdText", "budget", "feePercent", "stage", "mainConsultantId"]) {
      assert.ok(src.includes(field), `编辑页应覆盖字段 ${field}`);
    }
    assert.ok(
      /router\.(push|back|replace)/.test(src),
      "保存成功后应回跳 (router.push/back)",
    );
  });

  test("1b) 项目名称必填, 空值要拦在前端", () => {
    const src = read("app/advisor/projects/[id]/edit/page.tsx");
    assert.ok(
      /必填|不能为空|required/i.test(src),
      "应校验项目名称必填",
    );
  });

  test("2) 详情页头部有「编辑项目」按钮", () => {
    const page = read("app/advisor/projects/[id]/page.tsx");
    assert.ok(
      page.includes('from "@/components/ProjectEditButton"'),
      "应 import 共享的 ProjectEditButton",
    );
    assert.ok(page.includes("<ProjectEditButton"), "应渲染编辑按钮");
    assert.equal(
      (page.match(/<ProjectEditButton/g) || []).length,
      1,
      "编辑入口应恰好一处",
    );
  });

  test("2b) 四类「职位详情」页面都能编辑 (2026-12-14 晚补)", () => {
    // 起因: 维护者说「职位详情页好像没有编辑入口」—— 详情页有, 但同一个岗位的
    // 适配排序页 / Pipeline 页 / 看板页 三处都只有「返回」, 到那儿就改不了。
    // 2026-12-15: 5 列看板已并入 10 列 Pipeline (/projects/<id>/kanban 改 307 跳转), 不再单独挂编辑入口
    const pages = {
      项目详情: "app/advisor/projects/[id]/page.tsx",
      岗位适配排序: "app/advisor/projects/[id]/fit/page.tsx",
      项目Pipeline: "app/advisor/projects/[id]/pipeline/page.tsx",
    };
    for (const [name, rel] of Object.entries(pages)) {
      const src = read(rel);
      assert.ok(
        src.includes('from "@/components/ProjectEditButton"'),
        `${name} 应 import 共享的 ProjectEditButton`,
      );
      assert.equal(
        (src.match(/<ProjectEditButton/g) || []).length,
        1,
        `${name} 应恰好挂一处编辑入口`,
      );
      assert.ok(
        /projectId=\{(project|params)\.id\}/.test(src),
        `${name} 应把当前项目 id 传给编辑入口`,
      );
    }
    // 共享组件必须还在 components/ 下, 不能被复制回各路由目录
    const shared = read("components/ProjectEditButton.tsx");
    assert.ok(shared.includes("/advisor/projects/${encodeURIComponent(projectId)}/edit"), "跳转目标应是编辑页");
    assert.ok(!shared.includes('role === "admin"'), "共享组件不判断角色 (权限交后端 checkProjectEditor)");
  });

  test("3) 编辑按钮**不按角色隐藏** —— 尤其不能排除 admin", () => {
    const page = read("app/advisor/projects/[id]/page.tsx");
    const btn = read("components/ProjectEditButton.tsx");
    // 2026-12-14 踩坑提醒: canManage 把 admin 排除了, 而 checkProjectEditor 明确允许 admin。
    // 若用 canManage 包住编辑按钮, 维护者本人就又看不到入口
    // (跟之前 ClaimButton「admin 不显示」同源)。
    assert.ok(
      !/canManage\s*&&[^\n]*<ProjectEditButton|canManage\s*&&\s*[^\n]*ProjectEditButton/.test(page),
      "不要用 canManage 控制编辑按钮显示 —— 它排除了 admin",
    );
    assert.ok(
      !btn.includes('role === "admin"'),
      "按钮组件里不应再判断 admin",
    );
    assert.ok(
      !/meRole|me\.role/.test(btn),
      "按钮组件不应依赖角色, 权限交给后端 checkProjectEditor 判",
    );
  });

  test("4) 我的项目卡片上有编辑入口, 且不在 <Link> 内", () => {
    const src = read("components/MyProjectsSummary.tsx");
    assert.ok(
      src.includes("/edit`"),
      "卡片上应有「编辑」入口指向 /advisor/projects/<id>/edit",
    );
    // 嵌套 <a> 会产生非法嵌套交互元素, 必须放在标题那个 <Link> 之外
    const editIdx = src.indexOf("cmp-proj-metric--edit");
    const closeLinkIdx = src.indexOf("</Link>", src.indexOf("cmp-proj-link"));
    assert.ok(
      editIdx > closeLinkIdx,
      "编辑入口应在标题 <Link> 之外 (否则是嵌套 <a>)",
    );
  });

  test("5) 详情页不再裸露内部 ID 与原始枚举值", () => {
    const page = read("app/advisor/projects/[id]/page.tsx");
    // 客户: 不能直接显示 clientId
    assert.ok(
      !/客户:\s*\{project\.clientId/.test(page),
      "不能把 clientId 直接显示成客户名",
    );
    // Owner: 不应再套 adv-code 显示原始 id
    assert.ok(
      !/Owner:\s*<span className="adv-code">/.test(page),
      "Owner 不该再显示内部 ID",
    );
    // 阶段/状态: 要有中文映射, 不能直接输出原始值
    assert.ok(
      page.includes("STAGE_LABEL") || page.includes("STAGE_LABELS"),
      "阶段应有中文映射",
    );
    assert.ok(
      /CANDIDATE_STATUS_LABEL|STATUS_LABELS/.test(page),
      "候选人状态应有中文映射",
    );
  });
});
