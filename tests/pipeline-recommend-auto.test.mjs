// AI Hunter · 推荐自动进入项目流程 (2026-12-25, 动作即状态)
//
// 背景: 「推荐/面试/Offer/入职各写各的」—— 登记推荐后候选人不会自动进入项目阶段。
// 现在 POST /api/recommendations 创建成功后调 ensureProjectCandidate(initialStage/advanceTo=recommended),
// 推荐汇总页终态 (interview/rejected) 不再显示「安排面试」。
//
// 运行: node --test tests/pipeline-recommend-auto.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const ROUTE = "app/api/recommendations/route.ts";
const PAGE = "app/recommendations/page.tsx";

describe("推荐自动进入项目流程 (2026-12-25)", () => {
  test("1) POST /api/recommendations 调用 ensureProjectCandidate 并置 recommended", () => {
    const code = stripComments(read(ROUTE));
    assert.ok(
      /import\s*\{[^}]*ensureProjectCandidate[^}]*\}\s*from\s*"@\/lib\/pipeline-progress"/.test(code),
      "应从 @/lib/pipeline-progress 引入 ensureProjectCandidate",
    );
    assert.ok(/await ensureProjectCandidate\(/.test(code), "创建推荐后应调用 ensureProjectCandidate");
    assert.ok(/initialStage:\s*"recommended"/.test(code), "initialStage 应为 recommended");
    assert.ok(/advanceTo:\s*"recommended"/.test(code), "advanceTo 应为 recommended");
    assert.ok(code.includes("candidateId") && code.includes("projectId"), "应传入 candidateId 与 projectId");
    assert.ok(/byUserId:\s*user\.id/.test(code), "操作人应为当前登录用户");
    assert.ok(code.includes("登记推荐"), "阶段事件备注为「登记推荐」");
    assert.ok(/catch\s*\(\w+: any\)\s*\{[\s\S]{0,160}pipeline/.test(code), "推进失败应被 try/catch 吞掉, 不影响主流程");
    assert.ok(/status:\s*201/.test(code), "保留 201 返回");
    assert.ok(code.includes("already_registered"), "保留 409 去重逻辑");
  });

  test("2) 推荐汇总页对终态隐藏「安排面试」", () => {
    const src = read(PAGE);
    assert.ok(
      /const isTerminal = r\.status === "interview" \|\| r\.status === "rejected"/.test(src),
      "应判定 interview / rejected 为终态",
    );
    assert.ok(/\{!isTerminal && \(/.test(src), "「安排面试」Link 应仅在非终态渲染");
    const idx = src.indexOf("!isTerminal &&");
    const block = src.slice(idx, idx + 600);
    assert.ok(block.includes("安排面试"), "条件块内仍是「安排面试」入口");
    assert.ok(block.includes("/interview/new?candidateId="), "仍跳 /interview/new");
  });
});
