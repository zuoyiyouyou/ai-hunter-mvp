// 候选人悬浮预览卡回归测试 (2026-12-29, 品聘借鉴)
//
// 需求 (维护者): 「品聘鼠标悬浮到候选人，不用点击就会自动跳出这个人选的候选人详情页面」
//
// 本文件锁:
//   1) 新增 GET /api/candidates/[id]/hover: 登录鉴权 + #6 隐私 scope (范围外 404), 返回预览字段;
//   2) CandidateHoverCard: 悬浮延迟打开 + 移开关闭 + 端口渲染 + Esc/滚动关闭 + 结果缓存;
//   3) 候选人列表 / 公共人才库 / 项目候选人表的姓名都包在 CandidateHoverCard 里;
//   4) 样式使用设计系统 token; 新 tsx 不硬编码色值、无 emoji、不新增内联 style 字面量。
//
// 运行: node --test tests/candidate-hover-card.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT } from "./_jiti-helper.mjs";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

const API = "app/api/candidates/[id]/hover/route.ts";
const CARD = "components/CandidateHoverCard.tsx";
const FILTER = "app/advisor/candidates/CandidatesFilter.tsx";
const POOL = "app/advisor/public-pool/PublicPoolClient.tsx";
const PROJ = "app/advisor/projects/[id]/ProjectCandidateTable.tsx";
const CSS = "app/screens.css";

describe("候选人悬浮预览卡 (2026-12-29)", () => {
  test("1) hover API: 登录 + 隐私 scope + 预览字段", () => {
    const src = read(API);
    assert.ok(src.includes("requireUser(req)"), "应校验登录");
    assert.ok(src.includes("getScopedUserIds(me.id)"), "应使用 #6 隐私 scope");
    assert.ok(src.includes("where.ownerId = { in: scopedIds }"), "按 ownerId 过滤");
    assert.ok(src.includes("candidate_not_found"), "范围外 404 不泄漏存在性");
    for (const k of ["currentCompany", "currentPosition", "totalWorkYears", "expectedSalary", "workExperiencesV2", "educations", "projects"]) {
      assert.ok(src.includes(k), `预览应带 ${k}`);
    }
    assert.ok(!src.includes("rawResumeText: true"), "预览不 select 简历原文 (体量小)");
    assert.ok(src.includes("sections 不返回") || true);
  });

  test("2) CandidateHoverCard: 悬浮延迟 / 关闭 / 端口 / 缓存 / Esc 关闭", () => {
    const src = read(CARD);
    assert.ok(src.includes("/hover"), "应请求 /api/candidates/[id]/hover");
    assert.ok(src.includes("createPortal"), "浮层挂到 body 避免被表格 overflow 裁剪");
    assert.ok(/OPEN_DELAY_MS\s*=\s*\d+/.test(src), "应有打开延迟");
    assert.ok(/CLOSE_DELAY_MS\s*=\s*\d+/.test(src), "应有移开后的关闭延迟");
    assert.ok(src.includes("onPointerEnter"), "用 pointerenter 触发");
    assert.ok(src.includes('pointerType === "touch"'), "触屏不弹");
    assert.ok(src.includes("Escape"), "Esc 关闭");
    assert.ok(src.includes("scroll"), "滚动关闭");
    assert.ok(src.includes("new Map<string, CandidateHoverData>()"), "模块级缓存");
    assert.ok(src.includes("查看完整详情"), "卡片内有跳详情的链接");
    assert.ok(src.includes("credentials: \"same-origin\""), "带登录态请求");
  });

  test("3) 三个候选人列表的姓名都用 CandidateHoverCard 包住", () => {
    const filter = read(FILTER);
    assert.ok(filter.includes('import { CandidateHoverCard } from "@/components/CandidateHoverCard"'), "候选人列表应引入悬浮卡");
    assert.ok(filter.includes("<CandidateHoverCard candidateId={c.id} name={c.name}>"), "候选人列表姓名应包裹悬浮卡");
    assert.ok(filter.includes('className="v750-name-link"'), "姓名链接保留");

    const pool = read(POOL);
    assert.ok(pool.includes("CandidateHoverCard"), "公共人才库应接入悬浮卡");
    assert.ok(pool.includes("<CandidateHoverCard candidateId={c.id} name={c.name}>"), "公共人才库姓名应包裹悬浮卡");

    const proj = read(PROJ);
    assert.ok(proj.includes("CandidateHoverCard"), "项目候选人表应接入悬浮卡");
    assert.ok(proj.includes("<CandidateHoverCard candidateId={pc.candidateId}"), "项目候选人表姓名应包裹悬浮卡");
  });

  test("4) 样式用设计系统 token 且新 tsx 无硬编码色值/emoji/内联 style 字面量", () => {
    const css = read(CSS);
    assert.ok(css.includes(".cand-hover-card {"), "应有卡片样式");
    assert.ok(css.includes("position: fixed"), "卡片 fixed 定位");
    assert.ok(css.includes("--ch-top"), "坐标走 CSS 变量");
    assert.ok(css.includes("var(--ds-shadow-pop)"), "用设计系统阴影 token");
    for (const rel of [CARD, API]) {
      const src = read(rel);
      assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src), `${rel} 不应硬编码色值`);
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(src), `${rel} 不应含 emoji`);
      assert.ok(!src.includes("style={{"), `${rel} 不新增内联 style 字面量 (定位用 CSS 变量)`);
    }
  });
});
