// AI Hunter · 品聘借鉴第 6 项: 项目关注 + 状态分类筛选 + 复制项目 (2026-12-28)
//
// 覆盖:
//   1) 状态分类口径 (project-status-categories.ts): 分类常量 + 判定函数 (进展中 / 已Offer待上岗 /
//      上岗保证期中 / 成功 / 暂停 / 失败, 以及 全部 / 我关注的)
//   2) 关注 API: 鉴权 (401) + 项目可见性 (403/404) + favorite 切换/显式设置
//   3) 复制 API: 鉴权 + 可见性 + 克隆字段口径 (title 副本 / 基础字段 / 不带候选人Offer等) + 归属当前用户
//   4) 页面接入: 列表页分类筛选 + 每行关注切换; 详情页 关注/复制项目 按钮 + 跳新项目
//   5) 规范: 新文件无内联 style / 无硬编码色值 / 无 emoji / 不 import CSS
//
// 运行: node --test tests/projects-favorite-status.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const CATS = "src/app/advisor/projects/project-status-categories.ts";
const PAGE = "src/app/advisor/projects/page.tsx";
const BOARD = "src/app/advisor/projects/ProjectsBoard.tsx";
const DETAIL = "src/app/advisor/projects/[id]/page.tsx";
const FAV_API = "src/app/api/advisor/projects/[id]/favorite/route.ts";
const COPY_API = "src/app/api/advisor/projects/[id]/copy/route.ts";
const SCHEMA = "prisma/schema.prisma";

const jiti = getJiti();
const cats = jiti(path.join(PROJECT_ROOT, CATS));

const NOW = new Date("2026-12-28T00:00:00.000Z");
const FUTURE = new Date("2027-01-15T00:00:00.000Z");
const PAST = new Date("2026-12-01T00:00:00.000Z");

