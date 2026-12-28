// AI Hunter · 候选人自动入库 e2e 测试 (v0.8.42 / M3 阶段一 / P1-6)
//
// 跑法: node --test tests/candidate-importer/importer.test.mjs
// 依赖: dev server 在 localhost:3001 跑
//
// 策略:
//   1) 框架存在性 (库 + API + UI 文件)
//   2) HTTP API 鉴权 (未登录 401)
//   3) cron secret 验证
//
// 真实 IMAP / 飞书 IM 联调需要外网凭证, 不在自动化测试范围
//   (等维护者给 IMAP 凭证 + 飞书消息发简历, 才能真联调)

import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"

const BASE = process.env.SEARCH_BASE_URL || "http://localhost:3001"

describe("P1-6 框架存在性 · lib + API + UI", () => {
  test("src/lib/candidate-importer.ts 存在 (核心库)", () => {
    assert.ok(existsSync("./src/lib/candidate-importer.ts"), "candidate-importer.ts 必须存在")
  })

  test("src/lib/email-importer.ts 存在 (IMAP importer)", () => {
    assert.ok(existsSync("./src/lib/email-importer.ts"), "email-importer.ts 必须存在")
  })

  test("src/app/api/cron/import-email-candidates/route.ts 存在", () => {
    assert.ok(existsSync("./src/app/api/cron/import-email-candidates/route.ts"), "cron route 必须存在")
  })

  test("src/app/api/settings/email-importer/test/route.ts 存在", () => {
    assert.ok(existsSync("./src/app/api/settings/email-importer/test/route.ts"), "test API 必须存在")
  })

  test("src/app/api/settings/email-importer/sync/route.ts 存在", () => {
    assert.ok(existsSync("./src/app/api/settings/email-importer/sync/route.ts"), "sync API 必须存在")
  })

  test("email-importer 含 importCandidate 复用 + IMAP 拉邮件逻辑", () => {
    const content = readFileSync("./src/lib/email-importer.ts", "utf-8")
    assert.ok(content.includes("importCandidate"), "email-importer 必须调 candidate-importer")
    assert.ok(content.includes("ImapFlow") || content.includes("imapflow"), "email-importer 必须用 imapflow")
    assert.ok(content.includes("parseResumeFromInput"), "email-importer 必须调 parseResumeFromInput")
  })

  test("candidate-importer 含 dedup 逻辑 (email + phone)", () => {
    const content = readFileSync("./src/lib/candidate-importer.ts", "utf-8")
    assert.ok(content.includes("email"), "必须按 email dedup")
    assert.ok(content.includes("phone"), "必须按 phone dedup")
    assert.ok(content.includes("findFirst"), "必须用 prisma.findFirst 查重")
  })

  test("candidate-importer 写 Communication 记录审计", () => {
    const content = readFileSync("./src/lib/candidate-importer.ts", "utf-8")
    assert.ok(content.includes("communication.create"), "必须写 communication 记录")
    assert.ok(content.includes("auto_import"), "必须用 auto_import 类型")
  })

  test("feishu webhook 加 file/image 消息类型分支 (P1-6 飞书 IM 入口)", () => {
    const content = readFileSync("./src/app/api/feishu/webhook/route.ts", "utf-8")
    assert.ok(content.includes("handleFeishuFileImport"), "feishu webhook 必须含 file import 函数")
    assert.ok(content.includes("file_key") || content.includes("fileKey"), "必须解析 file_key 字段")
    assert.ok(content.includes("getTenantAccessToken"), "必须用 feishu-notify.getTenantAccessToken 拿 token")
  })

  test("middleware matcher 排除 /api/cron/import-email-candidates", () => {
    const content = readFileSync("./src/middleware.ts", "utf-8")
    assert.ok(
      content.includes("import-email-candidates"),
      "middleware matcher 必须排除新 cron 端点",
    )
  })

  test("package.json 含 imapflow 依赖", () => {
    const content = readFileSync("./package.json", "utf-8")
    assert.ok(content.includes("imapflow"), "package.json 必须含 imapflow 依赖")
    assert.ok(content.includes("mailparser"), "package.json 必须含 mailparser 依赖")
  })
})

describe("P1-6 API 鉴权", () => {
  test("POST /api/cron/import-email-candidates 无 X-Cron-Secret 返 401/503", async () => {
    const r = await fetch(`${BASE}/api/cron/import-email-candidates`, {
      method: "POST",
    })
    assert.ok([401, 503].includes(r.status), `应 401/503, 实际 ${r.status}`)
  })

  test("POST /api/settings/email-importer/test 未登录返 401", async () => {
    const r = await fetch(`${BASE}/api/settings/email-importer/test`, {
      method: "POST",
    })
    assert.equal(r.status, 401, "未登录 401")
  })

  test("POST /api/settings/email-importer/sync 未登录返 401", async () => {
    const r = await fetch(`${BASE}/api/settings/email-importer/sync`, {
      method: "POST",
    })
    assert.equal(r.status, 401, "未登录 401")
  })
})
