// AI Hunter · 「动作即状态」面试 / 阶段动作 回归测试 (2026-12-25, 维护者决策)
//
// 背景: 之前推荐/面试/Offer/入职各写各的记录, 直接排面试、设结局不会补推荐记录,
//   面试结果也录不进去。现在统一走 src/lib/pipeline-progress.ts 的公共层。
//
// 本文件锁:
//   1) POST /api/admin/candidates/[id]/interviews: 创建后调 linkAndAdvance 推进到 interview,
//      支持 kpiUserId, 给面试官发飞书提醒失败不影响创建;
//   2) PATCH /api/admin/candidates/[id]/interviews/[ivId]: 按 recommendation 联动
//      passed_waiting_interview / client_rejected / candidate_declined + Recommendation.status 同步;
//   3) POST /api/admin/project-candidate/[id]/stage-undo: 存在 + 鉴权 + 回退逻辑;
//   4) InterviewSection: 「录结果」弹窗 + PATCH 调用 + 「下一轮」链接;
//   5) DetailSections: 「办理入职」「通过保证期」「回退上一步」+ 保留「推进阶段」+ 校验;
//   6) /interview/new: URL round 预填 + KPI 归属下拉;
//   7) 规范: 无硬编码色值 / 无 emoji / 不新增 CSS。
//
// 运行: node --test tests/pipeline-interview-actions.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const IV_POST = "src/app/api/admin/candidates/[id]/interviews/route.ts";
const IV_PATCH = "src/app/api/admin/candidates/[id]/interviews/[ivId]/route.ts";
const STAGE_UNDO = "src/app/api/admin/project-candidate/[id]/stage-undo/route.ts";
const IV_SECTION = "src/app/advisor/candidates/[id]/InterviewSection.tsx";
const DETAIL = "src/app/advisor/candidates/[id]/DetailSections.tsx";
const NEW_PAGE = "src/app/interview/new/page.tsx";
const PIPELINE = "src/lib/pipeline-progress.ts";

