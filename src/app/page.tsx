// AI Hunter · 根路由 (首页)
// 现状: 不是跳转页 —— 首页直接渲染工作台 Dashboard (组件自带样式, 见 components/Dashboard)。
// 2026-12-16: 问候语显示名从当前登录会话取 (原来固定默认 "维护者", 本地安装包的其他用户
//   登录后会显示错名字)。
import Dashboard from "@/components/Dashboard";
import HomeKpiStrip from "@/components/HomeKpiStrip";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getUserRoles } from "@/lib/user-roles";
import { navForRoles } from "@/components/nav-config";
import { pickQuickLinks } from "@/lib/dashboard";
import type { Role } from "@/lib/data";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const session = await getSessionFromCookiesAsync();

  // 2026-12-23: 首页快捷入口 = 侧栏主菜单常用项 (nav-config 单一真值源, 按角色解析 hrefByRole)
  //             + 简历录入两卡 (批量导入简历/录入简历, 排在 候选人 原位置; 候选人卡已删, 见 lib/dashboard.ts)
  let roles: string[] = [];
  if (session) {
    try {
      roles = await getUserRoles(session.id);
    } catch {
      roles = [session.role];
    }
  }
  if (!roles.length) roles = ["advisor"];
  const quickLinks = pickQuickLinks(navForRoles(roles, session?.role as Role | undefined));

  // 2026-12-28 品聘借鉴第 4 项: 首页顶部经营指标条 + 阶段快捷入口 + 顾问排行榜 (服务端组件, 按角色范围取数)
  return (
    <Dashboard
      userName={session?.name || "维护者"}
      quickLinks={quickLinks}
      topSlot={<HomeKpiStrip />}
    />
  );
}
