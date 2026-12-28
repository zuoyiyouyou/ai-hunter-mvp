// AI Hunter · M5-1 Phase 3 简历 OCR 前端 UI 集成 e2e 测试 (2026-08-19)
//
// 范围: src/components/ResumeOcr.tsx (新) + src/app/advisor/candidates/[id]/page.tsx (M)
//
// 跑法: node tests/m5-1/m5-1-ocr-ui.test.mjs
// 不依赖 Next dev 启动, 纯静态文件 + 0 emoji 验证
//
// 覆盖 (8 case, 7 静态 + 1 集成):
//   1.  静态: ResumeOcr.tsx + page.tsx 修改 全部存在
//   2.  静态: ResumeOcr.tsx 导出 ResumeOcr (Modal) + ResumeOcrTrigger (Button) 2 个组件
//   3.  静态: page.tsx import ResumeOcrTrigger + 在 AttachmentSection 下方加引用 (跟 ResumeRedactorTrigger 同级)
//   4.  静态: 0 emoji (维护者 7/30 拍板 AI 风反例)
//   5.  静态: ResumeOcr.tsx 调 /api/candidates/[id]/ocr 走 multipart/form-data (image + level)
//   6.  静态: ResumeOcr.tsx 复用 ResumeRedactor.module.css 样式 + level 三档 light/standard/aggressive
//   7.  静态: ResumeOcrTrigger 跟 ResumeRedactorTrigger 风格一致 (h-btn + SVG icon + title)
//   8.  集成: 候选人详情页 UI 集成 (ResumeOcrTrigger 在 ResumeRedactorTrigger 上面)
//
// D-101 实战铁律: node 22 ESM 不支持 tsconfig paths alias @/lib, jiti alias {"@/lib": "<root>/src/lib"}
// D-108 实战铁律: .mjs 不支持 TS 类型注释
//
// 维护者 8/19 15:10 拍板 M5-1 Phase 1+3, 8/19 15:20 拍板 Phase 3, 8/19 15:34 拍板前端 UI 集成

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..", "..");

const KEY_FILES = [
  "src/components/ResumeOcr.tsx",
  "src/app/advisor/candidates/[id]/page.tsx",
];

// ============== 1. 静态 - 关键文件全部存在 ==============

describe("[1] 静态 - 关键文件全部存在 (M5-1 Phase 3 UI 集成)", () => {
  test("2 个文件都存在 (ResumeOcr.tsx + page.tsx)", () => {
    for (const f of KEY_FILES) {
      assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    }
  });
});

// ============== 2. 静态 - ResumeOcr.tsx 导出 2 组件 ==============

describe("[2] 静态 - ResumeOcr.tsx 导出 ResumeOcr (Modal) + ResumeOcrTrigger (Button) 2 组件", () => {
  test("ResumeOcr.tsx export ResumeOcr (Modal 弹窗)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    assert.ok(content.includes("export function ResumeOcr"), "缺 export ResumeOcr (Modal)");
    assert.ok(content.includes("candidateId: string"), "ResumeOcr props 缺 candidateId");
    assert.ok(content.includes("candidateName: string"), "ResumeOcr props 缺 candidateName");
    assert.ok(content.includes("onClose: () => void"), "ResumeOcr props 缺 onClose");
  });

  test("ResumeOcr.tsx export ResumeOcrTrigger (按钮触发器)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    assert.ok(content.includes("export function ResumeOcrTrigger"), "缺 export ResumeOcrTrigger (Button)");
    assert.ok(content.includes("Omit<ResumeOcrProps, \"onClose\">"), "ResumeOcrTrigger props 缺 Omit onClose");
  });

  test("ResumeOcrModal 走 state 管理 (file / previewUrl / level / loading / result / error / tab)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    for (const state of ["file", "previewUrl", "level", "loading", "result", "error", "tab"]) {
      assert.ok(content.includes(`const [${state}`), `Modal 缺 useState(${state})`);
    }
  });
});

// ============== 3. 静态 - page.tsx UI 集成 ==============

describe("[3] 静态 - page.tsx import ResumeOcrTrigger + 在 AttachmentSection 下方加引用", () => {
  test("page.tsx import ResumeOcrTrigger from @/components/ResumeOcr", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("import { ResumeOcrTrigger } from \"@/components/ResumeOcr\""), "page.tsx 缺 ResumeOcrTrigger import");
  });

  test("page.tsx 在 ResumeRedactorTrigger 上面加 ResumeOcrTrigger (跟 v0.3 export 同级)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    // 找 ResumeOcrTrigger 位置
    const ocrIdx = content.indexOf("<ResumeOcrTrigger");
    const redactorIdx = content.indexOf("<ResumeRedactorTrigger");
    assert.ok(ocrIdx > 0, "page.tsx 缺 <ResumeOcrTrigger> JSX");
    assert.ok(redactorIdx > 0, "page.tsx 缺 <ResumeRedactorTrigger> JSX");
    assert.ok(ocrIdx < redactorIdx, "ResumeOcrTrigger 应该在 ResumeRedactorTrigger 上面 (UI 顺序)");
  });

  test("page.tsx 传 candidateId + candidateName 2 个 prop 给 ResumeOcrTrigger", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    assert.ok(content.includes("candidateId={c.id}"), "ResumeOcrTrigger 缺 candidateId prop");
    assert.ok(content.includes("candidateName={c.name}"), "ResumeOcrTrigger 缺 candidateName prop");
  });
});

