// 遗留收尾回归测试 (2026-12-21 第三批)
//
// 三项遗留清理（子 Agent 并行）：
//   1) advisor 工作台无效 ?action= 参数 → 真实落点：
//        ?action=import → /advisor/candidates?import=batch (直达批量导入页签)
//        ?action=new    → /projects/new (新建项目向导)
//   2) CSS: 删除已无用的 .wb3-xy*（小有助手死 UI 残留样式）；
//       .v740-page-grid 收敛为 screens.css 单一来源，max-width 统一 var(--ds-page-max)
//   3) fcg-recommend 基线失败：
//       minWidth 1060→900；评分/匹配合并为一列（<th> 10→9）；
//       tests/fcg-recommend/v11.test.mjs 的过期断言同步到现实现（probTone / 合并列）
//
// 运行: node --test tests/cleanup-batch-3.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("遗留收尾 (2026-12-21 第三批)", () => {
  test("1) 工作台: 去掉 ?action= 无效参数，改用真实落点", () => {
    const src = stripComments(read("src/app/advisor/page.tsx"));
    assert.ok(!src.includes("action=import"), "不应再有 action=import");
    assert.ok(!src.includes("action=new"), "不应再有 action=new");
    assert.ok(src.includes("/advisor/candidates?import=batch"), "导入简历应直达批量导入页签");
    assert.ok(src.includes('href="/projects/new"'), "新建项目应直达新建向导");
    // 两处导入简历入口都改掉
    assert.equal((src.match(/\?import=batch/g) || []).length, 2, "两处导入入口都应改");
  });

  test("2) CSS: 清理 .wb3-xy* 残留；.v740-page-grid 单一来源且宽度统一", () => {
    const globals = read("src/app/globals.css");
    const screens = read("src/app/screens.css");
    assert.ok(!stripComments(globals).includes("wb3-xy"), "globals.css 不应再有 wb3-xy 规则");
    assert.ok(!stripComments(screens).includes("wb3-xy"), "screens.css 不应再有 wb3-xy 规则");
    // 定义只在 screens.css，且宽度走统一 token
    assert.ok(!stripComments(globals).includes(".v740-page-grid"), "globals.css 不应再有 v740-page-grid 重复定义");
    const idx = screens.indexOf(".v740-page-grid {");
    assert.ok(idx !== -1, "screens.css 应有 .v740-page-grid 定义");
    const block = screens.slice(idx, screens.indexOf("}", idx));
    assert.ok(block.includes("max-width: var(--ds-page-max)"), "v740-page-grid 宽度应统一用 --ds-page-max");
    assert.ok(block.includes("margin: 0 auto"), "v740-page-grid 应居中");
    assert.ok(/@media \(max-width: 900px\)[\s\S]{0,80}\.v740-page-grid[\s\S]{0,80}grid-template-columns: 1fr/.test(screens), "保留 900px 单列响应式");
  });

  test("3) fcg-recommend: minWidth 900、评分/匹配合并为 9 列、过期断言同步", () => {
    const page = stripComments(read("src/app/fcg-recommend/page.tsx"));
    assert.ok(page.includes("minWidth={900}"), "列表表格 minWidth 应降到 900");
    assert.ok(!page.includes("minWidth={1060}"), "不应再是 1060");
    const thCount = (page.match(/<th\b/g) || []).length;
    assert.ok(thCount <= 9, `<th> 列数应 <= 9，实际 ${thCount}`);
    assert.ok(page.includes("评分 / 匹配"), "评分与匹配应合并为一列");
    assert.ok(page.includes("r.overallScore") && page.includes("r.matchScore"), "合并列仍展示评分与匹配两个分数");
    assert.ok(page.includes("画像·面试·Offer"), "保留画像/面试/Offer 合并列");
    // 详情页实现用 probTone 展示 Offer 概率条
    const detail = stripComments(read("src/app/fcg-recommend/[id]/page.tsx"));
    assert.ok(detail.includes("probTone(offerProbability)"), "详情页应继续用 probTone 渲染 Offer 概率");
    assert.ok(!detail.includes("OFFER_PROB_COLOR"), "废弃常量不应回到页面");
    // v11 测试同步：旧内部编号文案不再作为断言出现
    const v11 = read("tests/fcg-recommend/v11.test.mjs");
    assert.ok(v11.includes("画像·面试·Offer"), "v11 测试应断言合并列");
    assert.ok(v11.includes("probTone(offerProbability)"), "v11 测试应断言 probTone 实现");
  });
});
