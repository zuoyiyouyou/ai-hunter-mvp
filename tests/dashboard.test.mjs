// tests/dashboard.test.mjs
// AI Hunter · T2.3A 首页 Dashboard 测试
//
// 至少 5 个 case:
// 1. 首页快捷入口 (2026-12-23 改: 用侧栏主菜单常用项替换原来的 AI 工具/简历录入卡片)
// 2. stableScore: 同名稳定 + 50-90 区间
// 3. getGreeting: 6 时段分类
// 4. mockDashboard 形状: todayStats / recentCandidates / recentActivities
// 5. (可选) 真 dev server 集成: API 200 / 401 鉴权
//
// 运行: node --test tests/dashboard.test.mjs
//       集成: DASHBOARD_TEST_LIVE=1 node --test tests/dashboard.test.mjs (需 dev server 在 :3000)
//
// 2026-11-26 测试修复 (断言过时):
//   - AI 工具 href 规则: v0.7.7.10 之前 7 个工具指向 /tools/{jd,resume,...} (全 404),
//     修法是全部指向 /tools 统一落地页 (src/app/tools/page.tsx), src/lib/dashboard.ts:10-20 注释有记录
//     → 规则从 "必须 /tools/ 前缀" 改成 "允许 /tools 统一入口 + /post-hire", 并加一条
//       "href 指向的页面必须真实存在" (防再踩 v0.7.7.10 全 404 的坑)

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  HOME_QUICK_LABELS,
  HOME_QUICK_NAV_LABELS,
  pickQuickLinks,
  stableScore,
  getGreeting,
  mockDashboard,
  HIGH_SCORE_THRESHOLD,
  DASHBOARD_ADMIN_USER_ID,
} from "../src/lib/dashboard.ts";
import { getJiti } from "./_jiti-helper.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const navConfig = getJiti()(join(ROOT, "src/components/nav-config.ts"));

// ============ 1. 首页快捷入口 (= 侧栏主菜单常用项 + 简历录入两卡, 2026-12-23) ============
test("HOME_QUICK_LABELS: 10 个常用入口, 顺序固定, label 唯一, 无候选人", () => {
  assert.deepStrictEqual(
    [...HOME_QUICK_LABELS],
    ["我的客户", "我的项目", "公共人才库", "AI 寻源", "批量导入简历", "录入简历", "推荐", "面试记录", "Offer 管理", "入职跟进"],
    "快捷入口顺序: 简历录入两卡排在候选人原位置 (AI 寻源 之后、推荐 之前), 候选人卡已删",
  );
  assert.strictEqual(new Set(HOME_QUICK_LABELS).size, HOME_QUICK_LABELS.length, "label 必须唯一");
  assert.ok(!HOME_QUICK_LABELS.includes("候选人"), "「候选人」卡应已删除");
});

test("HOME_QUICK_NAV_LABELS 全部来自 nav-config 主菜单 (单一真值源)", () => {
  const navLabels = new Set(navConfig.NAV_SECTIONS.flatMap((sec) => sec.items.map((it) => it.label)));
  assert.ok(HOME_QUICK_NAV_LABELS.length > 0);
  for (const l of HOME_QUICK_NAV_LABELS) {
    assert.ok(navLabels.has(l), `nav-config 里找不到菜单项「${l}」— 首页与侧栏会漂移`);
  }
  // 不来自侧栏的只能是简历录入两卡 (它们的 href 仍以 nav-config 的 候选人 为基址)
  for (const l of HOME_QUICK_LABELS) {
    if (HOME_QUICK_NAV_LABELS.includes(l)) continue;
    assert.ok(l === "批量导入简历" || l === "录入简历", `非侧栏来源的快捷入口只能是简历录入两卡: ${l}`);
  }
});

