"use client";

// AI Hunter · Role Switcher 角色切换器
//
// 设计:
//   - 触发器: 头像 + 姓名 + 当前角色徽章 (浅底深字)
//   - 下拉: 5 个 role 选项 (从 /api/auth/me 拿 userRoles), 标 activeRole 高亮
//   - 切中: 调 /api/me/switch-role → 写 cookie → router.refresh()
//
// 多角色数据流:
//   - mount 时 GET /api/auth/me → 拿 { userRoles: string[], activeRole }
//   - 切换时 POST /api/me/switch-role { role }
//   - 失败 (403 没声明该 role) → 显示错误, 不切
//
// 注意:
//   - 客户端从 /api/auth/me 拿 userRoles, 避免重复 props 传递

import { useRouter, usePathname } from "next/navigation";
import { useState, useRef, useEffect } from "react";
import type { User, Role } from "@/lib/data-types";

import { Icon } from "@/components/ui/Icon";

// 角色靠文字标签区分, 不再各占一种色相; 头像统一用强调色
const ROLE_META: Record<Role, { short: string; sub: string; path: string }> = {
  advisor: { short: "顾问", sub: "找简历 / 录简历 / 沟通 / 推人", path: "/advisor" },
  leader:  { short: "Leader", sub: "管项目 / 看团队业绩 / 排任务", path: "/leader" },
  boss:    { short: "Boss", sub: "看全局 / 战略决策 / 客户关系", path: "/boss" },
  admin:   { short: "Admin", sub: "配置权限 / AI 工具 / 安全审计", path: "/admin" },
  finance: { short: "财务", sub: "审批发票 / 看客户财务 / Offer 锁定", path: "/advisor/invoices" },
};

const ALL_ROLES: Role[] = ["advisor", "leader", "boss", "admin", "finance"];

export interface RoleSwitcherProps {
  currentUser: User;
  /** 当前 path, 用于给每个选项"切完跳哪"提示 */
  currentPath?: string;
}

