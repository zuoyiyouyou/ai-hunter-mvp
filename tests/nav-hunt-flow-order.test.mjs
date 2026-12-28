// 侧栏导航 · 猎头流程顺序 + 2026-12-19 菜单合并 回归测试
//
// 起因 1 (2026-12-14): 维护者「应该按照猎头流程来排序」——
//   顾问路径: 客户 → 项目 → 寻源 → 候选人 → 推荐 → 面试 → Offer → 入职跟进
//
// 起因 2 (2026-12-19): 维护者看侧栏截图「这里是不是太多了」——
//   他的账号同时有 advisor/leader/boss/admin/finance 五个角色, 并集把 5 套菜单全铺开 (31 项)。
//   确认方案: 第一档 + 第二档全部合并, 并集 31 → 21 项:
//     1) 风险预警 → 并入 团队周报 (同页 /leader/report; 风险角标挂团队周报)
//     2) 面试安排 → 并入 面试记录 (记录页已有「安排面试」按钮)
//     3) LLM 管理 + AI 配置向导 + Skills 管理 → AI 配置 (页内 3 tab)
//     4) 经营总览 + 客户全景 + 战略决策 → 经营总览 (页内 3 tab)
//     5) 工作台 + 顾问工作台 → 工作台 (advisor 落 /advisor, 其它落 /)
//     6) 推荐报告 + 推荐汇总 → 推荐 (advisor/leader 落 /fcg-recommend, boss/admin 落 /recommendations; 页内 2 tab)
//     7) 成员管理 + 用户管理 → 成员与用户 (leader 落 /leader/members, admin 落 /admin)
//     8) 我的 OKR + OKR 总览 → OKR (finance 落 /advisor/okr?scope=all)
//     9) 只剩 Mapping 的「AI 工具」分组取消, Mapping 放回主菜单
//
// 本文件锁:
//   A) 顾问路径仍按猎头流程顺序;
//   B) 五个角色可见入口集合 = 合并后基线 (零丢失/零多余/零重复);
//   C) 合并项不再作为独立菜单项出现, 且 hrefByRole 按主角色落对地方;
//   D) 被合并页面都有页内切换 tab (NavTabs + 各自 tabs 常量);
//   E) 分组结构 = 主菜单 / 个人 两组 (无空壳「AI 工具」组);
//   F) 2026-12-19 重排后: 主菜单 = 猎头流程 → 团队管理 → 经营/财务 → 系统, 仍单列不加分组标题。
//
// 运行: node --test tests/nav-hunt-flow-order.test.mjs

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getJiti, PROJECT_ROOT } from "./_jiti-helper.mjs";
import path from "node:path";

const jiti = getJiti();
const { navForRole, navForRoles, NAV_SECTIONS } = jiti(path.join(PROJECT_ROOT, "src/components/nav-config.ts"));

const R = path.join(PROJECT_ROOT, "src");
const read = (rel) => readFileSync(path.join(R, rel), "utf8");

/** 把某角色实际看到的菜单拍平成一条从上到下的点击路径 */
function pathOf(role) {
  return navForRole(role).flatMap((s) => s.items.map((i) => i.label));
}

/** 2026-12-19 合并 + 重排后的各角色可见项顺序 (猎头流程 → 团队管理 → 经营/财务 → 系统) */
const BASELINE = {
  advisor: [
    "工作台", "我的客户", "我的项目", "Pipeline", "公共人才库", "AI 寻源", "候选人",
    "推荐", "面试记录", "Offer 管理", "入职跟进", "Mapping", "OKR", "报表",
    "通知中心", "设置",
  ],
  leader: [
    "工作台", "Pipeline", "公共人才库", "AI 寻源", "推荐", "面试记录", "Offer 管理",
    "团队 Pipeline", "Mapping", "团队周报", "成员与用户", "报表", "通知中心", "设置",
  ],
  boss: ["工作台", "Pipeline", "公共人才库", "推荐", "Mapping", "经营总览", "报表", "通知中心", "设置"],
  admin: [
    "工作台", "Pipeline", "公共人才库", "推荐", "Mapping", "成员与用户", "报表", "AI 配置", "安全审计",
    "通知中心", "设置",
  ],
  finance: ["工作台", "Pipeline", "Offer 管理", "OKR", "发票审批", "报表", "通知中心", "设置"],
};

