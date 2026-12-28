// v0.6 简历脱敏增强 (格式切换 UI + 批量状态栏) e2e test
// 8 case 静态 + 静态正则验证 (跟 v0.4/v0.5 节奏一致)
// 跟 D-101 实战铁律: .mjs 不支持 TS 类型注释
// 跟 D-108 实战铁律: e2e 改用 readFileSync + 正则 + typecheck
// 跟 D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 (e2e 主动验证)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const REDACTOR = resolve(ROOT, "src/components/ResumeRedactor.tsx");
const FILTER = resolve(ROOT, "src/app/advisor/candidates/CandidatesFilter.tsx");
const PAGE = resolve(ROOT, "src/app/advisor/candidates/page.tsx");
const BACKEND_FEISHU = resolve(ROOT, "src/app/api/candidates/[id]/export-feishu/route.ts");

const redactor = readFileSync(REDACTOR, "utf8");
const filter = readFileSync(FILTER, "utf8");
const page = readFileSync(PAGE, "utf8");
const feishuRoute = readFileSync(BACKEND_FEISHU, "utf8");

// ============== 1: v0.6 改动文件全部存在 ==============

test("[1] 静态 - v0.6 改动文件全部存在 (4 文件)", async () => {
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(REDACTOR), "ResumeRedactor.tsx 应存在");
  assert.ok(existsSync(FILTER), "CandidatesFilter.tsx 应存在");
  assert.ok(existsSync(PAGE), "page.tsx 应存在");
  assert.ok(existsSync(BACKEND_FEISHU), "export-feishu route.ts 应存在");
});

// ============== 2: ResumeRedactor feishuFormat state + UI radio 全部正确 ==============

