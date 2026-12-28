// 推荐 → 面试安排的下一步入口 回归测试 (2026-12-15)
//
// 起因 (维护者 12-15): 「推荐报告到面试安排中间的流程是缺失的, 对应页面没有操作下一步的入口」
//
// 核实后的事实:
//   - /fcg-recommend/[id] 的 ReportNextActions「约面试」会跳 /interview/new?candidateId=&projectId=,
//     但 /interview/new 只调 /api/interview/ai-suggest 出 AI 建议, 全站没有任何界面调
//     POST /api/admin/candidates/[id]/interviews —— 真正能落库的「安排面试」入口缺失。
//   - POST 必填 projectCandidateId (不是 projectId), 需先用
//     GET /api/admin/candidates/[id]/project-progress 拿 ProjectCandidate.id;
//     候选人没加入项目时走 POST /api/projects/[id]/candidates { candidateId }。
//   - 推荐汇总 /recommendations 行操作只有「录反馈」, 候选人详情 InterviewSection 只读。
//
// 本文件锁:
//   1) /interview/new: 拉 project-progress 拿 projectCandidateId → 提交面试落库;
//   2) 未加入项目可一键加入 (POST /api/projects/[id]/candidates), 完成后重拉进展并选中;
//   3) 表单字段齐全 (round/type/scheduledAt/durationMin/location/interviewerIds/status);
//   4) AI 建议保留, 时段可「用此时段」回填 scheduledAt / durationMin, 推荐面试官可一键加入;
//   5) 成功后给出「去面试记录」「回候选人详情」入口;
//   6) 推荐汇总行、候选人面试区都有「安排面试」链接, 指向 /interview/new?candidateId=;
//   7) 不硬编码色值、无 emoji、不新增依赖、不嵌套 include。
//
// 运行: node --test tests/interview-new-flow.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const PAGE = "app/interview/new/page.tsx";
const REC_PAGE = "app/recommendations/page.tsx";
const IV_SECTION = "app/advisor/candidates/[id]/InterviewSection.tsx";
const IV_API = "app/api/admin/candidates/[id]/interviews/route.ts";
const PROGRESS_API = "app/api/admin/candidates/[id]/project-progress/route.ts";
const ADD_API = "app/api/projects/[id]/candidates/route.ts";

