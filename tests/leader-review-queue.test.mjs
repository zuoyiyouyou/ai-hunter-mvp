// Leader 待审核队列 + 项目职位审核展示回归测试 (2026-12-15)
//
// 起因: 上线两处审核流程
//   1) 项目职位审核: 新建项目职位 pending 待审核, 审核通过前禁止加候选人/生成推荐报告/约面试;
//   2) 推荐报告审核: 推荐 pending, 审核通过才计入绩效。
//
// 本文件锁:
//   1) Leader 页新增「待审核」队列, 分别查 pending 的 Project 与 Recommendation (不嵌套 include);
//   2) Leader 页 import 并渲染 ProjectReviewActions / RecommendationReview, 传 canReview;
//   3) 推荐报告列表页 project select 带 reviewStatus, 且对未通过项目显示「项目待审核」标签;
//   4) 推荐报告详情页展示关联项目待审核 Banner, 且 ReportNextActions 改为条件渲染;
//   5) Leader 页不触碰 nav-config。
//
// 运行: node --test tests/leader-review-queue.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

describe("Leader 待审核队列 (2026-12-15)", () => {
  test("1) Leader 页分别查询 reviewStatus=pending 的项目职位与推荐报告", () => {
    const page = read("app/leader/page.tsx");
    assert.ok(
      /prisma\.project\.findMany\(\{[\s\S]*?where:\s*\{\s*workspaceId,\s*reviewStatus:\s*"pending"\s*\}/.test(page),
      "应查询本 workspace 下 reviewStatus=pending 的项目职位",
    );
    assert.ok(
      /prisma\.recommendation\.findMany\(\{[\s\S]*?where:\s*\{\s*workspaceId,\s*reviewStatus:\s*"pending"\s*\}/.test(page),
      "应查询本 workspace 下 reviewStatus=pending 的推荐报告",
    );
    assert.ok(
      page.includes("orderBy: { sentAt: \"desc\" }"),
      "待审核推荐应按 sentAt 倒序",
    );
  });

  test("2) Leader 页 import 并渲染两个审核组件, 传递 canReview", () => {
    const page = read("app/leader/page.tsx");
    assert.ok(
      page.includes('import { ProjectReviewActions } from "@/components/ProjectReviewActions"'),
      "应 import ProjectReviewActions",
    );
    assert.ok(
      page.includes('import { RecommendationReview } from "@/app/recommendations/RecommendationReview"'),
      "应 import RecommendationReview",
    );
    assert.ok(page.includes("<ProjectReviewActions"), "应渲染 ProjectReviewActions");
    assert.ok(page.includes("<RecommendationReview"), "应渲染 RecommendationReview");
    assert.ok(page.includes('reviewStatus="pending"'), "审核组件应传 reviewStatus=pending");
    assert.ok(page.includes("projectId={p.id}"), "ProjectReviewActions 应传 projectId");
    assert.ok(page.includes("projectTitle={p.title}"), "ProjectReviewActions 应传 projectTitle");
    assert.ok(page.includes("recommendationId={r.id}"), "RecommendationReview 应传 recommendationId");
    assert.ok(page.includes("candidateName={r.candidateName}"), "RecommendationReview 应传 candidateName");
    assert.ok(page.includes("projectTitle={r.projectTitle}"), "RecommendationReview 应传 projectTitle");
    assert.equal(
      (page.match(/canReview=\{/g) || []).length >= 2,
      true,
      "两个审核组件都应传 canReview",
    );
  });

  test("3) Leader 页用服务端 helper 计算审核权限", () => {
    const page = read("app/leader/page.tsx");
    assert.ok(
      page.includes('from "@/lib/review"'),
      "应从 @/lib/review 引入审核权限 helper",
    );
    assert.ok(page.includes("canReviewProject(p,"), "项目行应调用 canReviewProject");
    assert.ok(
      /canReviewRecommendation\(\s*r,\s*\{[^}]*ownerId:\s*recProject\?\.ownerId[^}]*\}/.test(page),
      "推荐行应调用 canReviewRecommendation 并传项目 ownerId",
    );
    assert.ok(
      /canReviewRecommendation\(\s*r,\s*\{[^}]*mainConsultantId:\s*recProject\?\.mainConsultantId[^}]*\}/.test(page),
      "推荐行应把项目主顾问 mainConsultantId 传给 canReviewRecommendation",
    );
  });

  test("4) Leader 页展示待审核卡片标题与空态文案", () => {
    const page = read("app/leader/page.tsx");
    assert.ok(page.includes('title="待审核"'), "应有「待审核」卡片标题");
    assert.ok(
      page.includes("${pendingProjectRows.length} 个项目职位 · ${pendingRecRows.length} 份推荐报告"),
      "卡片描述应汇总两类待审核数量",
    );
    assert.ok(page.includes("暂无待审核项目职位"), "项目职位空态文案");
    assert.ok(page.includes("暂无待审核推荐报告"), "推荐报告空态文案");
    assert.ok(page.includes("项目职位") && page.includes("推荐报告"), "应有「项目职位」「推荐报告」两个小节");
  });

  test("5) Leader 页不触碰 nav-config", () => {
    const page = read("app/leader/page.tsx");
    assert.ok(
      !page.includes("nav-config") && !page.includes("NAV_SECTIONS") && !page.includes("navForRole"),
      "本次改动不应触碰侧栏导航配置",
    );
  });
});

describe("推荐报告列表页 · 项目待审核标签 (2026-12-15)", () => {
  test("6) 列表页 project select 带 reviewStatus 并渲染待审核/已驳回标签", () => {
    const page = read("app/fcg-recommend/page.tsx");
    assert.ok(
      /project:\s*\{\s*select:\s*\{[^}]*reviewStatus:\s*true[^}]*\}/.test(page),
      "project select 应包含 reviewStatus",
    );
    assert.ok(
      page.includes('from "@/lib/review-shared"') && page.includes("normalizeReviewStatus"),
      "应使用共享的 normalizeReviewStatus 归一审核状态",
    );
    assert.ok(page.includes("项目待审核"), "pending 项目应显示「项目待审核」章");
    assert.ok(page.includes("项目已驳回"), "rejected 项目应显示「项目已驳回」章");
    assert.ok(
      page.includes('tone={projectReviewStatus === "pending" ? "warn" : "danger"}'),
      "pending 用 warn tone, rejected 用 danger tone",
    );
  });
});

describe("推荐报告详情页 · 关联项目待审核提示 (2026-12-15)", () => {
  test("7) 详情页 project select 带 reviewStatus 并计算 projectReviewStatus", () => {
    const page = read("app/fcg-recommend/[id]/page.tsx");
    assert.ok(
      /project:\s*\{\s*select:\s*\{[^}]*reviewStatus:\s*true[^}]*\}/.test(page),
      "project select 应包含 reviewStatus",
    );
    assert.ok(
      page.includes("const projectReviewStatus = normalizeReviewStatus(report.project?.reviewStatus)"),
      "应计算关联项目审核状态",
    );
  });

  test("8) 详情页在项目未通过时显示 Banner 并禁用下一步动作", () => {
    const page = read("app/fcg-recommend/[id]/page.tsx");
    assert.ok(page.includes("<Banner"), "应有 Banner 提示");
    assert.ok(
      page.includes("关联项目职位待审核，审核通过后才能登记推荐、加入项目或约面试"),
      "应有 pending 文案",
    );
    assert.ok(
      page.includes("关联项目职位已驳回，需项目创建者修改并重新提交审核通过后才能继续"),
      "应有 rejected 文案",
    );
    assert.ok(
      page.includes('report.projectId && projectReviewStatus !== "approved"'),
      "仅在关联项目存在且未通过时显示 Banner",
    );
    assert.ok(
      page.includes('(!report.projectId || projectReviewStatus === "approved") ? ('),
      "ReportNextActions 应仅在无关联项目或项目已通过时渲染",
    );
    assert.ok(
      page.includes(") : null}"),
      "未通过时应以 null 替代 ReportNextActions",
    );
    assert.equal(
      (page.match(/<ReportNextActions/g) || []).length,
      1,
      "ReportNextActions 在页面中仍应只出现一次",
    );
  });
});
