// AI Hunter · 面试淘汰状态 + 姓名白字修复 (2026-12-22)
//
// 1) 候选人详情 banner 的 h1 (姓名) 继承 globals.css 的 --ds-on-accent 白字, screens.css 只改回了 h2 → 白底白字看不见
// 2) stage rejected 的标签原叫「候选人拒绝」, 改成「已淘汰」; 详情页 banner 全部流程终结时显示结局标签
//
// 运行: node --test tests/eliminated-state-name-fix.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("面试淘汰状态 + 姓名白字 修复 (2026-12-22)", () => {
  test("1) banner 姓名 h1 颜色改回墨色", () => {
    const css = stripComments(read("src/app/screens.css"));
    const m = css.match(/\.v740-banner-name-row h1[^{]*\{[^}]*\}/);
    assert.ok(m, "screens.css 应有 .v740-banner-name-row h1 规则");
    assert.ok(/color:\s*var\(--ds-text-1\)/.test(m[0]), "h1 应为墨色 --ds-text-1");
  });

  test("2) rejected 阶段标签改为「已淘汰」", () => {
    for (const f of [
      "src/lib/labels.ts",
      "src/app/advisor/candidates/[id]/DetailSections.tsx",
      "src/app/advisor/projects/[id]/pipeline/page.tsx",
      "src/app/advisor/projects/[id]/page.tsx",
      "src/lib/server/project-progress.ts",
    ]) {
      const code = stripComments(read(f));
      assert.ok(code.includes('rejected: "已淘汰"'), f + " 的 rejected 标签应为已淘汰");
    }
  });

  test("3) 详情页 banner: 全流程终结时显示结局标签", () => {
    const code = stripComments(read("src/app/advisor/candidates/[id]/page.tsx"));
    assert.ok(code.includes("terminalOutcome"), "应计算 terminalOutcome");
    assert.ok(code.includes("OUTCOME_LABELS"), "应使用 OUTCOME_LABELS");
    assert.ok(code.includes("OUTCOME_BANNER_COLOR"), "应映射结局颜色");
  });
});