// ============== 4. 静态 - 0 emoji (维护者 7/30 拍板) ==============

describe("[4] 静态 - 0 emoji (维护者 7/30 拍板 AI 风反例)", () => {
  test("ResumeOcr.tsx 不含 emoji 字符", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    const emojiRegex = /[\u{1F300}-\u{1FAFF}\u{1F600}-\u{1F64F}\u{2600}-\u{27BF}]/u;
    const match = content.match(emojiRegex);
    assert.equal(match, null, `ResumeOcr.tsx 含 emoji: ${match?.[0]}`);
  });
});

// ============== 5. 静态 - 调 /api/candidates/[id]/ocr 走 multipart/form-data ==============

describe("[5] 静态 - ResumeOcr Modal 调 /api/candidates/[id]/ocr 走 multipart/form-data", () => {
  test("Modal 调 fetch(/api/candidates/${candidateId}/ocr, {method: POST, body: fd})", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    assert.ok(content.includes("fd.append(\"image\", file)"), "缺 fd.append image");
    assert.ok(content.includes("fd.append(\"level\", level)"), "缺 fd.append level");
    assert.ok(content.includes("fetch(`/api/candidates/${candidateId}/ocr`"), "缺 fetch /api/candidates/[id]/ocr");
    assert.ok(content.includes("method: \"POST\""), "缺 method: POST");
    assert.ok(content.includes("body: fd"), "缺 body: fd");
  });
});

// ============== 6. 静态 - 复用 ResumeRedactor.module.css 样式 + 3 档 level ==============

describe("[6] 静态 - 复用 ResumeRedactor.module.css 样式 + 3 档 level (跟 v0.3 一致)", () => {
  test("ResumeOcr.tsx import styles from ResumeRedactor.module.css (复用样式)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    assert.ok(content.includes("import styles from \"./ResumeRedactor.module.css\""), "缺复用 ResumeRedactor.module.css 样式");
  });

  test("ResumeOcr.tsx 含 3 档 level (light/standard/aggressive, 跟 v0.2/v0.3 一致)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    assert.ok(content.includes("\"light\""), "缺 light level");
    assert.ok(content.includes("\"standard\""), "缺 standard level");
    assert.ok(content.includes("\"aggressive\""), "缺 aggressive level");
  });
});

// ============== 7. 静态 - ResumeOcrTrigger 跟 ResumeRedactorTrigger 风格一致 ==============

describe("[7] 静态 - ResumeOcrTrigger 跟 ResumeRedactorTrigger 风格一致 (h-btn + SVG icon + title)", () => {
  test("ResumeOcrTrigger 按钮用 h-btn h-btn-default className", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    // 用文件末尾兜底 (不用 ^}; 多行模式会撞到中间的 })
    const triggerIdx = content.indexOf("export function ResumeOcrTrigger");
    assert.ok(triggerIdx > 0, "缺 ResumeOcrTrigger 函数");
    // 取 ResumeOcrTrigger 函数体 (从 triggerIdx 一直读到文件末尾)
    const triggerBody = content.substring(triggerIdx);
    assert.ok(triggerBody.includes("className=\"h-btn h-btn-default\""), "缺 h-btn h-btn-default 样式");
    assert.ok(triggerBody.includes("aria-label"), "缺 aria-label (无障碍)");
    assert.ok(triggerBody.includes("title="), "缺 title 提示");
  });

  test("ResumeOcrTrigger 按钮用 SVG icon (无 emoji, 跟 v0.3 风格一致)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[0]), "utf-8");
    const triggerIdx = content.indexOf("export function ResumeOcrTrigger");
    const triggerBody = content.substring(triggerIdx);
    assert.ok(triggerBody.includes("<svg"), "缺 SVG icon");
    assert.ok(triggerBody.includes("aria-hidden=\"true\""), "SVG 缺 aria-hidden");
  });
});

// ============== 8. 集成 - 候选人详情页 UI 集成位置 ==============

describe("[8] 集成 - 候选人详情页 UI 集成 (ResumeOcrTrigger 在 AttachmentSection 下方)", () => {
  test("page.tsx 在 AttachmentSection 后接 ResumeOcrTrigger + ResumeRedactorTrigger (v0.3 export 跟 v0.5 OCR 同级)", () => {
    const content = readFileSync(join(ROOT, KEY_FILES[1]), "utf-8");
    const attachIdx = content.indexOf("<AttachmentSection");
    const ocrIdx = content.indexOf("<ResumeOcrTrigger");
    const redactorIdx = content.indexOf("<ResumeRedactorTrigger");
    assert.ok(attachIdx > 0, "page.tsx 缺 <AttachmentSection>");
    assert.ok(ocrIdx > attachIdx, "ResumeOcrTrigger 应在 AttachmentSection 下方");
    assert.ok(redactorIdx > ocrIdx, "ResumeRedactorTrigger 应在 ResumeOcrTrigger 下方");
  });
});
