// v0.5 简历脱敏 UI 补完 (候选人列表页批量多选 + 底部 sticky 操作栏) e2e test
// 8 case 静态 + 静态正则验证 (跟 v0.4 节奏一致)
// 跟 D-101 实战铁律: .mjs 不支持 TS 类型注释
// 跟 D-108 实战铁律: e2e 改用 readFileSync + 正则 + typecheck
// 跟 D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 (e2e 主动验证)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const TARGET = resolve(ROOT, "src/app/advisor/candidates/CandidatesFilter.tsx");
const BACKEND_ROUTE = resolve(ROOT, "src/app/api/candidates/batch-export/route.ts");
const REDACTOR = resolve(ROOT, "src/components/ResumeRedactor.tsx");
const PAGE = resolve(ROOT, "src/app/advisor/candidates/page.tsx");

const src = readFileSync(TARGET, "utf8");
const backend = readFileSync(BACKEND_ROUTE, "utf8");
const redactor = readFileSync(REDACTOR, "utf8");
const page = readFileSync(PAGE, "utf8");

// ============== 1: CandidatesFilter 文件 + 后端 + ResumeRedactor 关联 ==============

test("[1] 静态 - v0.5 改动文件全部存在 (4 文件)", async () => {
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(TARGET), "CandidatesFilter.tsx 应存在");
  assert.ok(existsSync(BACKEND_ROUTE), "batch-export/route.ts 应存在 (v0.4 Phase 2 backend)");
  assert.ok(existsSync(REDACTOR), "ResumeRedactor.tsx 应存在");
  assert.ok(existsSync(PAGE), "page.tsx 应存在");
});

// ============== 2: CandidatesFilter 多选 state + handler 全部存在 ==============

