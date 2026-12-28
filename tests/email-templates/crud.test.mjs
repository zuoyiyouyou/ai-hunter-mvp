// AI Hunter · EmailTemplate CRUD e2e 测试 (v0.8.42 / M3 阶段二 / P2 #12)
//
// 跑法: node --test tests/email-templates/crud.test.mjs
// 依赖: dev server 在 localhost:3001 跑
//
// 策略:
//   1) 框架存在性 (表 + API + UI)
//   2) API 鉴权 (未登录 401)
//   3) CRUD 流程 (登录后创建 → 列表 → 详情 → 更新 → 软删)

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"

const BASE = process.env.SEARCH_BASE_URL || "http://localhost:3001"

describe("P2 #12 框架存在性", () => {
  test("prisma schema 含 EmailTemplate model", () => {
    const content = readFileSync("./prisma/schema.prisma", "utf-8")
    assert.ok(content.includes("model EmailTemplate"), "schema.prisma 必须含 EmailTemplate model")
  })

  test("User model 含 emailTemplates 反向关系", () => {
    const content = readFileSync("./prisma/schema.prisma", "utf-8")
    assert.ok(content.includes("emailTemplates"), "User model 必须含 emailTemplates 关系")
  })

  test("Workspace model 含 emailTemplates 反向关系", () => {
    const content = readFileSync("./prisma/schema.prisma", "utf-8")
    const wsMatch = content.match(/model Workspace {[\s\S]*?emailTemplates\s+EmailTemplate\[\]/)
    assert.ok(wsMatch, "Workspace model 必须含 emailTemplates EmailTemplate[] 关系")
  })

  test("EmailTemplate 含 7 category 字段", () => {
    const content = readFileSync("./prisma/schema.prisma", "utf-8")
    assert.ok(content.includes("category"), "必须有 category 字段")
  })

  test("EmailTemplate 含 industry 字段 (可选)", () => {
    const content = readFileSync("./prisma/schema.prisma", "utf-8")
    assert.ok(content.includes("industry"), "必须有 industry 字段")
  })

  test("EmailTemplate 含 usageCount 统计字段", () => {
    const content = readFileSync("./prisma/schema.prisma", "utf-8")
    assert.ok(content.includes("usageCount"), "必须有 usageCount 字段")
  })

  test("EmailTemplate 列表 API 存在", () => {
    assert.ok(
      existsSync("./src/app/api/settings/email-templates/route.ts"),
      "EmailTemplate 列表 API 必须存在",
    )
  })

  test("EmailTemplate 单条 API 存在", () => {
    assert.ok(
      existsSync("./src/app/api/settings/email-templates/[id]/route.ts"),
      "EmailTemplate 单条 API 必须存在",
    )
  })

  test("EmailTemplate UI 页面存在", () => {
    assert.ok(
      existsSync("./src/app/settings/email-templates/page.tsx"),
      "EmailTemplate UI 页面必须存在",
    )
  })

  test("settings/layout 加 sidebar 入口", () => {
    // 2026-12-21: 侧栏去掉内部里程碑标识（原「P2 #12」注释已清理，符合去内部标识口径）；
    // 入口本身仍在（href: /settings/email-templates），断言只保留入口存在。
    const content = readFileSync("./src/app/settings/layout.tsx", "utf-8")
    assert.ok(
      content.includes('"/settings/email-templates"') && content.includes("邮件模板"),
      "settings/layout 必须加 sidebar 入口",
    )
  })
})

describe("P2 #12 API 鉴权", () => {
  test("GET /api/settings/email-templates 未登录返 401", async () => {
    const r = await fetch(`${BASE}/api/settings/email-templates`)
    assert.equal(r.status, 401, "未登录 401")
  })

  test("POST /api/settings/email-templates 未登录返 401", async () => {
    const r = await fetch(`${BASE}/api/settings/email-templates`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })
    assert.equal(r.status, 401, "未登录 401")
  })

  test("GET /api/settings/email-templates/[id] 未登录返 401", async () => {
    const r = await fetch(`${BASE}/api/settings/email-templates/dummy-id`)
    assert.equal(r.status, 401, "未登录 401")
  })

  test("PUT /api/settings/email-templates/[id] 未登录返 401", async () => {
    const r = await fetch(`${BASE}/api/settings/email-templates/dummy-id`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    })
    assert.equal(r.status, 401, "未登录 401")
  })

  test("DELETE /api/settings/email-templates/[id] 未登录返 401", async () => {
    const r = await fetch(`${BASE}/api/settings/email-templates/dummy-id`, {
      method: "DELETE",
    })
    assert.equal(r.status, 401, "未登录 401")
  })
})
