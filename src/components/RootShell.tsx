"use client";

// AI Hunter · Root Shell (S3 重构)
// 全角色统一走 AppShell (WorkbuddyShell 已删除, 不再按路由分流)
// 小有 Copilot 由 AppShell 内部统一挂载 (含候选人/项目上下文注入), 这里不再重复挂

import { usePathname } from "next/navigation";
import { AppShell } from "./AppShell";
import { isPublicPath } from "@/lib/public-paths";
import type { User } from "@/lib/data-types";

export function RootShell({
  children,
  session,
  roles,
}: {
  children: React.ReactNode;
  session?: User;
  /** 2026-12-15: 用户拥有的全部角色 (server 端从数据库解析) */
  roles?: string[];
}) {
  const pathname = usePathname() ?? "";
  // 公开页面不走 shell (路径清单见 src/lib/public-paths.ts, 与 layout 同一份)
  if (isPublicPath(pathname)) {
    return <>{children}</>;
  }

  return <AppShell session={session} roles={roles}>{children}</AppShell>;
}
