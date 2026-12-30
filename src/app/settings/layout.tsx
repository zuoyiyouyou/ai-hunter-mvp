"use client";

// AI Hunter · /settings 共享布局
// 左侧: 设置分类导航 (仅名称 + 必要的状态标识, 不放版本号/里程碑/其它产品名)
// 右侧: 子页面内容
//
// 启用:
//   /settings                    - 主页 (账号信息 + 快捷入口)
//   /settings/llm                - 模型 & Key
//   /settings/notifications      - 飞书通知开关
//   /settings/users              - 用户管理
//   /settings/company            - 公司信息
//   /settings/localization       - 本地化
//   /settings/theme              - 主题样式
//   /settings/params             - 系统参数 (行业/职能/职级/城市)
//   /settings/channel            - 招聘渠道
//   /settings/calendar           - 日历
//   /settings/email-templates    - 邮件模板
//   /settings/report-templates   - 报告模板
//   /settings/report             - 报表设置 (报表入口与统一统计口径)
// 已启用替代项:
//   BI 报表模块项 -> /reports; 业绩目标模块项 -> /reports/targets
// 未开放 (灰显):
//   /settings/teams positions roles groups
//   /settings/email notify sms template cheer droplet ai
//   /settings/mod-* (模块权限矩阵, 除已启用的 BI 报表 / 业绩目标)
//   /settings/market security custom

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";

type NavItem = {
  href: string;
  label: string;
  enabled: boolean;
  /** 悬停提示, 只写业务含义, 不出现版本号 / 里程碑编号 / 其它产品名 */
  hint?: string;
};

const SETTINGS_NAV: { group: string; items: NavItem[] }[] = [
  {
    group: "",
    items: [{ href: "/settings", label: "主页", enabled: true }],
  },
  {
    group: "模型与通知",
    items: [
      { href: "/admin/llm-settings", label: "模型 & Key", enabled: true, hint: "模型服务、访问密钥与配额" },
      { href: "/settings/notifications", label: "飞书通知", enabled: true, hint: "推送开关与通道测试" },
    ],
  },
  {
    group: "用户管理",
    items: [
      { href: "/admin", label: "用户", enabled: true, hint: "成员账号、角色与状态" },
      { href: "/settings/teams", label: "团队", enabled: false },
      { href: "/settings/positions", label: "职位", enabled: false },
      { href: "/settings/roles", label: "角色", enabled: false },
      { href: "/settings/groups", label: "用户组", enabled: false },
    ],
  },
  {
    group: "通用设置",
    items: [
      { href: "/settings/company", label: "公司信息", enabled: true, hint: "公司名称、标识与地址" },
      { href: "/settings/localization", label: "本地化", enabled: true, hint: "语言 / 日期 / 时间 / 财年" },
      { href: "/settings/theme", label: "主题样式", enabled: true, hint: "导航栏与侧栏配色、深色标识" },
      { href: "/settings/params", label: "系统参数", enabled: true, hint: "行业 / 职能 / 职级 / 城市" },
      { href: "/settings/channel", label: "招聘渠道", enabled: true, hint: "内置渠道与自定义渠道" },
      { href: "/settings/calendar", label: "日历", enabled: true, hint: "默认视图 / 任务提醒 / 共享" },
      { href: "/settings/email-templates", label: "邮件模板", enabled: true, hint: "推荐模板按场景与行业分类" },
      { href: "/settings/report-templates", label: "报告模板", enabled: true, hint: "推荐报告 Word 模板与占位符" },
      { href: "/settings/email", label: "邮件", enabled: false },
      { href: "/settings/notify", label: "通知", enabled: false },
      { href: "/settings/sms", label: "短信", enabled: false },
      { href: "/settings/template", label: "模板", enabled: false },
      { href: "/settings/cheer", label: "喜报", enabled: false },
      { href: "/settings/droplet", label: "小水滴", enabled: false },
      { href: "/settings/ai", label: "AI 兼容", enabled: false },
    ],
  },
  {
    group: "模块设置",
    items: [
      { href: "/settings/mod-talent", label: "人才", enabled: false },
      { href: "/settings/mod-client", label: "客户", enabled: false },
      { href: "/settings/mod-project", label: "项目", enabled: false },
      { href: "/settings/mod-pipeline", label: "Pipeline", enabled: false },
      { href: "/settings/mod-invoice", label: "发票", enabled: false },
      { href: "/settings/mod-contract", label: "合同", enabled: false },
      { href: "/settings/mod-note", label: "备注", enabled: false },
      { href: "/settings/mod-mail", label: "邮件", enabled: false },
      { href: "/reports", label: "BI 报表", enabled: true, hint: "报表中心 · 漏斗与月度趋势" },
      { href: "/reports/targets", label: "业绩目标", enabled: true, hint: "目标完成情况（接 OKR）" },
      { href: "/settings/mod-attach", label: "附件", enabled: false },
    ],
  },
  {
    group: "系统",
    items: [
      { href: "/settings/report", label: "报表设置", enabled: true, hint: "报表入口与统一统计口径" },
      { href: "/settings/market", label: "应用市场", enabled: false },
      { href: "/settings/security", label: "系统安全", enabled: false },
      { href: "/settings/custom", label: "自定义设置", enabled: false },
    ],
  },
  {
    group: "帮助",
    items: [
      { href: "/settings/feedback", label: "问题反馈", enabled: true, hint: "报告问题 · 复制诊断信息 · 去 GitHub 提 issue" },
    ],
  },
];

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? "";
  const router = useRouter();
  const [authChecked, setAuthChecked] = useState(false);

  useEffect(() => {
    // 客户端二次检查 (layout server 端已经 redirect 过了, 这里再 fetch 一次确保 cookie 有效)
    fetch("/api/auth/me", { credentials: "same-origin" })
      .then((r) => {
        if (r.status === 401) router.push("/login?from=" + encodeURIComponent(pathname));
        else setAuthChecked(true);
      })
      .catch(() => setAuthChecked(true));
  }, [pathname, router]);

  return (
    <div className="st-shell">
      <aside className="st-side">
        <nav className="st-nav" aria-label="设置导航">
          {SETTINGS_NAV.map((g, gi) => (
            <div key={gi} className="st-nav__group">
              {g.group && <div className="st-nav__group-title">{g.group}</div>}
              {g.items.map((it) => {
                const active = pathname === it.href;
                if (it.enabled) {
                  return (
                    <Link
                      key={it.href}
                      href={it.href}
                      className={`st-nav__item${active ? " is-active" : ""}`}
                      title={it.hint}
                      aria-current={active ? "page" : undefined}
                    >
                      <span className="st-nav__dot" aria-hidden="true" />
                      <span className="label">{it.label}</span>
                    </Link>
                  );
                }
                return (
                  <span
                    key={it.href}
                    className="st-nav__item is-disabled"
                    title={it.hint || "即将开放"}
                    aria-disabled="true"
                  >
                    <span className="st-nav__dot" aria-hidden="true" />
                    <span className="label">{it.label}</span>
                  </span>
                );
              })}
            </div>
          ))}
        </nav>
      </aside>
      <main className="st-main">{authChecked ? children : null}</main>
    </div>
  );
}
