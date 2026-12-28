// AI Hunter · 导航单一真值源 (S2 重构)
// 设计: 全站导航只在这一个文件维护, 每项用 roles 标记归属角色
//       AppShell 调 navForRoles(roles, primaryRole) 过滤生成侧栏, 加菜单只改这里
//
// 2026-12-19 (维护者: 侧栏太多了, 第一档+第二档合并):
//   一个账号多角色并集后原本 31 项 → 合并后 21 项:
//   1) 风险预警 → 并入 团队周报 (同页 /leader/report, 风险角标挂到团队周报)
//   2) 面试安排 → 并入 面试记录 (记录页页头/空态已有「安排面试」按钮直达 /interview/new)
//   3) LLM 管理 + AI 配置向导 + Skills 管理 → AI 配置 (页内三个 tab)
//   4) 经营总览 + 客户全景 + 战略决策 → 经营总览 (页内三个 tab)
//   5) 工作台 + 顾问工作台 → 工作台 (顾问默认落 /advisor, 其它角色落 /)
//   6) 推荐报告 + 推荐汇总 → 推荐 (页内两个 tab; 顾问/leader 默认报告页, boss/admin 默认汇总页)
//   7) 成员管理 + 用户管理 → 成员与用户 (leader → 团队视图, admin → 全站用户)
//   8) 我的 OKR + OKR 总览 → OKR (页内按角色默认 scope, 可切 mine/team/all)
//   9) 「AI 工具」分组只剩 Mapping → 取消空壳分组, Mapping 放回主菜单
//
// 2026-12-19 (维护者确认「按建议改, 不加分组标题」):
//   合并后主菜单按 猎头流程 → 团队管理 → 经营/财务 → 系统 重排, 见下方 items 注释。
//
// 收敛说明:
//   - "综合搜索"不下放侧栏 (维护者 2026-09-02 拍板), 搜索统一走顶栏 ⌘K

import type { Role } from "@/lib/data";

export interface NavItem {
  label: string;
  href: string;
  /**
   * 2026-12-19: 同一菜单项在一个账号多角色时, 按「主角色」落到不同首页/视图。
   * 例: 工作台 advisor→/advisor; 推荐 advisor/leader→/fcg-recommend;
   *     成员与用户 leader→/leader/members; OKR finance→/advisor/okr?scope=all。
   * AppShell 会把当前用户主角色作为 primaryRole 传进来。
   */
  hrefByRole?: Partial<Record<Role, string>>;
  /**
   * 角标计数来源 (2026-12-11)。
   *   原来这里是写死的字符串 ("28" / "3" / "3") ⇒ 生产清空数据后还显示 28。
   *   现在只声明"要哪个计数", 真实值由 AppShell 从 /api/nav-counts 取。
   */
  badgeKey?: "candidates" | "risks" | "security";
  roles: Role[];
}

export interface NavSection {
  section: string;
  items: NavItem[];
}

const ALL: Role[] = ["advisor", "leader", "boss", "admin", "finance"];