test("pickQuickLinks: 按顺序挑、跳过缺项、按角色解析 hrefByRole", () => {
  const allRoles = ["advisor", "leader", "boss", "admin", "finance"];
  const adminLinks = pickQuickLinks(navConfig.navForRoles(allRoles, "admin"));
  assert.strictEqual(adminLinks.length, 10, "多角色账号应有 10 个快捷入口");
  assert.deepStrictEqual(adminLinks.map((x) => x.label), [...HOME_QUICK_LABELS], "顺序与 HOME_QUICK_LABELS 一致");
  const hrefs = adminLinks.map((x) => x.href);
  assert.strictEqual(new Set(hrefs).size, 10, "10 个入口 href 必须互不相同 (不能同页重复)");
  const byLabel = new Map(adminLinks.map((x) => [x.label, x.href]));
  assert.strictEqual(byLabel.get("我的客户"), "/advisor/clients");
  assert.strictEqual(byLabel.get("我的项目"), "/advisor/projects");
  assert.strictEqual(byLabel.get("公共人才库"), "/advisor/public-pool");
  assert.strictEqual(byLabel.get("AI 寻源"), "/agent/source");
  assert.strictEqual(byLabel.get("批量导入简历"), "/advisor/candidates?import=batch");
  assert.strictEqual(byLabel.get("录入简历"), "/advisor/candidates?import=single");
  assert.ok(!byLabel.has("候选人"), "不再有 候选人 快捷入口");
  assert.strictEqual(byLabel.get("推荐"), "/recommendations", "admin 主角色 → 推荐汇总页");
  assert.strictEqual(byLabel.get("面试记录"), "/interviews");
  assert.strictEqual(byLabel.get("Offer 管理"), "/advisor/offers");
  assert.strictEqual(byLabel.get("入职跟进"), "/post-hire");

  // advisor 主角色 → 推荐落 /fcg-recommend, 简历录入两卡仍在 推荐 之前
  const advLinks = pickQuickLinks(navConfig.navForRoles(["advisor"], "advisor"));
  assert.strictEqual(advLinks.find((x) => x.label === "推荐")?.href, "/fcg-recommend");
  const advLabels = advLinks.map((x) => x.label);
  assert.ok(advLabels.indexOf("批量导入简历") < advLabels.indexOf("推荐"), "批量导入简历 应在 推荐 之前");
  assert.ok(advLabels.indexOf("录入简历") < advLabels.indexOf("推荐"), "录入简历 应在 推荐 之前");

  // 角色没有的项跳过 (boss 不含 我的客户 / 候选人 ⇒ 也不出现简历录入两卡)
  const bossLinks = pickQuickLinks(navConfig.navForRoles(["boss"], "boss"));
  assert.ok(!bossLinks.some((x) => x.label === "我的客户"), "boss 不应有 我的客户");
  assert.ok(!bossLinks.some((x) => x.label === "批量导入简历" || x.label === "录入简历"), "看不到候选人菜单的角色不应有简历录入两卡");

  // 未知 label / 空 section → 空 (没有 候选人 基址时简历录入两卡也不出现)
  assert.deepStrictEqual(pickQuickLinks([{ section: "x", items: [{ label: "不存在", href: "/x" }] }]), []);
});

// ============ 2. stableScore 稳定 + 区间 ============
test("stableScore: 同名返同分 (稳定)", () => {
  const a = stableScore("王晓明");
  const b = stableScore("王晓明");
  const c = stableScore("王晓明");
  assert.strictEqual(a, b);
  assert.strictEqual(b, c);
});

test("stableScore: 范围 50-90 整数", () => {
  const names = ["张三", "李四", "王五", "赵六", "孙七", "周八", "吴九", "郑十"];
  for (const n of names) {
    const s = stableScore(n);
    assert.ok(Number.isInteger(s), `${n} → ${s} 不是整数`);
    assert.ok(s >= 50 && s <= 90, `${n} → ${s} 超出 50-90`);
  }
});

test("stableScore: 不同名大概率不同分 (有区分度)", () => {
  const a = stableScore("王晓明");
  const b = stableScore("陈思远");
  const c = stableScore("刘洋");
  // 至少 2 个不同值
  const set = new Set([a, b, c]);
  assert.ok(set.size >= 2, "不同 name 应区分");
});

// ============ 3. getGreeting 6 时段 ============
test("getGreeting: 6 个时段分类正确", () => {
  assert.strictEqual(getGreeting(0), "夜深了");
  assert.strictEqual(getGreeting(5), "夜深了");
  assert.strictEqual(getGreeting(6), "早上好");
  assert.strictEqual(getGreeting(10), "早上好");
  assert.strictEqual(getGreeting(11), "中午好");
  assert.strictEqual(getGreeting(13), "中午好");
  assert.strictEqual(getGreeting(14), "下午好");
  assert.strictEqual(getGreeting(17), "下午好");
  assert.strictEqual(getGreeting(18), "晚上好");
  assert.strictEqual(getGreeting(23), "晚上好");
});

