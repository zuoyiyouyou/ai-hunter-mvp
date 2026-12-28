// P1/P2 审计清单第三批回归测试 (2026-12-21)
//
// 这一批继续收口审计清单里剩余的项（4 个子 Agent 并行）：
//   W1 advisor/clients: 去伪造数据（写死的 28 / 假 AI 结果表 / 假小有建议），
//      改真实健康度统计 + 真实客户表格 + 诚实「客户拓展 · 即将上线」占位
//   W2 advisor 工作台: 删死 UI「小有助手」区块、修 stats 卡死链
//      （?filter=interviewing / ?filter=offer）、月目标 7 占位改「本月新增」
//   W3 页面容器: 新增 --ds-page-max: 1440px，各容器 max-width 统一到它；
//      .ai-page / .st-shell 去掉与 main.h-page 叠加的双重 padding
//   W4 零散: offers 去 ai-cell-* 借用；okr/notifications 的 Tabs 链接补 aria-current；
//      settings 七页只读提示里的英文角色名改中文
//
// 运行: node --test tests/p1-p2-audit-batch-2.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("P1/P2 审计清单第三批 (2026-12-21)", () => {
  test("1) advisor/clients: 去伪造数据，改真实指标与诚实占位", () => {
    const src = stripComments(read("src/app/advisor/clients/page.tsx"));
    for (const bad of [
      "已有关键决策人",
      "王 HRD",
      "平均 23 天",
      "招聘需求 ≥ 87",
      "AI 拓展结果 · 5 家",
      "小有建议",
      "EXPANDED",
    ]) {
      assert.ok(!src.includes(bad), "clients 页不应再有伪造内容: " + bad);
    }
    assert.ok(!/value="28"/.test(src), "不应有写死数字 28");
    assert.ok(src.includes('health === "GOOD"'), "统计应基于真实健康度");
    assert.ok(src.includes("keyContact"), "统计基于真实 keyContact 字段");
    assert.ok(src.includes("<EmptyState"), "无客户时给友好空态");
    assert.ok(src.includes("即将上线"), "客户拓展用诚实占位");
    assert.ok(src.includes("客户拓展尚未接入数据源"), "占位明确说明尚未接入数据源");
  });

  test("2) 工作台: 死 UI「小有助手」已删、统计卡链接有效、无月目标占位", () => {
    const src = stripComments(read("src/app/advisor/page.tsx"));
    assert.ok(!src.includes("wb3-xy"), "应删除死 UI 小有助手区块");
    assert.ok(!src.includes("AI 原生组织的智能猎头管理系统"), "营销文案应删除");
    assert.ok(!src.includes("filter=interviewing"), "不应再有无效 filter 链接");
    assert.ok(!src.includes("filter=offer"), "不应再有无效 filter 链接");
    assert.ok(src.includes('href="/interviews"'), "本周面试卡落到面试记录页");
    assert.ok(src.includes('href="/advisor/offers"'), "本月 Offer 卡落到 Offer 管理页");
    assert.ok(!src.includes("月目标 7"), "不应再有写死的月目标 7");
    assert.ok(src.includes("<PageHeader"), "保留 PageHeader");
  });

  test("3) 页面容器统一到 --ds-page-max，去掉双重 padding", () => {
    const ds = read("src/app/design-system.css");
    assert.ok(ds.includes("--ds-page-max: 1440px"), "design-system.css 应有统一页面最大宽 token");
    assert.ok(ds.includes("max-width: var(--ds-page-max)"), ".ds-page 应用 token");
    for (const f of [
      "src/app/pages/advisor.css",
      "src/app/pages/projects.css",
      "src/app/pages/admin.css",
      "src/app/pages/ai.css",
      "src/app/pages/misc.css",
      "src/app/pages/settings.css",
      "src/app/globals.css",
    ]) {
      assert.ok(read(f).includes("var(--ds-page-max)"), f + " 的页面容器应使用 --ds-page-max");
    }
    // .ai-page 不再自带 padding（由 h-page 统一给内边距）
    const ai = read("src/app/pages/ai.css");
    const aiPageBlock = ai.slice(ai.indexOf(".ai-page {"), ai.indexOf(".ai-page--wide"));
    assert.ok(!/padding\s*:/.test(aiPageBlock), ".ai-page 不应再自带 padding (避免双重内边距)");
    const st = read("src/app/pages/settings.css");
    const stShellBlock = st.slice(st.indexOf(".st-shell {"), st.indexOf(".st-side {"));
    assert.ok(!/padding\s*:/.test(stShellBlock), ".st-shell 不应再自带 padding (避免双重内边距)");
  });

  test("4) 零散项: offers 去 ai-* 借用 / Tabs aria-current / settings 角色文案中文", () => {
    const offers = stripComments(read("src/app/advisor/offers/page.tsx"));
    assert.ok(!offers.includes("ai-cell-"), "offers 不应再借用 ai-cell-* 类");
    assert.ok(offers.includes("adv-sub"), "offers 用 advisor 自己的类");
    const okr = stripComments(read("src/app/advisor/okr/page.tsx"));
    assert.ok(okr.includes("aria-current={finalScope === item.key"), "OKR tab 链接应有 aria-current");
    const notif = stripComments(read("src/app/notifications/page.tsx"));
    assert.ok(notif.includes("aria-current="), "通知 tab 链接应有 aria-current");
    for (const f of [
      "src/app/settings/calendar/page.tsx",
      "src/app/settings/email-templates/page.tsx",
      "src/app/settings/channel/page.tsx",
      "src/app/settings/theme/page.tsx",
      "src/app/settings/params/page.tsx",
      "src/app/settings/localization/page.tsx",
      "src/app/settings/company/page.tsx",
    ]) {
      const code = stripComments(read(f));
      assert.ok(!code.includes("仅 admin / boss"), f + " 不应再出现英文内部角色名 admin / boss");
      assert.ok(!code.includes("advisor 及以上"), f + " 不应再出现 advisor 及以上");
      assert.ok(code.includes("ROLE_LABEL"), f + " 应复用 ROLE_LABEL 中文角色映射");
    }
  });
});
