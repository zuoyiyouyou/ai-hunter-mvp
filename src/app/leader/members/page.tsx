// AI Hunter · Leader 端「成员管理」
// 结构: 页头 + AI 分配建议 + 顾问列表
// 视觉: 设计系统 v2 (ds-* 组件) + pages/misc.css
//
// 2026-12-11 (生产不保留任何 mock/演示数据):
//   成员列表原先展示的是 TEAM_MEMBERS 里的虚构人物, 负荷/业绩/转化率/主攻行业
//   全是按数组下标写死的假数字。
//   现改为直接读 prisma:
//     成员   → User (+ UserRole 多角色)
//     在跟候选 → Candidate.groupBy(ownerId)
//     本月 Offer → Offer
//     本月回款 → Invoice (status=paid, 按申请人归属)
//   没有真实数据源的指标 (负荷/转化率/主攻行业) 显示 "—", 不编数字。

import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { isActiveUserStatus } from "@/lib/user-status";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  PageHeader,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

export const dynamic = "force-dynamic";

/**
 * 「在跟」的候选人状态: 在库 / 面试中 / 已发 Offer。
 * passive(在看机会) 与 archived(已归档) 不算在跟, placed(已入职) 不再占用顾问产能。
 */
const IN_PIPELINE_STATUSES = ["active", "interviewing", "offered"];

/** 用户状态 (User.status) → 展示文案 */
const USER_STATUS_LABEL: Record<string, string> = {
  active: "在职",
  offboarded: "已离职",
  disabled: "已停用",
  locked: "已锁定",
};

/** 金额(元) → ¥1,234 */
function formatMoney(amount: number): string {
  return `¥${Math.round(amount).toLocaleString("zh-CN")}`;
}

