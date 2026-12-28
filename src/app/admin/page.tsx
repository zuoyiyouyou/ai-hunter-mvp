// AI Hunter · Admin 总览页
// 视觉: 设计系统 v2 (ds-* 组件) + pages/admin.css
// 语义: 统计口径 / 权限矩阵 / 用户列表与改造前完全一致, 只换视觉层与界面文案。

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import Link from "next/link";
import { Card, CardBody, CardHeader, DataTable, PageHeader, StatTile, Tag } from "@/components/ds";
import { prisma } from "@/lib/prisma";
import { getUserRoles } from "@/lib/user-roles";
import { isInactiveUserStatus } from "@/lib/user-status";
import type { Role, User } from "@/lib/data-types";
import { UserEditPanel } from "./UserEditPanel";
import { getProfileCoverage } from "@/lib/server/profile-coverage";

export const dynamic = "force-dynamic";

// 默认 workspace (跟 src/app/api/projects/search/route.ts 一致)
const DEFAULT_WORKSPACE_ID = await resolveDefaultWorkspaceId();

// 权限矩阵: 模块 → 各角色可见范围
// tone 约定: ok=全量权限 · info=受限/只读 (青色, 与蓝色强调色区分) · neutral=无权限
type PermTone = "ok" | "info" | "neutral";

const PERMISSION_MATRIX: Array<{
  module: string;
  href: string;
  advisor: { label: string; tone: PermTone };
  leader: { label: string; tone: PermTone };
  boss: { label: string; tone: PermTone };
  admin: { label: string; tone: PermTone };
}> = [
  {
    module: "候选人管理",
    href: "/admin/candidates",
    advisor: { label: "全部", tone: "ok" },
    leader: { label: "全部", tone: "ok" },
    boss: { label: "查看", tone: "info" },
    admin: { label: "查看", tone: "info" },
  },
  {
    module: "客户管理",
    href: "/admin/clients",
    advisor: { label: "个人 + 公开", tone: "info" },
    leader: { label: "全部", tone: "ok" },
    boss: { label: "全部", tone: "ok" },
    admin: { label: "查看", tone: "info" },
  },
  {
    module: "项目管理",
    href: "/admin/projects",
    advisor: { label: "-", tone: "neutral" },
    leader: { label: "本组", tone: "info" },
    boss: { label: "全部", tone: "ok" },
    admin: { label: "全部", tone: "ok" },
  },
  {
    module: "系统配置",
    href: "/admin/llm-settings",
    advisor: { label: "-", tone: "neutral" },
    leader: { label: "-", tone: "neutral" },
    boss: { label: "-", tone: "neutral" },
    admin: { label: "全部", tone: "ok" },
  },
  {
    module: "AI 功能",
    href: "/admin/ai-wizard",
    advisor: { label: "基础", tone: "info" },
    leader: { label: "增强", tone: "ok" },
    boss: { label: "全量", tone: "ok" },
    admin: { label: "全量", tone: "ok" },
  },
  {
    module: "安全审计",
    href: "/admin/security",
    advisor: { label: "-", tone: "neutral" },
    leader: { label: "-", tone: "neutral" },
    boss: { label: "查看", tone: "info" },
    admin: { label: "全部", tone: "ok" },
  },
];

