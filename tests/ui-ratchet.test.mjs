// AI Hunter · 界面一致性棘轮 (preflight 第 9 节) 回归测试 (2026-12-19)
//
// 起因: 维护者 12-18 反馈「体验割裂」，问怎么系统性解决。
//   选择「先立门禁、按主路径分批收口」:
//     1) 设棘轮基线 (scripts/ui-baseline.json): 裸 fontSize/圆角、旧 h-btn/h-card、
//        旧 token、内联 style、未接 PageHeader 的页面数 —— 只降不升;
//     2) 补字号/行高 token (--ds-fs-1..10 / --ds-lh-1..2);
//     3) P0 第一页: 候选人列表页页头/卡片/空态接到 ds 组件。
//
// 本文件锁:
//   - 基线文件含全部指标;
//   - 当前值 <= 基线 (只降不升);
//   - 候选人列表页已接 PageHeader/Card/EmptyState/Tag, 不再裸 <h1>/h-card/h-btn/旧 token;
//   - preflight 第 9 节正常运行并输出「棘轮通过」, 退出码 0;
//   - 字号/行高 token 已定义。
//
// 运行: node --test tests/ui-ratchet.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import {
  computeUiMetrics,
  compareToBaseline,
  loadBaseline,
  METRIC_LABELS,
  pageHeaderExemptReason,
} from "../scripts/ui-ratchet.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
/** 剥注释 (与 preflight / ui-ratchet 同口径), 注释放的示例不算残留 */
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("界面一致性棘轮 (2026-12-19)", () => {
  test("1) 基线文件包含全部指标 (数字)", () => {
    const baseline = loadBaseline(PROJECT_ROOT);
    for (const key of Object.keys(METRIC_LABELS)) {
      assert.equal(typeof baseline[key], "number", `基线缺少数值指标 ${key}`);
    }
    assert.ok(baseline.updatedAt, "基线应有 updatedAt");
  });

  test("2) 当前指标 <= 基线 (只降不升)", () => {
    const baseline = loadBaseline(PROJECT_ROOT);
    const { metrics } = computeUiMetrics(PROJECT_ROOT);
    const rows = compareToBaseline(metrics, baseline);
    for (const r of rows) {
      assert.ok(
        r.state !== "up",
        `${r.label} 高于基线: 当前 ${r.current} > 基线 ${r.baseline} (不准新增割裂)`,
      );
    }
  });

  test("3) 候选人列表页: 页头/卡片/空态已接设计系统", () => {
    const page = read("src/app/advisor/candidates/page.tsx");
    const code = stripComments(page);
    assert.ok(page.includes('from "@/components/ds"'), "应从 @/components/ds 统一取组件");
    assert.ok(page.includes("PageHeader"), "应用 PageHeader");
    assert.ok(page.includes('<PageHeader'), "应渲染 PageHeader");
    assert.ok(page.includes('title="候选人"'), "页头标题为候选人");
    assert.ok(page.includes("<Card>"), "列表外壳用 ds Card");
    assert.ok(page.includes("<EmptyState"), "项目空态用 ds EmptyState");
    assert.ok(page.includes("<Tag tone=\"accent\">"), "已过滤项目提示用 ds Tag");
    // 不再残留自写页头/旧写法
    assert.ok(!code.includes("<h1"), "不再自己写 <h1> 页头");
    assert.ok(!code.includes('className="h-card"'), "不再用旧 .h-card 外壳");
    assert.ok(!/h-btn/.test(code), "不再用旧 .h-btn 类");
    assert.ok(!/var\(--text-[1-4]\)/.test(code), "不再用旧 --text-* token");
    assert.ok(!code.includes("fontSize: 18"), "不再裸写页头字号 18px");
    // 业务语义保留
    assert.ok(page.includes("已过滤项目"), "保留已过滤项目提示");
    assert.ok(page.includes("ResumeImportBar defaultOpen={openBatch}"), "保留统一导入栏");
    assert.ok(page.includes("BatchInterviewButton"), "保留批量排面试入口");
    assert.ok(page.includes("CandidatesFilter"), "保留候选人筛选/表格");
    assert.ok(page.includes('export const dynamic = "force-dynamic"'), "仍是动态服务端页面");
  });

  test("3b) P0 候选人详情/导入组件/项目新建页: 旧 h-btn/h-card 清零, 按钮接 ds", () => {
    const detail = stripComments(read("src/app/advisor/candidates/[id]/page.tsx"));
    assert.ok(detail.includes('import { Button } from "@/components/ds"'), "详情页应引 ds Button");
    assert.ok(detail.includes("ds-btn ds-btn--primary ds-btn--md"), "详情页主操作按钮用 ds 按钮类");
    assert.ok(!detail.includes("h-btn"), "详情页不再用旧 h-btn 类");
    assert.ok(!detail.includes("h-card"), "详情页不再用旧 h-card 外壳");
    for (const f of ["src/components/ImportResumeCard.tsx", "src/components/BatchResumeImport.tsx"]) {
      const code = stripComments(read(f));
      assert.ok(code.includes('import { Button } from "@/components/ds"'), f + " 应引 ds Button");
      assert.ok(!code.includes("h-btn"), f + " 不再用旧 h-btn");
    }
    const bar = stripComments(read("src/components/ResumeImportBar.tsx"));
    assert.ok(!bar.includes("h-btn"), "导入栏页签不再用旧 h-btn");
    const projNew = stripComments(read("src/app/projects/new/page.tsx"));
    assert.ok(projNew.includes("<PageHeader"), "项目新建页应用 PageHeader");
    assert.ok(!projNew.includes("<h1"), "项目新建页不再自写 <h1>");
  });

  test("4) 已补字号/行高 token", () => {
    const css = read("src/app/design-system.css");
    for (const t of ["--ds-fs-1: 10px", "--ds-fs-3: 12px", "--ds-fs-5: 14px", "--ds-fs-9: 22px", "--ds-fs-10: 28px"]) {
      assert.ok(css.includes(t), `缺字号 token ${t}`);
    }
    assert.ok(css.includes("--ds-lh-1:"), "缺行高 token --ds-lh-1");
    assert.ok(css.includes("--ds-lh-2:"), "缺行高 token --ds-lh-2");
  });

  test("5) 豁免页有理由, 认证/打印/公开/纯 redirect 页不计入未接页头", () => {
    assert.ok(pageHeaderExemptReason("src/app/login/page.tsx"), "登录页应豁免");
    assert.ok(pageHeaderExemptReason("src/app/fcg-recommend/x/print/page.tsx"), "打印页应豁免");
    assert.ok(pageHeaderExemptReason("src/app/jobs/abc/page.tsx"), "公开投递页应豁免");
    for (const p of [
      "src/app/settings/llm/page.tsx",
      "src/app/settings/users/page.tsx",
      "src/app/admin/users/page.tsx",
      "src/app/admin/projects/x/page.tsx",
      "src/app/projects/x/kanban/page.tsx",
      "src/app/search/page.tsx",
      "src/app/tools/page.tsx",
    ]) {
      assert.ok(pageHeaderExemptReason(p), `redirect/跳转页应豁免: ${p}`);
    }
    assert.equal(pageHeaderExemptReason("src/app/advisor/candidates/page.tsx"), null, "候选人列表页不应豁免");
  });

  test("5b) 未接 PageHeader 页面清零 (详情页 banner 已按豁免口径登记)", () => {
    const { metrics, pagesWithoutPageHeader } = computeUiMetrics(PROJECT_ROOT);
    assert.equal(metrics.pagesWithoutPageHeader, 0, `未接 PageHeader 页面应为 0, 实际 ${metrics.pagesWithoutPageHeader}`);
    assert.equal(pagesWithoutPageHeader.length, 0, `不应有未接页头页面: ${pagesWithoutPageHeader.join(", ")}`);
    // 候选人详情按「自定义 hero banner」豁免（不是漏接）
    assert.ok(
      pageHeaderExemptReason("src/app/advisor/candidates/[id]/page.tsx"),
      "候选人详情页应按自定义 banner 豁免",
    );
  });

  test("5c) P1/P2 本批收口: 剩余自写页头迁完 + 控件对齐 ds", () => {
    for (const [rel, needles] of [
      ["src/app/advisor/page.tsx", ["<PageHeader", "getGreeting"]],
      ["src/app/candidates/[id]/followup/page.tsx", ["<PageHeader", 'title="AI 自动跟进"']],
      ["src/app/candidates/[id]/greet/page.tsx", ["<PageHeader", 'title="AI 打招呼 + 邀约话术"']],
      ["src/app/projects/[id]/source/page.tsx", ["<PageHeader", 'title="AI 寻源"']],
      ["src/app/projects/[id]/mapping/MappingBoard.tsx", ["<PageHeader"]],
    ]) {
      const code = stripComments(read(rel));
      for (const n of needles) assert.ok(code.includes(n), `${rel} 应包含 ${n}`);
    }
    // settings 表单控件已接 ds Input/Select
    assert.ok(read("src/app/settings/channel/page.tsx").includes("<Input"), "channel 搜索/表单接 Input");
    assert.ok(read("src/app/settings/email-templates/page.tsx").includes("<Select"), "email-templates 下拉接 Select");
    assert.ok(read("src/app/settings/report-templates/page.tsx").includes("<Input"), "report-templates 输入接 Input");
    // admin llm-settings 共享 Field 用 ds Input
    assert.ok(read("src/app/admin/llm-settings/shared.tsx").includes("<Input"), "llm-settings Field 用 Input");
    // tools 加载态用 EmptyState
    assert.ok(read("src/app/tools/page.tsx").includes("<EmptyState"), "tools 加载态用 EmptyState");
  });

  test("6) preflight 第 9 节输出棘轮结果并通过", () => {
    const out = execFileSync(process.execPath, ["scripts/preflight.mjs"], {
      cwd: PROJECT_ROOT,
      encoding: "utf8",
    });
    assert.ok(out.includes("9. 界面一致性棘轮"), "preflight 应有第 9 节棘轮");
    assert.ok(out.includes("棘轮通过"), "棘轮应通过 (当前未高于基线)");
    assert.ok(out.includes("scripts/ui-baseline.json"), "应指明基线文件位置");
  });
});
