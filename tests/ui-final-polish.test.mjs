// AI Hunter · UI 终批收尾 (2026-12-21, 0.8.72.0)
//
// 本轮把 UI 一致性棘轮的两项存量清零/收敛：
//   1) /api/favicon 302 改用相对 Location（反代后 req.url 是 https://localhost:3000/...，
//      Response.redirect(new URL("/favicon.ico", req.url)) 会把浏览器跳到 localhost，
//      每页控制台都会报 ERR_SSL_PROTOCOL_ERROR）—— 这条是 Edge 无头视觉校验抓到的生产 bug。
//   2) 未接 PageHeader 的页面清零：候选人详情页按「自定义 hero banner 页头」豁免口径登记。
//   3) 内联 style={{ 全量清理：只保留真正动态的（变量/模板/三元/函数结果），静态属性
//      1:1 搬进 CSS 类；基线 scripts/ui-baseline.json 同步下调。
//
// 运行: node --test tests/ui-final-polish.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import {
  computeUiMetrics,
  compareToBaseline,
  loadBaseline,
  pageHeaderExemptReason,
} from "../scripts/ui-ratchet.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("UI 终批收尾 (2026-12-21)", () => {
  test("1) /api/favicon 用相对 Location 302，不再把浏览器跳到 localhost", () => {
    const code = stripComments(read("src/app/api/favicon/route.ts"));
    assert.ok(
      !/Response\.redirect\(\s*new URL\(/.test(code),
      "不应再用 Response.redirect(new URL(..., req.url)) —— 反代后 Location 会变成 localhost",
    );
    assert.ok(code.includes('Location: "/favicon.ico"'), "应使用相对 Location /favicon.ico");
    assert.ok(
      !/new URL\(\s*["']\/favicon\.ico["']\s*,\s*_?req\.url/.test(code),
      "不应再用 req.url 拼绝对跳转地址",
    );
  });

  test("2) 未接 PageHeader 页面清零（候选人详情按自定义 banner 豁免）", () => {
    const { metrics, pagesWithoutPageHeader } = computeUiMetrics(PROJECT_ROOT);
    assert.equal(metrics.pagesWithoutPageHeader, 0, "未接 PageHeader 页面应为 0");
    assert.equal(pagesWithoutPageHeader.length, 0, "不应再有未接页头的页面");
    assert.ok(
      pageHeaderExemptReason("src/app/advisor/candidates/[id]/page.tsx"),
      "候选人详情页应按自定义 hero banner 豁免",
    );
    // 列表页不在豁免范围（不能顺手把列表页也豁免了）
    assert.equal(pageHeaderExemptReason("src/app/advisor/candidates/page.tsx"), null);
  });

  test("3) 内联 style={{ 只剩余真正动态的，基线已同步下调", () => {
    const baseline = loadBaseline(PROJECT_ROOT);
    const { metrics } = computeUiMetrics(PROJECT_ROOT);
    assert.equal(
      baseline.inlineStyleAttrs,
      metrics.inlineStyleAttrs,
      "基线应同步到当前值（只降不升，清理后必须手动下调）",
    );
    assert.ok(
      metrics.inlineStyleAttrs <= 85,
      `静态内联样式应已全部迁入 CSS，当前还剩 ${metrics.inlineStyleAttrs}（只应剩动态 style）`,
    );
    // 其它指标保持 0
    assert.equal(metrics.rawFontSize, 0);
    assert.equal(metrics.rawBorderRadius, 0);
    assert.equal(metrics.hBtnLegacy, 0);
    assert.equal(metrics.hCardLegacy, 0);
    assert.equal(metrics.legacyTokenRefs, 0);
    assert.equal(metrics.pagesWithoutPageHeader, 0);
    for (const row of compareToBaseline(metrics, baseline)) {
      assert.notEqual(row.state, "up", `${row.label} 不应高于基线`);
    }
  });

  test("4) 本轮新增/迁移的 CSS 无硬编码 hex 色值", () => {
    const cssFiles = [
      "src/app/pages/ai.css",
      "src/app/pages/advisor.css",
      "src/app/pages/components.css",
      "src/app/pages/misc.css",
      "src/app/pages/settings.css",
    ];
    for (const rel of cssFiles) {
      const css = read(rel);
      // 只检查 2026-12-21 迁移分区里有没有新造 hex/rgba；全文件由 preflight 第 2 节兜底
      const idx = css.indexOf("内联样式迁移 (2026-12-21)");
      if (idx === -1) continue;
      const block = css.slice(idx);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block), `${rel} 迁移分区块内不应出现硬编码 hex`);
    }
  });
});
