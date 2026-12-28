// AI Hunter · 顾问端「我的客户」页
// 结构: 诚实页头 + 真实统计 (health 分布) + 客户列表 (筛选/快捷分类/关注/最近联系/最近浏览) + 客户拓展占位
// 2026-12-28 品聘借鉴: 新增 关注 / 我的最近浏览 (ClientView) / 多选筛选 / 最近联系 (ClientContactLog 最新 contactedAt)
// 视觉: 设计系统 (ds-* 组件) + advisor.css

import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { CLIENT_TAG_LABEL, labelOf } from "@/lib/labels";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  PageHeader,
  StatTile,
  Tag,
} from "@/components/ds";
import { ClientsFilter } from "./ClientsFilter";
import { lastContactMap } from "./client-activity";

export default async function AdvisorClientsPage() {
  // 2026-12-10 修 P0: 原写死 workspaceId="ws-default-001",
  // 而生产库真实的 workspace id 是 "ws-demo-001"(本公司), ws-default-001 已被删除
  // ⇒ 这页永远查不到自己录入的客户。改走唯一权威解析器。
  const workspaceId = await resolveDefaultWorkspaceId();
  const myClients = await (prisma as any).client.findMany({
    where: { workspaceId, health: { not: "DEAD" } },
    orderBy: { updatedAt: "desc" },
  });
  const realCount = myClients.length;
  const clientIds: string[] = myClients.map((c: any) => c.id);

  // 「多久未联系」: 每个客户最新一条 ClientContactLog.contactedAt
  let latestLogs: Array<{ clientId: string; contactedAt: any }> = [];
  if (clientIds.length > 0) {
    try {
      const grouped = await (prisma as any).clientContactLog.groupBy({
        by: ["clientId"],
        where: { workspaceId, clientId: { in: clientIds } },
        _max: { contactedAt: true },
      });
      latestLogs = grouped.map((g: any) => ({
        clientId: g.clientId,
        contactedAt: g._max?.contactedAt ?? null,
      }));
    } catch {
      latestLogs = [];
    }
  }
  const lastContactByClient = lastContactMap(latestLogs);

  // 「我的最近浏览」: ClientView 按 viewedAt desc (仅当前登录用户 + 当前 workspace)
  let recentViewedIds: string[] = [];
  try {
    const me = await getSessionFromCookiesAsync();
    if (me && clientIds.length > 0) {
      const views = await (prisma as any).clientView.findMany({
        where: { workspaceId, userId: me.id },
        orderBy: { viewedAt: "desc" },
        take: 20,
        select: { clientId: true },
      });
      const known = new Set(clientIds);
      const seen = new Set<string>();
      for (const v of views) {
        if (known.has(v.clientId) && !seen.has(v.clientId)) {
          seen.add(v.clientId);
          recentViewedIds.push(v.clientId);
        }
      }
    }
  } catch {
    recentViewedIds = [];
  }

  // 真实指标: 全部来自 Client 表已查出的记录, 不含软删 (DEAD)
  const healthyCount = myClients.filter((c: any) => c.health === "GOOD").length;
  const warnCount = myClients.filter((c: any) => c.health === "WARN").length;
  const contactCount = myClients.filter(
    (c: any) => typeof c.keyContact === "string" && c.keyContact.trim().length > 0,
  ).length;

  const rows = myClients.map((c: any) => ({
    id: c.id,
    name: c.name,
    tag: c.tag,
    industry: c.industry ?? null,
    size: c.size ?? null,
    keyContact: c.keyContact ?? null,
    health: c.health,
    favorite: Boolean(c.favorite),
    updatedAt: c.updatedAt instanceof Date ? c.updatedAt.toISOString() : String(c.updatedAt),
    lastContactAt: lastContactByClient[c.id] ?? null,
  }));

  return (
    <div className="adv-page">
      <PageHeader
        title="我的客户"
        description={realCount > 0 ? `共 ${realCount} 家在跟进的客户` : "还没有录入客户"}
        actions={
          <Link href="/advisor/clients/new" className="ds-btn ds-btn--primary ds-btn--md">
            新增客户
          </Link>
        }
      />

      {/* 指标 (真实数据) */}
      <div className="adv-grid-4 adv-mb-5">
        <StatTile label="我的客户" value={String(realCount)} hint="在跟进（不含已失效）" accent />
        <StatTile label="健康" value={String(healthyCount)} hint="健康度良好" />
        <StatTile label="需关注" value={String(warnCount)} hint="需要跟进维护" />
        <StatTile label="已录关键决策人" value={String(contactCount)} hint="已填写联系人" />
      </div>

      {/* 我录入的客户 (真实数据, 可筛选/关注/看最近联系) */}
      {realCount > 0 ? (
        <ClientsFilter clients={rows} recentViewedIds={recentViewedIds} />
      ) : (
        <Card className="adv-mb-5">
          <EmptyState
            title="还没有录入客户"
            description="录入客户后，可在这里查看健康度与更新时间。"
            action={
              <Link href="/advisor/clients/new" className="ds-btn ds-btn--primary ds-btn--md">
                新增客户
              </Link>
            }
          />
        </Card>
      )}

      {/* 客户拓展 (尚无数据源, 诚实占位) */}
      <Card>
        <CardHeader
          title="客户拓展"
          description="按行业、城市、规模等条件推荐目标客户"
          extra={
            <Tag tone="neutral" size="sm">
              即将上线
            </Tag>
          }
        />
        <CardBody className="adv-stack adv-stack--tight">
          <div className="adv-note">
            客户拓展尚未接入数据源，暂不提供推荐名单；上线后，系统会在这里按条件列出目标客户。
          </div>
          <div className="adv-row">
            <Button variant="ghost" size="sm" disabled title="客户拓展（即将上线）">
              客户拓展 · 即将上线
            </Button>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
