// AI Hunter · 客户详情页 (顾问端)
// 4 标签 (推荐/合同/发票/报表) + 维护人权限检查
// 非维护人/上级链 → 4 标签显示"无权限"提示
// 另加 6 财务字段展示 (开户行/账号/税号/财务电话/公司网址/财务邮箱)
// 视觉: 设计系统 (PageHeader + StatTile + DataTable)

import { cookies } from "next/headers";
import Link from "next/link";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { CLIENT_TAG_LABEL, CLIENT_SOURCE_LABEL, labelOf } from "@/lib/labels";
// 2026-12-22 品聘借鉴: 合同管理 (新增/编辑/到期提示)
import { ContractSection } from "./ContractSection";
// 2026-12-28 品聘借鉴: 联系人 / 联系记录 / 关注
import { ContactsSection } from "./ContactsSection";
import { ContactLogsSection } from "./ContactLogsSection";
import { ClientFavoriteButton } from "../ClientFavoriteButton";
import {
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  PageHeader,
  StatTile,
  Tag,
} from "@/components/ds";

type Tab = "recommendations" | "contracts" | "invoices" | "reports";

interface RestrictedData {
  ok: boolean;
  accessible: boolean;
  client: {
    id: string;
    name: string;
    industry?: string;
    size?: string;
    tag?: string;
    health?: string;
    maintainerId?: string;
    source?: string;
    favorite?: boolean;
    // 6 财务字段
    bankName?: string | null;
    bankAccount?: string | null;
    taxId?: string | null;
    financePhone?: string | null;
    website?: string | null;
    financeEmail?: string | null;
  };
  me: { id: string; role: string; name: string };
  contracts: any[];
  invoices: any[];
  recommendations: any[];
  reports: any[];
  contacts: any[];
  contactLogs: any[];
  clientProjects?: Array<{ id: string; title: string }>;
  reason?: string;
}

async function getRestrictedData(clientId: string, userId: string): Promise<RestrictedData | { error: string; reason: string } | null> {
  // 简化: 走 prisma 查数据
  const client = await prisma.client.findUnique({ where: { id: clientId } });
  if (!client) return null;
  // 鉴权 (从 cookie 拿 user, server 端)
  const { checkClientMaintainer } = await import("@/lib/admin-auth");
  try {
    const cookieStore = await cookies();
    const user = await getSessionFromCookiesAsync();
    if (!user) return { error: "unauthorized", reason: "未登录" };
    // 构造 NextRequest-like 给 checkClientMaintainer (用 cookies API)
    // 2026-11-26 strict: 去掉伪造的 x-user-id 头 (明文身份路径, 生产一律不作为身份来源)
    //   mockReq 只提供 cookies, 身份由 HMAC session token 决定
    const mockReq = {
      cookies: { get: (name: string) => cookieStore.get(name) },
      headers: { get: () => null },
    } as any;
    const guard = await checkClientMaintainer(mockReq, clientId);
    if (!guard.allowed) {
      return { error: "forbidden", reason: guard.reason || "无权访问" };
    }
    // 2026-12-28 品聘借鉴: 打开客户详情 → 记录「我的最近浏览」(ClientView upsert)
    try {
      await (prisma as any).clientView.upsert({
        where: { userId_clientId: { userId: user.id, clientId: client.id } },
        update: { viewedAt: new Date(), workspaceId: client.workspaceId },
        create: { workspaceId: client.workspaceId, userId: user.id, clientId: client.id },
      });
    } catch {
      // 浏览记录是辅助数据, 写失败不影响详情页
    }
    // 拿到权限后查所有数据
    const [contracts, invoices, recommendations, reports, clientProjects, contacts, contactLogs] = await Promise.all([
      prisma.contract.findMany({
        where: { clientId },
        orderBy: { createdAt: "desc" },
        // Contract 无 project 关系 → 用下面单独查的 clientProjects 映射补项目名
        include: { createdBy: { select: { id: true, name: true } } },
      }),
      prisma.invoice.findMany({ where: { clientId }, orderBy: { createdAt: "desc" } }),
      prisma.projectCandidate.findMany({
        where: { project: { clientId } },
        include: { project: { select: { id: true, title: true } } },
        take: 10,
      }),
      prisma.report.findMany({ where: { project: { clientId } }, take: 10 }),
      prisma.project.findMany({ where: { clientId }, select: { id: true, title: true }, orderBy: { createdAt: "desc" } }),
      // 2026-12-28 品聘借鉴: 联系人 + 联系记录 (按 contactedAt desc)
      (prisma as any).clientContact.findMany({
        where: { clientId },
        orderBy: { createdAt: "desc" },
      }),
      (prisma as any).clientContactLog.findMany({
        where: { clientId, workspaceId: client.workspaceId },
        orderBy: { contactedAt: "desc" },
        take: 100,
      }),
    ]);
    // 记录人姓名 (ClientContactLog.createdById 无关系定义 → 单独查 User 映射)
    const creatorIds: string[] = Array.from(
      new Set(contactLogs.map((l: any) => l.createdById).filter(Boolean)),
    );
    const creators = creatorIds.length
      ? await prisma.user.findMany({
          where: { id: { in: creatorIds } },
          select: { id: true, name: true },
        })
      : [];
    const creatorNameById: Record<string, string> = {};
    for (const u of creators as any[]) creatorNameById[u.id] = u.name;
    return {
      ok: true,
      accessible: true,
      client: {
        id: client.id,
        name: client.name,
        industry: client.industry ?? undefined,
        size: client.size ?? undefined,
        tag: client.tag ?? undefined,
        health: client.health ?? undefined,
        maintainerId: client.maintainerId ?? undefined,
        source: client.source ?? undefined,
        favorite: Boolean(client.favorite),
        // 6 财务字段
        bankName: client.bankName ?? null,
        bankAccount: client.bankAccount ?? null,
        taxId: client.taxId ?? null,
        financePhone: client.financePhone ?? null,
        website: client.website ?? null,
        financeEmail: client.financeEmail ?? null,
      },
      me: { id: user.id, role: user.role, name: user.name },
      contracts: contracts.map((ct: any) => ({
        ...ct,
        project: ct.projectId ? (clientProjects.find((pj: any) => pj.id === ct.projectId) || null) : null,
      })),
      invoices,
      recommendations,
      reports,
      contacts: contacts.map((ct: any) => ({
        id: ct.id,
        name: ct.name,
        position: ct.position ?? null,
        phone: ct.phone ?? null,
        email: ct.email ?? null,
        notes: ct.notes ?? null,
      })),
      contactLogs: contactLogs.map((l: any) => ({
        id: l.id,
        contactId: l.contactId ?? null,
        type: l.type,
        content: l.content,
        contactedAt:
          l.contactedAt instanceof Date
            ? l.contactedAt.toISOString()
            : new Date(l.contactedAt).toISOString(),
        createdById: l.createdById,
        createdByName: creatorNameById[l.createdById] || l.createdById,
      })),
      clientProjects,
    };
  } catch (e: any) {
    if (e?.code === "not_found") return null;
    return { error: e?.code || "forbidden", reason: e?.message || "无权访问" };
  }
}

