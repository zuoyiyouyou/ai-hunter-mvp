// AI Hunter · 页内子导航 tabs (2026-12-19 菜单合并配套)
//
// 背景: 侧栏把同类的多个页面合并成一个入口后 (推荐 / AI 配置 / 经营总览),
// 被并入的页面仍保留原 URL, 靠页面顶部的 tab 互相切换。
// 复用设计系统 Tabs, 配色/激活态走 ds-tabs token, 不新增 CSS。

import Link from "next/link";
import { Tabs } from "@/components/ds";

export interface NavTabItem {
  key: string;
  label: string;
  href: string;
}

export function NavTabs({
  items,
  active,
  className = "",
}: {
  items: NavTabItem[];
  active: string;
  className?: string;
}) {
  return (
    <Tabs
      active={active}
      className={className}
      items={items.map(({ key, label }) => ({ key, label }))}
      render={(item) => {
        const href = items.find((x) => x.key === item.key)?.href || "#";
        return (
          <Link
            href={href}
            className="adv-tab-link"
            aria-current={active === item.key ? "page" : undefined}
          >
            {item.label}
          </Link>
        );
      }}
    />
  );
}

export const RECOMMEND_TABS: NavTabItem[] = [
  { key: "report", label: "推荐报告", href: "/fcg-recommend" },
  { key: "summary", label: "推荐汇总", href: "/recommendations" },
];

export const AI_CONFIG_TABS: NavTabItem[] = [
  { key: "llm", label: "模型与 Key", href: "/admin/llm-settings" },
  { key: "wizard", label: "配置向导", href: "/admin/ai-wizard" },
  { key: "skills", label: "Skills", href: "/admin/skills" },
];

// 2026-12-28 报表优化: 报表中心 6 页互切 (侧栏一级入口「报表」→ /reports)
export const REPORT_TABS: NavTabItem[] = [
  { key: "overview", label: "报表总览", href: "/reports" },
  { key: "team", label: "员工业务统计", href: "/reports/team" },
  { key: "projects", label: "项目统计", href: "/reports/projects" },
  { key: "hiring", label: "面试与 Offer", href: "/reports/hiring" },
  { key: "finance", label: "财务汇总", href: "/reports/finance" },
  { key: "recommend", label: "推荐统计", href: "/reports/recommend" },
  { key: "forecast", label: "业绩预测", href: "/reports/forecast" },
  { key: "clients", label: "客户业绩", href: "/reports/clients" },
  { key: "targets", label: "目标完成", href: "/reports/targets" },
  // 2026-12-28 品聘借鉴: 人才分布 / 效率分析 / 淘汰与拒接 / 备注统计
  { key: "talent", label: "人才分布", href: "/reports/talent" },
  { key: "efficiency", label: "效率分析", href: "/reports/efficiency" },
  { key: "outcome", label: "淘汰与拒接", href: "/reports/outcome" },
  { key: "notes", label: "备注统计", href: "/reports/notes" },
];

// 2026-12-27 品聘 Pipeline 借鉴: Pipeline 中心三个视图
export const PIPELINE_TABS: NavTabItem[] = [
  { key: "list", label: "我的 Pipeline", href: "/pipeline" },
  { key: "board", label: "流程看板", href: "/pipeline?view=board" },
  { key: "team", label: "团队漏斗", href: "/pipeline?view=team" },
];

export const BOSS_TABS: NavTabItem[] = [
  { key: "overview", label: "经营总览", href: "/boss" },
  { key: "clients", label: "客户全景", href: "/boss/clients" },
  { key: "strategy", label: "战略决策", href: "/boss/strategy" },
];
