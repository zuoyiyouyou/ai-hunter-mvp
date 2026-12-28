// Offer 管理页 + 面试记录列表页 + 项目状态中文标签 回归测试 (2026-12-15)
//
// 起因 (维护者 12-15): 「Offer 管理页只有 API 没有界面；面试记录只能在候选人详情页里翻；
//   admin 项目详情页的状态标签还显示英文 active —— 那你改吧」
//
// 核实后的事实:
//   - Offer: `GET /api/advisor/offers` 与 `[id]` 的 GET/PATCH/DELETE 存在, 但**全仓没有任何地方创建 Offer**
//     (`prisma.offer.create` 零调用, 生产 Offer 表 0 行) ⇒ 只做列表会是死页, 本轮补 POST + 新建弹窗。
//   - 面试: `Interview` 挂在 `ProjectCandidate` 上, 只有按候选人查的
//     `GET /api/admin/candidates/[id]/interviews`, 没有全局列表。
//   - 项目状态: admin 详情页直接输出 `project.status` 原值 (active), 顾问详情页只翻了 active 一个。
//
// 本文件锁:
//   1) Offer 页: 图标/会话/scope 查询/空态/新建与改状态入口;
//   2) POST /api/advisor/offers: **允许 admin** (不能用 requireBusinessUser, 它排除 admin), 校验齐全, 默认 draft;
//   3) 面试记录页: 查 Interview 表、分步查不嵌套 include、状态筛选、中文映射与面试区一致;
//   4) 导航: 两个新入口进了主菜单且角色正确;
//   5) 状态标签: active 显示「进行中」而不是原值, 且四个已知值都有中文;
//   6) 新文件不硬编码色值、无 emoji。
//
// 运行: node --test tests/offer-and-interview-pages.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");
const stripComments = (s) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");

const OFFER_PAGE = "app/advisor/offers/page.tsx";
const OFFER_CREATE = "app/advisor/offers/OfferCreateButton.tsx";
const OFFER_ACTIONS = "app/advisor/offers/OfferRowActions.tsx";
const OFFER_API = "app/api/advisor/offers/route.ts";
const IV_PAGE = "app/interviews/page.tsx";

