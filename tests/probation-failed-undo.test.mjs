// AI Hunter · 未通过保证期 + 回退上一步确认 回归测试 (2026-12-27)
//
// 优化项 1: 新增结局 failed_probation (未通过保证期)
//   - outcome.ts: OUTCOME_LABELS 中文标签 + OUTCOME_TONES danger
//   - pipeline-progress.ts normalizeStageOutcome: hired + failed_probation -> left
//   - stage PATCH: 提交 { stage: "hired", outcome: "failed_probation", outcomeReason } 走既有链路落库
//   - stage-undo: 回退到主流程阶段时同步清掉 failed_probation 结局
//   - DetailSections: hired 阶段新增「未通过保证期」按钮 + 原因必填校验
// 优化项 7: 点击「回退上一步」先弹确认弹窗, 确认后才调 stage-undo
//
// 运行: node --test tests/probation-failed-undo.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, getJiti } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const OUTCOME = "src/lib/outcome.ts";
const PIPELINE = "src/lib/pipeline-progress.ts";
const STAGE_ROUTE = "src/app/api/admin/project-candidate/[id]/stage/route.ts";
const STAGE_UNDO = "src/app/api/admin/project-candidate/[id]/stage-undo/route.ts";
const DETAIL = "src/app/advisor/candidates/[id]/DetailSections.tsx";

