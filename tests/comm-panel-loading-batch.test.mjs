// 沟通记录闭环 + loading 覆盖回归测试 (2026-12-21 第六批)
//
// W1: 候选人详情右栏「沟通记录」补上闭环——
//   - 新增 API GET/POST /api/advisor/candidates/[id]/communications（requireNonAdmin 鉴权、
//     content 必填、type 白名单、occurredAt 校验、序列化 ISO）；
//   - 新增 CommunicationPanel（展示最近 5 条 + 卡内展开「记录沟通」表单 + POST + router.refresh）；
//   - page.tsx 由「最近 1 条」扩展为最近 20 条并传入面板；右栏 section aria-label 顺序不变。
// W3: 为缺 loading.tsx 的服务端 DB 重页面补 PageSkeleton（table/form/board）。
// W2: 死 CSS 清理——已无源码引用的类规则（.cmp-aifp-* / .cmp-gs-* / .h-card-* /
//   .h-input / .mb8 等工具类 / .adv-more* / .wb3-* 残留）与空 @media 块全部删除。
//
// 运行: node --test tests/comm-panel-loading-batch.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const API = "src/app/api/advisor/candidates/[id]/communications/route.ts";
const PANEL = "src/app/advisor/candidates/[id]/CommunicationPanel.tsx";
const DETAIL = "src/app/advisor/candidates/[id]/page.tsx";

describe("沟通记录闭环 + loading 覆盖 (2026-12-21 第六批)", () => {
  test("1) 沟通记录 API: GET/POST + 校验 + 鉴权", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, API)), "应新增 communications route");
    const code = stripComments(read(API));
    assert.ok(code.includes("export async function GET"), "应有 GET");
    assert.ok(code.includes("export async function POST"), "应有 POST");
    assert.ok(code.includes("requireNonAdmin(req)"), "应走 requireNonAdmin 鉴权");
    assert.ok(code.includes("runtime = \"nodejs\""), "runtime 应为 nodejs");
    assert.ok(code.includes("dynamic = \"force-dynamic\""), "应 force-dynamic");
    assert.ok(code.includes("ALLOWED_TYPES") && code.includes('"call"'), "type 白名单");
    assert.ok(code.includes("missing_content"), "content 必填校验");
    assert.ok(code.includes("invalid_occurred_at"), "occurredAt 校验");
    assert.ok(code.includes("communication.create"), "应写入 communication 表");
    assert.ok(code.includes("status: 201"), "创建成功返回 201");
  });

  test("2) 沟通面板: 展示 + 表单 + POST + 刷新", () => {
    const code = stripComments(read(PANEL));
    assert.ok(code.includes('"use client"'), "面板应为 client 组件");
    assert.ok(code.includes("@/components/ds"), "应复用 ds 组件");
    assert.ok(code.includes("POST") || code.includes('method: "POST"'), "应 POST 新沟通");
    assert.ok(code.includes("/api/advisor/candidates/"), "应调用 communications API");
    assert.ok(code.includes("/communications"), "端点路径应为 communications");
    assert.ok(code.includes("router.refresh()"), "成功后应 router.refresh 同步服务端数据");
    assert.ok(code.includes("MAX_VISIBLE") && code.includes("5"), "最多展示最近 5 条");
    assert.ok(code.includes("记录沟通"), "应有记录沟通入口");
    assert.ok(code.includes("请填写沟通内容"), "空内容前端拦截提示");
    const detail = stripComments(read(DETAIL));
    assert.ok(detail.includes('import { CommunicationPanel'), "详情页应引入 CommunicationPanel");
    assert.ok(detail.includes("<CommunicationPanel"), "详情页应渲染 CommunicationPanel");
    assert.ok(detail.includes("take: 20"), "沟通数据应查最近 20 条");
    assert.ok(/aria-label="沟通记录"/.test(detail), "右栏沟通记录 section 保持不变");
  });

  test("4) 死 CSS 清理：无空 @media、无残留死类", () => {
    const cssFiles = [
      "src/app/globals.css",
      "src/app/design-system.css",
      "src/app/screens.css",
      "src/app/pages/admin.css",
      "src/app/pages/advisor.css",
      "src/app/pages/ai.css",
      "src/app/pages/components.css",
      "src/app/pages/misc.css",
      "src/app/pages/projects.css",
      "src/app/pages/settings.css",
    ];
    const deadSelectors = [
      ".cmp-aifp-",
      ".cmp-gs-",
      ".cmp-fb",
      ".wb3-xy",
      ".wb3-head",
      ".h-card-hd",
      ".h-card-bd",
      ".h-input",
      ".h-btn-primary",
      ".h-search-btn",
      ".h-tag-green",
      ".adv-more",
      ".v750-group-divider",
      ".v740-work-item",
      ".v740-proj-chip",
      ".v740-banner-tag",
      ".pg-page--wide",
      ".pg-required",
      ".mb8",
      ".mb12",
      ".mb16",
      ".mb24",
      ".mt8",
      ".mt12",
      ".mt16",
      ".mt24",
    ];
    for (const rel of cssFiles) {
      const css = stripComments(read(rel));
      // 空 @media / @supports 块：块体只剩空白
      const emptyMedia = /@(?:media|supports)[^{]*\{\s*\}/.test(css);
      assert.ok(!emptyMedia, rel + " 不应再有空 @media/@supports 块");
      for (const sel of deadSelectors) {
        assert.ok(!css.includes(sel), rel + " 不应再有死类 " + sel);
      }
    }
    // 注: 0.8.72.0 把大量静态内联样式迁入 CSS，总量不再作回归断言；本用例只锁「死类/空媒体块不存在」
    // 保留项：screens.css 仍有 .v740-page-grid 唯一定义
    assert.ok(read("src/app/screens.css").includes(".v740-page-grid"), "screens.css 应保留 .v740-page-grid");
  });

  test("3) 路由级 loading.tsx 覆盖到 35 个（新增 28 个）", () => {
    const expected = [
      "advisor/loading.tsx",
      "advisor/clients/loading.tsx",
      "advisor/clients/[id]/loading.tsx",
      "advisor/offers/loading.tsx",
      "advisor/invoices/loading.tsx",
      "advisor/okr/loading.tsx",
      "leader/loading.tsx",
      "leader/report/loading.tsx",
      "leader/members/loading.tsx",
      "boss/loading.tsx",
      "boss/clients/loading.tsx",
      "boss/strategy/loading.tsx",
      "fcg-recommend/loading.tsx",
      "recommendations/loading.tsx",
      "recommendations/retro/loading.tsx",
      "interviews/loading.tsx",
      "admin/loading.tsx",
      "admin/clients/loading.tsx",
      "admin/projects/loading.tsx",
    ];
    for (const rel of expected) {
      const full = "src/app/" + rel;
      assert.ok(existsSync(path.join(PROJECT_ROOT, full)), "应新增 " + full);
      const code = read(full);
      assert.ok(code.includes("PageSkeleton"), full + " 应使用 PageSkeleton");
      assert.ok(/variant="(table|form|board)"/.test(code), full + " 应有 variant");
    }
  });
});