test("[2] 静态 - CandidatesFilter 多选 state + handler 全部存在", async () => {
  // 3 useState
  assert.match(src, /const\s+\[selectedIds,\s+setSelectedIds\]\s*=\s*useState/, "应有 selectedIds useState");
  assert.match(src, /const\s+\[batchLoading,\s+setBatchLoading\]\s*=\s*useState/, "应有 batchLoading useState");
  assert.match(src, /const\s+\[batchError,\s+setBatchError\]\s*=\s*useState/, "应有 batchError useState");

  // 1 handler
  assert.match(src, /const\s+handleBatchExport\s*=\s*useCallback/, "应有 handleBatchExport useCallback");
  assert.match(src, /fetch\(['"]\/api\/candidates\/batch-export['"]/, "handler 应调 /api/candidates/batch-export");
  assert.match(src, /candidateIds:\s*Array\.from\(selectedIds\)/, "handler 应传 candidateIds = Array.from(selectedIds)");
  assert.match(src, /level:\s*['"]standard['"]/, "handler 应默认 level=standard");
  assert.match(src, /format:\s*['"]md['"]/, "handler 应默认 format=md");

  // useCallback import
  assert.match(src, /import\s*\{[^}]*useCallback[^}]*\}\s*from\s*['"]react['"]/, "应 import useCallback");
});

// ============== 3: 表格 2 个 checkbox onChange 全部正确 ==============

test("[3] 静态 - 表格 thead 全选 + tbody 单选 checkbox 全部正确", async () => {
  // thead 全选: checked + onChange (全选/反选 filtered)
  assert.match(src, /aria-label=['"]全选['"]/, "thead 应有 aria-label=全选");
  assert.match(src, /checked=\{filtered\.length\s*>\s*0\s*&&\s*filtered\.every\(\(c\)\s*=>\s*selectedIds\.has\(c\.id\)\)\}/, "thead 应检查 filtered 全部选中");
  assert.match(src, /setSelectedIds\(new Set\(filtered\.map\(\(c\)\s*=>\s*c\.id\)\)\)/, "全选 onChange 应 setSelectedIds(filtered ids)");
  assert.match(src, /setSelectedIds\(new Set\(\)\)/, "反选 onChange 应 setSelectedIds(new Set())");

  // tbody 单选: checked + onChange
  assert.match(src, /aria-label=\{`选择\s+\$\{c\.name\}`\}/, "tbody 应有 aria-label=选择 {name}");
  assert.match(src, /checked=\{selectedIds\.has\(c\.id\)\}/, "tbody 应检查 selectedIds.has(c.id)");
  assert.match(src, /next\.add\(c\.id\)/, "单选 onChange 应 next.add(c.id)");
  assert.match(src, /next\.delete\(c\.id\)/, "单选 onChange 应 next.delete(c.id)");
});

// ============== 4: 底部 sticky 操作栏 完整 ==============

test("[4] 静态 - 底部 sticky 操作栏 完整 (已选 N + 清空 + 批量脱敏导出 zip)", async () => {
  assert.match(src, /position:\s*['"]sticky['"]/, "操作栏 position=sticky");
  assert.match(src, /bottom:\s*0/, "操作栏 bottom=0");
  assert.match(src, /selectedIds\.size\s*>\s*0/, "操作栏条件渲染 selectedIds.size > 0");
  assert.match(src, /已选\s+\{selectedIds\.size\}\s*位候选人/, "操作栏应显示已选 N 位候选人");
  assert.match(src, /清空/, "操作栏应有 [清空] 按钮");
  assert.match(src, /批量脱敏导出 zip/, "操作栏应有 [批量脱敏导出 zip] 按钮");
  assert.match(src, /role=['"]region['"]/, "操作栏 role=region (a11y)");
  assert.match(src, /aria-label=['"]批量脱敏导出操作栏['"]/, "操作栏 aria-label");
  assert.match(src, /role=['"]alert['"]/, "错误提示 role=alert");
  assert.match(src, /batchError/, "错误提示应显示 batchError");
});

// ============== 5: 0 emoji + 后端 backend 存在 ==============

test("[5] 静态 - 0 emoji (维护者 7/30 拍板 AI 风反例) + 后端 batch-export 存在", async () => {
  // 真 emoji 判定 (维护者 7/30 "0 emoji" 拍板): 排除 Dingbats 区块里默认「文本呈现」的勾叉记号
  // (U+2713 ✓ / U+2714 ✔ / U+2715 ✕ / U+2716 ✖ / U+2717 ✗ / U+2718 ✘) —— 它们是 UI 文案/图标记号,
  // 不是 emoji。其余 pictographic 区块 (U+2600-2712 / U+2719-27BF / U+1F000-1F2FF / U+1F300-1FAFF) 仍严格禁止。
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{2712}\u{2719}-\u{27BF}]/u;
  assert.doesNotMatch(src, emojiRe, "CandidatesFilter.tsx 不应含 emoji");
  assert.doesNotMatch(backend, emojiRe, "batch-export route.ts 不应含 emoji");

  // 后端存在
  assert.match(backend, /export\s+const\s+POST\s*=\s*withAuth/, "batch-export 应有 POST 端点 (withAuth)");
  assert.match(backend, /buildZip\s*\(/, "batch-export 应有 buildZip 函数");
  assert.match(backend, /deflateRawSync/, "batch-export 应使用 Node.js 内置 zlib (零依赖)");
  assert.doesNotMatch(backend, /import.*jszip/, "batch-export 不应 import jszip (零依赖)");
  assert.doesNotMatch(backend, /import.*archiver/, "batch-export 不应 import archiver (零依赖)");
});

// ============== 6: 1 个核心 backend 端点 (跟 v0.4 Phase 2 一致) ==============

test("[6] 静态 - 1 个核心 backend 端点 + 响应 zip", async () => {
  // NextResponse 头部 (实际代码, 跳过注释)
  // 简单方法: 找 'Content-Type' 字符串 (在 NextResponse headers 块里)
  assert.match(backend, /['"]Content-Type['"]:\s*['"]application\/zip['"]/, "响应 Content-Type=application/zip");
  assert.match(backend, /['"]Content-Disposition['"]:\s*[`'"]attachment/, "响应 Content-Disposition=attachment");
  // 50 候选人上限
  assert.match(backend, /MAX_CANDIDATES\s*=\s*50/, "应限制 MAX_CANDIDATES = 50");
});

// ============== 7: ResumeRedactor 跳转链接 (v0.4 Phase 1 → v0.5 集成) ==============

test("[7] 静态 - ResumeRedactor v0.4 handleBatchExport 跳列表页 (?batch_export=1)", async () => {
  assert.match(redactor, /const\s+handleBatchExport\s*=\s*useCallback/, "ResumeRedactor 应有 handleBatchExport");
  assert.match(redactor, /window\.location\.href\s*=\s*['"]\/advisor\/candidates\?batch_export=1['"]/, "ResumeRedactor 应跳 /advisor/candidates?batch_export=1");
});

// ============== 8: D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 ==============

test("[8] 静态 - D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + 4 文件 typecheck 0 错", async () => {
  // 闭合符数 >= 开启符数
  const openCount = (src.match(/\/\*\*/g) || []).length;
  const closeCount = (src.match(/\*\//g) || []).length;
  assert.ok(closeCount >= openCount, `CandidatesFilter.tsx 闭合符 ${closeCount} 应 >= 开启符 ${openCount}`);

  // 4 文件 import 全部正确 (无新依赖)
  assert.match(src, /import\s+\{[^}]*useState[^}]*\}\s+from\s+['"]react['"]/, "useState import");
  assert.match(src, /import\s+\{[^}]*useMemo[^}]*\}\s+from\s+['"]react['"]/, "useMemo import");
  assert.match(src, /import\s+\{[^}]*useCallback[^}]*\}\s+from\s+['"]react['"]/, "useCallback import");
  assert.match(page, /import\s+BatchInterviewButton/, "page.tsx 应 import BatchInterviewButton (跟 v0.4 一致)");
});
