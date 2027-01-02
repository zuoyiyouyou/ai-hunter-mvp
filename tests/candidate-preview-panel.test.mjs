// 候选人悬浮预览面板回归测试 (2026-12-29, 品聘借鉴)
//
// 需求 (维护者): 「品聘鼠标悬浮到候选人，不用点击就会自动跳出这个人选的候选人详情页面」
// 2026-12-29 对齐品聘样式: 从小悬浮卡改成「右侧滑出详情面板」——
//   悬停姓名即从右滑出、鼠标移开不自动关闭、点「关闭」/Esc 才关、悬停他人切换内容、
//   面板可拖拽左边缘调宽、带页签 (简历概要 / 参与项目 / 沟通记录)。
//
// 本文件锁:
//   1) GET /api/candidates/[id]/hover: 登录 + #6 隐私 scope, 返回面板字段 (含工作经历/项目/沟通);
//   2) CandidatePreviewPanel: 悬停打开 + 常驻不自动关 + 关闭按钮/Esc + 只开一个面板 + 可拖拽调宽 + 页签;
//   3) 候选人列表 / 公共人才库 / 项目候选人表的姓名都包在 CandidatePreviewPanel 里;
//   4) 样式使用设计系统 token; 新 tsx 不硬编码色值、无 emoji、不新增内联 style 字面量。
//
// 运行: node --test tests/candidate-preview-panel.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const API = "app/api/candidates/[id]/hover/route.ts";
const PANEL = "components/CandidatePreviewPanel.tsx";
const FILTER = "app/advisor/candidates/CandidatesFilter.tsx";
const POOL = "app/advisor/public-pool/PublicPoolClient.tsx";
const PROJ = "app/advisor/projects/[id]/ProjectCandidateTable.tsx";
const CSS = "app/screens.css";

describe("候选人悬浮预览面板 (2026-12-29 品聘式右侧滑出)", () => {
  test("1) hover API: 登录 + workspace 隔离 + 面板所需字段", () => {
    const src = read(API);
    assert.ok(src.includes("requireUser(req)"), "应校验登录");
    assert.ok(src.includes("resolveDefaultWorkspaceId()"), "2026-12-31: 与 MCP 对齐, 候选人按 workspace 隔离");
    assert.ok(src.includes("workspaceId: hoverWs"), "按 workspaceId 过滤 (不再按 owner 上下级)");
    assert.ok(!src.replace(/\/\/.*$/gm, "").includes("getScopedUserIds"), "不应再调用 #6 owner scope 函数");
    assert.ok(src.includes("candidate_not_found"), "范围外 404 不泄漏存在性");
    for (const k of ["currentCompany", "currentPosition", "totalWorkYears", "expectedSalary", "workExperiencesV2", "educations", "projects", "communications", "statusLabel"]) {
      assert.ok(src.includes(k), `面板数据应带 ${k}`);
    }
    assert.ok(!src.includes("rawResumeText: true"), "不 select 简历原文 (体量小)");
  });

  test("2) CandidatePreviewPanel: 悬停打开 + 常驻不自动关 + 关闭/Esc + 单面板 + 可拖拽 + 页签", () => {
    const src = read(PANEL);
    assert.ok(src.includes("/hover"), "应请求 /api/candidates/[id]/hover");
    assert.ok(src.includes("createPortal"), "面板挂到 body");
    assert.ok(/OPEN_DELAY_MS\s*=\s*\d+/.test(src), "应有悬停打开延迟");
    assert.ok(src.includes("onPointerEnter"), "用 pointerenter 触发");
    assert.ok(src.includes('pointerType === "touch"'), "触屏不触发");
    assert.ok(src.includes("Escape"), "Esc 关闭");
    assert.ok(src.includes(">关闭<") || src.includes("关闭\n"), "有「关闭」按钮");
    assert.ok(!src.includes("CLOSE_DELAY_MS"), "鼠标移开不自动关闭 (品聘式常驻)");
    assert.ok(src.includes("activeCloser"), "同一时刻只开一个面板 (悬停他人切换)");
    assert.ok(src.includes("onPointerDown") && src.includes("setPointerCapture"), "左边缘可拖拽调宽");
    assert.ok(src.includes("--ch-width"), "宽度走 CSS 变量");
    assert.ok(src.includes("简历概要") && src.includes("参与项目") && src.includes("沟通记录"), "有页签");
    assert.ok(src.includes("查看完整详情"), "面板内有跳完整详情的入口");
    assert.ok(src.includes("new Map<string, CandidatePreviewData>()"), "模块级缓存");
    assert.ok(src.includes('credentials: "same-origin"'), "带登录态请求");
    const old = path.join(R, "components/CandidateHoverCard.tsx");
    assert.equal(existsSync(old), false, "旧的小悬浮卡组件应已移除");
  });

  test("3) 三个候选人列表的姓名都用 CandidatePreviewPanel 包住", () => {
    const filter = read(FILTER);
    assert.ok(filter.includes('import { CandidatePreviewPanel } from "@/components/CandidatePreviewPanel"'), "候选人列表应引入预览面板");
    assert.ok(filter.includes("<CandidatePreviewPanel candidateId={c.id} name={c.name}>"), "候选人列表姓名应包裹预览面板");
    assert.ok(filter.includes('className="v750-name-link"'), "姓名链接保留");

    const pool = read(POOL);
    assert.ok(pool.includes("<CandidatePreviewPanel candidateId={c.id} name={c.name}>"), "公共人才库姓名应包裹预览面板");

    const proj = read(PROJ);
    assert.ok(proj.includes("<CandidatePreviewPanel candidateId={pc.candidateId}"), "项目候选人表姓名应包裹预览面板");
  });

  test("4) 样式: 右侧固定面板 + 设计系统 token; 新 tsx 无硬编码色值/emoji/内联 style 字面量", () => {
    const css = read(CSS);
    assert.ok(css.includes(".cand-pv {"), "应有面板样式");
    assert.ok(css.includes("position: fixed"), "面板 fixed 定位");
    assert.ok(css.includes("right: 0"), "面板靠右");
    assert.ok(css.includes("var(--ch-width"), "宽度走 --ch-width 变量");
    assert.ok(css.includes("var(--ds-shadow-pop)"), "用设计系统阴影 token");
    assert.ok(!css.includes(".cand-hover-card"), "旧悬浮卡样式应已清理");
    for (const rel of [PANEL, API]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel} 不应硬编码色值`);
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(src), `${rel} 不应含 emoji`);
      assert.ok(!src.includes("style={{"), `${rel} 不新增内联 style 字面量`);
    }
  });
});