describe("Offer 管理页 (2026-12-15)", () => {
  test("1) 页面存在, 按 #6 隐私 scope 查, 空态与入口齐全", () => {
    const page = read(OFFER_PAGE);
    assert.ok(page.includes("getScopedUserIds"), "列表必须按 #6 隐私规则 scope (admin/finance 全部, 其余本人+下级)");
    assert.ok(page.includes("resolveDefaultWorkspaceId"), "查询应限定默认 workspace");
    assert.ok(page.includes("EmptyState"), "空态");
    assert.ok(page.includes("<OfferCreateButton"), "应挂新建入口");
    assert.ok(page.includes("<OfferRowActions"), "每行应有改状态/编辑入口");
    assert.ok(!/include:\s*\{/.test(page), "不要用嵌套 include 拉关联 (生产 Prisma 曾因关系查询报错)");
    for (const label of ["草稿", "已发出", "已接受", "已开票", "已关闭"]) {
      assert.ok(page.includes(label), `状态中文映射应含「${label}」`);
    }
  });

  test("2) POST /api/advisor/offers: 允许 admin (不用 requireBusinessUser), 默认 draft", () => {
    const api = read(OFFER_API);
    assert.ok(/export async function POST/.test(api), "应有 POST");
    assert.ok(
      /ALLOWED_CREATE_ROLES\s*=\s*\[[^\]]*"admin"/.test(api),
      "创建角色白名单必须包含 admin —— 维护者账号就是 admin",
    );
    assert.ok(!/requireBusinessUser/.test(stripComments(api)), "不要用 requireBusinessUser (它排除 admin)");
    // 校验项
    for (const kw of ["candidate_required", "project_required", "position_required", "invalid_salary"]) {
      assert.ok(api.includes(kw), `应校验 ${kw}`);
    }
    assert.ok(api.includes('status: "draft"'), "新建 Offer 默认草稿");
    assert.ok(api.includes("createdById: me.id"), "createdById 必须是当前操作人");
    assert.ok(api.includes("{ status: 201 }"), "创建成功应返 201");
    assert.ok(api.includes("clientId: project.clientId"), "客户从项目带出");
  });

  test("3) 新建弹窗: 年薪按万元录入, 转成元提交到 POST /api/advisor/offers", () => {
    const src = read(OFFER_CREATE);
    assert.ok(src.includes('"/api/advisor/offers"'), "应 POST /api/advisor/offers");
    assert.ok(/10000/.test(src), "年薪(万元) → 元 需要 ×10000");
    assert.ok(src.includes("createPortal"), "弹窗沿用 adv-modal + portal 写法");
    assert.ok(src.includes("router.refresh()"), "成功后刷新服务端数据");
    assert.ok(/j\?\.message/.test(src) || /message/.test(src), "失败应透传后端中文 message");
  });

  test("4) 行内操作: 状态流转与编辑走 PATCH /api/advisor/offers/[id]", () => {
    const src = read(OFFER_ACTIONS);
    assert.ok(
      src.includes("/api/advisor/offers/${encodeURIComponent(offer.id)}") ||
        src.includes("/api/advisor/offers/${offer.id}"),
      "应 PATCH /api/advisor/offers/[id]",
    );
    assert.ok(src.includes('method: "PATCH"'), "应走 PATCH");
    assert.ok(src.includes('credentials: "same-origin"'), "应带 cookie");
    assert.ok(src.includes("router.refresh()"), "成功后刷新");
    for (const s of ["draft", "issued", "accepted", "invoiced", "closed"]) {
      assert.ok(src.includes(`"${s}"`), `状态选项应含 ${s}`);
    }
    // 403 (invoiced 后锁) 要把后端 message 显示出来, 不能吞成 HTTP 403
    assert.ok(/message/.test(src), "403 时展示后端 message");
  });

  test("5) Offer PATCH 的 403 契约仍在 (前端依赖它)", () => {
    const api = read("app/api/advisor/offers/[id]/route.ts");
    assert.ok(api.includes("canEditOffer"), "鉴权函数应仍是 canEditOffer");
    assert.ok(/meRole === "admin"/.test(api), "admin 例外应保留");
    assert.ok(/status.*403|403.*status/.test(api), "无权限应返 403");
  });
});

describe("面试记录列表页 (2026-12-15)", () => {
  test("1) 查询 Interview 表, 分步查不嵌套 include", () => {
    const src = read(IV_PAGE);
    assert.ok(src.includes("prisma.interview.findMany"), "应查 Interview 表");
    assert.ok(src.includes("prisma.projectCandidate.findMany"), "再查 ProjectCandidate 拿 candidateId/projectId");
    assert.ok(src.includes("prisma.candidate.findMany") && src.includes("prisma.project.findMany"), "再分别查候选人与项目");
    assert.ok(!/include:\s*\{/.test(src), "不用嵌套 include (生产 Prisma 曾因关系查询报错)");
    assert.ok(src.includes('from "next/headers"') && src.includes("redirect(\"/login\")"), "未登录跳登录页");
  });

  test("2) 状态筛选与中文映射 (与 InterviewSection 一致)", () => {
    const src = read(IV_PAGE);
    for (const [k, v] of [
      ["scheduled", "已约"],
      ["completed", "完成"],
      ["cancelled", "取消"],
      ["no-show", "未到"],
    ]) {
      assert.ok(new RegExp(`["']?${k}["']?:\\s*\\{[^}]*"${v}"`).test(src), `状态 ${k} → ${v}`);
    }
    for (const v of ["初试", "复试", "终试", "HR面", "电话", "现场", "视频", "强烈推荐", "待定"]) {
      assert.ok(src.includes(v), `中文映射应含「${v}」`);
    }
    assert.ok(src.includes("?status="), "应支持按状态筛选");
    assert.ok(src.includes("/advisor/candidates/"), "每行应有查看候选人入口");
    assert.ok(src.includes("EmptyState") && src.includes("暂无面试记录"), "空态");
    assert.ok(src.includes('href="/interview/new"'), "应能跳去安排面试");
  });
});

describe("导航与状态标签 (2026-12-15)", () => {
  test("1) 主菜单有「面试记录」「Offer 管理」, 角色正确 (2026-12-19 起 面试安排 并入 面试记录)", () => {
    const jiti = getJiti();
    const { navForRole, NAV_SECTIONS } = jiti(path.join(PROJECT_ROOT, "src/components/nav-config.ts"));
    const main = NAV_SECTIONS.find((s) => s.section === "主菜单");
    const find = (label) => main.items.find((i) => i.label === label);
    const iv = find("面试记录");
    const offer = find("Offer 管理");
    assert.ok(iv, "应有「面试记录」");
    assert.equal(iv.href, "/interviews");
    assert.deepEqual([...iv.roles].sort(), ["advisor", "leader"]);
    assert.ok(offer, "应有「Offer 管理」");
    assert.equal(offer.href, "/advisor/offers");
    assert.deepEqual([...offer.roles].sort(), ["advisor", "finance", "leader"]);
    // 流程顺序: 推荐 → 面试记录 → Offer 管理 → 入职跟进 (面试安排已并入面试记录页内入口)
    const labels = navForRole("advisor")
      .flatMap((s) => s.items.map((i) => i.label));
    const pos = (l) => labels.indexOf(l);
    assert.ok(pos("推荐") < pos("面试记录"), "面试记录应在推荐之后");
    assert.ok(pos("面试记录") < pos("Offer 管理"), "Offer 管理应在面试记录之后");
    assert.ok(pos("Offer 管理") < pos("入职跟进"), "Offer 管理应在入职跟进之前");
    assert.ok(!labels.includes("面试安排"), "面试安排 已并入面试记录, 不再单独占菜单项");
  });

  test("2) 项目状态不再露英文: active/paused/closed/archived 都有中文", () => {
    // 2026-12-15: 项目详情合并为唯一页 /advisor/projects/[id]; 旧 admin 详情页改为 307 跳转
    for (const [name, rel] of [
      ["项目详情(唯一页)", "app/advisor/projects/[id]/page.tsx"],
    ]) {
      const code = stripComments(read(rel));
      assert.ok(/PROJECT_STATUS_LABEL/.test(code), `${name} 应有 PROJECT_STATUS_LABEL`);
      for (const [k, v] of [["active", "进行中"], ["paused", "暂停"], ["closed", "已关闭"], ["archived", "已归档"]]) {
        assert.ok(new RegExp(`${k}:\\s*"${v}"`).test(code), `${name} 应把 ${k} 映射成「${v}」`);
      }
    }
    const canonical = stripComments(read("app/advisor/projects/[id]/page.tsx"));
    assert.ok(
      !/<Tag[^>]*>\s*\{project\.status\}\s*<\/Tag>/.test(canonical),
      "项目详情页不得直接输出 project.status 原值",
    );
    const adminRedirect = stripComments(read("app/admin/projects/[id]/page.tsx"));
    assert.ok(/redirect\(`\/advisor\/projects\//.test(adminRedirect), "旧 admin 详情页应跳转到唯一详情页");
  });

  test("3) 本轮新文件不硬编码色值 / 无 emoji / 不新增 CSS 文件", () => {
    for (const rel of [OFFER_PAGE, OFFER_CREATE, OFFER_ACTIONS, IV_PAGE]) {
      const code = stripComments(read(rel));
      const hex = code.match(/#[0-9a-fA-F]{3,8}\b/g) || [];
      assert.deepEqual(hex, [], `${rel} 硬编码色值: ${hex.join(",")}`);
      const rgb = code.match(/\brgba?\(/g) || [];
      assert.deepEqual(rgb, [], `${rel} 硬编码 rgb/rgba`);
      const emoji = code.match(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu) || [];
      assert.deepEqual(emoji, [], `${rel} 含 emoji: ${emoji.join("")}`);
      assert.ok(!/import\s+["'][^"']+\.css["']/.test(code), `${rel} 不应 import CSS 文件`);
    }
  });
});
