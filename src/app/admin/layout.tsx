// AI Hunter · /admin 整体鉴权
// 用途: 整个 /admin/* 目录 server-side 鉴权, 非 admin 角色 403
// 决策: 之前每个子页面/layout 单独鉴权, 易遗漏 (security/ai-wizard/cron-templates 等)
//       提取到 /admin/layout.tsx, 一次性兜住
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css

import { headers, cookies } from "next/headers";
import { TEAM_MEMBERS } from "@/lib/data";
import { getUserRoles } from "@/lib/user-roles";
import { prisma } from "@/lib/prisma";
import { verifySession, COOKIE_NAMES } from "@/lib/auth";
import { ROLE_LABEL, labelOf } from "@/lib/labels";
import { Card, CardBody } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

export const dynamic = "force-dynamic";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const h = await headers();
  const c = await cookies();

  // 优先级: ai-hunter-session (HMAC) > x-user-id header > ai-hunter-user-id cookie
  // 2026-11-26 越权收口: 生产环境 header / 裸 cookie 任意可伪造, 只在 dev 生效
  // 2026-12-15: 去掉 "u-1" 兜底 —— 没 session 就按无权限处理
  const plainAllowed = process.env.NODE_ENV !== "production";
  const sessionUserId = verifySession(c.get(COOKIE_NAMES.session)?.value);
  const headerId = plainAllowed ? h.get("x-user-id") : null;
  const cookieId = plainAllowed ? c.get("ai-hunter-user-id")?.value : undefined;
  const userId = sessionUserId || headerId || cookieId || null;

  // 2026-12-15: 改读数据库真实角色 (UserRole 多对多 + User.role 兜底), 不再用静态 TEAM_MEMBERS 判 admin
  const roles = userId ? await getUserRoles(userId).catch(() => []) : [];

  if (!roles.includes("admin")) {
    // 名字展示: 优先数据库真实用户, 查不到再用静态名单兜底
    const dbUser = userId
      ? await prisma.user
          .findUnique({ where: { id: userId }, select: { name: true, role: true } })
          .catch(() => null)
      : null;
    const fallbackMember = userId ? TEAM_MEMBERS.find((m) => m.id === userId) : undefined;
    const displayName = dbUser?.name ?? fallbackMember?.name ?? null;

    return (
      <div className="adm-page">
        <Card className="adm-forbidden">
          <CardBody>
            <div className="adm-forbidden__code">
              <Icon name="lock" size={24} />
              <span>403</span>
            </div>
            <h2 className="adm-forbidden__title">需要管理员权限</h2>
            <p className="adm-forbidden__desc">
              管理后台仅系统管理员可访问。
              <br />
              当前账号角色: <b>{roles.map((r) => labelOf(ROLE_LABEL, r)).join(" / ") || "无"}</b>
              {displayName ? ` (${displayName})` : ""}
              ；需要管理员角色。
              <br />
              如需访问, 请联系管理员为当前账号开通管理员角色, 或返回首页。
            </p>
          </CardBody>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}
