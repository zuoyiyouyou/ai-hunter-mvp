"use client";

// AI Hunter · 统一 AppShell (S2-S4 重构)
// - S2: 导航走 nav-config.ts 单一真值源 (navForRoles), 加菜单不再改多处
// - S3: 全角色唯一 Shell (WorkbuddyShell 已删), 小有上下文解析统一在此
// - S4: 2026-12-15 起侧栏按用户全部角色并集生成, 顶栏改为静态身份徽章 (不再手动切角色)

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, useEffect } from "react";
import { XiaoyouChat } from "./xiaoyou/XiaoyouChat";
import { UnifiedSearch } from "./UnifiedSearch";
import { navForRoles } from "./nav-config";
import { CURRENT_USER } from "@/lib/data-auth";
import { ROLE_LABEL, labelOf } from "@/lib/labels";
// 2026-12-30: 全局错误采集 — 供「设置 → 问题反馈」的诊断信息使用 (仅客户端)
import { installErrorCapture } from "@/lib/client-diagnostics";
import type { User } from "@/lib/data-types";
import type { Role } from "@/lib/data";

export function AppShell({
  children,
  session,
  roles,
}: {
  children: React.ReactNode;
  /** server 端解析好的 user, 透传给小有 */
  session?: User;
  /** 2026-12-15: 用户拥有的全部角色 (server 端从数据库解析); 缺省回落到主角色 */
  roles?: string[];
}) {
  const pathname = usePathname() ?? "";
  // session 由 layout/page 注入 (server 端 getSession)
  // 没传则 fallback 到 CURRENT_USER (兼容老页面)
  const currentUser: User = session ?? CURRENT_USER;
  // 2026-12-15: 侧栏按「用户拥有的全部角色并集」生成, 不再按 URL 路径猜角色
  const activeRoles = roles && roles.length > 0 ? roles : [currentUser.role];
  // 2026-12-19: 多角色并集菜单里, 合并项 (工作台/推荐/成员与用户/OKR) 按「主角色」决定落点
  const nav = navForRoles(activeRoles, currentUser.role as Role);
  // 2026-12-11: 删掉 isLogin 分支 —— "/" 以前在这里被当成登录页特殊处理,
  //   于是首页工作台整页无侧栏无顶栏 (进得去出不来)。现在 "/" 照常套壳。

  const [drawerOpen, setDrawerOpen] = useState(false);
  // 2026-12-11: 侧栏角标改成**真实计数** (原来写死 "28" / "3" / "3")
  const [counts, setCounts] = useState<Record<string, number>>({});

  // 2026-12-30: 挂载一次全局错误采集 (window error / unhandledrejection / 失败的接口请求)
  useEffect(() => {
    installErrorCapture();
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/nav-counts", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        if (cancelled) return;
        setCounts({
          candidates: d.candidates ?? 0,
          risks: d.risks ?? 0,
          security: d.security ?? 0,
        });
      })
      .catch(() => {
        /* 拿不到就不显示角标, 不编数字 */
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setDrawerOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 路径变化自动关闭移动端 drawer
  useEffect(() => { setDrawerOpen(false); }, [pathname]);

  // 小有上下文: 从 URL 解析候选人/项目 ID (全角色统一注入)
  let contextCandidateId: string | undefined;
  let contextProjectId: string | undefined;
  const candMatch = pathname.match(/^\/advisor\/candidates\/([^\/?]+)/);
  if (candMatch) contextCandidateId = candMatch[1];
  const projMatch = pathname.match(/^\/advisor\/projects\/([^\/?]+)/);
  if (projMatch) contextProjectId = projMatch[1];

  const SidebarContent = () => (
    <>
      {/* 2026-12-11: brand 区改成可点 —— 任何页面点左上角"左宜右有"即回工作台("/")。
          以前是纯 div, 整站没有任何"回首页"的路径。 */}
      <Link href="/" className="h-sidebar-brand" aria-label="返回工作台">
        {/* 2026-12-18 (维护者): 网页 logo 还是旧的蓝底「H」方块 —— 换成与登录页 / favicon /
            应用图标一致的品牌符号 (轴对称双三角: 左实心「宜」/ 右描边「有」) */}
        <div
          className="uim-as-logo"
          aria-hidden="true"
        >
          <svg viewBox="0 0 64 64" width="14" height="14" focusable="false" className="uim-as-logo-svg">
            <path d="M11 13 L32 32 L11 51 Z" fill="currentColor" />
            <path d="M53 13 L32 32 L53 51 Z" fill="none" stroke="currentColor" strokeWidth={8} strokeLinejoin="round" />
          </svg>
        </div>
        <div>
          <div className="uim-as-brand-title">左宜右有</div>
          <div className="uim-as-brand-sub">AI Hunter</div>
        </div>
      </Link>
      <nav className="h-sidebar-nav" role="navigation" aria-label="主导航">
        {nav.map((sec, i) => (
          <div key={i}>
            <div className="h-sidebar-section">{sec.section}</div>
            {sec.items.map((it, j) => {
              // href 可能带 ?scope=all 这类查询串, 高亮只看路径部分
              const active = pathname === it.href.split("?")[0];
              return (
                <Link
                  key={j}
                  href={it.href}
                  className="h-sidebar-item"
                  data-active={active ? "true" : undefined}
                  aria-current={active ? "page" : undefined}
                >
                  {it.label}
                  {(() => {
                    const n = it.badgeKey ? counts[it.badgeKey] : undefined;
                    if (n == null) return null;
                    // 2026-12-11 (维护者): 真实值是 0 就显示 0, 不要"没有就藏起来" ——
                    //   角标藏起来会让人以为功能坏了; 显示 0 才是如实。
                    return (
                      <span
                        className={`h-sidebar-badge${n === 0 ? " h-sidebar-badge--zero" : ""}`}
                        aria-label={`${n} 项`}
                      >
                        {n > 99 ? "99+" : n}
                      </span>
                    );
                  })()}
                </Link>
              );
            })}
          </div>
        ))}
      </nav>
      <div className="h-sidebar-user">
        <div className="uim-as-userrow">
          <div className="h-avatar uim-as-useravatar" aria-hidden="true">{currentUser.initials}</div>
          <div className="uim-as-usermeta">
            <b className="uim-as-username">{currentUser.name}</b>
            <br />
            <small className="uim-as-userrole">{labelOf(ROLE_LABEL, currentUser.role)}</small>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <div className="h-app">
      {/* 移动端 backdrop */}
      {drawerOpen && <div className="h-drawer-backdrop" onClick={() => setDrawerOpen(false)} aria-hidden="true" />}
      <aside className={`h-sidebar ${drawerOpen ? "is-drawer-open" : ""}`} role="complementary" aria-label="侧边栏">
        <SidebarContent />
      </aside>

      <div className="h-main">
        <header className="h-topbar" role="banner">
          <button
            className="h-hamburger"
            onClick={() => setDrawerOpen((v) => !v)}
            aria-label={drawerOpen ? "关闭侧边栏" : "打开侧边栏"}
            aria-expanded={drawerOpen}
          >
            {/* v2 (2026-11-26): 用 SVG 取代 ☰ / × 文字字符 —— 字形随系统字体变化, 渲染不一致 */}
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              {drawerOpen ? (
                <>
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </>
              ) : (
                <>
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </>
              )}
            </svg>
          </button>
          {/* 顶部统一搜索栏 (唯一搜索入口, ⌘K) */}
          <UnifiedSearch />
          <div className="h-topbar-actions">
            {/* 小有 AI 助手: 右下角浮动按钮 (XiaoyouChat 自带), 顶栏不再重复放按钮 */}
            <Link href="/notifications" className="h-icon-btn" aria-label="通知">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.7 21a2 2 0 0 1-3.4 0" />
              </svg>
            </Link>
            {/* 2026-12-15: 静态身份徽章 (一人一套菜单, 不再手动切换角色) */}
            <div
              className="cmp-rs-trigger uim-as-trigger-static"
              title={`拥有角色：${activeRoles.map((r) => labelOf(ROLE_LABEL, r)).join(" / ")}`}
            >
              <span aria-hidden="true" className="cmp-rs-avatar">{currentUser.name.slice(0, 1)}</span>
              <span className="cmp-rs-name">{currentUser.name}</span>
              <span aria-hidden="true" className="cmp-rs-badge">{labelOf(ROLE_LABEL, currentUser.role)}</span>
            </div>
          </div>
        </header>
        <main className="h-page" id="main-content">{children}</main>
      </div>

      {/* 小有 Copilot (全角色统一, 自带浮动按钮; 真实流式 + tool call + 图片 OCR + 上下文注入) */}
      {currentUser?.id && (
        <XiaoyouChat
          userId={currentUser.id}
          candidateId={contextCandidateId}
          projectId={contextProjectId}
          currentPath={pathname}
        />
      )}
    </div>
  );
}