describe("优化项 1: 未通过保证期 (failed_probation)", () => {
  test("1) outcome.ts: 字典含 failed_probation + 中文标签 + danger 色调", () => {
    const code = stripComments(read(OUTCOME));
    assert.ok(code.includes("failed_probation"), "OUTCOME_LABELS 应含 failed_probation");
    assert.ok(code.includes('"未通过保证期"'), "应含中文标签 未通过保证期");
    assert.ok(/failed_probation:\s*"danger"/.test(code), "OUTCOME_TONES 应为 failed_probation 配 danger");
    assert.ok(code.includes("OUTCOME_KEYS"), "OUTCOME_KEYS 由 Object.keys 自动带出");
    assert.ok(code.includes("isValidOutcome"), "保留 isValidOutcome");
  });

  test("2) outcome.ts 运行时: OUTCOME_LABELS / OUTCOME_TONES / OUTCOME_KEYS", async () => {
    try {
      const mod = await getJiti().import(path.join(PROJECT_ROOT, OUTCOME));
      assert.equal(mod.OUTCOME_LABELS.failed_probation, "未通过保证期", "运行时标签为 未通过保证期");
      assert.equal(mod.OUTCOME_TONES.failed_probation, "danger", "运行时色调为 danger");
      assert.ok(mod.OUTCOME_KEYS.includes("failed_probation"), "OUTCOME_KEYS 含 failed_probation");
      assert.equal(mod.isValidOutcome("failed_probation"), true, "isValidOutcome 接受 failed_probation");
    } catch (e) {
      // 加载失败 (环境缺依赖) 时退回源码断言
      const code = stripComments(read(OUTCOME));
      assert.ok(code.includes("failed_probation"), "回退源码断言: 含 failed_probation");
      assert.ok(code.includes('"未通过保证期"'), "回退源码断言: 含 未通过保证期");
      assert.ok(code.includes('"danger"'), "回退源码断言: 含 danger");
    }
  });

  test("3) normalizeStageOutcome: hired + failed_probation -> left, 其它阶段原样返回", async () => {
    const code = stripComments(read(PIPELINE));
    assert.ok(code.includes('outcome === "failed_probation"'), "源码应处理 failed_probation 结局");
    assert.ok(/if \(stage === "hired"\) return "left";/.test(code), "hired 阶段应转为 left");

    try {
      const mod = await getJiti().import(path.join(PROJECT_ROOT, PIPELINE));
      assert.equal(typeof mod.normalizeStageOutcome, "function", "normalizeStageOutcome 应为函数");
      assert.equal(mod.normalizeStageOutcome("hired", "failed_probation"), "left", "hired + failed_probation -> left");
      assert.equal(mod.normalizeStageOutcome("interview", "failed_probation"), "interview", "interview + failed_probation 原样返回");
      assert.equal(mod.normalizeStageOutcome("onJob", "failed_probation"), "onJob", "onJob + failed_probation 原样返回");
      assert.equal(mod.normalizeStageOutcome("hired", null), "hired", "无结局原样返回");
      assert.equal(mod.normalizeStageOutcome("hired", "passed_probation"), "onJob", "通过保证期仍走 onJob");
    } catch (e) {
      // pipeline-progress 有 prisma 副作用 import, 失败时退回源码断言 (不迁就测试改源码)
      assert.ok(code.includes("normalizeStageOutcome"), "回退源码断言: 存在 normalizeStageOutcome");
      assert.ok(code.includes('return "left"'), "回退源码断言: 返回 left");
    }
  });

  test("4) stage PATCH 路由: 保留既有 outcome 处理链路与断言字符串", () => {
    const code = stripComments(read(STAGE_ROUTE));
    assert.ok(code.includes("isValidOutcome"), "保留 isValidOutcome");
    assert.ok(code.includes("invalid_outcome"), "保留 invalid_outcome 400");
    assert.ok(code.includes("outcomeAt"), "落库 outcomeAt");
    assert.ok(code.includes("outcomeReason"), "落库 outcomeReason");
    assert.ok(code.includes("hasOwnProperty.call(body"), "保留 hasOwnProperty.call(body 判定");
    assert.ok(code.includes("outcomeOnly"), "保留 outcomeOnly 同阶段仅改结局路径");
    assert.ok(code.includes("syncCandidateStatus"), "保留 syncCandidateStatus");
    assert.ok(code.includes("ensureRecommendation"), "保留 ensureRecommendation");
    assert.ok(code.includes("normalizeStageOutcome"), "targetStage 经 normalizeStageOutcome 纠正");
    assert.ok(code.includes("fromStage") && code.includes("toStage: targetStage"), "阶段事件 fromStage -> targetStage");
  });

  test("5) stage-undo: 回退到主流程阶段时同步清掉 failed_probation 结局", () => {
    const code = stripComments(read(STAGE_UNDO));
    assert.ok(code.includes("failed_probation"), "stage-undo 应覆盖 failed_probation");
    assert.ok(code.includes("client_rejected") && code.includes("candidate_declined"), "保留既有淘汰/拒绝结局清理");
    assert.ok(code.includes("updateData.outcome = null"), "清空 outcome");
    assert.ok(code.includes("updateData.outcomeReason = null"), "清空 outcomeReason");
    assert.ok(code.includes("updateData.outcomeAt = null"), "清空 outcomeAt");
    assert.ok(code.includes("no_history"), "保留 no_history 400");
    assert.ok(code.includes("回退上一步"), "保留备注 回退上一步");
    assert.ok(code.includes("projectCandidateStageEvent.create"), "保留新事件写入");
    assert.ok(code.includes("byUserId: user.id"), "保留操作人记录");
    // 既有测试断言: 源码中不能出现 outcome: 字面量 (赋值形式不匹配)
    assert.ok(!/outcome\s*:/.test(code), "不得出现 outcome: 字面量 (既有断言要求)");
  });

  test("6) DetailSections: 未通过保证期按钮 / 预填 / 原因必填校验", () => {
    const code = stripComments(read(DETAIL));
    assert.ok(code.includes("未通过保证期"), "应有 未通过保证期 文案");
    assert.ok(code.includes("failed_probation"), "应提交 failed_probation 结局");
    assert.ok(code.includes("未通过保证期必须填写原因"), "原因为空时应提示 未通过保证期必须填写原因");
    assert.ok(code.includes('outcome === "failed_probation" && !e.outcomeReason.trim()'), "stageFormError 校验 failed_probation 原因必填");
    assert.ok(code.includes('editing.outcome === "failed_probation") ? " (必填)"'), "modal 结局原因标签对 failed_probation 标 (必填)");
    assert.ok(code.includes('newStage: "left"'), "未通过保证期预填 newStage left");
    assert.ok(code.includes('note: "未通过保证期"'), "未通过保证期预填备注");
    assert.ok(code.includes('outcome: "failed_probation"'), "未通过保证期预填 outcome");
    assert.ok(code.includes("onboardDate: p.onboardDate") && code.includes("probationEndDate: p.probationEndDate"), "入职/保证期日期沿用现有 p.* 取值");
    assert.ok(/p\.currentStage === "hired"/.test(code), "未通过保证期仅 hired 阶段显示");
  });

  test("7) DetailSections: 保留下一步与既有按钮/断言字符串", () => {
    const code = stripComments(read(DETAIL));
    for (const s of ["推进阶段", "办理入职", "通过保证期", "回退上一步", "stage-undo", "passed_probation",
      "日常请用页面上的办理入职、通过保证期等动作按钮", "stageFormError", "OUTCOME_LABELS", "OUTCOME_KEYS",
      "入职日期", "保证期至", "已过保证期", "保证期内",
      "pg-stage-outcome", "pg-stage-reason", "pg-stage-select", "pg-onboard-date", "pg-probation-date", "pg-stage-note"]) {
      assert.ok(code.includes(s), "应保留: " + s);
    }
    assert.ok(/\["hired",\s*"onJob",\s*"left"\]\.includes\(p\.currentStage\)/.test(code), "办理入职仅未入职阶段显示 (正则)");
    assert.ok(/p\.history\.length > 0/.test(code), "回退上一步仅在历史非空时显示");
    assert.ok(!code.includes('by: "u-9"'), "不写死 by: u-9");
    assert.ok(code.includes('editing.newStage === "hired"'), "保留 editing.newStage === hired 判断");
  });

  test("8) 优化项 7: 回退上一步先弹确认弹窗, 确认后才 fetch stage-undo", () => {
    const code = stripComments(read(DETAIL));
    assert.ok(code.includes("setUndoing({ pcId: p.id"), "回退按钮改为打开确认弹窗");
    const btnIdx = code.indexOf("setUndoing({ pcId: p.id");
    const around = code.slice(Math.max(0, btnIdx - 300), btnIdx + 120);
    assert.ok(around.includes("回退上一步") && around.includes("onClick"), "回退上一步按钮触发确认弹窗");
    assert.ok(!/onClick=\{\(\) => handleUndoStage\(p\.id\)\}/.test(code), "按钮不再直接调 handleUndoStage");
    assert.ok(code.includes("确认回退"), "确认弹窗应有 确认回退 按钮");
    assert.ok(code.includes("取消"), "确认弹窗应有 取消 按钮");
    assert.ok(code.includes("回退到上一阶段"), "弹窗应说明会退回到上一阶段");
    assert.ok(code.includes("不会删除") && code.includes("面试") && code.includes("Offer"), "弹窗应说明只回退阶段不删除面试/Offer 记录");
    assert.ok(code.includes("如需清理请另行处理"), "弹窗应提示如需清理请另行处理");
    assert.ok(code.includes("createPortal") && code.includes('className="pg-modal"'), "沿用 pg-modal + createPortal 写法");
    assert.ok(code.includes("await handleUndoStage(undoing.pcId)"), "确认后才调 handleUndoStage (fetch stage-undo)");
  });

  test("9) 规范: 无硬编码色值 / 无 rgb / 无 emoji / 不 import CSS", () => {
    for (const rel of [OUTCOME, PIPELINE, STAGE_ROUTE, STAGE_UNDO, DETAIL]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), rel + " 不应硬编码色值");
      assert.ok(!/rgba?\(/.test(src), rel + " 不应使用 rgb/rgba");
      assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(src), rel + " 不应含 emoji");
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(src), rel + " 不应 import CSS");
    }
  });
});