export function RoleSwitcher({ currentUser, currentPath }: RoleSwitcherProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState<string | null>(null);
  const [userRoles, setUserRoles] = useState<string[]>([]); // 从 /api/auth/me 拿
  const [activeRole, setActiveRole] = useState<string>(currentUser.role); // 当前 activeRole
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/me", { credentials: "include" })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (Array.isArray(data?.userRoles)) {
          setUserRoles(data.userRoles);
        }
        if (typeof data?.activeRole === "string") {
          setActiveRole(data.activeRole);
        }
      })
      .catch(() => {
        // fallback: 用 ALL_ROLES (容错)
        setUserRoles(ALL_ROLES as string[]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (switching && currentPath && pathname !== currentPath) {
      setSwitching(null);
    }
  }, [pathname, switching, currentPath]);

  // 点外面关闭
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // ESC 关
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  /**
   * 切角色走 /api/me/switch-role
   */
  const handleSwitch = async (role: Role) => {
    setSwitching(role);
    setOpen(false);
    setError(null);

    // 1. 调 API 写 cookie + 校验 user 拥有该 role
    try {
      const res = await fetch("/api/me/switch-role", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        const msg = data?.message || `切换失败 (HTTP ${res.status})`;
        setError(msg);
        setSwitching(null);
        return;
      }
      // 2. 更新本地 activeRole (让触发器 badge 立刻刷新)
      if (typeof data.activeRole === "string") {
        setActiveRole(data.activeRole);
      }
      if (Array.isArray(data.userRoles)) {
        setUserRoles(data.userRoles);
      }
    } catch (e) {
      console.warn("[RoleSwitcher] /api/me/switch-role failed:", e);
      setError("切换请求失败, 请重试");
      setSwitching(null);
      return;
    }

    // 3. 200ms loading 反馈
    await new Promise((r) => setTimeout(r, 200));

    // 4. 跳转新角色默认页 + 强制刷新 (拉新 server session, 触发所有 server component 重新拿 activeRole)
    const target = ROLE_META[role].path;
    if (currentPath && !currentPath.startsWith(target)) {
      try {
        await router.push(target);
      } catch (e) {
        console.warn("[RoleSwitcher] router.push failed, fallback location.href:", e);
        window.location.href = target;
      }
    } else {
      try {
        await router.refresh();
      } catch (e) {
        console.warn("[RoleSwitcher] router.refresh failed, fallback location.reload:", e);
        window.location.reload();
      }
    }

    setTimeout(() => setSwitching(null), 5000);
  };

  const currentMeta = ROLE_META[activeRole as Role] ?? ROLE_META[currentUser.role];
  const initials = currentUser.initials ?? currentUser.name.charAt(0);

  return (
    <div ref={containerRef} className="uim-rs-root">
      {/* 触发器: 头像 + 姓名 + activeRole badge */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="切换角色"
        aria-haspopup="listbox"
        aria-expanded={open}
        className="cmp-rs-trigger"
      >
        <span aria-hidden="true" className="cmp-rs-avatar">
          {initials}
        </span>
        <span className="cmp-rs-name">{currentUser.name}</span>
        <span aria-hidden="true" className="cmp-rs-badge">
          {currentMeta.short}
        </span>
        <span aria-hidden="true" className={`cmp-rs-caret ${open ? "cmp-rs-caret--open" : ""}`}>
          <Icon name="chevron-down" size={12} />
        </span>
      </button>

      {/* 下拉面板 */}
      {open && (
        <div role="listbox" aria-label="选择角色" className="cmp-rs-panel">
          <div className="cmp-rs-paneltitle">切换为 (一人多角色)</div>

          {error && (
            <div role="alert" className="cmp-rs-error">
              {error}
            </div>
          )}

          {ALL_ROLES.map((role) => {
            const meta = ROLE_META[role];
            const isCurrent = role === activeRole;
            const isSwitching = switching === role;
            const isOwned = userRoles.includes(role); // user 没声明该 role 时, 灰显不可点
            const isDisabled = !isOwned || switching !== null;

            return (
              <button
                key={role}
                type="button"
                role="option"
                aria-selected={isCurrent}
                aria-disabled={!isOwned}
                disabled={isDisabled}
                onClick={() => handleSwitch(role)}
                className={`cmp-rs-option ${isCurrent ? "cmp-rs-option--current" : ""}`}
                title={!isOwned ? `当前账号未开通 ${role} 角色` : ""}
              >
                <span aria-hidden="true" className="cmp-rs-roleavatar">
                  {meta.short.charAt(0)}
                </span>
                <div className="cmp-rs-optionbody">
                  <div className="cmp-rs-optionhead">
                    <span className="cmp-rs-optionname">{currentUser.name}</span>
                    <span className="cmp-rs-badge">{meta.short}</span>
                    {isCurrent && <span className="cmp-rs-flag">当前</span>}
                    {isSwitching && (
                      <span aria-live="polite" className="cmp-rs-flag cmp-rs-flag--busy">
                        切换中...
                      </span>
                    )}
                    {!isOwned && <span className="cmp-rs-flag">未解锁</span>}
                  </div>
                  <div className="cmp-rs-sub">{meta.sub}</div>
                  {currentPath && !isCurrent && isOwned && !currentPath.startsWith(meta.path) && (
                    <div className="cmp-rs-jump">跳转 → {meta.path}</div>
                  )}
                </div>
              </button>
            );
          })}

          <div className="cmp-rs-footnote">
            一个账号可同时拥有多个角色，切换角色不会改变账号本身。
          </div>
          {/* 退出登录按钮 */}
          <button
            type="button"
            onClick={async () => {
              setOpen(false);
              try {
                await fetch("/api/auth/logout", { method: "POST" });
              } catch (e) {
                console.warn("[RoleSwitcher] logout failed:", e);
              }
              if (typeof window !== "undefined") {
                window.dispatchEvent(new CustomEvent("auth:logout"));
              }
              window.location.href = "/login";
            }}
            className="cmp-rs-logout"
            aria-label="退出登录"
          >
            退出登录
          </button>
        </div>
      )}
    </div>
  );
}
