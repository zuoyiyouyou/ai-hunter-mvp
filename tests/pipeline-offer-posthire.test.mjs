// AI Hunter · Offer / 入职「动作即状态」联动 + 预计上班列表 (2026-12-25)
//
// 维护者 12-25 决策: 推荐/面试/Offer/入职各写各的记录、互不联动 ⇒ 改成「动作即状态」,
//   并补「预计上班（已录用未入职）」视图。
// 本文件锁:
//   1) POST /api/advisor/offers 创建后调 linkAndAdvance 推进到 offered (try/catch 包裹, 不影响创建返回)
//   2) PATCH /api/advisor/offers/[id] 状态联动:
//        issued/accepted → 阶段至少到 offered; closed(非 draft) → 未到 hired 的候选人 rejected + candidate_declined
//   3) GET /api/post-hire/candidates 返回 upcoming (Offer status=accepted, 排除已入职, 按 startDate 升序 null 排后)
//   4) /post-hire 页面有「预计上班」Card 区块, 空态「暂无」
//   5) 改动文件不硬编码色值、无 emoji
//
// 运行: node --test tests/pipeline-offer-posthire.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const OFFERS_API = "src/app/api/advisor/offers/route.ts";
const OFFER_ID_API = "src/app/api/advisor/offers/[id]/route.ts";
const POST_HIRE_API = "src/app/api/post-hire/candidates/route.ts";
const POST_HIRE_PAGE = "src/app/post-hire/page.tsx";

describe("Offer 创建与状态变化联动项目阶段 (2026-12-25)", () => {
  test("1) POST /api/advisor/offers: 创建后 linkAndAdvance 到 offered, try/catch 包裹, 保留既有契约", () => {
    const code = stripComments(read(OFFERS_API));
    assert.ok(code.includes("linkAndAdvance"), "应引入并调用 linkAndAdvance");
    assert.ok(/import\s*\{[^}]*linkAndAdvance[^}]*\}\s*from\s*"@\/lib\/pipeline-progress"/.test(code), "从 @/lib/pipeline-progress 引入 linkAndAdvance");
    assert.ok(code.includes('toStage: "offered"'), "创建 Offer 应推进到 offered");
    assert.ok(code.includes("candidateId: candidate.id") && code.includes("projectId: project.id"), "联动传 candidateId / projectId");
    assert.ok(code.includes("byUserId: me.id"), "操作人 me.id");
    assert.ok(code.includes('note: "创建 Offer"'), "阶段事件说明");
    assert.ok(code.includes("[offer POST pipeline]") && /catch\s*\(/.test(code), "联动失败应 catch 兜底不影响创建");
    // 既有契约 (tests/offer-and-interview-pages.test.mjs)
    assert.ok(code.includes('status: "draft"'), "新建 Offer 默认草稿");
    assert.ok(code.includes("createdById: me.id"), "createdById 必须是当前操作人");
    assert.ok(code.includes("{ status: 201 }"), "创建成功应返 201");
    assert.ok(code.includes("clientId: project.clientId"), "客户从项目带出");
  });

  test("2) PATCH /api/advisor/offers/[id]: issued/accepted → offered, closed → candidate_declined, invoiced 不改阶段", () => {
    const code = stripComments(read(OFFER_ID_API));
    assert.ok(code.includes("linkAndAdvance") && code.includes("advanceProjectStage"), "应引入 linkAndAdvance + advanceProjectStage");
    assert.ok(code.includes("stageRank") && code.includes("isOnMainFlow"), "应引入 stageRank / isOnMainFlow 判主线与 hired 边界");
    assert.ok(/newStatus\s*===\s*"issued"\s*\|\|\s*newStatus\s*===\s*"accepted"/.test(code), "issued / accepted 分支");
    assert.ok(code.includes('toStage: "offered"'), "issued/accepted → offered");
    assert.ok(code.includes('"Offer " + newStatus'), "阶段事件说明带新状态");
    assert.ok(/newStatus\s*===\s*"closed"/.test(code), "closed 分支");
    assert.ok(code.includes('offer.status !== "draft"'), "closed 分支要求原状态不是 draft");
    assert.ok(code.includes('toStage: "rejected"'), "closed → rejected");
    assert.ok(code.includes('outcome: "candidate_declined"'), "结局 = 候选人拒绝");
    assert.ok(code.includes("outcomeReason"), "应写原因");
    assert.ok(code.includes('"Offer 关闭"'), "默认关闭原因");
    assert.ok(code.includes('stageRank(pc.stage) < stageRank("hired")'), "仅当阶段还在 hired 之前才转 rejected");
    assert.ok(code.includes("isOnMainFlow(pc.stage)"), "仅主线阶段才转 rejected");
    assert.ok(code.includes("[offer PATCH pipeline]") && /catch\s*\(/.test(code), "联动失败应 catch 兜底不影响 Offer 更新");
    assert.ok(!/invoiced[\s\S]{0,40}toStage/.test(code), "invoiced 不应改阶段");
    // 既有逻辑保留
    assert.ok(code.includes("canEditOffer"), "鉴权函数应仍是 canEditOffer");
    assert.ok(code.includes("VALID_STATUS"), "VALID_STATUS 校验保留");
    assert.ok(code.includes("statusHistory"), "状态切换历史保留");
  });
});