describe("1) 状态分类常量与判定口径", () => {
  test("分类 key 与中文标签齐备 (品聘式 8 类)", () => {
    assert.deepEqual([...cats.PROJECT_STATUS_CATEGORY_KEYS], [
      "all",
      "favorite",
      "active",
      "offer_pending",
      "guarantee",
      "success",
      "paused",
      "failed",
    ]);
    assert.deepEqual(
      { ...cats.PROJECT_STATUS_CATEGORY_LABEL },
      {
        all: "全部",
        favorite: "我关注的",
        active: "进展中",
        offer_pending: "已Offer待上岗",
        guarantee: "上岗保证期中",
        success: "成功",
        paused: "暂停",
        failed: "失败",
      },
    );
  });

  test("Project.status 映射: 暂停 / 成功 / 失败 / 进展中", () => {
    assert.equal(cats.classifyProjectStatus({ status: "paused" }, NOW), "paused");
    assert.equal(cats.classifyProjectStatus({ status: "completed" }, NOW), "success");
    assert.equal(cats.classifyProjectStatus({ status: "closed" }, NOW), "failed");
    assert.equal(cats.classifyProjectStatus({ status: "archived" }, NOW), "failed");
    assert.equal(cats.classifyProjectStatus({ status: "failed" }, NOW), "failed");
    assert.equal(cats.classifyProjectStatus({ status: "active" }, NOW), "active");
    assert.equal(cats.classifyProjectStatus({}, NOW), "active");
  });

  test("已Offer待上岗: accepted/invoiced + startDate 未到或为空 + 人选未入职", () => {
    const pending1 = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "offered" }],
        offers: [{ candidateId: "c1", status: "accepted", startDate: FUTURE }],
      },
      NOW,
    );
    assert.equal(pending1, "offer_pending");

    const pending2 = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "negotiating" }],
        offers: [{ candidateId: "c1", status: "invoiced", startDate: null }],
      },
      NOW,
    );
    assert.equal(pending2, "offer_pending");

    // startDate 已过 → 逾期未入职, 不归「已Offer待上岗」
    const overdue = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "offered" }],
        offers: [{ candidateId: "c1", status: "accepted", startDate: PAST }],
      },
      NOW,
    );
    assert.equal(overdue, "active");

    // Offer 未接受 (issued/draft) → 不算待上岗
    const issued = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "offered" }],
        offers: [{ candidateId: "c1", status: "issued", startDate: FUTURE }],
      },
      NOW,
    );
    assert.equal(issued, "active");

    // 人选已入职 → 不算待上岗
    const hired = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "hired", probationEndDate: PAST }],
        offers: [{ candidateId: "c1", status: "accepted", startDate: FUTURE }],
      },
      NOW,
    );
    assert.equal(hired, "active");
  });

  test("上岗保证期中: 已入职 (hired/onJob) 且保证期未过", () => {
    const g1 = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "hired", probationEndDate: FUTURE }],
      },
      NOW,
    );
    assert.equal(g1, "guarantee");
    const g2 = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "onJob", probationEndDate: FUTURE }],
      },
      NOW,
    );
    assert.equal(g2, "guarantee");
    // 保证期已过 → 不归保证期中
    const passed = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "hired", probationEndDate: PAST }],
      },
      NOW,
    );
    assert.equal(passed, "active");
    // 非入职阶段即使有 probationEndDate 也不算
    const notHired = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [{ candidateId: "c1", stage: "offered", probationEndDate: FUTURE }],
      },
      NOW,
    );
    assert.equal(notHired, "active");
  });

  test("优先级: 暂停/成功/失败 > 保证期中 > 已Offer待上岗 > 进展中", () => {
    const paused = cats.classifyProjectStatus(
      {
        status: "paused",
        candidates: [{ candidateId: "c1", stage: "hired", probationEndDate: FUTURE }],
      },
      NOW,
    );
    assert.equal(paused, "paused");
    const both = cats.classifyProjectStatus(
      {
        status: "active",
        candidates: [
          { candidateId: "c1", stage: "hired", probationEndDate: FUTURE },
          { candidateId: "c2", stage: "offered" },
        ],
        offers: [{ candidateId: "c2", status: "accepted", startDate: FUTURE }],
      },
      NOW,
    );
    assert.equal(both, "guarantee");
  });

  test("matchesProjectCategory: 全部 / 我关注的 / 状态分类", () => {
    const p = { status: "paused", favorite: true };
    assert.equal(cats.matchesProjectCategory(p, "all", NOW), true);
    assert.equal(cats.matchesProjectCategory(p, "favorite", NOW), true);
    assert.equal(cats.matchesProjectCategory(p, "paused", NOW), true);
    assert.equal(cats.matchesProjectCategory(p, "active", NOW), false);
    assert.equal(cats.matchesProjectCategory({ status: "active", favorite: false }, "favorite", NOW), false);
  });
});

describe("2) 关注 API (/api/advisor/projects/[id]/favorite)", () => {
  test("文件存在: session 鉴权 + 项目可见性 + toggle/显式设置", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, FAV_API)), FAV_API + " 应存在");
    const code = stripComments(read(FAV_API));
    assert.ok(code.includes("export async function POST"), "应导出 POST");
    assert.ok(code.includes("getSessionFromCookiesAsync"), "应走 session 鉴权 (getSessionFromCookiesAsync)");
    assert.ok(code.includes("401"), "未登录应返 401");
    assert.ok(code.includes("getProjectAccess"), "应复用 project-visibility 的 getProjectAccess");
    assert.ok(code.includes("access.canView"), "应校验 canView");
    assert.ok(code.includes("403"), "不可见应返 403");
    assert.ok(code.includes("404"), "项目不存在应返 404");
    assert.ok(code.includes("prisma.project.update"), "应更新 Project.favorite");
    assert.ok(code.includes("favorite: next"), "应写入 favorite");
    assert.ok(code.includes("!Boolean(current.favorite)"), "不传 favorite 时按当前值取反 (切换)");
    assert.ok(code.includes("typeof body?.favorite === \"boolean\""), "支持显式传布尔值");
  });
});

