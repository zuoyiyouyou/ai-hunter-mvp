// AI Hunter · 沟通记录挂流程节点 (2026-12-22, 品聘借鉴)
//
// 品聘每条备注都挂在「jobsubmission」节点上 (推荐备注 / 第1轮:面试反馈 / 客户面试备注)。
// 本批给 Communication 加 projectId + stage，记录沟通时可选择关联项目，列表展示 项目 · 阶段。
//
// 运行: node --test tests/comm-node-link.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const API = "src/app/api/advisor/candidates/[id]/communications/route.ts";
const PANEL = "src/app/advisor/candidates/[id]/CommunicationPanel.tsx";
const PAGE = "src/app/advisor/candidates/[id]/page.tsx";

describe("沟通记录挂流程节点 (2026-12-22)", () => {
  test("1) API: 查询带 project/stage，POST 校验项目并写入", () => {
    const code = stripComments(read(API));
    assert.ok(code.includes("projectId: true") && code.includes("stage: true"), "COMM_SELECT 应带 projectId/stage");
    assert.ok(code.includes("project: { select: { id: true, title: true } }"), "应带项目名");
    assert.ok(code.includes("projectTitle: r.project?.title"), "序列化应输出 projectTitle");
    assert.ok(code.includes("invalid_project"), "非法 projectId 应 400 invalid_project");
    assert.ok(code.includes("projectCandidate.findFirst"), "应校验候选人确实在该项目");
    assert.ok(code.includes("projectId,") && code.includes("stage,"), "create data 应写入 projectId/stage");
    // 既有契约不能丢
    assert.ok(code.includes("missing_content"), "保留 content 必填校验");
    assert.ok(code.includes("invalid_occurred_at"), "保留 occurredAt 校验");
    assert.ok(code.includes("status: 201"), "保留 201");
  });

  test("2) 面板: 关联项目下拉 + 提交带 projectId + 列表显示项目/阶段", () => {
    const code = stripComments(read(PANEL));
    assert.ok(code.includes('id="comm-project"'), "应有 comm-project 下拉");
    assert.ok(code.includes("不关联项目"), "下拉应有空选项");
    assert.ok(code.includes("payload.projectId = projectId"), "提交 payload 应带 projectId");
    assert.ok(code.includes("projectTitle"), "列表应显示项目名");
    assert.ok(code.includes("PROJECT_STAGE_LABEL"), "阶段应显示中文标签");
    assert.ok(code.includes("MAX_VISIBLE") && code.includes("记录沟通"), "既有面板契约保留");
  });

  test("3) 详情页: 传 projects 给 CommunicationPanel，且查询带 projectId/stage", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes("projects={initialProjectProgress.map"), "应把候选人项目列表传入面板");
    assert.ok(code.includes("project: { select: { title: true } }"), "page 查询应带项目名");
    assert.ok(/aria-label="沟通记录"/.test(code), "右栏 section aria-label 保留");
  });
});