describe("侧栏导航 · 猎头流程排序 (2026-12-14 锁定, 2026-12-19 合并后仍成立)", () => {
  test("顾问路径按猎头流程排: 客户→项目→寻源→候选人→推荐→面试→入职跟进", () => {
    const p = pathOf("advisor");
    const want = [
      "我的客户", "我的项目",
      "公共人才库", "AI 寻源", "候选人",
      "推荐", "面试记录", "入职跟进",
    ];
    // 逐个断言相对先后 (位置比较, 不锁死其他项)
    const idx = want.map((label) => {
      const i = p.indexOf(label);
      assert.notEqual(i, -1, `顾问菜单里应仍有「${label}」, 实际: ${p.join(" → ")}`);
      return i;
    });
    for (let i = 1; i < idx.length; i++) {
      assert.ok(
        idx[i] > idx[i - 1],
        `「${want[i]}」应排在「${want[i - 1]}」之后, 实际位置 ${idx[i]} vs ${idx[i - 1]}；整条: ${p.join(" → ")}`,
      );
    }
  });

  test("「入职跟进」在顾问菜单里是流程末环 (排在面试记录之后)", () => {
    const p = pathOf("advisor");
    assert.ok(
      p.indexOf("入职跟进") > p.indexOf("面试记录"),
      `入职跟进应排在面试记录之后, 实际: ${p.join(" → ")}`,
    );
  });

  test("流程环节 (寻源/推荐/面试) 都在主菜单里, 不再有「AI 工具」分组", () => {
    const advisor = navForRole("advisor");
    const main = advisor.find((s) => s.section === "主菜单");
    assert.ok(main, "应有「主菜单」分组");
    for (const label of ["AI 寻源", "推荐", "面试记录"]) {
      assert.ok(
        main.items.some((i) => i.label === label),
        `「${label}」是流程环节, 应在主菜单里`,
      );
    }
    assert.ok(!advisor.find((s) => s.section === "AI 工具"), "只剩 Mapping 的空壳「AI 工具」分组应已取消");
    assert.ok(main.items.some((i) => i.label === "Mapping"), "Mapping 应放回主菜单");
  });

  test("五个角色可见入口集合 = 2026-12-19 合并后基线 (零丢失/零多余/零重复)", () => {
    for (const role of Object.keys(BASELINE)) {
      const now = pathOf(role);
      const before = BASELINE[role];
      const missing = before.filter((x) => !now.includes(x));
      const added = now.filter((x) => !before.includes(x));
      const dup = now.filter((x, i) => now.indexOf(x) !== i);
      assert.deepEqual(missing, [], `[${role}] 丢了入口: ${missing.join(",")}`);
      assert.deepEqual(added, [], `[${role}] 多了入口: ${added.join(",")}`);
      assert.deepEqual(dup, [], `[${role}] 出现重复项: ${dup.join(",")}`);
      assert.equal(now.length, before.length, `[${role}] 可见项数量应等于合并后基线`);
    }
  });

  test("五角色并集 (维护者账号) 从 31 项收敛到 21 项 + 报表入口 + 2026-12-27 Pipeline 入口 = 23 项, 无重复 href", () => {
    const mod = jiti(path.join(PROJECT_ROOT, "src/components/nav-config.ts"));
    const secs = mod.navForRoles(["advisor", "leader", "boss", "admin", "finance"], "admin");
    const items = secs.flatMap((s) => s.items);
    assert.equal(items.length, 23, `并集应为 23 项, 实际 ${items.length}: ${items.map((i) => i.label).join(" → ")}`);
    const hrefs = items.map((i) => i.href);
    assert.equal(new Set(hrefs).size, hrefs.length, "并集结果不应出现重复 href");
  });

  test("合并掉的旧入口不再作为菜单项出现", () => {
    const allLabels = NAV_SECTIONS.flatMap((s) => s.items.map((i) => i.label));
    for (const gone of [
      "顾问工作台", "风险预警", "面试安排", "推荐报告", "推荐汇总",
      "客户全景", "战略决策", "成员管理", "用户管理", "我的 OKR", "OKR 总览",
      "LLM 管理", "AI 配置向导", "Skills 管理",
    ]) {
      assert.ok(!allLabels.includes(gone), `合并后不应再有独立菜单项「${gone}」`);
    }
    for (const kept of ["成员与用户", "推荐", "OKR", "经营总览", "AI 配置", "团队周报", "面试记录"]) {
      assert.ok(allLabels.includes(kept), `应有合并后的入口「${kept}」`);
    }
  });

  test("风险角标挂在 团队周报 上 (原 风险预警 的 badgeKey 不丢)", () => {
    const all = NAV_SECTIONS.flatMap((s) => s.items);
    const weekly = all.find((i) => i.label === "团队周报");
    assert.ok(weekly, "应有「团队周报」");
    assert.equal(weekly.badgeKey, "risks", "风险预警并入后, 风险角标应挂在团队周报上");
    assert.ok(!all.some((i) => i.label === "风险预警"), "不应再有独立「风险预警」");
  });

  test("hrefByRole: 合并项按主角色落到对应首页/视图", () => {
    const hrefOf = (role, label) => {
      const hit = navForRole(role).flatMap((s) => s.items).find((i) => i.label === label);
      assert.ok(hit, `[${role}] 应能看到「${label}」`);
      return hit.href;
    };
    // 工作台: 顾问落 /advisor (原顾问工作台), 其它角色落 / (boss 的 /boss 由 经营总览 单独进入)
    assert.equal(hrefOf("advisor", "工作台"), "/advisor");
    assert.equal(hrefOf("leader", "工作台"), "/");
    assert.equal(hrefOf("boss", "工作台"), "/");
    // 推荐: 顾问/leader 落报告页, boss/admin 落汇总页
    assert.equal(hrefOf("advisor", "推荐"), "/fcg-recommend");
    assert.equal(hrefOf("leader", "推荐"), "/fcg-recommend");
    assert.equal(hrefOf("boss", "推荐"), "/recommendations");
    assert.equal(hrefOf("admin", "推荐"), "/recommendations");
    // 成员与用户: leader 落团队视图, admin 落全站用户
    assert.equal(hrefOf("leader", "成员与用户"), "/leader/members");
    assert.equal(hrefOf("admin", "成员与用户"), "/admin");
    // OKR: advisor 默认 /advisor/okr, finance 落全员 scope
    assert.equal(hrefOf("advisor", "OKR"), "/advisor/okr");
    assert.equal(hrefOf("finance", "OKR"), "/advisor/okr?scope=all");
    // 多角色并集: 以主角色为准 (维护者主角色 admin → 工作台 /、推荐 /recommendations)
    const union = navForRoles(["advisor", "leader", "boss", "admin", "finance"], "admin").flatMap((s) => s.items);
    assert.equal(union.filter((i) => i.label === "工作台").length, 1, "并集里工作台只应有一项");
    assert.equal(union.find((i) => i.label === "工作台").href, "/");
    assert.equal(union.find((i) => i.label === "推荐").href, "/recommendations");
    assert.equal(union.find((i) => i.label === "成员与用户").href, "/admin");
    // 单角色 navForRoles 与 navForRole 一致
    assert.deepEqual(
      navForRoles(["advisor"]).flatMap((s) => s.items.map((i) => i.label)),
      navForRole("advisor").flatMap((s) => s.items.map((i) => i.label)),
      "单角色时 navForRoles 应与 navForRole 一致",
    );
  });

  test("2026-12-19 重排: 主菜单 = 猎头流程 → 团队管理 → 经营/财务 → 系统 (并集 19 项顺序锁定)", () => {
    const secs = navForRoles(["advisor", "leader", "boss", "admin", "finance"], "admin");
    const main = secs.find((s) => s.section === "主菜单");
    assert.ok(main, "应有主菜单分组");
    const labels = main.items.map((i) => i.label);
    assert.deepEqual(
      labels,
      [
        "工作台",
        "我的客户", "我的项目", "Pipeline",
        "公共人才库", "AI 寻源", "候选人",
        "推荐", "面试记录", "Offer 管理", "入职跟进",
        "团队 Pipeline", "Mapping", "团队周报", "成员与用户", "OKR",
        "经营总览", "发票审批", "报表",
        "AI 配置", "安全审计",
      ],
      "主菜单顺序应为 猎头流程 → 团队管理 → 经营/财务 → 系统",
    );
    const flow = ["我的客户", "我的项目", "Pipeline", "公共人才库", "AI 寻源", "候选人", "推荐", "面试记录", "Offer 管理", "入职跟进"];
    const team = ["团队 Pipeline", "Mapping", "团队周报", "成员与用户", "OKR"];
    const lastFlow = Math.max(...flow.map((x) => labels.indexOf(x)));
    const firstTeam = Math.min(...team.map((x) => labels.indexOf(x)));
    assert.ok(lastFlow < firstTeam, `流程项应全部排在团队管理之前, lastFlow=${lastFlow}, firstTeam=${firstTeam}`);
    assert.deepEqual(labels.filter((x) => team.includes(x)), team, "团队管理内部顺序应为 团队 Pipeline → Mapping → 团队周报 → 成员与用户 → OKR");
    // 经营/财务在团队管理之后, 系统在最后
    assert.ok(labels.indexOf("经营总览") > labels.indexOf("OKR"), "经营总览应排在团队管理之后");
    assert.ok(labels.indexOf("发票审批") > labels.indexOf("经营总览"), "发票审批应排在经营总览之后");
    assert.ok(labels.indexOf("AI 配置") > labels.indexOf("发票审批"), "AI 配置应排在经营/财务之后");
    assert.ok(labels.indexOf("安全审计") > labels.indexOf("AI 配置"), "安全审计应排在 AI 配置之后");
  });

  test("各角色菜单顺序与基线完全一致 (顺序锁定, 不只是集合)", () => {
    for (const role of Object.keys(BASELINE)) {
      assert.deepEqual(pathOf(role), BASELINE[role], `[${role}] 菜单顺序应与基线一致`);
    }
    assert.deepEqual(NAV_SECTIONS.map((s) => s.section), ["主菜单", "个人"], "仍保持单列两组, 不加分组标题");
  });

  test("分组结构: 主菜单 / 个人 两组", () => {
    assert.deepEqual(
      NAV_SECTIONS.map((s) => s.section),
      ["主菜单", "个人"],
      "取消「AI 工具」空壳分组后应只剩主菜单与个人两组",
    );
  });

  test("关键入口 href 与角色可见性锁定", () => {
    const all = NAV_SECTIONS.flatMap((s) => s.items);
    const find = (label, roles) => {
      const hits = all.filter((i) => i.label === label && JSON.stringify(i.roles) === JSON.stringify(roles));
      assert.equal(hits.length, 1, `「${label}」roles=${roles} 应恰好一条`);
      return hits[0].href;
    };
    assert.equal(find("我的客户", ["advisor"]), "/advisor/clients");
    assert.equal(find("我的项目", ["advisor"]), "/advisor/projects");
    assert.equal(find("Pipeline", ["advisor", "leader", "boss", "admin", "finance"]), "/pipeline");
    assert.equal(find("公共人才库", ["advisor", "leader", "boss", "admin"]), "/advisor/public-pool");
    assert.equal(find("AI 寻源", ["advisor", "leader"]), "/agent/source");
    assert.equal(find("候选人", ["advisor"]), "/advisor/candidates");
    assert.equal(find("推荐", ["advisor", "leader", "boss", "admin"]), "/recommendations");
    assert.equal(find("面试记录", ["advisor", "leader"]), "/interviews");
    assert.equal(find("入职跟进", ["advisor"]), "/post-hire");
    assert.equal(find("Mapping", ["advisor", "leader", "boss", "admin"]), "/mapping");
    assert.equal(find("报表", ["advisor", "leader", "boss", "admin", "finance"]), "/reports");
    assert.equal(find("AI 配置", ["admin"]), "/admin/llm-settings");
    assert.equal(find("成员与用户", ["leader", "admin"]), "/admin");
  });

  test("被合并页面都有页内切换 tab (NavTabs + 各自 tabs)", () => {
    const navTabs = read("components/NavTabs.tsx");
    for (const key of ["RECOMMEND_TABS", "AI_CONFIG_TABS", "BOSS_TABS", "export function NavTabs"]) {
      assert.ok(navTabs.includes(key), `NavTabs.tsx 应导出 ${key}`);
    }
    // 推荐: 2 页都有 NavTabs
    for (const [rel, active] of [
      ["app/fcg-recommend/page.tsx", 'active="report"'],
      ["app/recommendations/page.tsx", 'active="summary"'],
    ]) {
      const src = read(rel);
      assert.ok(src.includes("NavTabs") && src.includes("RECOMMEND_TABS"), `${rel} 应挂推荐切换 tab`);
      assert.ok(src.includes(active), `${rel} tab active 应为 ${active}`);
    }
    // AI 配置: 3 页
    for (const [rel, active] of [
      ["app/admin/llm-settings/page.tsx", 'active="llm"'],
      ["app/admin/ai-wizard/page.tsx", 'active="wizard"'],
      ["app/admin/skills/page.tsx", 'active="skills"'],
    ]) {
      const src = read(rel);
      assert.ok(src.includes("NavTabs") && src.includes("AI_CONFIG_TABS"), `${rel} 应挂 AI 配置切换 tab`);
      assert.ok(src.includes(active), `${rel} tab active 应为 ${active}`);
    }
    // 经营总览: 3 页
    for (const [rel, active] of [
      ["app/boss/page.tsx", 'active="overview"'],
      ["app/boss/clients/page.tsx", 'active="clients"'],
      ["app/boss/strategy/page.tsx", 'active="strategy"'],
    ]) {
      const src = read(rel);
      assert.ok(src.includes("NavTabs") && src.includes("BOSS_TABS"), `${rel} 应挂经营总览切换 tab`);
      assert.ok(src.includes(active), `${rel} tab active 应为 ${active}`);
    }
  });
});
