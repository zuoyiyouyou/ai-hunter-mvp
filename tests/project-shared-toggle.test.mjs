// AI Hunter · 项目共享给全员 + 面试 KPI 归属字段 (2026-12-25)
// 运行: node --test tests/project-shared-toggle.test.mjs
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");

describe("项目共享给全员开关 + 面试 KPI 归属字段 (2026-12-25)", () => {
  test("1) schema: Project.isShared + Interview.kpiUserId", () => {
    const schema = read("prisma/schema.prisma");
    assert.ok(schema.includes("isShared Boolean @default(false)"), "Project 应有 isShared Boolean 默认 false");
    assert.ok(schema.includes("kpiUserId String?"), "Interview 应有 kpiUserId 可空字段");
  });

  test("2) project-visibility: canView 认 isShared, visibleProjectWhere 的 OR 认 isShared:true", () => {
    const src = read("src/lib/project-visibility.ts");
    assert.ok(src.includes("isShared: boolean"), "ProjectAccess 应有 isShared");
    assert.ok(src.includes("isShared: true }"), "查询 project 时应 select isShared");
    assert.ok(src.includes("canView: isAdmin || isMember || isShared"), "canView 应包含共享给全员");
    assert.ok(src.includes("isShared: false"), "项目不存在时 isShared 兜底 false");
    assert.ok(src.includes("{ isShared: true }"), "visibleProjectWhere OR 应包含 isShared: true");
    assert.ok(
      src.includes("ownerId") && src.includes("mainConsultantId") && src.includes("projectMember") && src.includes("admin"),
      "保留原有成员/admin 条件"
    );
  });

  test("3) 项目详情/修改 API: GET 带 isShared, PATCH 写 data.isShared", () => {
    const api = read("src/app/api/advisor/projects/[id]/route.ts");
    assert.ok(api.includes("body.isShared"), "PATCH 应处理 body.isShared");
    assert.ok(api.includes("data.isShared"), "PATCH 应写入 data.isShared");
    assert.ok(api.includes("isShared: !!project.isShared"), "GET 返回应带 isShared");
  });

  test("4) 项目创建 API: POST 可选写入 isShared", () => {
    const api = read("src/app/api/advisor/projects/route.ts");
    assert.ok(api.includes("isShared: body.isShared === true"), "POST create data 应写入 isShared");
  });

  test("5) 编辑页: 共享给全员勾选框 + 回填 + 提交", () => {
    const page = read("src/app/advisor/projects/[id]/edit/page.tsx");
    assert.ok(page.includes("共享给全员"), "编辑页应有「共享给全员」勾选框");
    assert.ok(page.includes("开启后所有登录用户都能看到该项目"), "应说明共享后的可见范围");
    assert.ok(page.includes("isShared?: boolean"), "ProjectData 应有 isShared");
    assert.ok(page.includes("setIsShared(Boolean(p.isShared))"), "加载时应从项目数据回填 isShared");
    assert.ok(page.includes("isShared,"), "保存 payload 应带 isShared");
    assert.ok(page.includes('type="checkbox"'), "应为勾选框");
  });

  test("6) 详情页: isShared 字段 + 共享 Tag 展示", () => {
    const page = read("src/app/advisor/projects/[id]/page.tsx");
    assert.ok(page.includes("isShared?: boolean"), "Project 类型应有 isShared");
    assert.ok(page.includes('{project.isShared && <Tag tone="info">共享</Tag>}'), "isShared=true 时展示共享 Tag");
  });
});
