// 推荐报告页 · 审核 + 客户反馈按钮回归测试 (2026-12-19)
//
// 起因 (维护者): 「推荐报告的审核, 以及反馈环节还是要加上按钮的」——
//   推荐报告页 (/fcg-recommend 列表 + /fcg-recommend/[id] 详情) 原先只有「登记推荐」,
//   审核 (RecommendationReview) 与 反馈 (RecommendationFeedback) 只挂在「推荐汇总」,
//   顾问看完报告必须切 tab 才点得到按钮。
//
// 本文件锁:
//   1) 列表页 + 详情页都挂上认证过的两个现成组件, 并传齐 props (不新建接口);
//   2) 报告 ↔ 推荐记录的关联口径: reportUrl 精确优先, 否则同候选+同项目的进行中记录;
//      已走完 (interview/rejected) 的上一轮不得挂到新报告上;
//   3) 详情页把「已登记」状态传给 ReportNextActions, 登记成功后 router.refresh 让审核/反馈卡片立刻出现;
//   4) 审核权限走 canReviewRecommendation (与推荐汇总页同一口径)。
//
// 运行: node --test tests/recommendation-report-actions.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const jiti = getJiti();
const {
  pickLinkedRecommendation,
  reportHrefPath,
  isActiveRecommendationStatus,
} = jiti(path.join(R, "lib/report-recommendation-link.ts"));

const LIST_PAGE = "app/fcg-recommend/page.tsx";
const DETAIL_PAGE = "app/fcg-recommend/[id]/page.tsx";
const NEXT_ACTIONS = "components/ReportNextActions.tsx";