describe("动作即状态: 面试安排与结果联动 (2026-12-25)", () => {
  test("1) 公共层导出 linkAndAdvance / ensureRecommendation / advanceProjectStage", () => {
    const code = stripComments(read(PIPELINE));
    for (const fn of ["linkAndAdvance", "ensureRecommendation", "advanceProjectStage", "ensureProjectCandidate"]) {
      assert.ok(code.includes(fn), `pipeline-progress 应导出 ${fn}`);
    }
    for (const stage of ["sourced", "recommended", "screened", "interview", "offered", "hired", "onJob"]) {
      assert.ok(code.includes(`"${stage}"`), `主流程阶段顺序应含 ${stage}`);
    }
  });

  test("2) POST 面试: 调用 linkAndAdvance 推进到 interview, 失败不影响创建", () => {
    const code = stripComments(read(IV_POST));
    assert.ok(code.includes('from "@/lib/pipeline-progress"'), "应导入 pipeline-progress");
    assert.ok(/linkAndAdvance\(\{/.test(code), "创建后应调 linkAndAdvance");
    assert.ok(/toStage:\s*"interview"/.test(code), "面试动作应推进到 interview");
    assert.ok(/candidateId:\s*params\.id/.test(code), "linkAndAdvance 应传 candidateId");
    assert.ok(/projectId:\s*pc\.projectId/.test(code), "linkAndAdvance 应传 projectId");
    assert.ok(code.includes('note: "安排面试"'), "推进备注为「安排面试」");
    // linkAndAdvance 包在 try/catch 里, 失败不影响面试创建
    const idx = code.indexOf("await linkAndAdvance");
    assert.ok(idx > 0, "应 await linkAndAdvance");
    const around = code.slice(Math.max(0, idx - 200), idx + 300);
    assert.ok(around.includes("try") && around.includes("catch"), "linkAndAdvance 必须在 try/catch 内 (失败不影响创建)");
  });

  test("3) POST 面试: kpiUserId (trim 空转 null) 写入并透传, 给面试官发飞书提醒", () => {
    const code = stripComments(read(IV_POST));
    assert.ok(code.includes("body.kpiUserId"), "应读取 body.kpiUserId");
    assert.ok(/trim\(\)\s*\|\|\s*null/.test(code), "kpiUserId 应 trim 后空转 null");
    assert.ok(/data:\s*\{[\s\S]*\bkpiUserId\b/.test(code), "应写入 interview.kpiUserId");
    assert.ok(code.includes("kpiUserId: created.kpiUserId"), "响应应透传 kpiUserId");
    assert.ok(code.includes("sendNotifyCard"), "应使用 feishu-notify 的 sendNotifyCard");
    assert.ok(code.includes("feishuUserId") && code.includes("openId"), "提醒接收人取 openId / feishuUserId");
    assert.ok(/notifyInterviewers/.test(code), "应有 notifyInterviewers 提醒逻辑");
  });

  test("4) PATCH 面试结果: 通过 → passed_waiting_interview + 推荐状态 interview", () => {
    const code = stripComments(read(IV_PATCH));
    assert.ok(code.includes('from "@/lib/pipeline-progress"'), "应导入 pipeline-progress");
    assert.ok(/strong-yes/.test(code) && /"yes"/.test(code), "应处理 strong-yes / yes");
    assert.ok(code.includes("ensureRecommendation"), "通过时应 ensureRecommendation 补推荐记录");
    assert.ok(code.includes("passed_waiting_interview"), "通过应写结局 passed_waiting_interview");
    assert.ok(/toStage:\s*"interview"/.test(code), "通过应保证阶段至少 interview");
    assert.ok(/onlyIfBehind:\s*true/.test(code), "通过推进应 onlyIfBehind");
    assert.ok(/data:\s*\{\s*status:\s*"interview"\s*\}/.test(code), "Recommendation.status 应同步为 interview");
    assert.ok(/status:\s*\{\s*in:\s*\["sent",\s*"read"\]\s*\}/.test(code), "仅同步 sent/read 的推荐状态");
  });

  test("5) PATCH 面试结果: 不通过 / 候选人放弃 → rejected + 对应结局", () => {
    const code = stripComments(read(IV_PATCH));
    assert.ok(/strong-no/.test(code), "应处理 strong-no");
    assert.ok(/"declined"/.test(code), "应处理 declined");
    assert.ok(code.includes("client_rejected"), "不通过结局 client_rejected");
    assert.ok(code.includes("candidate_declined"), "候选人放弃结局 candidate_declined");
    assert.ok(/toStage:\s*"rejected"/.test(code), "应推进到 rejected");
    assert.ok(/data:\s*\{\s*status:\s*"rejected"\s*\}/.test(code), "Recommendation.status 应同步为 rejected");
    assert.ok(/\["sourced",\s*"recommended",\s*"screened",\s*"interview"\]/.test(code), "仅早期阶段才降级为 rejected (offered/hired/onJob 不降级)");
    assert.ok(/applyInterviewOutcome/.test(code), "应有面试结论联动函数");
    // 联动失败不得影响 PATCH 返回
    assert.ok(/try\s*\{[\s\S]{0,400}?await\s+applyInterviewOutcome\s*\(\{/.test(code), "结论联动必须在 try 内且 await");
    const callIdx = code.indexOf("await applyInterviewOutcome");
    assert.ok(callIdx > 0, "应 await applyInterviewOutcome");
    const around = code.slice(callIdx, callIdx + 400);
    assert.ok(around.includes("catch"), "结论联动后必须有 catch 兜底");
  });

  test("6) PATCH 面试结果: 保留既有字段处理与返回结构", () => {
    const code = stripComments(read(IV_PATCH));
    assert.ok(code.includes("if (body.status !== undefined) updates.status"), "保留 body.status 处理");
    assert.ok(code.includes("if (body.recommendation !== undefined)"), "保留 body.recommendation 处理");
    assert.ok(code.includes("updated.interviewerNames"), "保留 interviewerNames 返回");
    assert.ok(code.includes("no_fields"), "保留 no_fields 400");
    assert.ok(code.includes("interview_not_found"), "保留 interview_not_found");
  });
});

describe("动作即状态: 阶段回退 / 进展动作按钮 (2026-12-25)", () => {
  test("1) stage-undo 路由存在: 鉴权 + 取最新事件 + 回退到 fromStage + 写事件", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, STAGE_UNDO)), "stage-undo 路由文件应存在");
    const code = stripComments(read(STAGE_UNDO));
    assert.ok(code.includes("requireUser"), "应 requireUser 鉴权");
    assert.ok(code.includes("checkProjectMemberOrEditor"), "应做项目级权限校验");
    assert.ok(code.includes("projectCandidateStageEvent.findFirst"), "应找最新阶段事件");
    assert.ok(code.includes("orderBy: { at: \"desc\" }"), "按 at 倒序取最新");
    assert.ok(code.includes("no_history"), "没有历史应返回 no_history 400");
    assert.ok(code.includes("lastEvent.fromStage"), "回退目标为 event.fromStage");
    assert.ok(code.includes('"sourced"'), "fromStage 为空时回退到 sourced");
    assert.ok(code.includes("回退上一步"), "事件备注为回退上一步");
    assert.ok(code.includes("byUserId: user.id"), "新事件记录操作人");
    assert.ok(code.includes("projectCandidateStageEvent.create"), "应新建阶段事件");
    assert.ok(code.includes("stageHistory"), "应同步老 stageHistory JSON");
    assert.ok(!/outcome\s*:/.test(code), "回退不改结局");
    assert.ok(!/onboardDate|probationEndDate/.test(code), "回退不改入职日期");
  });

  test("2) InterviewSection: 保留既有展示 + 「录结果」弹窗 + PATCH + 「下一轮」", () => {
    const code = stripComments(read(IV_SECTION));
    assert.ok(code.includes("面试官："), "保留「面试官：」文案");
    assert.ok(code.includes("iv.interviewerNames"), "保留 interviewerNames 展示");
    assert.ok(code.includes("STATUS_META"), "保留 STATUS_META");
    assert.ok(code.includes("RECOMMENDATION_META"), "保留 RECOMMENDATION_META");
    assert.ok(code.includes("录结果"), "每张面试卡片应有「录结果」按钮");
    assert.ok(/method:\s*"PATCH"/.test(code), "录结果应发 PATCH");
    assert.ok(code.includes("/api/admin/candidates/") && code.includes("/interviews/"), "PATCH 路径指向 /api/admin/candidates/[id]/interviews/[ivId]");
    assert.ok(code.includes('credentials: "same-origin"'), "fetch 带 credentials same-origin");
    assert.ok(code.includes("createPortal"), "弹窗用 createPortal 挂 body");
    assert.ok(code.includes('className="pg-modal"'), "沿用 pg-modal class");
    assert.ok(code.includes("下一轮"), "提供下一轮入口");
    assert.ok(/round="/.test(code) && code.includes("iv.round + 1"), "下一轮链接带 round=当前轮+1");
    assert.ok(code.includes("router.refresh()"), "保存后刷新服务端数据");
    assert.ok(code.includes("fetchList"), "保存后重新拉列表");
    assert.ok(!code.includes(">安排面试<"), "不得出现同名「安排面试」按钮");
    for (const rec of ["strong-yes", "strong-no", "declined", "maybe"]) {
      assert.ok(code.includes(`"${rec}"`), `结论选项应含 ${rec}`);
    }
    for (const st of ["scheduled", "completed", "no-show", "cancelled"]) {
      assert.ok(code.includes(`"${st}"`), `状态选项应含 ${st}`);
    }
  });

  test("3) DetailSections: 办理入职 / 通过保证期 / 回退上一步 + 保留推进阶段 + 校验", () => {
    const code = stripComments(read(DETAIL));
    assert.ok(code.includes("推进阶段"), "保留「推进阶段」按钮文字");
    assert.ok(code.includes("办理入职"), "应有「办理入职」按钮");
    assert.ok(code.includes("通过保证期"), "应有「通过保证期」按钮");
    assert.ok(code.includes("回退上一步"), "应有「回退上一步」按钮");
    assert.ok(code.includes("stage-undo"), "回退应调 stage-undo 接口");
    assert.ok(code.includes("passed_probation"), "通过保证期 outcome 应为 passed_probation");
    assert.ok(code.includes("newStage: \"hired\""), "办理入职预选 hired");
    assert.ok(code.includes('note: "办理入职"'), "办理入职预填备注");
    assert.ok(/\["hired",\s*"onJob",\s*"left"\]\.includes\(p\.currentStage\)/.test(code), "办理入职仅在未入职阶段显示");
    assert.ok(/p\.currentStage === "hired"/.test(code), "通过保证期仅在 hired 显示");
    assert.ok(/p\.history\.length > 0/.test(code), "回退上一步仅在历史非空时显示");
    assert.ok(!code.includes('by: "u-9"'), "不再写死 by: u-9");
    assert.ok(code.includes("日常请用页面上的办理入职、通过保证期等动作按钮"), "modal 应有提示语");
    assert.ok(code.includes("stageFormError"), "应有 modal 前端校验");
    assert.ok(code.includes("pg-stage-outcome") && code.includes("pg-stage-reason")
      && code.includes("pg-stage-select") && code.includes("pg-onboard-date")
      && code.includes("pg-probation-date") && code.includes("pg-stage-note"), "保留既有 modal id");
    assert.ok(code.includes("OUTCOME_LABELS") && code.includes("OUTCOME_KEYS"), "保留 outcome 字典");
  });

  test("4) /interview/new: round 预填 + KPI 归属下拉 + 保留既有提交字段", () => {
    const code = stripComments(read(NEW_PAGE));
    assert.ok(code.includes('searchParams?.get("round")'), "应读取 URL round 参数");
    assert.ok(code.includes("第 {n} 轮"), "保留第 {n} 轮文案");
    assert.ok(code.includes("KPI 归属"), "应有 KPI 归属下拉");
    assert.ok(code.includes("kpiUserId"), "提交 body 应带 kpiUserId");
    assert.ok(/projectCandidateId:\s*pcId/.test(code), "保留 projectCandidateId: pcId");
    assert.ok(code.includes('status: "scheduled"'), "保留 status scheduled");
  });

  test("5) 规范: 无硬编码色值 / 无 emoji / 不新增 CSS / 不新增依赖", () => {
    for (const rel of [IV_POST, IV_PATCH, STAGE_UNDO, IV_SECTION, DETAIL, NEW_PAGE, "tests/pipeline-interview-actions.test.mjs"]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel} 不应硬编码色值`);
      assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src), `${rel} 不应含 emoji`);
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(src), `${rel} 不应 import CSS`);
    }
  });
});