export default async function ClientDetailPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  // decode URI (Next.js 14 prod 模式不自动 decode 中文 ID)
  const clientId = decodeURIComponent(params.id);
  const data = await getRestrictedData(clientId, "");

  if (!data) {
    return (
      <div className="adv-page">
        <Card>
          <CardBody>
            <div className="adv-note adv-mb-3">客户不存在</div>
            <Link href="/advisor/clients" className="ds-btn ds-btn--default ds-btn--md">
              返回客户列表
            </Link>
          </CardBody>
        </Card>
      </div>
    );
  }

  if ("error" in data) {
    return (
      <div className="adv-page">
        <Card>
          <CardBody>
            <div className="adv-strong adv-mb-2">无权限访问</div>
            <div className="adv-note adv-mb-3">{data.reason}</div>
            <Link href="/advisor/clients" className="ds-btn ds-btn--default ds-btn--md">
              返回客户列表
            </Link>
          </CardBody>
        </Card>
      </div>
    );
  }

  const c = data.client;

  return (
    <div className="adv-page">
      <PageHeader
        title={
          <span className="adv-row">
            <span>{c.name}</span>
            <Tag tone="neutral">{c.tag ? labelOf(CLIENT_TAG_LABEL, c.tag) : "未分类"}</Tag>
            {c.health && (
              <Tag tone={c.health === "GOOD" ? "ok" : c.health === "WARN" ? "warn" : "danger"}>
                {c.health === "GOOD" ? "健康" : c.health === "WARN" ? "观察" : "失效"}
              </Tag>
            )}
          </span>
        }
        description={
          <>
            {c.industry && <span>行业: {c.industry} </span>}
            {c.size && <span>· 规模: {c.size} </span>}
            {c.source && <span>· 来源: {labelOf(CLIENT_SOURCE_LABEL, c.source)}</span>}
            <span> · 维护人: {c.maintainerId || "未指定"}</span>
          </>
        }
        actions={
          <>
            <ClientFavoriteButton clientId={c.id} favorite={Boolean(c.favorite)} size="md" />
            <Link href={`/advisor/clients/${c.id}/edit`} className="ds-btn ds-btn--default ds-btn--md">
              编辑
            </Link>
            <Link href="/advisor/clients" className="ds-btn ds-btn--ghost ds-btn--md">
              返回
            </Link>
          </>
        }
      />

      {/* 6 财务字段展示 */}
      {(c.bankName || c.bankAccount || c.taxId || c.financePhone || c.website || c.financeEmail) && (
        <Card className="adv-mb-5">
          <CardHeader title="财务信息" />
          <CardBody>
            <div className="adv-kv">
              {c.bankName && <div><span className="adv-kv__k">开户行: </span>{c.bankName}</div>}
              {c.bankAccount && <div><span className="adv-kv__k">账号: </span>{c.bankAccount}</div>}
              {c.taxId && <div><span className="adv-kv__k">税号: </span>{c.taxId}</div>}
              {c.financePhone && <div><span className="adv-kv__k">财务电话: </span>{c.financePhone}</div>}
              {c.financeEmail && <div><span className="adv-kv__k">财务邮箱: </span>{c.financeEmail}</div>}
              {c.website && (
                <div className="adv-kv__full">
                  <span className="adv-kv__k">公司网址: </span>
                  <a href={c.website} target="_blank" rel="noopener" className="adv-link">
                    {c.website}
                  </a>
                </div>
              )}
            </div>
          </CardBody>
        </Card>
      )}

      {/* 2026-12-28 品聘借鉴: 联系人 + 联系记录 */}
      <ContactsSection clientId={c.id} contacts={data.contacts} />

      <ContactLogsSection
        clientId={c.id}
        logs={data.contactLogs}
        contacts={data.contacts}
        currentUserId={data.me.id}
        maintainerId={c.maintainerId || null}
        role={data.me.role}
      />

      <ClientTabs
        clientId={c.id}
        contracts={data.contracts}
        invoices={data.invoices}
        recommendations={data.recommendations}
        reports={data.reports}
        projects={data.clientProjects || []}
        currentUserId={data.me.id}
        role={data.me.role}
      />
    </div>
  );
}

