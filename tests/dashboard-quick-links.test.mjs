// AI Hunter · 首页「快捷入口」替换（2026-12-23 维护者）
//
// 起因: 首页原「AI 工具 / 简历录入」卡片重复多、同页 (简历解析/智能查重/批量导入/录入简历 都落
//   候选人页), 且部分仍是 /tools 死链。改为直接用侧栏「主菜单」里常用的猎头流程项做快捷入口
//   (来自 nav-config 单一真值源, 按角色解析 hrefByRole), 由 src/app/page.tsx 注入。
// 同日二次调整: 「批量导入简历 / 录入简历」两卡放回「候选人」原来的位置 (AI 寻源 之后、推荐 之前),
//   「候选人」卡删掉 —— 维护者:「这两列在候选人前面；删掉候选人」。
//
// 运行: node --test tests/dashboard-quick-links.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, getJiti } from "./_jiti-helper.mjs";
import { HOME_QUICK_LABELS, HOME_QUICK_NAV_LABELS, pickQuickLinks } from "../src/lib/dashboard.ts";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const DASH = "src/components/Dashboard.tsx";
const PAGE = "src/app/page.tsx";

describe("首页快捷入口 = 侧栏常用菜单 + 简历录入两卡 (2026-12-23)", () => {
  test("Dashboard 不再渲染 旧「AI 工具 / 简历录入」卡片, 也没有 /tools 死链", () => {
    const code = stripComments(read(DASH));
    assert.ok(!code.includes("AI_TOOLS"), "旧 AI_TOOLS 卡片清单应移除");
    assert.ok(!code.includes('aria-label="AI 工具"'), "不再有 AI 工具 section");
    assert.ok(!code.includes('aria-label="简历录入"'), "不再有独立的 简历录入 section (两卡已并入快捷入口)");
    assert.ok(!code.includes("/tools"), "不应再引用 /tools");
    assert.ok(!code.includes("智能查重") && !code.includes("JD 解析"), "旧 AI 工具卡文案应移除");
  });

  test("Dashboard 渲染「快捷入口」: quickLinks prop + QUICK_META 图标/说明", () => {
    const code = stripComments(read(DASH));
    assert.ok(code.includes('aria-label="快捷入口"'), "应有 快捷入口 section");
    assert.ok(code.includes("quickLinks"), "应接收 quickLinks prop");
    assert.ok(code.includes("QUICK_META"), "应有 QUICK_META (icon/desc)");
    for (const l of HOME_QUICK_LABELS) {
      const re = new RegExp(`["']?${l}["']?\\s*:\\s*\\{`);
      assert.ok(re.test(code), `QUICK_META 缺 ${l} 的图标/说明`);
    }
    // 每个入口都渲染为 Link 并带 label
    assert.ok(code.includes('aria-label={item.label}'), "卡片 aria-label 用入口 label");
  });

  test("候选人 卡已删, 简历录入两卡排在 推荐 之前", () => {
    const code = stripComments(read(DASH));
    assert.ok(!HOME_QUICK_LABELS.includes("候选人"), "HOME_QUICK_LABELS 不应再有 候选人");
    assert.ok(!/^\s*候选人\s*:/m.test(code), "QUICK_META 不应再有 候选人 条目");
    const iBatch = HOME_QUICK_LABELS.indexOf("批量导入简历");
    const iSingle = HOME_QUICK_LABELS.indexOf("录入简历");
    const iRec = HOME_QUICK_LABELS.indexOf("推荐");
    assert.ok(iBatch >= 0 && iSingle >= 0, "应包含 批量导入简历 / 录入简历");
    assert.ok(iBatch < iRec && iSingle < iRec, "简历录入两卡应在 推荐 之前");
    assert.ok(iBatch < iSingle, "批量导入简历 在 录入简历 之前");
  });

  test("page.tsx: 按角色从 nav-config 生成 quickLinks 传入 Dashboard", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes("getUserRoles"), "应取用户全部角色");
    assert.ok(code.includes("navForRoles"), "应复用 nav-config 的 navForRoles (单一真值源)");
    assert.ok(code.includes("pickQuickLinks"), "应调 pickQuickLinks 挑常用项");
    assert.ok(code.includes("quickLinks={quickLinks}"), "应把 quickLinks 传给 Dashboard");
  });

  test("10 个入口 href 互不相同 (不再出现同页重复)", () => {
    // 用 nav-config 真实解析 (全部角色) 验证
    // 注: 之前有 简历解析/录入简历 都 → candidates?import=single, 智能查重/批量导入 都 → candidates?import=batch
    const nav = getJiti()(path.join(PROJECT_ROOT, "src/components/nav-config.ts"));
    const links = pickQuickLinks(nav.navForRoles(["advisor", "leader", "boss", "admin", "finance"], "admin"));
    assert.strictEqual(links.length, HOME_QUICK_LABELS.length);
    assert.strictEqual(links.length, 10);
    assert.strictEqual(
      new Set(links.map((x) => x.href)).size,
      10,
      "10 个快捷入口不能有重复 href",
    );
    // 侧栏来源的 8 项 + 简历录入两卡
    assert.ok(HOME_QUICK_NAV_LABELS.every((l) => links.some((x) => x.label === l)));
    assert.ok(links.some((x) => x.label === "批量导入简历" && x.href === "/advisor/candidates?import=batch"));
    assert.ok(links.some((x) => x.label === "录入简历" && x.href === "/advisor/candidates?import=single"));
  });
});