export default async function AdminDashboard() {
  // ============== 1. 用户统计 (真实 DB, 不是静态名单) ==============
  // 口径 (与 UserEditPanel 的"角色"列 / 角色筛选保持同一口径, 页面上的数字互相不打架):
  //   - 用户列表   = prisma User 表 (限当前工作区)
  //   - 展示角色   = User.role (schema 定义的主角色); User.role 缺失/非法时
  //                  退到 UserRole 表 (getUserRoles = UserRole 多对多 + User.role 兜底)
  //   - 兼任多角色 = 单独列在页尾说明里, 不混进"主角色"计数
  //   - 不可登录   = status ∈ {offboarded, disabled, locked} (见 lib/user-status.ts)
  const KNOWN_ROLES = ["advisor", "leader", "boss", "admin", "finance"];
  const ROLE_LABELS: Record<string, string> = {
    advisor: "顾问",
    leader: "Leader",
    boss: "老板",
    admin: "管理员",
    finance: "财务",
  };
  // 头像底色: 库里没存就按顺序取一个中性墨色 (设计系统 token, 不新增样式文件)
  const AVATAR_COLORS = [
    "var(--ds-text-1)",
    "var(--ds-text-2)",
    "var(--ds-text-3)",
    "var(--ds-accent)",
    "var(--ds-ok-ink)",
    "var(--ds-warn-ink)",
    "var(--ds-info-ink)",
    "var(--ds-danger-ink)",
  ];

  type DbUser = {
    id: string;
    name: string;
    email: string;
    role: string;
    title: string | null;
    avatar: string | null;
    status: string | null;
    managerId: string | null;
    openId: string | null;
  };

  let dbUsers: DbUser[] = [];
  try {
    dbUsers = await (prisma as any).user.findMany({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        title: true,
        avatar: true,
        status: true,
        managerId: true,
        openId: true,
      },
    });
  } catch {
    // 用户表读不到时页面照常渲染 (列表为空, 不编数字)
    dbUsers = [];
  }

  // 每个用户的真实角色集合 (UserRole 多对多 + User.role 兜底)
  const roleSets: string[][] = await Promise.all(
    dbUsers.map(async (u) => {
      try {
        const roles = await getUserRoles(u.id);
        if (roles.length) return roles;
      } catch {
        // UserRole 表读不到时只用 User.role
      }
      return u.role ? [u.role] : [];
    })
  );

  const users: User[] = dbUsers.map((u, i) => {
    const set = roleSets[i] || [];
    const dbRole = (u.role || "").trim();
    const primary = KNOWN_ROLES.includes(dbRole)
      ? dbRole
      : set.find((r) => KNOWN_ROLES.includes(r)) || "advisor";
    return {
      id: u.id,
      name: u.name,
      role: primary as Role,
      title: u.title || "",
      email: u.email,
      avatar: u.avatar || AVATAR_COLORS[i % AVATAR_COLORS.length],
      initials: u.name ? u.name.slice(0, 1) : "",
      status: isInactiveUserStatus(u.status) ? "offboarded" : "active",
      managerId: u.managerId ?? null,
      openId: u.openId ?? null,
    };
  });

  const primaryRoles = users.map((u) => u.role);
  const roleCount = new Set(primaryRoles).size;
  const advisorCount = primaryRoles.filter((r) => r === "advisor").length;
  const leaderCount = primaryRoles.filter((r) => r === "leader").length;
  const bossCount = primaryRoles.filter((r) => r === "boss").length;
  const adminCount = primaryRoles.filter((r) => r === "admin").length;
  const financeCount = primaryRoles.filter((r) => r === "finance").length;
  // 不可登录用户 (离职 / 停用 / 锁定)
  const inactiveCount = users.filter((u) => u.status === "offboarded").length;
  const activeCount = users.length - inactiveCount;
  // 兼任多角色的用户 (真实来自 UserRole 表)
  const multiRoleUsers = users
    .map((u, i) => ({ user: u, roles: roleSets[i] || [] }))
    .filter((x) => x.roles.length > 1);

  const roleHint = [
    `顾问 ${advisorCount}`,
    `Leader ${leaderCount}`,
    `老板 ${bossCount}`,
    `Admin ${adminCount}`,
    ...(financeCount > 0 ? [`财务 ${financeCount}`] : []),
  ].join(" · ");
  const presentRoleLabels = [...new Set(primaryRoles)].map((r) => ROLE_LABELS[r] || r);

  // ============== 2.5 画像输入健康度 (第十八轮) ==============
  // 只数"有没有输入", 不跑画像 —— 全库跑 buildTalentProfile 每开一次首页都跑不现实
  const coverage = await getProfileCoverage(["ws-demo-001", DEFAULT_WORKSPACE_ID]);

  // ============== 2. 系统健康 (真实 count) ==============
  let candidateCount = 0;
  let clientCount = 0;
  let projectCount = 0;
  let llmCallCount = 0;
  try {
    candidateCount = await (prisma as any).candidate.count({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
    });
    clientCount = await (prisma as any).client.count({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
    });
    projectCount = await (prisma as any).project.count({
      where: { workspaceId: { in: ["ws-demo-001", DEFAULT_WORKSPACE_ID] } },
    });
    llmCallCount = await (prisma as any).lLMUsage.count().catch(() => 0);
  } catch {
    // 数据不可用时不阻塞页面渲染
  }

  return (
    <div className="adm-page adm-stack">
      <PageHeader
        title="用户管理"
        description={`${users.length} 个用户 · ${roleCount} 个角色`}
        actions={
          <>
            <Link href="/admin/candidates" className="ds-btn ds-btn--default ds-btn--md">
              候选人
            </Link>
            <Link href="/admin/clients" className="ds-btn ds-btn--default ds-btn--md">
              客户
            </Link>
            <Link href="/admin/projects" className="ds-btn ds-btn--default ds-btn--md">
              项目
            </Link>
            <Link href="/admin/llm-settings" className="ds-btn ds-btn--primary ds-btn--md">
              LLM 配置
            </Link>
          </>
        }
      />

      {/* ===== 4 个统计卡 ===== */}
      <div className="adm-grid-4">
        <Link href="/admin" className="adm-stat-link" aria-label="总用户 · 查看详情">
          <StatTile
            label="总用户"
            value={String(users.length)}
            hint={roleHint}
            tone="neutral"
            accent
          />
        </Link>
        <Link href="/admin" className="adm-stat-link" aria-label="角色分布 · 查看详情">
          <StatTile
            label="角色分布"
            value={String(roleCount)}
            hint={presentRoleLabels.length ? presentRoleLabels.join(" / ") : "暂无用户"}
            tone="neutral"
          />
        </Link>
        <Link href="/admin" className="adm-stat-link" aria-label="活跃用户 · 查看详情">
          <StatTile
            label="活跃用户"
            value={String(activeCount)}
            hint={inactiveCount === 0 ? "全部在职" : `${inactiveCount} 个不可登录`}
            tone="ok"
          />
        </Link>
        <Link href="/admin/candidates" className="adm-stat-link" aria-label="权限异常 · 查看详情">
          <StatTile
            label="权限异常"
            value={String(inactiveCount)}
            hint={inactiveCount === 0 ? "无离职 / 停用用户" : `${inactiveCount} 个不可登录用户`}
            tone={inactiveCount > 0 ? "danger" : "warn"}
          />
        </Link>
      </div>

      {/* ===== 系统健康 ===== */}
      <Card padded={false}>
        <CardHeader title="系统健康" description="当前系统状态" />
        <CardBody>
          <div className="adm-grid-4">
            <Link href="/admin/candidates" className="adm-stat-link" aria-label="候选人总数 · 查看详情">
              <StatTile label="候选人总数" value={candidateCount} tone="neutral" />
            </Link>
            <Link href="/admin/clients" className="adm-stat-link" aria-label="客户总数 · 查看详情">
              <StatTile label="客户总数" value={clientCount} tone="neutral" />
            </Link>
            <Link href="/admin/projects" className="adm-stat-link" aria-label="项目总数 · 查看详情">
              <StatTile label="项目总数" value={projectCount} tone="neutral" />
            </Link>
            <Link href="/admin/llm-settings" className="adm-stat-link" aria-label="LLM 调用 · 查看详情">
              <StatTile label="LLM 调用" value={llmCallCount} tone="neutral" />
            </Link>
          </div>
        </CardBody>
      </Card>

      {/* ===== 画像输入健康度 (2026-11-30 第十八轮) =====
          起因: 生产库 38 人全部判 NA。"全部 NA" 没法指导动作, 得先分清是"没录"还是"解析不了"。 */}
      <Card padded={false}>
        <CardHeader title="画像输入健康度" description="只统计有没有录入, 不含画像打分" />
        <CardBody>
          <div className="adm-cov-verdict">{coverage.verdict}</div>
          <div className="adm-cov-rows">
            {coverage.rows.map((r) => (
              <div key={r.key} className="adm-cov-row">
                <span className="adm-cov-label">{r.label}</span>
                <span className="adm-cov-track">
                  <span
                    className="adm-cov-fill"
                    style={{
                      width: `${Math.round(r.ratio * 100)}%`,
                      background:
                        r.ratio >= 0.8 ? "var(--success)" : r.ratio >= 0.5 ? "var(--ds-accent)" : "var(--warning)",
                    }}
                  />
                </span>
                <span className="adm-cov-value">
                  {r.covered} / {coverage.total} ({Math.round(r.ratio * 100)}%)
                </span>
              </div>
            ))}
          </div>
          <div className="adm-cov-note">
            覆盖率低 → 补录就有画像; 覆盖率已高却仍判「数据不足」→ 那是解析或口径问题, 补录没用。
          </div>
        </CardBody>
      </Card>

      {/* ===== 小有 · 系统说明 ===== */}
      <div className="adm-ai-card">
        <div className="adm-ai-card__hd">
          <span className="adm-ai-card__label">小有 · 系统说明</span>
        </div>
        <div className="adm-ai-card__body">
          本公司招聘运营系统。当前 <strong>{users.length} 个用户</strong>
          （{roleHint}）。
          {multiRoleUsers.length > 0 && (
            <>
              <br />
              {multiRoleUsers
                .map(
                  (x) =>
                    `${x.user.name} 兼任 ${x.roles
                      .map((r) => ROLE_LABELS[r] || r)
                      .join(" / ")}`
                )
                .join("；")}
              。
            </>
          )}
          <br />
          系统管理员可在此页面<strong>直接编辑</strong>用户姓名 / 角色 / 邮箱 / 头像颜色，也可以在
          <Link href="/admin/candidates" className="adm-link">
            {" "}
            候选人管理{" "}
          </Link>
          调整跟进顾问，或新增客户 / 项目。
        </div>
      </div>

      {/* ===== 角色权限矩阵 ===== */}
      <Card padded={false}>
        <CardHeader
          title="角色权限矩阵"
          description="点模块名进入对应页面"
        />
        <CardBody>
          <DataTable
            flush
            minWidth={720}
            head={
              <>
                <th>模块</th>
                <th>顾问</th>
                <th>Leader</th>
                <th>老板</th>
                <th>管理员</th>
              </>
            }
            footer={`共 ${PERMISSION_MATRIX.length} 个模块`}
          >
            {PERMISSION_MATRIX.map((row) => (
              <tr key={row.module}>
                <td data-label="模块">
                  <Link href={row.href} className="adm-link">
                    {row.module} <span className="adm-arrow">→</span>
                  </Link>
                </td>
                <td data-label="顾问">
                  <Tag tone={row.advisor.tone} size="sm">
                    {row.advisor.label}
                  </Tag>
                </td>
                <td data-label="Leader">
                  <Tag tone={row.leader.tone} size="sm">
                    {row.leader.label}
                  </Tag>
                </td>
                <td data-label="老板">
                  <Tag tone={row.boss.tone} size="sm">
                    {row.boss.label}
                  </Tag>
                </td>
                <td data-label="管理员">
                  <Tag tone={row.admin.tone} size="sm">
                    {row.admin.label}
                  </Tag>
                </td>
              </tr>
            ))}
          </DataTable>
        </CardBody>
      </Card>

      {/* ===== 用户列表 ===== */}
      <UserEditPanel
        users={users}
        counts={{ advisor: advisorCount, leader: leaderCount, boss: bossCount, admin: adminCount }}
      />
    </div>
  );
}