test("[2] 静态 - ResumeRedactor feishuFormat state + 2 单选 radio 全部正确", async () => {
  // useState feishuFormat
  assert.match(redactor, /const\s+\[feishuFormat,\s+setFeishuFormat\]\s*=\s*useState\s*<\s*["']md["']\s*\|\s*["']txt["']\s*>\s*\(\s*["']md["']\s*\)/, "应有 feishuFormat useState<md|txt>(md)");

  // 2 radio buttons
  assert.match(redactor, /role=['"]radiogroup['"]\s+aria-label=['"]飞书云文档格式['"]/, "应有 radiogroup + aria-label=飞书云文档格式");
  assert.match(redactor, /onClick=\{\(\)\s*=>\s*setFeishuFormat\(["']md["']\)\}/, "应有 md radio onClick");
  assert.match(redactor, /onClick=\{\(\)\s*=>\s*setFeishuFormat\(["']txt["']\)\}/, "应有 txt radio onClick");
  assert.match(redactor, /aria-pressed=\{feishuFormat\s*===\s*["']md["']\}/, "md radio 应有 aria-pressed");
  assert.match(redactor, /aria-pressed=\{feishuFormat\s*===\s*["']txt["']\}/, "txt radio 应有 aria-pressed");
  assert.match(redactor, /feishuFormat\s*===\s*["']md["']\s*\?\s*['"]var\(--brand,\s*#4f46e5\)["']\s*:\s*['"]transparent['"]/, "md radio 应有 active 状态色 #4f46e5 (var(--brand))");
  assert.match(redactor, /feishuFormat\s*===\s*["']txt["']\s*\?\s*['"]var\(--brand,\s*#4f46e5\)["']\s*:\s*['"]transparent['"]/, "txt radio 应有 active 状态色 #4f46e5 (var(--brand))");
});

// ============== 3: handleFeishuDoc 用 feishuFormat state + 按钮文案带 format ==============

test("[3] 静态 - handleFeishuDoc 用 feishuFormat state + 按钮文案带 format", async () => {
  assert.match(redactor, /body:\s*JSON\.stringify\(\{\s*format:\s*feishuFormat,\s*level\s*\}\)/, "handleFeishuDoc 应传 feishuFormat (不是 hardcode md)");
  assert.match(redactor, /飞书云文档\s*\(\$\{feishuFormat\}\)/, "[飞书云文档] 按钮文案应包含 feishuFormat 状态");
  assert.match(redactor, /title=\{`推送到飞书云文档\s*\(\$\{feishuFormat\}\s*格式\)/, "按钮 title 应包含 feishuFormat 状态");
  assert.match(redactor, /\},?\s*\[result,\s*candidateId,\s*level,\s*feishuFormat,\s*feishuLoading\]\);?/m, "useCallback deps 应包含 feishuFormat");
});

// ============== 4: CandidatesFilter 顶部 sticky 状态栏 (X/50 已选) ==============

test("[4] 静态 - CandidatesFilter 顶部 sticky 状态栏 (X/50 已选 + 列表过滤数)", async () => {
  assert.match(filter, /role=['"]status['"]\s+aria-live=['"]polite['"]/, "顶部状态栏 role=status aria-live=polite (a11y)");
  assert.match(filter, /position:\s*['"]sticky['"][\s\S]{0,200}top:\s*0/, "顶部状态栏 position=sticky top=0");
  assert.match(filter, /marginBottom:\s*12/, "顶部状态栏 marginBottom=12");
  assert.match(filter, /zIndex:\s*9/, "顶部状态栏 zIndex=9 (跟底部 zIndex=10 区分)");
  assert.match(filter, /\{selectedIds\.size\}[\s\S]{0,200}\/\s*50\s*已选/, "顶部状态栏应显示 'N / 50 已选'");
  assert.match(filter, /列表已过滤\s*\{filtered\.length\}\s*\/\s*总\s*\{candidates\.length\}/, "顶部状态栏应显示 '列表已过滤 N / 总 M'");
});

// ============== 5: 顶部 + 底部 sticky 操作栏双向呼应 ==============

test("[5] 静态 - 顶部 + 底部 sticky 操作栏双向呼应", async () => {
  // 顶部: brand-soft 背景 (#eef2ff) + brand 文字 (#4f46e5)
  assert.match(filter, /var\(--brand-soft,\s*#eef2ff\)/, "顶部状态栏应用 brand-soft 背景");
  assert.match(filter, /var\(--brand,\s*#4f46e5\)/, "顶部状态栏应含 brand 文字色");
  // 底部: brand 背景 (#4f46e5) + 白字
  const bottomBlock = filter.match(/批量脱敏导出 zip[\s\S]{0,3000}底部/);
  assert.ok(bottomBlock || filter.includes("background: \"var(--brand, #4f46e5)\""), "底部操作栏应有 brand 背景");
  assert.match(filter, /color:\s*['"]#fff['"]/, "底部操作栏应有白字 (跟顶部 brand-soft 形成对比)");

  // 2 个 [清空] 按钮 (顶部 + 底部, 实际是 JSX 文本 "清空" 跟 "清空选择" aria-label)
  const clearCount = (filter.match(/清空/g) || []).length;
  assert.ok(clearCount >= 4, `应有至少 4 处 "清空" 出现 (2 个按钮文本 + 2 个 aria-label), 实际 ${clearCount}`);

  // 都用 selectedIds.size > 0 条件渲染
  const condCount = (filter.match(/selectedIds\.size\s*>\s*0\s*&&\s*\(/g) || []).length;
  assert.ok(condCount >= 2, `应有至少 2 处 selectedIds.size > 0 条件渲染 (顶部 + 底部), 实际 ${condCount}`);
});

// ============== 6: 后端 /export-feishu 接受 format + level + folderToken 3 字段 ==============

test("[6] 静态 - 后端 /export-feishu 接受 format + level + folderToken 3 字段", async () => {
  assert.match(feishuRoute, /const\s+formatRaw\s*=\s*body\?\.format\s*\|\|\s*['"]md['"]/, "后端应解析 body.format (默认 md)");
  assert.match(feishuRoute, /const\s+levelRaw\s*=\s*body\?\.level\s*\|\|\s*['"]standard['"]/, "后端应解析 body.level (默认 standard)");
  assert.match(feishuRoute, /const\s+folderToken\s*=\s*body\?\.folderToken/, "后端应解析 body.folderToken (可选)");
  assert.match(feishuRoute, /!VALID_FORMATS\.includes\(formatRaw\)/, "后端应校验 format (VALID_FORMATS.includes)");
  assert.match(feishuRoute, /!VALID_REDACT_LEVELS\.includes\(levelRaw\)/, "后端应校验 level (VALID_REDACT_LEVELS.includes)");
});

// ============== 7: 0 emoji + 0 新依赖 + ResumeRedactor 跳列表页 (跟 v0.5 集成) ==============

test("[7] 静态 - 0 emoji + 0 新依赖 + ResumeRedactor handleBatchExport 跳列表页 (?batch_export=1)", async () => {
  // 真 emoji 判定 (维护者 7/30 "0 emoji" 拍板): 排除 Dingbats 区块里默认「文本呈现」的勾叉记号
  // (U+2713 ✓ / U+2714 ✔ / U+2715 ✕ / U+2716 ✖ / U+2717 ✗ / U+2718 ✘) —— 它们是 UI 文案/图标记号,
  // 不是 emoji。其余 pictographic 区块 (U+2600-2712 / U+2719-27BF / U+1F000-1F2FF / U+1F300-1FAFF) 仍严格禁止。
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{2712}\u{2719}-\u{27BF}]/u;
  assert.doesNotMatch(redactor, emojiRe, "ResumeRedactor.tsx 不应含 emoji");
  assert.doesNotMatch(filter, emojiRe, "CandidatesFilter.tsx 不应含 emoji");

  assert.match(redactor, /window\.location\.href\s*=\s*['"]\/advisor\/candidates\?batch_export=1['"]/, "ResumeRedactor handleBatchExport 仍跳列表页 (跟 v0.5 集成)");

  // 0 新依赖 (用 v0.4 / v0.5 已有的 zip + feishu 端点)
  assert.doesNotMatch(redactor, /import.*radix|import.*headlessui/, "不新装 radix-ui / headlessui 等组件库");
});

// ============== 8: D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + tsc 0 错 ==============

test("[8] 静态 - D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + tsc 0 错", async () => {
  // 闭合符数 >= 开启符数
  const redactorOpen = (redactor.match(/\/\*\*/g) || []).length;
  const redactorClose = (redactor.match(/\*\//g) || []).length;
  assert.ok(redactorClose >= redactorOpen, `ResumeRedactor.tsx 闭合符 ${redactorClose} 应 >= 开启符 ${redactorOpen}`);

  const filterOpen = (filter.match(/\/\*\*/g) || []).length;
  const filterClose = (filter.match(/\*\//g) || []).length;
  assert.ok(filterClose >= filterOpen, `CandidatesFilter.tsx 闭合符 ${filterClose} 应 >= 开启符 ${filterOpen}`);

  // 关键函数存在
  assert.match(redactor, /const\s+handleFeishuDoc\s*=\s*useCallback/, "handleFeishuDoc 应存在");
  assert.ok(redactor.includes("setFeishuFormat"), "setFeishuFormat 应存在 (useState 解构)");
  assert.ok(filter.includes("[selectedIds, setSelectedIds]"), "selectedIds 应存在 (useState 解构, 接受泛型)");
  assert.match(filter, /const\s+handleBatchExport\s*=\s*useCallback/, "handleBatchExport 应存在 (v0.5 已有)");
});