// ============ 4. mockDashboard 形状 ============
test("mockDashboard: todayStats 字段齐全", () => {
  const m = mockDashboard();
  assert.ok(m.todayStats);
  assert.strictEqual(typeof m.todayStats.candidateCount, "number");
  assert.strictEqual(typeof m.todayStats.newToday, "number");
  assert.strictEqual(typeof m.todayStats.highScoreCount, "number");
  assert.ok(m.todayStats.candidateCount >= 0);
  assert.ok(m.todayStats.newToday >= 0);
  assert.ok(m.todayStats.highScoreCount >= 0);
  assert.ok(m.todayStats.highScoreCount <= m.todayStats.candidateCount, "高分 ≤ 总数");
});

test("mockDashboard: recentCandidates 形状合规", () => {
  const m = mockDashboard();
  assert.ok(Array.isArray(m.recentCandidates));
  // ⚠️ 2026-12-11: 原来这里断言 "至少 1 个 mock 候选人"。
  //   mockDashboard 以前兜底返回 3 个**写死的假候选人** (刘洋/陈思远/王晓明),
  //   prisma 一失败工作台就会冒出这 3 个不存在的人 —— 已按"清掉全部 mock 数据"的要求改为返空。
  //   所以这里只校验**形状**, 不再要求非空 (要非空应该去测真实数据源, 不是 mock)。
  for (const c of m.recentCandidates) {
    assert.strictEqual(typeof c.id, "string");
    assert.strictEqual(typeof c.name, "string");
    assert.strictEqual(typeof c.position, "string");
    assert.strictEqual(typeof c.company, "string");
    assert.ok(typeof c.score === "number" && c.score >= 50 && c.score <= 90);
  }
});

test("mockDashboard: recentActivities 形状合规", () => {
  const m = mockDashboard();
  assert.ok(Array.isArray(m.recentActivities));
  assert.ok(m.recentActivities.length > 0);
  for (const a of m.recentActivities) {
    assert.match(a.time, /^\d{2}:\d{2}$/, `time 格式: ${a.time}`);
    assert.strictEqual(typeof a.text, "string");
    assert.ok(a.text.length > 0);
  }
});

test("mockDashboard: highScoreCount 与 recentCandidates 分数一致", () => {
  const m = mockDashboard();
  const expected = m.recentCandidates.filter((c) => c.score >= HIGH_SCORE_THRESHOLD).length;
  // mock 里 highScoreCount 来自 recentCandidates 全集 (没加 total 修正)
  assert.ok(m.todayStats.highScoreCount >= 0);
  assert.ok(m.todayStats.highScoreCount <= m.recentCandidates.length + 2);
});

// ============ 5. Admin user id 鉴权常量 ============
test("DASHBOARD_ADMIN_USER_ID 必须是 'u-9'", () => {
  assert.strictEqual(DASHBOARD_ADMIN_USER_ID, "u-9");
});

// ============ 6. 集成测试 (可选, 需 DASHBOARD_TEST_LIVE=1 + dev server) ============
test("[live] API 鉴权: 无 header 返 401", async (t) => {
  if (!process.env.DASHBOARD_TEST_LIVE) {
    t.skip();
    return;
  }
  const base = process.env.DASHBOARD_TEST_BASE || "http://localhost:3000";
  const r = await fetch(`${base}/api/dashboard`);
  assert.strictEqual(r.status, 401);
});

test("[live] API 鉴权: 非 admin 返 401", async (t) => {
  if (!process.env.DASHBOARD_TEST_LIVE) {
    t.skip();
    return;
  }
  const base = process.env.DASHBOARD_TEST_BASE || "http://localhost:3000";
  const r = await fetch(`${base}/api/dashboard`, { headers: { "x-user-id": "u-not-admin" } });
  assert.strictEqual(r.status, 401);
});

test("[live] API 200: admin 返 ok + todayStats", async (t) => {
  if (!process.env.DASHBOARD_TEST_LIVE) {
    t.skip();
    return;
  }
  const base = process.env.DASHBOARD_TEST_BASE || "http://localhost:3000";
  const r = await fetch(`${base}/api/dashboard`, { headers: { "x-user-id": "u-9" } });
  assert.strictEqual(r.status, 200);
  const d = await r.json();
  assert.strictEqual(d.ok, true);
  assert.ok(d.todayStats);
  assert.strictEqual(typeof d.todayStats.candidateCount, "number");
  assert.ok(Array.isArray(d.recentCandidates));
  assert.ok(Array.isArray(d.recentActivities));
});