export default async function LeaderMembersPage() {
  // ---------- 1. 当前身份与 workspace ----------
  const me = await getSessionFromCookiesAsync();
  if (!me) redirect("/login?from=/leader/members");
  const dbMe = await prisma.user.findUnique({ where: { id: me.id }, select: { workspaceId: true } });
  const workspaceId = dbMe?.workspaceId ?? (await resolveDefaultWorkspaceId());

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  // ---------- 2. 真实成员 (User 表) ----------
  const dbUsers = await prisma.user.findMany({
    where: { workspaceId },
    select: {
      id: true,
      name: true,
      email: true,
      role: true,
      title: true,
      avatar: true,
      status: true,
      createdAt: true,
    },
    orderBy: [{ name: "asc" }],
  });
  const memberIds: string[] = dbUsers.map((u: any) => u.id);

  const [dbUserRoles, dbOwnerGroups, dbOffers, dbInvoices] = await Promise.all([
    prisma.userRole.findMany({
      where: { userId: { in: memberIds } },
      select: { userId: true, role: true },
    }),
    prisma.candidate.groupBy({
      by: ["ownerId"],
      where: { workspaceId, status: { in: IN_PIPELINE_STATUSES } },
      _count: { _all: true },
    }),
    prisma.offer.findMany({
      where: { workspaceId },
      select: { createdById: true, ownerConsultantId: true, createdAt: true },
    }),
    prisma.invoice.findMany({
      where: { workspaceId, status: "paid" },
      select: { amount: true, requestedById: true, paidAt: true },
    }),
  ]);

  // ---------- 3. 派生数据 ----------
  // 多角色 (v0.8.48): User.role 兜底 + UserRole 表
  const roleMap = new Map<string, Set<string>>();
  for (const u of dbUsers) roleMap.set(u.id, new Set<string>([u.role]));
  for (const r of dbUserRoles) roleMap.get(r.userId)?.add(r.role);

  const members = dbUsers.filter((u: any) => isActiveUserStatus(u.status));
  const advisors = members.filter((u: any) => roleMap.get(u.id)?.has("advisor"));

  const inPipelineByOwner = new Map<string, number>();
  for (const g of dbOwnerGroups) inPipelineByOwner.set((g as any).ownerId, (g as any)._count._all);

  const offersByUser = new Map<string, number>();
  for (const o of dbOffers) {
    if (new Date(o.createdAt).getTime() < monthStart.getTime()) continue;
    const ids = new Set<string>([o.createdById, o.ownerConsultantId].filter(Boolean) as string[]);
    for (const id of ids) offersByUser.set(id, (offersByUser.get(id) ?? 0) + 1);
  }

  const revenueByUser = new Map<string, number>();
  for (const inv of dbInvoices) {
    if (!inv.paidAt || new Date(inv.paidAt).getTime() < monthStart.getTime()) continue;
    revenueByUser.set(inv.requestedById, (revenueByUser.get(inv.requestedById) ?? 0) + inv.amount);
  }

  // 分组与人数从真实 title 里数出来, 不写死 (2026-11-29 修 P1-8: 标题写 12 人但只有 6 行数据,
  // 数字对不上会让用户以为加载不全)。
  const groupOf = (title: string | undefined): string | null => {
    const m = String(title || "").match(/[·・]\s*([^·・\s]*组)/);
    return m ? m[1] : null;
  };
  const groups = new Map<string, number>();
  for (const a of advisors) {
    const g = groupOf(a.title);
    if (g) groups.set(g, (groups.get(g) || 0) + 1);
  }
  const groupEntries = [...groups.entries()];

  const rows = advisors.map((a: any) => ({
    user: a,
    initials: String(a.name || "?").slice(0, 1),
    group: groupOf(a.title),
    inPipeline: inPipelineByOwner.get(a.id) ?? 0,
    offers: offersByUser.get(a.id) ?? 0,
    revenue: revenueByUser.get(a.id) ?? 0,
  }));

  // AI 分配建议: 基于真实在跟候选数, 不再编项目和薪资
  const sortedByLoad = [...rows].sort((a, b) => a.inPipeline - b.inPipeline || a.offers - b.offers);
  const minLoad = sortedByLoad.length > 0 ? sortedByLoad[0].inPipeline : 0;
  const lightest = sortedByLoad.filter((r) => r.inPipeline === minLoad).map((r) => r.user.name);
  // 只有「所有人都是 0」才叫都没活干; 最轻的那位是 0 不等于全员空闲
  const everyoneIdle = rows.length > 0 && rows.every((r) => r.inPipeline === 0);

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="成员管理"
        description={`${advisors.length} 位顾问 · 团队共 ${members.length} 位成员 · ${groupEntries.length} 个分组 · 在跟候选与本月 Offer 概览`}
        actions={
          <>
            <Button variant="default" size="md" disabled title="即将上线">
              邀请成员
            </Button>
            <Button variant="primary" size="md" disabled title="即将上线">
              小有 · 智能分配
            </Button>
          </>
        }
      />

      {/* AI 智能分配建议 (数字来自真实在跟候选 / Offer 统计) */}
      <div className="misc-ai">
        <div className="misc-ai__hd">
          <span className="misc-ai__label">
            <Icon name="robot" size={16} />
            AI 智能分配建议
          </span>
          <span className="misc-ai__ts">
            基于 {advisors.length} 位顾问的在跟候选数 + 本月 Offer
          </span>
        </div>
        <div className="misc-ai__body">
          {rows.length === 0 ? (
            "当前工作区还没有在职顾问数据，添加成员后这里会给出分配建议。"
          ) : (
            <>
              <div className="misc-ai__block">
                <Icon name="target" size={16} />
                顾问产能（真实统计）
              </div>
              <ol className="misc-ai__list">
                {sortedByLoad.map((r) => (
                  <li key={r.user.id}>
                    <strong>{r.user.name}</strong>：在跟候选人 {r.inPipeline} 位 · 本月 Offer {r.offers} 个
                    {r.revenue > 0 ? ` · 本月回款 ${formatMoney(r.revenue)}` : ""}
                  </li>
                ))}
              </ol>
              <div className="misc-ai__block">
                <Icon name="bulb" size={16} />
                建议
              </div>
              <ul className="misc-ai__list">
                <li>
                  {everyoneIdle
                    ? "所有顾问当前均无在跟候选人，新项目可自由分配。"
                    : `新项目建议优先分配给在跟候选人最少的顾问：${lightest.join("、")}（各 ${minLoad} 位）。`}
                </li>
              </ul>
            </>
          )}
        </div>
        <div className="misc-ai__actions">
          <Button variant="primary" size="sm" icon={<Icon name="check-circle" size={14} />} disabled title="即将上线">
            一键应用
          </Button>
          <Button variant="default" size="sm" disabled title="即将上线">
            查看分配理由
          </Button>
        </div>
      </div>

      {/* 顾问列表 */}
      <Card padded={false}>
        <CardHeader
          title={`顾问列表 · ${advisors.length} 人`}
          description="按顾问查看在跟候选、本月 Offer 与回款"
          extra={
            <>
              <Tag tone="accent" size="sm">
                全部
              </Tag>
              {groupEntries.map(([g, n]) => (
                <Tag key={g} tone="neutral" size="sm">
                  {g} {n}
                </Tag>
              ))}
            </>
          }
        />
        <CardBody>
          {rows.length === 0 ? (
            <EmptyState
              icon={<Icon name="user" size={24} />}
              title="暂无顾问数据"
              description="当前工作区还没有在职顾问。邀请成员或启用顾问角色后，这里会自动列出成员与真实产能数据。"
            />
          ) : (
            <DataTable
              flush
              minWidth={980}
              head={
                <>
                  <th>顾问</th>
                  <th>分组</th>
                  <th>在跟候选</th>
                  <th>本月 Offer</th>
                  <th>本月回款</th>
                  <th>转化率</th>
                  <th>状态</th>
                </>
              }
              footer={`共 ${advisors.length} 位顾问`}
            >
              {rows.map((r) => {
                const status = r.user.status || "active";
                const statusLabel = USER_STATUS_LABEL[status] ?? status;
                return (
                  <tr key={r.user.id}>
                    <td data-label="顾问">
                      <div className="misc-person">
                        <div
                          className="h-avatar misc-avatar--md"
                          style={{ background: r.user.avatar ?? undefined }}
                        >
                          {r.initials}
                        </div>
                        <div>
                          <span className="misc-person__name">{r.user.name}</span>
                          <div className="misc-person__meta">{r.user.title || r.user.email}</div>
                        </div>
                      </div>
                    </td>
                    <td data-label="分组">
                      {r.group ? (
                        <Tag tone="accent" size="sm">
                          {r.group}
                        </Tag>
                      ) : (
                        <span className="misc-person__meta">—</span>
                      )}
                    </td>
                    <td data-label="在跟候选">
                      <strong>{r.inPipeline}</strong>
                    </td>
                    <td data-label="本月 Offer">
                      <strong>{r.offers}</strong>
                    </td>
                    <td data-label="本月回款">
                      <strong>{r.revenue > 0 ? formatMoney(r.revenue) : "—"}</strong>
                    </td>
                    <td data-label="转化率">
                      {/* 库里没有转化率口径与目标值, 不编 */}
                      <span className="misc-person__meta">—</span>
                    </td>
                    <td data-label="状态">
                      <Tag
                        tone={status === "active" ? "ok" : status === "locked" ? "danger" : "neutral"}
                        size="sm"
                      >
                        {statusLabel}
                      </Tag>
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
