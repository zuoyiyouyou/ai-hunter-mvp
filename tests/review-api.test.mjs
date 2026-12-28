// AI Hunter · 审核流程 API 回归测试 (2026-12-15)
//
// 锁两套审核流程的接口契约 (静态断言):
//   1) 项目职位审核: 新建初始状态 (resolveProjectInitialReview) / 待审核通知 /
//      审核路由 (approve|reject) / 驳回后 PATCH resubmit / 详情 review 能力字段
//   2) 推荐报告审核: POST /api/recommendations 初始 pending + 项目审核门禁 +
//      审核人通知 / 推荐审核路由 (approve|reject|resubmit)
//   3) 项目未通过审核时的业务门禁 (project_not_approved, 409)
//   4) MCP 写入工具与寻源 Agent 的审核口径
//
// 运行: node --test tests/review-api.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
const exists = (rel) => existsSync(path.join(R, rel));
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

describe("项目职位审核", () => {
  test("1) advisor 创建项目: 用 resolveProjectInitialReview 写初始审核字段并返回 reviewStatus", () => {
    const api = read("app/api/advisor/projects/route.ts");
    assert.ok(api.includes("resolveProjectInitialReview(ownerId)"), "创建项目应计算初始审核状态");
    assert.ok(/\.\.\.initialReview/.test(api), "create data 应写入 ...initialReview");
    assert.ok(/reviewStatus:\s*true/.test(api), "create select 应包含 reviewStatus");
  });

  test("2) advisor 创建项目: 初始 pending 时通知直属上级 (best-effort)", () => {
    const api = read("app/api/advisor/projects/route.ts");
    assert.ok(api.includes('initialReview.reviewStatus === "pending"'), "仅 pending 时通知审核人");
    assert.ok(api.includes("getProjectReviewerId(ownerId)"), "审核人 = owner 的直属上级");
    assert.ok(api.includes("project_review_submitted"), "通知类型应为 project_review_submitted");
    assert.ok(api.includes("notifyReviewEvent"), "应调用 notifyReviewEvent");
    assert.ok(/excludeUserId:\s*me\.id/.test(api), "通知应排除提交人本人");
    assert.ok(api.includes("/advisor/projects/${project.id}"), "通知链接应指向项目详情页");
  });

  test("3) advisor 项目列表: 返回 reviewStatus / reviewNote / reviewedAt / canReview", () => {
    const api = read("app/api/advisor/projects/route.ts");
    for (const field of ["reviewStatus", "reviewNote", "reviewedAt", "canReview"]) {
      assert.ok(new RegExp(`${field}:`).test(api), `列表项应返回 ${field}`);
    }
    assert.ok(api.includes("canReviewProject(p, session.id)"), "canReview 应按当前用户判定");
  });

  test("4) admin 创建项目: 默认 ownerId 改为当前用户 + 初始审核字段 + pending 通知", () => {
    const api = read("app/api/admin/projects/route.ts");
    assert.ok(/me = await requireBusinessUser\(req\)/.test(api), "应捕获当前登录用户 me");
    assert.ok(/String\(body\.ownerId \|\| me\.id\)\.trim\(\)/.test(api), "ownerId 缺省应回落到 me.id");
    assert.ok(api.includes("resolveProjectInitialReview(ownerId)"), "应计算初始审核状态");
    assert.ok(/\.\.\.initialReview/.test(api), "create data 应写入 ...initialReview");
    assert.ok(api.includes("project_review_submitted"), "pending 时应通知审核人");
  });

  test("5) 项目审核路由: 存在且校验 action / 状态 / 权限", () => {
    assert.ok(exists("app/api/advisor/projects/[id]/review/route.ts"), "审核路由应存在");
    const api = read("app/api/advisor/projects/[id]/review/route.ts");
    assert.ok(api.includes("requireUser(req)"), "应使用 requireUser (避免纯 admin 被 requireBusinessUser 挡)");
    assert.ok(api.includes("invalid_action"), "非法 action 应返回 invalid_action");
    assert.ok(api.includes("not_pending"), "非 pending 应返回 not_pending (409)");
    assert.ok(api.includes("canReviewProject(project, user.id)"), "应调用 canReviewProject 判权限");
    assert.ok(api.includes("forbidden"), "无权限应返回 forbidden");
    assert.ok(api.includes("reviewedById: user.id"), "应记录 reviewedById");
    assert.ok(api.includes('reviewStatus: passed ? "approved" : "rejected"'), "应写审核结果");
    assert.ok(api.includes("project_review_result"), "审核结果应通知 project owner");
  });

  test("6) advisor 项目详情: 返回 review 能力块 (canReview / canResubmit / reviewer)", () => {
    const api = read("app/api/advisor/projects/[id]/route.ts");
    assert.ok(/const review\s*=\s*\{/.test(api), "应构造 review 顶层字段");
    for (const field of ["canReview", "canResubmit", "reviewerId", "reviewerName"]) {
      assert.ok(new RegExp(`\\b${field}\\s*[:,=]`).test(api), `review 应含 ${field}`);
    }
    assert.ok(api.includes("canReviewProject(project, me.id)"), "canReview 按当前用户判定");
    assert.ok(api.includes("getProjectReviewerId(project.ownerId)"), "reviewerId 取 owner 直属上级");
    assert.ok(api.includes("normalizeReviewStatus(project.reviewStatus) === \"rejected\""), "canResubmit 仅 rejected 可用");
  });

  test("7) advisor 项目 PATCH: 支持 rejected 后 resubmit 并重置审核字段", () => {
    const api = read("app/api/advisor/projects/[id]/route.ts");
    assert.ok(api.includes("body.resubmit === true"), "应识别 body.resubmit");
    assert.ok(api.includes("not_rejected"), "非 rejected 重新提交应返回 not_rejected (409)");
    assert.ok(api.includes('data.reviewStatus = "pending"'), "resubmit 应重置为 pending");
    assert.ok(api.includes("data.reviewedById = null"), "resubmit 应清空 reviewedById");
    assert.ok(api.includes("data.reviewedAt = null"), "resubmit 应清空 reviewedAt");
    assert.ok(api.includes("data.reviewNote = null"), "resubmit 应清空 reviewNote");
    assert.ok(api.includes("项目已重新提交审核"), "resubmit 应返回对应 message");
    assert.ok(api.includes('action: "resubmitted"'), "重新提交通知 payload 应带 action resubmitted");
  });
});

describe("推荐报告审核", () => {
  test("8) POST /api/recommendations: 门禁项目审核状态 + 初始 pending", () => {
    const api = read("app/api/recommendations/route.ts");
    assert.ok(api.includes("reviewStatus: true"), "项目查询应带 reviewStatus");
    assert.ok(api.includes("project_not_approved"), "项目未通过审核应返回 project_not_approved");
    assert.ok(/status:\s*409/.test(api), "门禁应返回 409");
    assert.ok(api.includes('reviewStatus: "pending"'), "新登记推荐应为 pending");
    assert.ok(api.includes("reviewedById: null"), "新登记推荐应清空 reviewedById");
    assert.ok(api.includes("resolveRecommendationReviewers"), "应解析推荐审核人列表 (主顾问+创建者+项目成员)");
    assert.ok(api.includes("mainConsultantId: true"), "项目查询应带 mainConsultantId");
    assert.ok(api.includes("recommendation_review_submitted"), "应通知推荐审核人");
    assert.ok(/!reviewerIds\.includes\(id\)/.test(api), "推荐卡片收件人应排除全部审核人避免重复通知");
  });

  test("9) 推荐审核路由: 存在且支持 approve / reject / resubmit", () => {
    assert.ok(exists("app/api/recommendations/[id]/review/route.ts"), "推荐审核路由应存在");
    const api = read("app/api/recommendations/[id]/review/route.ts");
    assert.ok(api.includes("requireUser(req)"), "应使用 requireUser");
    assert.ok(api.includes('action !== "approve" && action !== "reject" && action !== "resubmit"'), "应校验三种 action");
    assert.ok(api.includes("invalid_action"), "非法 action 应返回 invalid_action");
    assert.ok(api.includes("canReviewRecommendation(rec"), "应调用 canReviewRecommendation");
    assert.ok(api.includes("not_pending"), "非 pending 应返回 not_pending");
    assert.ok(api.includes("recommendation_review_result"), "审核结果应通知推荐人");
  });

  test("10) 推荐审核 resubmit: 仅推荐人 + 仅 rejected 可重新提交", () => {
    const api = read("app/api/recommendations/[id]/review/route.ts");
    assert.ok(/rec\.sentById !== user\.id/.test(api), "应校验只有推荐人可重新提交");
    assert.ok(api.includes("not_rejected"), "非 rejected 重新提交应返回 not_rejected");
    assert.ok(api.includes('reviewStatus: "pending", reviewedById: null, reviewedAt: null, reviewNote: null'), "resubmit 应重置审核字段");
    assert.ok(api.includes('action: "resubmitted"'), "重新提交通知 payload 应带 action resubmitted");
    assert.ok(api.includes("recommendation_review_submitted"), "重新提交应通知新审核人");
  });
});

describe("项目未通过审核的业务门禁", () => {
  const gateFiles = [
    "app/api/projects/[id]/candidates/route.ts",
    "app/api/admin/candidates/[id]/projects/route.ts",
    "app/api/public-pool/candidates/[id]/add-to-project/route.ts",
    "app/api/admin/candidates/[id]/interviews/route.ts",
    "app/api/fcg-recommend/route.ts",
    "app/api/mapping/targets/[id]/promote/route.ts",
  ];

  test("11) 每个业务入口都含 project_not_approved 与审核状态判定", () => {
    for (const rel of gateFiles) {
      const code = stripComments(read(rel));
      assert.ok(
        code.includes("project_not_approved") || code.includes("projectNotApprovedResponse"),
        `${rel} 缺少 project_not_approved 门禁`,
      );
      assert.ok(
        code.includes("reviewStatus") || code.includes("projectNotApprovedResponse"),
        `${rel} 缺少 reviewStatus 判定`,
      );
      assert.ok(
        code.includes("projectNotApprovedResponse") || code.includes("normalizeReviewStatus"),
        `${rel} 缺少统一审核判定`,
      );
    }
  });

  test("12) 门禁统一 409 响应格式 (review-guard)", () => {
    assert.ok(exists("lib/review-guard.ts"), "应存在 review-guard helper");
    const guard = read("lib/review-guard.ts");
    assert.ok(guard.includes('error: "project_not_approved"'), "错误码应为 project_not_approved");
    assert.ok(guard.includes("status: 409"), "HTTP 状态码应为 409");
    assert.ok(guard.includes("尚未通过审核，审核通过后才能继续操作"), "应使用统一提示文案");
  });

  test("13) 加候选人 / 面试 / fcg-recommend 的拦截位置在各自副作用之前", () => {
    const cands = read("app/api/projects/[id]/candidates/route.ts");
    assert.ok(
      cands.indexOf("projectNotApprovedResponse") < cands.indexOf("offer.findFirst"),
      "加候选人应在 Offer 校验之前拦截",
    );
    const interviews = read("app/api/admin/candidates/[id]/interviews/route.ts");
    assert.ok(
      interviews.indexOf("projectNotApprovedResponse") < interviews.indexOf("interview.create"),
      "面试创建应在 interview.create 之前拦截",
    );
    const fcg = read("app/api/fcg-recommend/route.ts");
    assert.ok(fcg.includes("if (projectId)"), "仅指定 projectId 时校验");
    assert.ok(fcg.includes('"project_not_approved"'), "fcg-recommend 应返回 project_not_approved");
  });
});

describe("MCP 写入工具 + 寻源 + 约面试 + promote", () => {
  test("14) MCP create_project: 写入初始审核字段并返回 reviewStatus", () => {
    const mcp = read("lib/mcp-server.ts");
    assert.ok(mcp.includes("resolveProjectInitialReview(ctx.userId)"), "MCP 创建项目应计算初始审核状态");
    assert.ok(mcp.includes("...initialReview"), "MCP 创建项目 data 应写入初始审核字段");
    assert.ok(mcp.includes("reviewStatus: created.reviewStatus"), "MCP 创建项目应返回 reviewStatus");
  });

  test("15) MCP add_candidate_to_project: 项目未通过审核返回 jsonResult 失败 (不抛异常)", () => {
    const mcp = read("lib/mcp-server.ts");
    const block = mcp.slice(mcp.indexOf('"add_candidate_to_project"'));
    assert.ok(block.includes("project_not_approved"), "应返回 project_not_approved");
    assert.ok(block.includes("normalizeReviewStatus"), "应归一化 reviewStatus 判定");
    assert.ok(block.includes("尚未通过审核"), "应带统一提示文案");
  });

  test("16) sourcing-agent: 项目未通过审核时跳过关联并 warn, 不阻塞寻源结果", () => {
    const src = read("lib/sourcing-agent.ts");
    assert.ok(/reviewStatus:\s*true/.test(src), "项目查询 select 应含 reviewStatus");
    assert.ok(src.includes("normalizeReviewStatus(ctx.project.reviewStatus)"), "应判定项目审核状态");
    assert.ok(src.includes("跳过关联候选人"), "未通过审核应跳过关联");
    assert.ok(src.includes("console.warn"), "跳过时应 warn");
    const gateIdx = src.indexOf("normalizeReviewStatus(ctx.project.reviewStatus)");
    const createIdx = src.indexOf("prisma.projectCandidate.create");
    assert.ok(gateIdx > 0 && gateIdx < createIdx, "门禁应在 projectCandidate.create 之前");
  });

  test("17) interview/schedule: 单人与批量落库前均校验项目审核状态", () => {
    const src = read("app/api/interview/schedule/route.ts");
    assert.ok(src.includes("project_not_approved"), "应返回 project_not_approved");
    assert.ok(src.includes("normalizeReviewStatus(gateProject.reviewStatus)"), "应判定审核状态");
    assert.ok(/gateProjectId\s*=\s*resolved\.project\?\.id \|\| validated\.defaultProjectId/.test(src), "应覆盖解析项目与 defaultProjectId");
    const gateCount = (src.match(/normalizeReviewStatus\(gateProject\.reviewStatus\)/g) || []).length;
    assert.ok(gateCount >= 2, `单人与批量模式都应门禁, 实际 ${gateCount}`);
  });

  test("18) promote: 项目未通过审核 409 + 新建推荐 pending + 通知审核人", () => {
    const src = read("app/api/mapping/targets/[id]/promote/route.ts");
    assert.ok(src.includes("project_not_approved"), "未通过审核应返回 project_not_approved");
    assert.ok(src.includes("reviewStatus: true"), "项目查询应带 reviewStatus");
    assert.ok(src.includes('reviewStatus: "pending"'), "自动创建的推荐应为 pending");
    assert.ok(src.includes("resolveRecommendationReviewers"), "应解析推荐审核人列表 (主顾问+创建者+项目成员)");
    assert.ok(src.includes("mainConsultantId: true"), "项目查询应带 mainConsultantId");
    assert.ok(src.includes("recommendation_review_submitted"), "应通知推荐审核人");
    const gateIdx = src.indexOf("project_not_approved");
    const createIdx = src.indexOf("prisma.candidate.create");
    assert.ok(gateIdx > 0 && gateIdx < createIdx, "门禁应在创建候选人之前");
  });
});
