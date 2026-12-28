// AI Hunter · 阶段 + 结局 双层建模 (2026-12-22, 品聘借鉴)
//
// 品聘把「推荐给客户 客户淘汰」拼成一个字符串；这里拆成：
//   stage   = 流程进度 (ProjectCandidate.stage)
//   outcome = 业务结局 (client_rejected / candidate_declined / passed_waiting_interview / other)
//
// 运行: node --test tests/outcome-double-layer.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const OUTCOME = "src/lib/outcome.ts";
const STAGE_ROUTE = "src/app/api/admin/project-candidate/[id]/stage/route.ts";
const PROGRESS_ROUTE = "src/app/api/admin/candidates/[id]/project-progress/route.ts";
const PROGRESS_LIB = "src/lib/server/project-progress.ts";
const DETAIL = "src/app/advisor/candidates/[id]/DetailSections.tsx";
const PIPELINE = "src/app/advisor/projects/[id]/pipeline/page.tsx";
const BOARD = "src/app/advisor/projects/[id]/pipeline/PipelineBoard.tsx";
const CAND_API = "src/app/api/projects/[id]/candidates/route.ts";

describe("阶段 + 结局 双层建模 (2026-12-22)", () => {
  test("1) outcome 字典: 4 个 key + 中文标签 + 校验函数", () => {
    const code = stripComments(read(OUTCOME));
    for (const k of ["client_rejected", "candidate_declined", "passed_waiting_interview", "other"]) {
      assert.ok(code.includes(k), "outcome 字典应含 " + k);
    }
    for (const l of ["客户淘汰", "候选人拒绝", "通过等待面试", "其他"]) {
      assert.ok(code.includes(l), "outcome 标签应含 " + l);
    }
    assert.ok(code.includes("isValidOutcome"), "应导出 isValidOutcome");
    assert.ok(code.includes("outcomeLabel"), "应导出 outcomeLabel");
  });

  test("2) stage PATCH 路由: 支持 outcome 写入/清空/非法值 400", () => {
    const code = stripComments(read(STAGE_ROUTE));
    assert.ok(code.includes("isValidOutcome"), "应用 isValidOutcome 校验");
    assert.ok(code.includes("invalid_outcome"), "非法 outcome 应 400 invalid_outcome");
    assert.ok(code.includes("outcomeAt"), "应写 outcomeAt");
    assert.ok(code.includes("outcomeReason"), "应写 outcomeReason");
    assert.ok(code.includes("hasOwnProperty.call(body"), "应区分「未传 outcome」与「传空串清空」");
    assert.ok(code.includes("outcomeOnly"), "同 stage 时只改 outcome 路径");
  });

  test("3) 候选人与项目 API 返回 outcome", () => {
    const prog = stripComments(read(PROGRESS_ROUTE));
    assert.ok(prog.includes("outcome: pc.outcome"), "project-progress 路由应返回 outcome");
    assert.ok(prog.includes("outcomeReason: pc.outcomeReason"), "应返回 outcomeReason");
    const lib = stripComments(read(PROGRESS_LIB));
    assert.ok(lib.includes("outcome?: string | null"), "服务端 ProjectProgress 类型应有 outcome");
    assert.ok(lib.includes("outcome: pc.outcome"), "服务端查询应映射 outcome");
    const api = stripComments(read(CAND_API));
    assert.ok(api.includes("outcome: pc.outcome"), "项目候选人 API 应返回 outcome");
  });

  test("4) 候选人详情: 展示结局 + 推进表单有 outcome/reason 字段", () => {
    const code = stripComments(read(DETAIL));
    assert.ok(code.includes("pg-stage-outcome"), "推进 modal 应有结局 select");
    assert.ok(code.includes("pg-stage-reason"), "推进 modal 应有原因 input");
    assert.ok(code.includes("OUTCOME_LABELS") && code.includes("OUTCOME_KEYS"), "表单选项来自 outcome 字典");
    assert.ok(code.includes("OUTCOME_TONES"), "展示用 outcome tone");
    assert.ok(code.includes("outcomeLabel"), "展示用 outcomeLabel");
    assert.ok(code.includes("outcome: editing.outcome"), "提交 body 应带 outcome");
  });

  test("5) Pipeline 看板: 分组带 outcome, 卡片显示结局 Tag", () => {
    const page = stripComments(read(PIPELINE));
    assert.ok(page.includes("outcome: pc.outcome"), "pipeline 分组应带 outcome");
    const board = stripComments(read(BOARD));
    assert.ok(board.includes("OUTCOME_TONES"), "看板卡片应使用 outcome 色调");
    assert.ok(board.includes("outcomeLabel"), "看板卡片应显示结局标签");
  });
});
