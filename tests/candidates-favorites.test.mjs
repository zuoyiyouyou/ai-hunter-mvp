// AI Hunter · 人才收藏夹 / 快捷分类 / 状态三语义 / 最近浏览 测试 (2026-12-28 品聘借鉴 第 1 项)
// 覆盖: 纯函数口径 (candidate-list-utils) / 收藏夹 API 鉴权与权限 / 页面接入 / 浏览记录 upsert / 规范
// 运行: node --test tests/candidates-favorites.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT, loadTsModule } from "./_jiti-helper.mjs";

const read = (rel) => readFileSync(path.join(PROJECT_ROOT, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const UTILS = "src/app/advisor/candidates/candidate-list-utils.ts";
const SERVER = "src/app/advisor/candidates/favorites-server.ts";
const FOLDERS_API = "src/app/api/advisor/candidates/favorites/folders/route.ts";
const FOLDER_API = "src/app/api/advisor/candidates/favorites/folders/[id]/route.ts";
const ITEMS_API = "src/app/api/advisor/candidates/favorites/folders/[id]/items/route.ts";
const PAGE = "src/app/advisor/candidates/page.tsx";
const FILTER = "src/app/advisor/candidates/CandidatesFilter.tsx";
const DETAIL = "src/app/advisor/candidates/[id]/page.tsx";

describe("品聘借鉴 1: 人才收藏夹 / 快捷分类 / 状态三语义", () => {
  test("纯函数: 收藏夹可见性与权限 (私有夹不可被非 owner 查看/编辑)", async () => {
    const m = await loadTsModule(UTILS);
    const priv = { ownerId: "u-1", shareScope: "private" };
    const shared = { ownerId: "u-1", shareScope: "team" };
    assert.equal(m.canViewFolder(priv, "u-1"), true);
    assert.equal(m.canViewFolder(priv, "u-2"), false);
    assert.equal(m.canViewFolder(shared, "u-2"), true);
    assert.equal(m.canManageFolder(priv, "u-2"), false);
    assert.equal(m.canManageFolder(priv, "u-1"), true);
    assert.equal(m.canEditFolderItems(priv, "u-2"), false);
    assert.equal(m.canEditFolderItems(shared, "u-2"), true);
  });

  test("纯函数: 收藏夹树按父子摊平 + 防环 (canMoveFolderTo)", async () => {
    const m = await loadTsModule(UTILS);
    const folders = [
      { id: "a", name: "A", ownerId: "u-1", parentId: null, shareScope: "private" },
      { id: "b", name: "B", ownerId: "u-1", parentId: "a", shareScope: "private" },
    ];
    const tree = m.buildFolderTree(folders);
    assert.deepEqual(tree.map((f) => f.id), ["a", "b"]);
    assert.equal(tree[1].depth, 1);
    assert.equal(m.canMoveFolderTo(folders, "a", "b"), false, "不能移到自己的子夹下");
    assert.equal(m.canMoveFolderTo(folders, "b", null), true);
  });

  test("纯函数: 快捷分类匹配 (我关注的 / 我入库的 / 我正在推荐 / 我正在客面 / 最近两个月看机会)", async () => {
    const m = await loadTsModule(UTILS);
    const c = {
      favorite: true,
      viewedAt: "2026-12-27T10:00:00.000Z",
      ownerId: "u-1",
      recommendByMe: true,
      interviewByMe: true,
      open60d: true,
    };
    assert.equal(m.matchesQuickCategory(c, "followed", "u-1"), true);
    assert.equal(m.matchesQuickCategory(c, "recent", "u-1"), true);
    assert.equal(m.matchesQuickCategory(c, "my", "u-1"), true);
    assert.equal(m.matchesQuickCategory(c, "my", "u-2"), false);
    assert.equal(m.matchesQuickCategory(c, "recommending", "u-1"), true);
    assert.equal(m.matchesQuickCategory(c, "interviewing", "u-1"), true);
    assert.equal(m.matchesQuickCategory(c, "open60d", "u-1"), true);
    assert.equal(m.matchesQuickCategory(c, "all", "u-2"), true);
    assert.ok(m.QUICK_CATEGORIES.length >= 7);
  });

  test("纯函数: 最近两个月看机会 = 看机会信号 + 60 天内更新", async () => {
    const m = await loadTsModule(UTILS);
    const now = new Date("2026-12-28T00:00:00Z");
    const recent = new Date("2026-12-01T00:00:00Z");
    const old = new Date("2026-09-01T00:00:00Z");
    assert.equal(m.isOpenToWorkWithinWindow("passive", [], recent, now), true);
    assert.equal(m.isOpenToWorkWithinWindow("passive", [], old, now), false);
    assert.equal(m.isOpenToWorkWithinWindow("active", ["看机会"], recent, now), true);
    assert.equal(m.isOpenToWorkWithinWindow("active", ["985"], recent, now), false);
  });

  test("纯函数: 状态三语义 当前 / 所有 / 自己操作", async () => {
    const m = await loadTsModule(UTILS);
    const c = { status: "active", statusHistory: ["active", "interviewing", "offered"], statusByMe: ["offered"] };
    assert.equal(m.matchesStatusSemantics(c, "active", "current"), true);
    assert.equal(m.matchesStatusSemantics(c, "offered", "current"), false);
    assert.equal(m.matchesStatusSemantics(c, "offered", "all"), true);
    assert.equal(m.matchesStatusSemantics(c, "interviewing", "all"), true);
    assert.equal(m.matchesStatusSemantics(c, "offered", "mine"), true);
    assert.equal(m.matchesStatusSemantics(c, "interviewing", "mine"), false);
  });

  test("纯函数: deriveStatusMeta 把流程/面试/Offer/入职信号折成历史与「自己操作」", async () => {
    const m = await loadTsModule(UTILS);
    const meta = m.deriveStatusMeta({
      status: "active",
      ownerId: "u-1",
      viewerId: "u-2",
      stages: ["recommended", "interview", "offered", "hired"],
      myStages: ["interview"],
      anyInterview: true,
      myInterview: false,
      hasOffer: true,
      myOffer: false,
      hasInterviewRecommendation: false,
      myOngoingRecommendation: false,
      onboarded: true,
    });
    assert.ok(meta.statusHistory.includes("interviewing"));
    assert.ok(meta.statusHistory.includes("offered"));
    assert.ok(meta.statusHistory.includes("placed"));
    assert.ok(meta.statusByMe.includes("interviewing"));
  });

  test("收藏夹 API: 鉴权 / 工作区隔离 / 归属校验 齐备", () => {
    for (const rel of [FOLDERS_API, FOLDER_API, ITEMS_API]) {
      assert.ok(existsSync(path.join(PROJECT_ROOT, rel)), rel + " 应存在");
      const code = stripComments(read(rel));
      assert.ok(code.includes("requireUser"), rel + " 应鉴权");
      assert.ok(code.includes("authErrorResponse"), rel + " 鉴权失败应回 errorResponse");
      assert.ok(code.includes("workspaceId"), rel + " 应做工作区隔离");
    }
    const f = stripComments(read(FOLDERS_API));
    assert.ok(f.includes("export async function GET") && f.includes("export async function POST"));
    assert.ok(f.includes("shareScope: { in: [\"team\", \"all\"] }"), "只返回自己的 + 共享的收藏夹");
    const d = stripComments(read(FOLDER_API));
    assert.ok(d.includes("canManageFolder"), "改名/删除需 owner");
    assert.ok(d.includes("canMoveFolderTo"), "移动需防环");
    const it = stripComments(read(ITEMS_API));
    assert.ok(it.includes("canEditFolderItems"), "夹内条目编辑权需校验");
    assert.ok(/\.\.\.deleteMany\(|deleteMany\(/.test(it), "应支持移出");
  });

  test("服务端派生 favorites-server: 收藏夹 / 最近浏览 / 推荐与面试 / 流程阶段", () => {
    const code = stripComments(read(SERVER));
    for (const s of [
      "candidateFavoriteFolder.findMany",
      "candidateFavoriteItem.findMany",
      "candidateView.findMany",
      "recommendation.findMany",
      "interview.findMany",
      "offer.findMany",
      "projectCandidate.findMany",
      "deriveStatusMeta",
      "buildFolderTree",
    ]) {
      assert.ok(code.includes(s), "缺少: " + s);
    }
    assert.ok(code.includes("isOngoingRecommendationStatus"), "我在推荐口径");
    assert.ok(code.includes("isActiveInterviewStatus"), "我在客面口径");
  });

  test("候选人列表页与筛选器: 接入快捷分类 / 收藏夹 / 状态三语义 / 布尔检索 / 浏览时间", () => {
    const page = stripComments(read(PAGE));
    assert.ok(page.includes("loadCandidateListExtras"), "列表页应加载派生数据");
    assert.ok(page.includes("openToWorkWithinWindow"), "列表页应派生 最近两个月看机会");
    assert.ok(page.includes("viewedAt:"), "列表页应带 viewedAt");
    assert.ok(page.includes("statusHistory:"), "列表页应带 statusHistory");
    assert.ok(page.includes("folders={listExtras.folders"), "列表页应传 folders");

    const f = stripComments(read(FILTER));
    assert.ok(f.includes("QUICK_CATEGORIES"), "左侧应渲染快捷分类");
    assert.ok(f.includes("matchesQuickCategory"), "分类过滤走纯函数");
    assert.ok(f.includes("matchesStatusSemantics"), "状态过滤走三语义");
    assert.ok(f.includes("matchesCandidateQuery"), "搜索走布尔检索");
    assert.ok(f.includes("STATUS_SEMANTIC_MODES"), "应提供 当前/所有/自己操作 切换");
    assert.ok(f.includes("/api/advisor/candidates/favorites/folders"), "应调用收藏夹 API");
    assert.ok(f.includes("收藏夹"), "左侧应有收藏夹区块");
    assert.ok(f.includes("加入收藏夹"), "批量工具条应有加入收藏夹入口");
  });

  test("详情页: 打开时写入 CandidateView (最近浏览)", () => {
    const code = stripComments(read(DETAIL));
    assert.ok(code.includes("candidateView.upsert"), "详情页应 upsert CandidateView");
    assert.ok(code.includes("userId_candidateId"), "应按 userId + candidateId 唯一键 upsert");
    assert.ok(code.includes("try {"), "浏览记录失败不能阻塞详情页");
  });

  test("规范: 新增文件无内联 style / 无 hex / 无渐变 / 无 emoji", () => {
    for (const rel of [UTILS, SERVER, FOLDERS_API, FOLDER_API, ITEMS_API]) {
      const raw = read(rel);
      const code = stripComments(raw);
      assert.ok(!/style=\{\{/.test(code), rel + " 不应有内联 style");
      assert.ok(!/#[0-9a-fA-F]{6}\b/.test(code), rel + " 不应硬编码 hex");
      assert.ok(!/linear-gradient|radial-gradient/.test(code), rel + " 不应有渐变");
      assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(raw), rel + " 不应含 emoji");
    }
  });
});