describe("面试安排页 /interview/new (2026-12-15)", () => {
  test("1) 页面读取候选人项目进展, 用真实的 projectCandidateId 提交面试", () => {
    const src = read(PAGE);
    assert.ok(src.includes('"use client"'), "仍需是客户端组件 (沿用 useSearchParams)");
    assert.ok(
      src.includes("/api/admin/candidates/${candidateId}/project-progress"),
      "必须先拉 project-progress 拿到 ProjectCandidate",
    );
    assert.ok(
      src.includes("/api/admin/candidates/${candidateId}/interviews"),
      "提交面试要调 POST /api/admin/candidates/[id]/interviews",
    );
    assert.ok(/method:\s*"POST"/.test(src), "应为 POST");
    assert.ok(/projectCandidateId:\s*pcId/.test(src), "POST body 的 projectCandidateId 来自 progress 里的 pc.id");
    // 服务端接口确实要 projectCandidateId 与 scheduledAt
    const api = read(IV_API);
    assert.ok(api.includes("missing_projectCandidateId"), "接口必填 projectCandidateId");
    assert.ok(api.includes("missing_scheduledAt"), "接口必填 scheduledAt");
    const progress = read(PROGRESS_API);
    assert.ok(progress.includes("id: pc.id") && progress.includes("projectId: pc.projectId"), "progress 返回 pc.id 与 projectId");
  });

  test("2) 候选人未加入项目时可一键加入, 然后重拉进展并选中", () => {
    const src = read(PAGE);
    assert.ok(src.includes("/api/projects/${joinProjectId}/candidates"), "应支持加入项目");
    assert.ok(/body:\s*JSON\.stringify\(\{\s*candidateId\s*\}\)/.test(src), "加入项目 body 为 { candidateId }");
    assert.ok(src.includes("加入项目"), "页面上应有「加入项目」按钮");
    // 加入接口确实收 { candidateId }
    const add = read(ADD_API);
    assert.ok(add.includes("{ candidateId }"), "接口读取 body.candidateId");
    assert.ok(add.includes('action: "created"'), "新加入返回 created");
    assert.ok(add.includes('action: "already_in_project"'), "已加入返回 already_in_project");
  });

  test("3) 面试表单字段齐全, 提交 ISO 时间与 status=scheduled", () => {
    const src = read(PAGE);
    for (const field of ["projectCandidateId", "round", "type", "scheduledAt", "durationMin", "location", "interviewerIds"]) {
      assert.ok(new RegExp(`\\b${field}\\b`).test(src), `提交 body 应含 ${field}`);
    }
    assert.ok(src.includes("toISOString()"), "datetime-local 应转 ISO 再提交");
    assert.ok(src.includes('status: "scheduled"'), "新建面试状态为已约");
    for (const label of ["现场面试", "视频面试", "电话面试", "笔试"]) {
      assert.ok(src.includes(label), `面试类型应有中文 ${label}`);
    }
    assert.ok(src.includes("第 {n} 轮"), "轮次应中文显示");
  });

  test("4) AI 建议保留: 时段可「用此时段」回填, 推荐面试官可一键加入", () => {
    const src = read(PAGE);
    assert.ok(src.includes('"/api/interview/ai-suggest"'), "保留 AI 建议调用");
    assert.ok(src.includes("用此时段"), "时段要有回填按钮");
    assert.ok(/setScheduledAt\(localVal\)/.test(src), "点用此时段要回填 scheduledAt");
    assert.ok(/setDurationMin\(s\.durationMin\)/.test(src), "同时带出时长");
    assert.ok(src.includes("加入面试官"), "推荐面试官要能一键加入");
    assert.ok(src.includes("toggleInterviewer(i.id)"), "点击后进入 interviewerIds");
    for (const t of ["inviteText", "agenda", "suggestedInterviewers", "suggestedSlots"]) {
      assert.ok(src.includes(t), `保留 AI 输出 ${t} 渲染`);
    }
  });

  test("5) 成功反馈带下一步入口: 面试记录 / 候选人详情", () => {
    const src = read(PAGE);
    assert.ok(src.includes("面试已安排"), "成功后要有明确反馈");
    assert.ok(src.includes('href="/interviews"'), "链接到面试记录");
    assert.ok(src.includes("/advisor/candidates/${candidateId}"), "链接回候选人详情");
    assert.ok(src.includes("Banner"), "用 Banner 展示错误与成功");
  });

  test("6) 推荐汇总行有「安排面试」、候选人面试区有「新增面试」入口", () => {
    const rec = read(REC_PAGE);
    assert.ok(rec.includes("/interview/new?candidateId="), "推荐汇总行应跳 /interview/new");
    assert.ok(rec.includes("projectId=${encodeURIComponent(r.project.id)}"), "带上推荐对应的 projectId");
    assert.ok(rec.includes("安排面试"), "入口文案「安排面试」");
    assert.ok(rec.includes("<RecommendationFeedback"), "不能丢掉原有「录反馈」");
    assert.ok(rec.includes("import Link from"), "用 Link 跳转");

    const sec = read(IV_SECTION);
    assert.ok(sec.includes("/interview/new?candidateId="), "候选人面试区应有新增面试入口");
    assert.ok(sec.includes("encodeURIComponent(candidateId)"), "candidateId 要编码");
    assert.ok(sec.includes("新增面试"), "入口文案「新增面试」 (与 banner 的「安排面试」区分, 避免同名按钮)");
    assert.ok(!sec.includes(">安排面试<"), "面试区不应再有同名「安排面试」按钮");
  });

  test("8) 候选人详情页顶部操作区就有「安排面试」(不再只是锚到页底分区)", () => {
    // 教训: 面试区按钮挂在页面最底部 (手机视口距顶部约 3.4 万像素), 维护者从顶部看
    // 就是"没看到按钮"; 顶部原来的「邀请面试」只是 #section-interview 锚点。改为直达 /interview/new。
    const page = read("app/advisor/candidates/[id]/page.tsx");
    assert.ok(
      page.includes('href={`/interview/new?candidateId=${encodeURIComponent(dbCandidate.id)}`}'),
      "顶部操作区应直接链到 /interview/new?candidateId=",
    );
    assert.ok(!/href="#section-interview"/.test(page), "顶部不应再只是锚到页底分区");
    assert.ok(page.includes("安排面试"), "顶部按钮文案应为「安排面试」");
  });

  test("9) 面试官支持下拉点选 + 手动填写, 已选可点击移除", () => {
    // 维护者 12-15: 「面试安排里的面试官改为点选或者手动填写」
    const src = read(PAGE);
    assert.ok(src.includes("点选已有面试官"), "应有下拉点选已有面试官");
    assert.ok(src.includes("手动填写面试官"), "应有手动填写输入框");
    assert.ok(src.includes("addManualInterviewer"), "回车/点「添加」把手填姓名加入面试官");
    assert.ok(src.includes("interviewerLabel"), "手填姓名与用户 id 混排时按可读文本显示");
    assert.ok(src.includes('title="点击移除"'), "已选面试官标签可点击移除");
    assert.ok(src.includes("interviewerLabel(v)} ×"), "标签显示 × 提示可移除");
  });

  test("7) 规范: 不硬编码色值 / 无 emoji / 不嵌套 include", () => {
    for (const rel of [PAGE, REC_PAGE, IV_SECTION]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel} 不应硬编码色值`);
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(src), `${rel} 不应含 emoji`);
    }
    assert.ok(!/include:\s*\{/.test(read(PAGE)), "页面不直接查库, 不涉及 include");
  });
});
