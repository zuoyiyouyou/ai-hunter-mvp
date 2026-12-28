// AI Hunter · 客户端权限 hook (v0.7.33 新增)
// 路线 C 来源: 维护者 2026-07-23 spec (frontend/src/hooks/usePermission.ts 适配版)
//
// 用法 (client component):
//   "use client";
//   import { usePermission } from "@/hooks/usePermission";
//
//   const { hasPermission, hasAnyPermission, hasRole, me, loading } = usePermission();
//   if (hasPermission(PermissionCode.CLIENT_EDIT)) { <EditButton /> }
//
// 数据流:
//   - 第一次调用: fetch /api/auth/me 拿 { id, name, role, permissions: PermissionCode[] }
//   - 缓存到 React Context (整个 app 共享一次 fetch)
//   - 路由切换不重拉 (Context 不卸载)
//   - logout / role switch 时清缓存 (v0.8.17 实装 — 监听 window 事件)
//
// v0.7.33 决策:
//   - 不引入 Zustand, 用 React Context 轻量级
//   - 不持久化, 不写 localStorage
//   - 不阻塞 SSR (服务端拿不到 cookie, client mount 后才 fetch)
//
// v0.8.17 实装:
//   - `clear()` 函数: 清 me + error, loading=false (兜底默认值)
//   - 监听 window 事件: 'auth:logout' / 'auth:roleswitch' 触发 clear() 或 refresh()
//   - RoleSwitcher.tsx 触发对应事件 — 集中管理, 避免散落各组件

"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { PermissionCode } from "@/lib/permission-codes";

// ============== 类型 ==============

export interface MeUser {
  id: string;
  name: string;
  role: string;
  title?: string;
  avatar?: string;
  email?: string;
  initials?: string;
  permissions: PermissionCode[];
}

interface AuthContextValue {
  me: MeUser | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** v0.8.17 加: 清 me + error, loading=false (logout 用) */
  clear: () => void;
  hasPermission: (code: PermissionCode) => boolean;
  hasAnyPermission: (codes: PermissionCode[]) => boolean;
  hasAllPermissions: (codes: PermissionCode[]) => boolean;
  hasRole: (roles: string | string[]) => boolean;
}

// ============== Context ==============

const AuthContext = createContext<AuthContextValue | null>(null);

// ============== Provider ==============

/**
 * 在 app/layout.tsx 顶层包一次 (client component)
 * 用法:
 *   // app/providers.tsx
 *   "use client";
 *   import { AuthProvider } from "@/hooks/usePermission";
 *   export function Providers({ children }: { children: React.ReactNode }) {
 *     return <AuthProvider>{children}</AuthProvider>;
 *   }
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchMe = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/auth/me", { credentials: "same-origin" });
      if (!r.ok) {
        if (r.status === 401) {
          setMe(null);
        } else {
          throw new Error(`HTTP ${r.status}`);
        }
      } else {
        const j = await r.json();
        setMe({
          id: j.id,
          name: j.name,
          role: j.role,
          title: j.title,
          avatar: j.avatar,
          email: j.email,
          initials: j.initials,
          permissions: j.permissions || [],
        });
      }
    } catch (e: any) {
      setError(e?.message || "加载失败");
      setMe(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchMe();
  }, []);

  // v0.8.17: 监听 window 事件, 集中管理 cache clear
  // - 'auth:logout': 清 me (RoleSwitcher L367 触发, fetch /api/auth/logout 后)
  // - 'auth:roleswitch': refresh me (RoleSwitcher L128 触发, 写 cookie 后)
  useEffect(() => {
    const onLogout = () => {
      setMe(null);
      setError(null);
      setLoading(false);
    };
    const onRoleSwitch = () => {
      // 角色切完, 拉新 user 数据 (cookie 已写, /api/auth/me 返新角色)
      void fetchMe();
    };
    window.addEventListener("auth:logout", onLogout);
    window.addEventListener("auth:roleswitch", onRoleSwitch);
    return () => {
      window.removeEventListener("auth:logout", onLogout);
      window.removeEventListener("auth:roleswitch", onRoleSwitch);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasPermission = (code: PermissionCode) => me?.permissions.includes(code) ?? false;
  const hasAnyPermission = (codes: PermissionCode[]) =>
    codes.some((c) => me?.permissions.includes(c)) ?? false;
  const hasAllPermissions = (codes: PermissionCode[]) =>
    codes.every((c) => me?.permissions.includes(c)) ?? false;
  const hasRole = (roles: string | string[]) => {
    if (!me) return false;
    const list = Array.isArray(roles) ? roles : [roles];
    return list.includes(me.role);
  };

  const value: AuthContextValue = {
    me,
    loading,
    error,
    refresh: fetchMe,
    clear: () => {
      // v0.8.17: 暴露 clear 函数 (备用, 走 window 事件更稳)
      setMe(null);
      setError(null);
      setLoading(false);
    },
    hasPermission,
    hasAnyPermission,
    hasAllPermissions,
    hasRole,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

// ============== Hook ==============

/**
 * 客户端权限 hook
 * 用法: const { hasPermission, hasRole, me, loading } = usePermission();
 */
export function usePermission(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    // SSR 阶段或未包 AuthProvider, 返安全默认值
    return {
      me: null,
      loading: true,
      error: null,
      refresh: async () => {},
      clear: () => {},
      hasPermission: () => false,
      hasAnyPermission: () => false,
      hasAllPermissions: () => false,
      hasRole: () => false,
    };
  }
  return ctx;
}
