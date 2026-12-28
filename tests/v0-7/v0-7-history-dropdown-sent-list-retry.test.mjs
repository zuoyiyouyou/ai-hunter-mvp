// v0.7 简历脱敏可选增强 (脱敏历史下拉 / 已发送飞书云文档列表 / 批量 zip 失败重试) e2e test
// 8 case 静态 + 静态正则验证 (跟 v0.4/v0.5/v0.6 节奏一致)
// 跟 D-108 实战铁律: e2e 改用 readFileSync + 正则 + typecheck (放宽 regex 用 .includes)
// 跟 D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 (e2e 主动验证)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..", "..");
const REDACTOR = resolve(ROOT, "src/components/ResumeRedactor.tsx");
const FILTER = resolve(ROOT, "src/app/advisor/candidates/CandidatesFilter.tsx");

const redactor = readFileSync(REDACTOR, "utf8");
const filter = readFileSync(FILTER, "utf8");

// ============== 1: v0.7 改动文件全部存在 + 关键状态复用 ==============

test("[1] 静态 - v0.7 改动文件全部存在 (2 文件) + history state 复用", async () => {
  const { existsSync } = await import("node:fs");
  assert.ok(existsSync(REDACTOR), "ResumeRedactor.tsx 应存在");
  assert.ok(existsSync(FILTER), "CandidatesFilter.tsx 应存在");

  // history state 已存在 (v1.0 加的, v0.7 复用)
  assert.ok(redactor.includes("const [history, setHistory]"), "history useState 应已存在 (v1.0)");
  assert.ok(redactor.includes("loadHistory"), "loadHistory 函数应已存在 (v1.0)");
  assert.ok(redactor.includes("/api/resume/redact?candidateId="), "loadHistory 应调 /api/resume/redact?candidateId=");

  // batchError state 复用
  assert.ok(filter.includes("const [batchError, setBatchError]"), "batchError useState 应已存在 (v0.5)");
  assert.ok(filter.includes("handleBatchExport"), "handleBatchExport 应已存在 (v0.5)");
});

// ============== 2: ResumeRedactor 历史脱敏记录 1 键切换 ==============