describe("推荐报告页 · 审核 + 反馈按钮 (2026-12-19)", () => {
  test("1) 关联规则: reportUrl 精确优先, 多条取最新", () => {
    assert.equal(reportHrefPath("rep-1"), "/fcg-recommend/rep-1");
    const report = { id: "rep-1", candidateId: "c-1", projectId: "p-1" };
    const oldRec = { id: "r-old", candidateId: "c-1", projectId: "p-1", reportUrl: "/fcg-recommend/rep-1", status: "interview", sentAt: "2026-12-01T00:00:00Z" };
    const newRec = { id: "r-new", candidateId: "c-1", projectId: "p-1", reportUrl: "/fcg-recommend/rep-1", status: "sent", sentAt: "2026-12-10T00:00:00Z" };
    const other = { id: "r-other", candidateId: "c-1", projectId: "p-1", reportUrl: "/fcg-recommend/rep-2", status: "sent", sentAt: "2026-12-20T00:00:00Z" };
    const hit = pickLinkedRecommendation(report, [oldRec, newRec, other]);
    assert.equal(hit && hit.id, "r-new", "精确匹配 reportUrl 且取 sentAt 最新的一条");
  });

  test("2) 关联规则: 无 reportUrl 的进行中记录可按 同候选+同项目 回退", () => {
    const report = { id: "rep-9", candidateId: "c-1", projectId: "p-1" };
    const active = { id: "r-a", candidateId: "c-1", projectId: "p-1", reportUrl: null, status: "sent", sentAt: "2026-12-05T00:00:00Z" };
    const hit = pickLinkedRecommendation(report, [active]);
    assert.equal(hit && hit.id, "r-a", "promote 自动建的无 reportUrl 进行中记录应能回退命中");

    const readRec = { ...active, id: "r-b", status: "read", sentAt: "2026-12-06T00:00:00Z" };
    assert.equal(pickLinkedRecommendation(report, [active, readRec])?.id, "r-b", "回退命中多条时取最新");
  });

  test("3) 关联规则: 已走完 (interview/rejected) 或无 reportUrl 但不同的候选/项目不回退", () => {
    const report = { id: "rep-9", candidateId: "c-1", projectId: "p-1" };
    const terminal = { id: "r-t", candidateId: "c-1", projectId: "p-1", reportUrl: null, status: "rejected", sentAt: "2026-12-05T00:00:00Z" };
    assert.equal(pickLinkedRecommendation(report, [terminal]), null, "已走完的上一轮不能挂到新报告上");

    const otherCandidate = { id: "r-oc", candidateId: "c-2", projectId: "p-1", reportUrl: null, status: "sent", sentAt: "2026-12-05T00:00:00Z" };
    const otherProject = { id: "r-op", candidateId: "c-1", projectId: "p-2", reportUrl: null, status: "sent", sentAt: "2026-12-05T00:00:00Z" };
    assert.equal(pickLinkedRecommendation(report, [otherCandidate, otherProject]), null);

    // reportUrl 指向别的报告时不回退
    const otherReport = { id: "r-or", candidateId: "c-1", projectId: "p-1", reportUrl: "/fcg-recommend/rep-8", status: "sent", sentAt: "2026-12-05T00:00:00Z" };
    assert.equal(pickLinkedRecommendation(report, [otherReport]), null);

    // 通用推荐模式 (无 projectId): 只认精确 reportUrl
    assert.equal(pickLinkedRecommendation({ id: "rep-9", candidateId: "c-1", projectId: null }, [terminal]), null);
  });

  test("4) 进行中判定: 只认 sent/read, 与登记推荐去重口径一致", () => {
    assert.equal(isActiveRecommendationStatus("sent"), true);
    assert.equal(isActiveRecommendationStatus("read"), true);
    assert.equal(isActiveRecommendationStatus("interview"), false);
    assert.equal(isActiveRecommendationStatus("rejected"), false);
    assert.equal(isActiveRecommendationStatus(null), false);
    assert.equal(isActiveRecommendationStatus(undefined), false);
  });

  test("5) 列表页: 挂上审核 + 反馈按钮, 并补 project 审核权限字段", () => {
    const page = read(LIST_PAGE);
    assert.ok(
      page.includes('import { RecommendationReview } from "@/app/recommendations/RecommendationReview"'),
      "列表页应复用 RecommendationReview",
    );
    assert.ok(
      page.includes('import { RecommendationFeedback } from "@/app/recommendations/RecommendationFeedback"'),
      "列表页应复用 RecommendationFeedback",
    );
    assert.equal((page.match(/<RecommendationReview/g) || []).length, 1, "RecommendationReview 应挂一处");
    assert.equal((page.match(/<RecommendationFeedback/g) || []).length, 1, "RecommendationFeedback 应挂一处");
    for (const prop of ["recommendationId=", "candidateName=", "projectTitle=", "reviewStatus=", "canReview=", "canResubmit="]) {
      assert.ok(page.includes(prop), `列表页应传 ${prop}`);
    }
    assert.ok(page.includes("status={linkedRec.status}"), "反馈组件应拿到推荐状态 (终态不渲染按钮)");
    assert.ok(
      /project:\s*\{\s*select:\s*\{[^}]*ownerId:\s*true[^}]*mainConsultantId:\s*true[^}]*\}/.test(page),
      "project select 应带 ownerId + mainConsultantId (canReviewRecommendation 需要)",
    );
    assert.ok(page.includes("canReviewRecommendation"), "审核权限应走 canReviewRecommendation");
    assert.ok(page.includes("pickLinkedRecommendation"), "应按 reportUrl 关联推荐记录");
    assert.ok(page.includes("<th>审核 · 反馈</th>"), "列表应新增「审核 · 反馈」列");
  });

  test("6) 详情页: 挂上审核 + 反馈按钮, 含未登记提示与审核意见", () => {
    const page = read(DETAIL_PAGE);
    assert.ok(
      page.includes('import { RecommendationReview } from "@/app/recommendations/RecommendationReview"'),
      "详情页应复用 RecommendationReview",
    );
    assert.ok(
      page.includes('import { RecommendationFeedback } from "@/app/recommendations/RecommendationFeedback"'),
      "详情页应复用 RecommendationFeedback",
    );
    assert.equal((page.match(/<RecommendationReview/g) || []).length, 1, "RecommendationReview 应挂一处");
    assert.equal((page.match(/<RecommendationFeedback/g) || []).length, 1, "RecommendationFeedback 应挂一处");
    assert.ok(page.includes("prisma.recommendation.findFirst"), "详情页应查对应的推荐记录");
    assert.ok(page.includes("reportHrefPath(report.id)"), "按 /fcg-recommend/<id> 精确关联");
    assert.ok(page.includes("canReviewRecommendation"), "审核权限应走 canReviewRecommendation");
    assert.ok(page.includes("status={linkedRec.status}"), "反馈组件应拿到推荐状态");
    assert.ok(page.includes("推荐审核与客户反馈"), "应有审核与反馈卡片标题");
    assert.ok(page.includes("审核意见："), "有 reviewNote 时应显示审核意见");
    assert.ok(page.includes("尚未登记推荐"), "未登记时提示先登记");
    assert.ok(
      /project:\s*\{\s*select:\s*\{[^}]*ownerId:\s*true[^}]*mainConsultantId:\s*true[^}]*\}/.test(page),
      "详情页 project select 应带 ownerId + mainConsultantId",
    );
    assert.ok(page.includes("initialRegistered={isActiveRecommendationStatus(linkedRec?.status)}"), "已登记态应传给下一步动作组件");
  });

  test("7) ReportNextActions: 已登记初始态 + 登记成功后 router.refresh", () => {
    const src = read(NEXT_ACTIONS);
    assert.ok(src.includes('import { useRouter } from "next/navigation"'), "应使用 useRouter");
    assert.ok(src.includes("initialRegistered?: boolean"), "应支持 initialRegistered");
    assert.ok(src.includes("useState(!!initialRegistered)"), "已登记时应直接显示已登记");
    assert.ok(src.includes("router.refresh()"), "登记成功后应 refresh, 让审核/反馈卡片出现");
    // 原有降级结构不被破坏: {pid ? 仍恰好两处 (登记推荐 / 加入项目)
    assert.equal((src.match(/\{pid \?/g) || []).length, 2, "登记推荐与加入项目两处仍应以 {pid ? 降级");
  });
});