function ClientTabs({ clientId, contracts, invoices, recommendations, reports, projects, currentUserId, role }: {
  clientId: string;
  contracts: any[]; invoices: any[]; recommendations: any[]; reports: any[];
  projects: Array<{ id: string; title: string }>;
  currentUserId: string;
  role: string;
}) {
  const tabs: Array<{ key: Tab; label: string; count: number; data: any[] }> = [
    { key: "recommendations", label: "推荐", count: recommendations.length, data: recommendations },
    { key: "contracts", label: "合同", count: contracts.length, data: contracts },
    { key: "invoices", label: "发票", count: invoices.length, data: invoices },
    { key: "reports", label: "报表", count: reports.length, data: reports },
  ];

  return (
    <div className="adv-stack">
      <div className="adv-grid-4">
        {tabs.map((t) => (
          <StatTile
            key={t.key}
            label={t.label}
            value={t.count}
            hint={t.count > 0 ? "条记录" : "暂无数据"}
          />
        ))}
      </div>

      {/* 2026-12-22 品聘借鉴: 合同管理 (列表/新增/编辑/到期提示) */}
      <ContractSection
        clientId={clientId}
        contracts={contracts.map((c: any) => ({
          ...c,
          createdAt: c.createdAt ? new Date(c.createdAt).toISOString() : null,
          startDate: c.startDate ? new Date(c.startDate).toISOString() : null,
          endDate: c.endDate ? new Date(c.endDate).toISOString() : null,
        }))}
        projects={projects}
        currentUserId={currentUserId}
        role={role}
      />

      {/* 发票列表 (详细) */}
      {invoices.length > 0 && (
        <Card padded={false}>
          <CardHeader title="最近发票" />
          <CardBody>
            <DataTable
              flush
              minWidth={640}
              head={
                <>
                  <th className="adv-client-detail-th-right">金额</th>
                  <th className="adv-client-detail-th-right">税额</th>
                  <th>状态</th>
                  <th>申请人</th>
                  <th>时间</th>
                </>
              }
              footer={`共 ${invoices.length} 张发票`}
            >
              {invoices.slice(0, 5).map((inv: any) => (
                <tr key={inv.id}>
                  <td data-label="金额" className="adv-money adv-money--strong">
                    ¥{inv.amount?.toLocaleString() || 0}
                  </td>
                  <td data-label="税额" className="adv-money adv-muted">
                    ¥{inv.taxAmount?.toLocaleString() || 0}
                  </td>
                  <td data-label="状态">
                    <Tag
                      tone={inv.status === "paid" ? "ok" : inv.status === "issued" ? "accent" : "warn"}
                      size="sm"
                    >
                      {inv.status === "requested"
                        ? "待审批"
                        : inv.status === "issued"
                          ? "已开"
                          : inv.status === "paid"
                            ? "已付"
                            : inv.status}
                    </Tag>
                  </td>
                  <td data-label="申请人">{inv.requestedById}</td>
                  <td data-label="时间">
                    <span className="adv-sub">{new Date(inv.createdAt).toLocaleDateString()}</span>
                  </td>
                </tr>
              ))}
            </DataTable>
          </CardBody>
        </Card>
      )}

      {/* 推荐列表 */}
      {recommendations.length > 0 && (
        <Card>
          <CardHeader title="最近推荐候选人" />
          <CardBody>
            {recommendations.length === 0 ? (
              <EmptyState title="暂无推荐记录" />
            ) : (
              <ul className="adv-note adv-client-detail-rec-list">
                {recommendations.slice(0, 5).map((r: any) => (
                  <li key={r.id}>
                    {r.candidateName || r.candidateId} - {r.status || "推荐中"}
                  </li>
                ))}
              </ul>
            )}
          </CardBody>
        </Card>
      )}
    </div>
  );
}