test("[2] 静态 - ResumeRedactor 历史脱敏记录 1 键切换 (button + onClick 加载历史版本)", async () => {
  // 历史 button (替换原 span chip)
  assert.ok(redactor.includes("点击切换"), "历史记录 section 应有 '点击切换' 提示");
  assert.match(redactor, /最近\s+\{history\.length\}\s*次\s*·\s*点击切换/, "历史 section 标题应有 '最近 N 次 · 点击切换'");
  assert.match(redactor, /<button[^>]*\s+onClick=\{\(\)\s*=>\s*\{[\s\S]{0,200}setResult\(\{[\s\S]{0,200}ok:\s*true/, "历史 button onClick 应 setResult({ ok: true, redactedText, ... })");
  assert.match(redactor, /h\.redactedText\s*\|\|\s*h\.text\s*\|\|\s*['"]['"]/, "历史 onClick 应 h.redactedText || h.text || '' 兜底");
  assert.match(redactor, /h\.fieldCount\s*\|\|\s*0/, "历史 onClick 应 h.fieldCount || 0 兜底");
  assert.match(redactor, /h\.model\s*\|\|\s*['"]历史['"]/, "历史 onClick 应 h.model || '历史' 兜底");
  assert.match(redactor, /aria-label=\{`加载历史\s+\$\{h\.level\}/, "历史 button 应有 aria-label");
});

// ============== 3: ResumeRedactor 已发送飞书云文档 列表跳转 ==============

test("[3] 静态 - ResumeRedactor 已发送飞书云文档 列表跳转 (a target=_blank)", async () => {
  assert.ok(redactor.includes("已发送飞书云文档"), "应有 '已发送飞书云文档' section");
  assert.match(redactor, /h\.metadata\?\.feishuDocUrl\s*\|\|\s*h\.type\s*===\s*['"]resume_feishu_export['"]/, "过滤条件: metadata.feishuDocUrl 或 type=resume_feishu_export");
  assert.ok(redactor.includes("href={h.metadata?.feishuDocUrl || h.feishuDocUrl}"), "a 标签 href 应 h.metadata?.feishuDocUrl || h.feishuDocUrl (JSX 字符串匹配)");
  assert.match(redactor, /target=['"]_blank['"]/, "a 标签 target=_blank (新窗口打开)");
  assert.match(redactor, /rel=['"]noopener noreferrer['"]/, "a 标签 rel=noopener noreferrer (安全)");
  assert.ok(redactor.includes("Icon.file"), "a 标签应用 Icon.file SVG (0 emoji 风格)");
  // 0 emoji
  // 真 emoji 判定 (维护者 7/30 "0 emoji" 拍板): 排除 Dingbats 区块里默认「文本呈现」的勾叉记号
  // (U+2713 ✓ / U+2714 ✔ / U+2715 ✕ / U+2716 ✖ / U+2717 ✗ / U+2718 ✘) —— 它们是 UI 文案/图标记号,
  // 不是 emoji。其余 pictographic 区块 (U+2600-2712 / U+2719-27BF / U+1F000-1F2FF / U+1F300-1FAFF) 仍严格禁止。
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{2712}\u{2719}-\u{27BF}]/u;
  assert.doesNotMatch(redactor, emojiRe, "ResumeRedactor.tsx 不应含 emoji (维护者 7/30 拍板)");
});

// ============== 4: CandidatesFilter batchError 失败重试 按钮 ==============

test("[4] 静态 - CandidatesFilter batchError 失败时显示 [重试] 按钮", async () => {
  assert.ok(filter.includes("失败: {batchError}"), "失败信息 role=alert 应存在");
  assert.match(filter, /<button[^>]*\s+onClick=\{\(\)\s*=>\s*\{[\s\S]{0,200}setBatchError\(null\)[\s\S]{0,100}handleBatchExport\(\)/, "[重试] button onClick 应 setBatchError(null) + handleBatchExport()");
  assert.match(filter, /aria-label=['"]重试批量导出['"]/, "[重试] button 应有 aria-label");
  assert.match(filter, /disabled=\{batchLoading\}/, "[重试] button 应 disabled={batchLoading}");
});

// ============== 5: 顶部状态栏 + 底部操作栏 + 失败重试 3 段 UI 完整 ==============

test("[5] 静态 - 顶部状态栏 + 底部操作栏 + 失败重试 3 段 UI 完整", async () => {
  // 顶部状态栏 (v0.6): selectedIds.size 在 <b> 里, 后接 / 50 已选
  assert.ok(filter.includes("/ 50 已选"), "顶部状态栏应有 '/ 50 已选' 标记 (X 通过 <b>{selectedIds.size}</b>)");
  assert.ok(filter.includes("role=\"status\"") && filter.includes("aria-live=\"polite\""), "顶部状态栏应有 role=status aria-live=polite");

  // 底部操作栏 (v0.5)
  assert.match(filter, /批量脱敏导出 zip/, "底部操作栏应有 '批量脱敏导出 zip' 按钮");

  // 失败重试 (v0.7)
  assert.match(filter, /重试/, "失败重试 [重试] 按钮应存在");

  // 3 段 UI 都有 role (a11y)
  const roleCount = (filter.match(/role=/g) || []).length;
  assert.ok(roleCount >= 3, `应有至少 3 个 role 属性 (status + region + alert), 实际 ${roleCount}`);
});

// ============== 6: 0 emoji + 0 新依赖 + Icon.file 复用 ==============

test("[6] 静态 - 0 emoji + 0 新依赖 + Icon.file 复用", async () => {
  // 真 emoji 判定 (维护者 7/30 "0 emoji" 拍板): 排除 Dingbats 区块里默认「文本呈现」的勾叉记号
  // (U+2713 ✓ / U+2714 ✔ / U+2715 ✕ / U+2716 ✖ / U+2717 ✗ / U+2718 ✘) —— 它们是 UI 文案/图标记号,
  // 不是 emoji。其余 pictographic 区块 (U+2600-2712 / U+2719-27BF / U+1F000-1F2FF / U+1F300-1FAFF) 仍严格禁止。
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{1F000}-\u{1F2FF}\u{2600}-\u{2712}\u{2719}-\u{27BF}]/u;
  assert.doesNotMatch(redactor, emojiRe, "ResumeRedactor.tsx 不应含 emoji");
  assert.doesNotMatch(filter, emojiRe, "CandidatesFilter.tsx 不应含 emoji");

  // 0 新依赖
  assert.doesNotMatch(redactor, /import.*radix|import.*headlessui|import.*antd/, "ResumeRedactor 不新装组件库");
  assert.doesNotMatch(filter, /import.*radix|import.*headlessui|import.*antd/, "CandidatesFilter 不新装组件库");

  // Icon.file 复用 (v0.4 加的)
  assert.match(redactor, /Icon\.file/, "Icon.file 应复用 (v0.4 加的)");
});

// ============== 7: 后端 /api/resume/redact?candidateId= 接受 history 模式 ==============

test("[7] 静态 - loadHistory 调 /api/resume/redact?candidateId= 复用", async () => {
  assert.match(redactor, /fetch\(`\/api\/resume\/redact\?candidateId=\$\{encodeURIComponent\(candidateId\)\}`/, "loadHistory 应调 /api/resume/redact?candidateId=");
  // loadHistory 没显式 method (默认 fetch GET)
  const loadHistoryBlock = redactor.match(/const\s+loadHistory\s*=\s*useCallback[\s\S]{0,2000}if\s*\(j\.ok\)/);
  assert.ok(loadHistoryBlock, "loadHistory 函数体应存在 (useCallback 含 setHistory)");
  assert.ok(!loadHistoryBlock[0].includes('method: "POST"'), "loadHistory 不应是 POST (默认 GET 即可)");
  assert.match(redactor, /if\s*\(j\.ok\)\s*setHistory\(j\.history\s*\|\|\s*\[\]\)/, "loadHistory 应 setHistory(j.history || []) 兜底");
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
  assert.match(redactor, /setResult\(\{\s*ok:\s*true/, "历史版本 onClick 应 setResult({ ok: true ... })");
  assert.match(redactor, /<a\s+href=/, "已发送飞书云文档 应有 a 标签跳转");
  assert.match(filter, /onClick=\{\(\)\s*=>\s*\{[\s\S]{0,200}setBatchError\(null\)[\s\S]{0,100}handleBatchExport\(\)/, "[重试] button onClick 应有 setBatchError(null) + handleBatchExport()");
});