export const NAV_SECTIONS: NavSection[] = [
  {
    section: "主菜单",
    // 2026-12-14 (维护者): 「应该按照猎头流程来排序」。
    // 2026-12-19 (维护者): 合并重复入口 (31 → 21) 后, 再按「猎头流程 → 团队管理 → 经营/财务 → 系统」重排:
    //   1) 猎头流程: 工作台 → 我的客户 → 我的项目 → 公共人才库 → AI 寻源 → 候选人
    //                → 推荐 → 面试记录 → Offer 管理 → 入职跟进
    //   2) 团队管理: 团队 Pipeline → Mapping → 团队周报 → 成员与用户 → OKR
    //   3) 经营与财务: 经营总览 → 发票审批
    //   4) 系统: AI 配置 → 安全审计
    // 保持单列、不加分组标题 (维护者确认「按建议改, 不加分组标题」)。
    // 注意: 顺序是全局的, 纯 leader 角色看到的流程项 (公共人才库…) 会排在团队管理项之前。
    items: [
      // 工作台: 对所有角色可见; 顾问默认落 /advisor (原「顾问工作台」), 其它角色落 /。
      // (boss 的 /boss 仍由「经营总览」单独进入, 避免两个入口指向同一 href)
      { label: "工作台", href: "/", hrefByRole: { advisor: "/advisor" }, roles: ALL },

      // ---- 1. 猎头流程: 客户 → 项目 → 寻源 → 候选人 → 推荐 → 面试 → Offer → 入职跟进 ----
      { label: "我的客户", href: "/advisor/clients", roles: ["advisor"] },
      { label: "我的项目", href: "/advisor/projects", roles: ["advisor"] },
      // 2026-12-27 品聘 Pipeline 借鉴: 跨项目漏斗 (我的 Pipeline / 流程看板 / 团队漏斗)
      { label: "Pipeline", href: "/pipeline", roles: ALL },

      // 寻源 (去找人): 公共人才库是存量素材, AI 寻源是主动去捞
      { label: "公共人才库", href: "/advisor/public-pool", roles: ["advisor", "leader", "boss", "admin"] },
      { label: "AI 寻源", href: "/agent/source", roles: ["advisor", "leader"] },

      // 候选人 (找到的人)
      { label: "候选人", href: "/advisor/candidates", badgeKey: "candidates", roles: ["advisor"] },

      // 推荐 (推给客户): 2026-12-19 「推荐报告」+「推荐汇总」合并为「推荐」 ----
      // 顾问/leader 默认落到报告页 (/fcg-recommend), boss/admin 默认落到汇总看板 (/recommendations);
      // 两页顶部都有「推荐报告 / 推荐汇总」tab 可互切。
      {
        label: "推荐",
        href: "/recommendations",
        hrefByRole: { advisor: "/fcg-recommend", leader: "/fcg-recommend" },
        roles: ["advisor", "leader", "boss", "admin"],
      },

      // 面试 (客户面): 2026-12-19 「面试安排」并入「面试记录」 ----
      // 记录页 (/interviews) 页头与空态都有「安排面试」按钮直达 /interview/new
      { label: "面试记录", href: "/interviews", roles: ["advisor", "leader"] },
      // 2026-12-15: Offer 管理 —— 财务按 #6 隐私规则能看到全部 Offer
      { label: "Offer 管理", href: "/advisor/offers", roles: ["advisor", "leader", "finance"] },

      // 入职跟进 (成交后, 流程末环)
      { label: "入职跟进", href: "/post-hire", roles: ["advisor"] },

      // ---- 2. 团队管理: 团队 Pipeline → Mapping → 团队周报 → 成员与用户 → OKR ----
      // 团队 Pipeline (leader): 团队候选人在推盘子 + 待审核队列
      { label: "团队 Pipeline", href: "/leader", roles: ["leader"] },
      // Mapping: 跨项目 mapping 总览 (leader/boss/admin 看全局, 顾问看自己项目)
      { label: "Mapping", href: "/mapping", roles: ["advisor", "leader", "boss", "admin"] },
      // 2026-12-19: 「风险预警」并入「团队周报」(同一页面 /leader/report, 风险与改进区块就在页内)
      { label: "团队周报", href: "/leader/report", badgeKey: "risks", roles: ["leader"] },
      // 成员与用户: 2026-12-19 「成员管理」+「用户管理」合并 (leader → 团队视图, admin → 全站用户)
      {
        label: "成员与用户",
        href: "/admin",
        hrefByRole: { leader: "/leader/members" },
        roles: ["leader", "admin"],
      },
      // OKR: 2026-12-19 「我的 OKR」(advisor) + 「OKR 总览」(finance) 合并为一个入口 ----
      // 页面按角色默认 scope (advisor→mine, finance→all), 页内可切 我/团队/全员
      {
        label: "OKR",
        href: "/advisor/okr",
        hrefByRole: { finance: "/advisor/okr?scope=all" },
        roles: ["advisor", "finance"],
      },

      // ---- 3. 经营与财务 ----
      // boss 的经营视角: 客户全景 / 战略决策 作为经营总览页内 tab
      { label: "经营总览", href: "/boss", roles: ["boss"] },
      // finance
      { label: "发票审批", href: "/advisor/invoices", roles: ["finance"] },
      // 2026-12-28 报表优化: 报表中心 (总览 / 员工业务 / 项目统计 / 面试与 Offer / 财务 / 推荐)
      // 五角色都可进, 页内按角色给范围: admin/boss/finance 全量, leader 团队, 其余只看自己
      { label: "报表", href: "/reports", roles: ALL },

      // ---- 4. 系统管理 ----
      // admin: 2026-12-19 LLM 管理 + AI 配置向导 + Skills 管理 合并为「AI 配置」
      // 页内三个 tab: 模型与 Key / 配置向导 / Skills
      { label: "AI 配置", href: "/admin/llm-settings", roles: ["admin"] },
      { label: "安全审计", href: "/admin/security", badgeKey: "security", roles: ["admin"] },
    ],
  },
  {
    section: "个人",
    items: [
      { label: "通知中心", href: "/notifications", roles: ALL },
      { label: "设置", href: "/settings", roles: ALL },
    ],
  },
];

/** 取某菜单项在指定主角色下的落点 */
function resolveHref(item: NavItem, primaryRole?: Role): string {
  if (primaryRole && item.hrefByRole?.[primaryRole]) return item.hrefByRole[primaryRole]!;
  return item.href;
}

/** 按角色过滤出该角色的侧栏导航 (空 section 自动剔除) */
export function navForRole(role: Role): NavSection[] {
  return NAV_SECTIONS.map((sec) => ({
    section: sec.section,
    items: sec.items
      .filter((it) => it.roles.includes(role))
      .map((it) => ({ ...it, href: resolveHref(it, role) })),
  })).filter((sec) => sec.items.length > 0);
}

/** 一人多角色: 按角色并集生成侧栏 (同一 href 只保留第一次出现的项) */
export function navForRoles(roles: string[], primaryRole?: Role): NavSection[] {
  const roleSet = new Set(roles);
  // 主角色优先用调用方给的 (AppShell 传当前用户 User.role); 没传时退到角色列表第一个
  const primary =
    primaryRole && roleSet.has(primaryRole) ? primaryRole : (roles[0] as Role | undefined);
  const seenHrefs = new Set<string>();
  return NAV_SECTIONS.map((sec) => ({
    section: sec.section,
    items: sec.items
      .filter((it) => {
        if (!it.roles.some((r) => roleSet.has(r))) return false;
        const href = resolveHref(it, primary);
        if (seenHrefs.has(href)) return false;
        seenHrefs.add(href);
        return true;
      })
      .map((it) => ({ ...it, href: resolveHref(it, primary) })),
  })).filter((sec) => sec.items.length > 0);
}