describe("3) 复制 API (/api/advisor/projects/[id]/copy)", () => {
  test("鉴权 + 可见性校验", () => {
    assert.ok(existsSync(path.join(PROJECT_ROOT, COPY_API)), COPY_API + " 应存在");
    const code = stripComments(read(COPY_API));
    assert.ok(code.includes("export async function POST"), "应导出 POST");
    assert.ok(code.includes("getSessionFromCookiesAsync"), "应走 session 鉴权");
    assert.ok(code.includes("401"), "未登录应返 401");
    assert.ok(code.includes("getProjectAccess"), "应复用 getProjectAccess");
    assert.ok(code.includes("access.canView"), "应校验 canView");
    assert.ok(code.includes("403"), "不可见应返 403");
    assert.ok(code.includes("404"), "项目不存在应返 404");
  });

  test("克隆字段口径: title 加（副本）+ 基础字段 + 归属当前用户", () => {
    const code = stripComments(read(COPY_API));
    assert.ok(code.includes("（副本）"), "title 应追加（副本）");
    for (const field of [
      "clientId",
      "jdText",
      "jdParsed",
      "jobBrief",
      "profileRaw",
      "profile",
      "profilePresetId",
      "budget",
      "feePercent",
      "clientContact",
      "priority",
      "industry",
      "jobFunction",
      "city",
      "address",
      "feeRate",
      "guaranteeMonths",
      "dateNeeded",
      "exclusivity",
      "companySize",
      "urgentReason",
      "salaryMin",
      "salaryMax",
      "highlight",
    ]) {
      assert.ok(code.includes(field), "复制 select 应含字段: " + field);
    }
    assert.ok(code.includes("ownerId = session.id"), "归属当前登录用户");
    assert.ok(code.includes("workspaceId"), "归属当前 workspace");
    assert.ok(code.includes('stage: "sourced"'), "新项目从 sourced 阶段开始");
    assert.ok(code.includes('status: "active"'), "新项目状态 active");
    assert.ok(code.includes("favorite: false"), "副本不继承关注");
    assert.ok(code.includes("isShared: false"), "副本不继承共享给全员");
    assert.ok(code.includes("mainConsultantId: null"), "副本不继承主顾问");
    assert.ok(code.includes("prisma.project.create"), "创建新项目");
    assert.ok(code.includes("id: created.id"), "返回新项目 id");
  });

  test("不复制候选人 / 推荐 / 面试 / Offer / 发票 / 成员", () => {
    const code = stripComments(read(COPY_API));
    assert.ok(!/candidates\s*:\s*\{\s*create/.test(code), "不应复制 ProjectCandidate");
    assert.ok(!/offers\s*:\s*\{\s*create/.test(code), "不应复制 Offer");
    assert.ok(!/members\s*:\s*\{\s*create/.test(code), "不应复制成员");
    assert.ok(!/recommendations\s*:\s*\{\s*create/.test(code), "不应复制推荐");
    assert.ok(!/invoices\s*:\s*\{\s*create/.test(code), "不应复制发票");
    assert.ok(!/interviews\s*:\s*\{\s*create/.test(code), "不应复制面试");
  });
});

describe("4) 页面接入", () => {
  test("列表页: 服务端按可见性取数 + 状态分类 + 接入 ProjectsBoard", () => {
    const code = stripComments(read(PAGE));
    assert.ok(code.includes("PageHeader"), "应保留 PageHeader");
    assert.ok(code.includes("ProjectsBoard"), "应接入 ProjectsBoard 列表/筛选组件");
    assert.ok(code.includes("getSessionFromCookiesAsync"), "应取登录 session");
    assert.ok(code.includes("redirect(\"/login\")"), "未登录应跳登录页");
    assert.ok(code.includes("visibleProjectWhere"), "应按项目可见性过滤");
    assert.ok(code.includes("workspaceId"), "应按 workspace 隔离");
    assert.ok(code.includes("classifyProjectStatus"), "应使用统一状态分类口径");
    assert.ok(code.includes("favorite: !!p.favorite"), "应带出 favorite");
    assert.ok(code.includes("probationEndDate"), "应带出保证期截止用于派生上岗保证期中");
    assert.ok(code.includes("startDate"), "应带出 Offer 预计入职日用于派生已Offer待上岗");
    assert.ok(code.includes('export const dynamic = "force-dynamic"'), "应声明 force-dynamic");
  });

  test("列表组件: 左侧分类 tab + 每行关注切换", () => {
    const code = stripComments(read(BOARD));
    assert.ok(code.includes('"use client"'), "应为客户端组件");
    assert.ok(code.includes("PROJECT_STATUS_CATEGORY_KEYS"), "应使用分类常量");
    assert.ok(code.includes("PROJECT_STATUS_CATEGORY_LABEL"), "应使用分类中文标签");
    assert.ok(code.includes("matchesProjectCategory"), "筛选应走 matchesProjectCategory");
    assert.ok(code.includes("classifyProjectStatus"), "计数应走 classifyProjectStatus");
    assert.ok(code.includes("PROJECT_STATUS_CATEGORY_LABEL[k]"), "分类 tab 标签应走统一分类字典 (含 我关注的)");
    assert.ok(code.includes("我关注的"), "应有「我关注的」快捷分类入口文案");
    assert.ok(code.includes("Offer") && code.includes("保证期"), "分类口径提示应覆盖 Offer 待上岗 / 保证期");
    assert.ok(code.includes("CATEGORY_HINT"), "分类口径提示应与状态分类同源");
    assert.ok(code.includes("pl-cats") && code.includes("pl-cat"), "应复用现有分类侧栏样式类");
    assert.ok(code.includes("/favorite"), "每行关注按钮应调用 favorite API");
    assert.ok(code.includes("已关注") && code.includes("关注"), "关注按钮文案");
    assert.ok(code.includes("EmptyState"), "空态应使用 EmptyState");
    assert.ok(/@\/components\/ds/.test(code), "应使用设计系统组件");
  });

  test("详情页: 关注按钮 + 复制项目按钮 + 跳转新项目详情", () => {
    const code = stripComments(read(DETAIL));
    assert.ok(code.includes("favorite?: boolean"), "Project 类型应有 favorite");
    assert.ok(code.includes("handleToggleFavorite"), "应有切换关注方法");
    assert.ok(code.includes("handleCopyProject"), "应有复制项目方法");
    assert.ok(code.includes("/favorite"), "关注按钮应调 /favorite API");
    assert.ok(code.includes("/copy"), "复制按钮应调 /copy API");
    assert.ok(code.includes("复制项目"), "应有「复制项目」按钮文案");
    assert.ok(code.includes("已关注") && code.includes("关注"), "关注按钮文案");
    assert.ok(code.includes("useRouter"), "应使用 useRouter 跳转新项目");
    assert.ok(code.includes("router.push"), "复制成功后应跳转新项目详情");
    assert.ok(code.includes("/advisor/projects/${encodeURIComponent(newId)}"), "跳转目标应为新项目详情页");
    assert.ok(code.includes("ProjectEditButton"), "保留编辑入口");
  });
});

describe("5) 规范与 schema", () => {
  test("schema: Project.favorite 默认 false", () => {
    const schema = read(SCHEMA);
    assert.ok(schema.includes("favorite    Boolean @default(false)"), "Project 应有 favorite Boolean 默认 false");
  });

  test("新文件无内联 style / 硬编码色值 / emoji / CSS import", () => {
    for (const rel of [CATS, PAGE, BOARD, FAV_API, COPY_API]) {
      const code = stripComments(read(rel));
      assert.ok(!code.includes("style={{"), rel + " 不应使用内联 style");
      assert.ok(!/\brgba?\(/.test(code), rel + " 不应硬编码 rgb/rgba");
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], rel + " 含硬编码色值: " + hex.join(","));
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), rel + " 不应 import CSS");
    }
    for (const rel of [CATS, PAGE, BOARD, FAV_API, COPY_API]) {
      const raw = read(rel);
      const emoji = raw.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], rel + " 含 emoji: " + emoji.join(""));
    }
  });

  test("测试文件自身无硬编码色值 / emoji", () => {
    const self = readFileSync(fileURLToPath(import.meta.url), "utf8");
    assert.ok(self.length > 0, "测试文件应可读");
    const emoji = self.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
    assert.deepEqual(emoji, [], "测试文件含 emoji");
    const hex = self.match(/#[0-9a-fA-F]{6}\b/g) || [];
    assert.deepEqual(hex, [], "测试文件含 hex 色值: " + hex.join(","));
  });
});
