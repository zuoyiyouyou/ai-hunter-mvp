// 推荐汇总 · 推荐报告审核 UI 回归测试 (2026-12-15)
//
// 锁住「推荐报告审核」前端接入:
//   1) /recommendations 顶部新增「待审核」「已通过」指标, 数量来自 groupBy(reviewStatus);
//   2) 列表 include 项目 ownerId, 并逐条调用服务端 canReviewRecommendation 计算审核权限;
//   3) 列表新增「审核」列 + 操作列挂 RecommendationReview;
//   4) 组件走 POST /api/recommendations/[id]/review, 支持 approve/reject/resubmit;
//   5) 驳回弹窗复用 adv-modal + createPortal, 无新 CSS / 硬编码色值 / emoji。
//
// 运行: node --test tests/recommendation-review-ui.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const PAGE = "app/recommendations/page.tsx";
const COMP = "app/recommendations/RecommendationReview.tsx";

/** 去掉注释行, 避免注释里出现的关键字造成假命中 */
function codeOf(src) {
  return src
    .split("\n")
    .filter((l) => {
      const t = l.trim();
      return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
    })
    .join("\n");
}

/** 剥注释 —— 与 scripts/preflight.mjs 的 stripComments 同一口径 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("推荐汇总 · 推荐报告审核 UI (2026-12-15)", () => {
  test("1) 顶部指标新增「待审核」「已通过」, 数量来自 groupBy(reviewStatus)", () => {
    const page = read(PAGE);
    assert.ok(/<StatTile[^>]*label="待审核"/.test(page), "应新增「待审核」StatTile");
    assert.ok(
      /<StatTile[^>]*label="待审核"[^>]*tone="warn"/.test(page) ||
        /<StatTile[^>]*tone="warn"[^>]*label="待审核"/.test(page),
      "「待审核」应使用 warn tone",
    );
    assert.ok(/<StatTile[^>]*label="已通过"/.test(page), "应新增「已通过」StatTile");
    assert.ok(/<StatTile[\s\S]{0,120}value=\{reviewCounts\.approved\}[\s\S]{0,120}tone="ok"/.test(page), "「已通过」应使用 ok tone");
    assert.ok(
      /by:\s*\["reviewStatus"\]/.test(page),
      "应按 reviewStatus 做 groupBy 统计",
    );
    assert.ok(page.includes("prisma.recommendation.groupBy"), "应调用 prisma.recommendation.groupBy");
    assert.ok(page.includes("审核通过才计入推荐报告绩效"), "应说明审核通过才计入绩效");
  });

  test("2) 列表查询带 ownerId, 逐条调用 canReviewRecommendation", () => {
    const page = read(PAGE);
    assert.ok(
      /project:\s*\{\s*select:\s*\{[^}]*ownerId:\s*true[^}]*\}/.test(page),
      "project.select 应补上 ownerId: true",
    );
    assert.ok(
      /project:\s*\{\s*select:\s*\{[^}]*mainConsultantId:\s*true[^}]*\}/.test(page),
      "project.select 应补上 mainConsultantId: true (主顾问为审核人之一)",
    );
    assert.ok(
      /import\s*\{[^}]*canReviewRecommendation[^}]*\}\s*from\s*"@\/lib\/review"/.test(page),
      "应从 @/lib/review 引入 canReviewRecommendation",
    );
    assert.ok(/canReviewRecommendation\(r,\s*r\.project,\s*session/.test(page), "应对每条 rec 计算 canReview");
    assert.ok(page.includes("Promise.all"), "应用 Promise.all 避免 async map 直接进 JSX");
  });

  test("3) 页面 import 并挂载 RecommendationReview, 传齐 props", () => {
    const page = read(PAGE);
    assert.ok(
      page.includes('from "./RecommendationReview"'),
      "应 import 同目录的 RecommendationReview",
    );
    assert.equal(
      (page.match(/<RecommendationReview/g) || []).length,
      1,
      "RecommendationReview 应恰好挂一处",
    );
    for (const prop of [
      "recommendationId={r.id}",
      "candidateName={r.candidate.name}",
      "projectTitle={r.project.title}",
      "reviewStatus={normalizeReviewStatus(r.reviewStatus)}",
      "canReview={r.canReview}",
      "canResubmit=",
      "reviewNote={r.reviewNote ?? null}",
    ]) {
      assert.ok(page.includes(prop), `应传入 ${prop}`);
    }
  });

  test("4) DataTable 新增「审核」列, Tag 展示审核状态 + note", () => {
    const page = read(PAGE);
    assert.ok(page.includes("<th>审核</th>"), "表头应包含 <th>审核</th>");
    assert.ok(page.includes('data-label="审核"'), "行应包含 data-label=\"审核\"");
    assert.ok(
      page.includes("reviewStatusLabel(normalizeReviewStatus(r.reviewStatus))"),
      "审核状态应走 reviewStatusLabel(normalizeReviewStatus(...))",
    );
    assert.ok(
      page.includes("reviewStatusTone("),
      "Tag tone 应走 reviewStatusTone(...)",
    );
    assert.ok(
      page.includes('className="ai-cell-sub"'),
      "驳回原因应用 ai-cell-sub 展示",
    );
    assert.ok(
      /import\s*\{[\s\S]*normalizeReviewStatus[\s\S]*\}\s*from\s*"@\/lib\/review-shared"/.test(page),
      "应从 @/lib/review-shared 引入审核常量",
    );
  });

  test("5) 组件是 use client, 命名导出且 props 契约完整", () => {
    const src = read(COMP);
    assert.ok(/^\s*"use client"/m.test(src), "组件必须是 use client");
    assert.ok(
      src.includes("export function RecommendationReview("),
      "应命名导出 RecommendationReview",
    );
    assert.ok(
      src.includes("export interface RecommendationReviewProps"),
      "应导出 RecommendationReviewProps",
    );
    for (const field of [
      "recommendationId: string",
      "candidateName: string",
      "projectTitle: string",
      'reviewStatus: "pending" | "approved" | "rejected"',
      "canReview: boolean",
      "canResubmit?: boolean",
      "reviewNote?: string | null",
    ]) {
      assert.ok(src.includes(field), `interface 应包含 ${field}`);
    }
  });

  test("6) 组件调用 POST /api/recommendations/[id]/review 并带齐三种 action", () => {
    const src = read(COMP);
    assert.ok(
      src.includes("/api/recommendations/${encodeURIComponent(recommendationId)}/review"),
      "端点应为 /api/recommendations/[id]/review",
    );
    assert.ok(src.includes('method: "POST"'), "应为 POST");
    assert.ok(src.includes('credentials: "same-origin"'), "应带 cookie 凭证");
    assert.ok(src.includes('"Content-Type": "application/json"'), "应发 JSON");
    for (const action of ["approve", "reject", "resubmit"]) {
      assert.ok(src.includes(`"${action}"`), `应支持 action=${action}`);
    }
  });

  test("7) 显示条件: pending+canReview / rejected+canResubmit, 其他返回 null", () => {
    const src = codeOf(read(COMP));
    assert.ok(
      /reviewStatus === "pending" && canReview/.test(src),
      "pending 且 canReview 时显示通过/驳回",
    );
    assert.ok(
      /reviewStatus === "rejected" && !!?canResubmit/.test(src),
      "rejected 且 canResubmit 时显示重新提交",
    );
    assert.ok(src.includes("return null"), "其他情况应 return null");
    assert.ok(src.includes("通过"), "应有「通过」按钮");
    assert.ok(src.includes("驳回"), "应有「驳回」按钮");
    assert.ok(src.includes("重新提交审核"), "应有「重新提交审核」按钮");
    assert.ok(src.includes('variant="primary"'), "通过/重新提交应为 primary");
    assert.ok(src.includes('size="sm"'), "按钮应为 size sm");
  });

  test("8) 驳回弹窗: textarea + 取消/确认驳回, 复用 adv-modal 不新增 CSS", () => {
    const src = read(COMP);
    assert.ok(src.includes("createPortal"), "弹窗应走 createPortal");
    assert.ok(src.includes("document.body"), "portal 应挂 document.body");
    assert.ok(src.includes("adv-modal-mask") && src.includes("adv-modal__bd"), "应复用 adv-modal 既有 class");
    assert.ok(src.includes("<textarea"), "驳回弹窗应有 textarea");
    assert.ok(src.includes("驳回原因（选填）"), "textarea 文案应为驳回原因（选填）");
    assert.ok(src.includes("确认驳回"), "应有确认驳回按钮");
    assert.ok(src.includes("取消"), "应有取消按钮");
    assert.ok(src.includes('e.key !== "Escape"'), "应支持 Esc 关闭");
    assert.ok(!/import\s+["'][^"']+\.css["']/.test(src), "不得 import 新的 CSS 文件");
  });

  test("9) 提交中 disabled 防连点 / 错误 role=alert / 成功 router.refresh", () => {
    const src = codeOf(read(COMP));
    assert.ok(src.includes("disabled={submitting}"), "提交中按钮应 disabled");
    assert.ok(src.includes('role="alert"'), "错误应可被读屏播报");
    assert.ok(/j\?\.message\s*\|\|/.test(src), "优先展示后端 message");
    assert.ok(/j\?\.error/.test(src), "其次展示后端 error");
    assert.ok(/HTTP \$\{r\.status\}/.test(src) || /HTTP \$\{res\.status\}/.test(src), "兜底带 HTTP 状态");
    assert.ok(src.includes('from "next/navigation"'), "应引入 next/navigation");
    assert.ok(src.includes("useRouter"), "应使用 useRouter");
    assert.ok(src.includes("router.refresh()"), "成功后应 refresh");
    assert.ok(src.includes("useEffect"), "挂载状态应用 useEffect 防 SSR");
  });

  test("10) 不硬编码色值 / 无 emoji / 内联样式仅用 ds token", () => {
    for (const [name, body] of [[PAGE, read(PAGE)], [COMP, read(COMP)]]) {
      const code = stripComments(body);
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], `${name} 不得硬编码色值: ${hex.join(", ")}`);
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], `${name} 不得硬编码 rgb() 色值`);
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], `${name} 不应含 emoji: ${emoji.join("")}`);
    }
    const comp = codeOf(read(COMP));
    // 2026-12-21: 错误色迁入 misc.css 的 .recrv-error（token 仍是 --ds-danger-ink）
    assert.ok(comp.includes("recrv-error"), "错误应用 recrv-error 类");
    const rvCss = read("app/pages/misc.css");
    assert.ok(
      /\.recrv-error\s*\{[^}]*var\(--ds-danger-ink\)/.test(rvCss),
      "错误色应走设计系统 token",
    );
  });

  test("11) 既有反馈组件挂载未被破坏", () => {
    const page = read(PAGE);
    assert.ok(page.includes('from "./RecommendationFeedback"'), "应保留 RecommendationFeedback import");
    assert.equal(
      (page.match(/<RecommendationFeedback/g) || []).length,
      1,
      "RecommendationFeedback 应仍恰好一处",
    );
    for (const prop of [
      "recommendationId={r.id}",
      "candidateName={r.candidate.name}",
      "projectTitle={r.project.title}",
      "status={r.status}",
    ]) {
      assert.ok(page.includes(prop), `应保留 ${prop}`);
    }
    assert.ok(page.includes("按当前状态统计"), "页头口径说明应保留");
  });
});
