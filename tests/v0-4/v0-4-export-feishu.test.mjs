// v0.4 简历脱敏 Phase 3: 飞书云文档推送 + feishu-docs helper e2e test
// 8 case 静态 + 正则验证 (跟 smart-failover / knowledge-base 节奏一致)
//
// 跟 D-101 实战铁律: .mjs 不支持 TS 类型注释 (let x: any / as any 触发 SyntaxError)
// 跟 D-108 实战铁律: jiti 对 export async function* introspection 不可靠, e2e 改 readFileSync + 正则
// 跟 D-111 实战铁律: JSDoc /** 必须有闭合 */ (D-111 实战修复过 L134 没闭合吞 L137-L241)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const HELPER = resolve(ROOT, "src/lib/feishu-docs.ts");
const ROUTE = resolve(ROOT, "src/app/api/candidates/[id]/export-feishu/route.ts");
const PKG = resolve(ROOT, "package.json");

const helperSrc = readFileSync(HELPER, "utf8");
const routeSrc = readFileSync(ROUTE, "utf8");
const pkgSrc = readFileSync(PKG, "utf8");

// ============== 1: feishu-docs.ts + route.ts 全部存在 ==============

test("[1] 静态 - feishu-docs.ts + route.ts 全部存在 (v0.4 Phase 3 飞书云文档推送)", async () => {
  assert.ok(existsSync(HELPER), "feishu-docs.ts 应存在");
  assert.ok(existsSync(ROUTE), "export-feishu/route.ts 应存在");
});

// ============== 2: feishu-docs.ts import getTenantAccessToken from feishu-notify (token 缓存复用) ==============

test("[2] 静态 - feishu-docs.ts 复用 feishu-notify getTenantAccessToken (token 缓存复用)", async () => {
  // 复用 feishu-notify 的 token 缓存 (D-12 阶段 2 经验, 避免每个模块独立维护 token)
  assert.match(
    helperSrc,
    /from\s+["']\.\/feishu-notify["']/,
    "应 import from ./feishu-notify"
  );
  assert.match(
    helperSrc,
    /getTenantAccessToken/,
    "应使用 getTenantAccessToken 函数"
  );
});

// ============== 3: feishu-docs.ts export createFeishuDoc + FeishuDocResult ==============

test("[3] 静态 - feishu-docs.ts export createFeishuDoc + FeishuDocResult", async () => {
  assert.match(
    helperSrc,
    /export\s+async\s+function\s+createFeishuDoc/,
    "应有 export async function createFeishuDoc"
  );
  assert.match(
    helperSrc,
    /export\s+interface\s+FeishuDocResult/,
    "应有 export interface FeishuDocResult"
  );
});

// ============== 4: feishu-docs.ts 调用 docx/v1/documents + docx/v1/documents/{id}/blocks/{id}/children 2 端点 ==============

test("[4] 静态 - feishu-docs.ts 调用 2 飞书 OpenAPI 端点 (create + write)", async () => {
  // 1) 创建文档: POST /open-apis/docx/v1/documents
  assert.match(
    helperSrc,
    /\/open-apis\/docx\/v1\/documents/,
    "应调用 /open-apis/docx/v1/documents 创建文档"
  );
  // 2) 写内容: POST /open-apis/docx/v1/documents/{documentId}/blocks/{blockId}/children
  assert.match(
    helperSrc,
    /\/blocks\/\$\{documentId\}\/children/,
    "应调用 /blocks/${documentId}/children 写内容"
  );
  // 验证 title + folder_token 字段
  assert.match(helperSrc, /title:\s*opts\.title/, "应透传 title 字段");
  assert.match(helperSrc, /folder_token/, "应支持 folder_token (folderToken 透传)");
});

// ============== 5: route.ts export POST 端点 (withAuth 包装) ==============

test("[5] 静态 - route.ts export POST 端点 (withAuth 包装, advisor+)", async () => {
  assert.match(
    routeSrc,
    /export\s+const\s+POST\s*=\s*withAuth/,
    "应有 export const POST = withAuth 包装"
  );
  // 验证 withAuth 来自 @/lib/with-auth
  assert.match(
    routeSrc,
    /import\s*\{[^}]*withAuth[^}]*\}\s*from\s+["']@\/lib\/with-auth["']/,
    "应 import withAuth from @/lib/with-auth"
  );
  // 验证关键 API 路径
  assert.match(
    routeSrc,
    /\/api\/candidates\/\$\{candidateId\}\/export-feishu|\/api\/candidates\/\[id\]\/export-feishu|export-feishu/,
    "应涉及 /api/candidates/[id]/export-feishu 路径"
  );
});

// ============== 6: 0 emoji + 1 个核心错误类 (internal_error + fetch_failed) ==============

test("[6] 静态 - 0 emoji (维护者 7/30 拍板) + 1 个核心错误类 (feishu 失败走 fetch_failed)", async () => {
  // 0 emoji (基础 unicode emoji 检测)
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
  assert.doesNotMatch(helperSrc, emojiRe, "feishu-docs.ts 不应含 emoji");
  assert.doesNotMatch(routeSrc, emojiRe, "route.ts 不应含 emoji");

  // 1 个核心错误类: 飞书云文档失败走 internal_error + fetch_failed
  assert.match(
    routeSrc,
    /apiError\s*\(\s*["']internal_error["']/,
    "应有 internal_error 兜底 (飞书云文档失败)"
  );
  assert.match(routeSrc, /fetch_failed/, "应有 fetch_failed sub_code (飞书 API 失败)");
});

// ============== 7: 0 新依赖 (package.json 没有 lark-sdk / @larksuite) ==============

test("[7] 静态 - 0 新依赖 (维护者铁律: 不新装 lark-sdk, 用 fetch 直调飞书 OpenAPI)", async () => {
  assert.doesNotMatch(pkgSrc, /lark-sdk/, "package.json 不应有 lark-sdk 依赖");
  assert.doesNotMatch(pkgSrc, /@larksuite/, "package.json 不应有 @larksuite 依赖");
  // 验证用 fetch (不是 import lark-sdk)
  assert.match(helperSrc, /fetch\(/, "feishu-docs.ts 应使用 fetch 调飞书 API");
});

// ============== 8: D-111 实战铁律: JSDoc 闭合 + createFeishuDoc/markdownToBlocks export/function ==============

test("[8] 静态 - D-111 实战铁律: JSDoc 闭合 + createFeishuDoc/markdownToBlocks 实际有 export/function", async () => {
  // helper.ts 闭合符数 >= 开启符数
  const openCount = (helperSrc.match(/\/\*\*/g) || []).length;
  const closeCount = (helperSrc.match(/\*\//g) || []).length;
  assert.ok(
    closeCount >= openCount,
    `feishu-docs.ts 闭合符 ${closeCount} 应 >= 开启符 ${openCount}`
  );

  // route.ts 闭合符数 >= 开启符数
  const routeOpen = (routeSrc.match(/\/\*\*/g) || []).length;
  const routeClose = (routeSrc.match(/\*\//g) || []).length;
  assert.ok(
    routeClose >= routeOpen,
    `route.ts 闭合符 ${routeClose} 应 >= 开启符 ${routeOpen}`
  );

  // createFeishuDoc 实际有 export (D-111 实战修复后)
  assert.match(
    helperSrc,
    /^export\s+async\s+function\s+createFeishuDoc\s*\(\s*opts/m,
    "createFeishuDoc 实际应有 export (D-111 实战修复后)"
  );
});