describe("预计上班 (已录用未入职) 列表 (2026-12-25)", () => {
  test("1) GET /api/post-hire/candidates 返回 upcoming: 查 status accepted, 排除已入职, 按 startDate 升序", () => {
    const code = stripComments(read(POST_HIRE_API));
    assert.ok(code.includes('status: "accepted"'), "查 Offer 表 status=accepted");
    assert.ok(code.includes("upcoming"), "响应应有 upcoming 字段");
    assert.ok(/upcoming,\s*\n\s*\}\)/.test(code), "响应体应包含 upcoming");
    assert.ok(code.includes("stage: { in: ["), "应查 ProjectCandidate 阶段排除已入职");
    assert.ok(code.includes('"hired"') && code.includes('"onJob"'), "排除 hired/onJob");
    assert.ok(code.includes("Number.POSITIVE_INFINITY"), "startDate 为 null 的排最后");
    for (const f of ["offerId", "candidateId", "name", "position", "salary", "startDate", "projectId", "projectTitle"]) {
      assert.ok(code.includes(f + ":"), "upcoming 项应含 " + f);
    }
    // 既有响应字段保留
    assert.ok(code.includes("ok: true"), "ok");
    assert.ok(code.includes("total: items.length"), "total");
    assert.ok(code.includes("byStatus"), "byStatus");
    assert.ok(code.includes("items,"), "items");
  });

  test("2) /post-hire 页面: 顶部有「预计上班」Card, 展示姓名/职位/项目/日期/年薪, 空态「暂无」", () => {
    const code = stripComments(read(POST_HIRE_PAGE));
    assert.ok(code.includes("预计上班"), "应含「预计上班」区块标题");
    assert.ok(code.includes("Offer 已接受未入职"), "标题说明已录用未入职");
    assert.ok(code.includes("upcoming"), "应消费 upcoming");
    assert.ok(code.includes("setUpcoming(j.upcoming || [])"), "fetch 应写入 upcoming");
    assert.ok(code.includes("formatLocalDate"), "预计入职日期按本地日期格式化");
    assert.ok(code.includes("formatSalaryWan"), "年薪以万展示");
    assert.ok(code.includes("暂无"), "空态「暂无」");
    assert.ok(code.includes("{u.name") && code.includes("u.position") && code.includes("u.projectTitle"), "展示姓名/职位/项目");
    assert.ok(code.includes("u.startDate") && code.includes("u.salary"), "展示预计入职日期/年薪");
    // 现有功能保留
    assert.ok(code.includes("SCENARIO_LABELS") && code.includes("ALL_SCENARIOS"), "5 大场景话术保留");
    assert.ok(code.includes("byStatus"), "统计保留");
    assert.ok(code.includes("ai-modal"), "话术弹窗保留");
  });

  test("3) 改动文件: 不硬编码色值 / 无 emoji / 不新增 CSS 文件", () => {
    for (const rel of [OFFERS_API, OFFER_ID_API, POST_HIRE_API, POST_HIRE_PAGE]) {
      const code = stripComments(read(rel));
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], rel + " 硬编码色值: " + hex.join(","));
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], rel + " 硬编码 rgb/rgba");
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], rel + " 含 emoji: " + emoji.join(""));
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), rel + " 不应 import CSS 文件");
    }
  });
});
