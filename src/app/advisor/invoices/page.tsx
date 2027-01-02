// AI Hunter · 发票列表页 (顾问端)
// 财务 / 管理员看全部, 顾问看自己申请的
// 视觉: 设计系统 (DataTable + PageHeader + StatTile), 金额右对齐

import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getUserRoles } from "@/lib/user-roles";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import {
  Card,
  CardBody,
  DataTable,
  EmptyState,
  PageHeader,
  StatTile,
  Tag,
} from "@/components/ds";
// 2026-12-22 品聘借鉴: 发票流转操作 + 业绩分配客户端组件
import { InvoiceActions } from "./InvoiceActions";

const STATUS_LABEL: Record<string, string> = {
  requested: "待审批",
  issued: "已开",
  paid: "已付",
  cancelled: "已取消",
};

const STATUS_TONE: Record<string, "warn" | "accent" | "ok" | "neutral"> = {
  requested: "warn",
  issued: "accent",
  paid: "ok",
  cancelled: "neutral",
};

function roleDescription(role: string): string {
  if (role === "finance") return "财务视角 · 看到所有发票 (审批/标记已付)";
  if (role === "admin") return "管理员视角 · 看到所有发票";
  return "顾问视角 · 只看到自己申请的发票";
}

// 2026-12-22 品聘借鉴: 多对多 offer 关联去重后的候选人名称
function linkedCandidateNames(inv: any): string[] {
  const names = (inv.offerLinks || [])
    .map((link: any) => link?.offer?.candidate?.name)
    .filter((n: any) => typeof n === "string" && n.trim());
  return Array.from(new Set(names));
}

// 2026-12-22 品聘借鉴: 业绩分配摘要 (percent 优先显示 %, 否则显示 amount)
function formatAllocation(a: any): string {
  const name = a?.userName || a?.userId || "未指派";
  const step = `第${a?.payStep ?? 1}期${a?.paidAt ? "·已发" : "·未发"}`;
  if (a?.percent != null) return `${name} ${a.percent}%（${step}）`;
  if (a?.amount != null) return `${name} ¥${Number(a.amount).toLocaleString()}（${step}）`;
  return `${name}（${step}）`;
}

function allocationSummary(inv: any): string {
  return (inv.allocations || []).map(formatAllocation).filter(Boolean).join(" · ");
}

export default async function InvoicesPage({ searchParams }: { searchParams?: Promise<{ status?: string }> }) {
  const user = await getSessionFromCookiesAsync();
  if (!user) redirect("/login?from=/advisor/invoices");
  // 2026-12-31: 角色守卫 —— 发票审批只给财务 / 管理员 / 老板
  //   原来 leader / 顾问 直接输网址也能进（导航里虽然不显示）。
  const invRoles = await getUserRoles(user.id).catch(() => [user.role]);
  if (!(invRoles.includes("finance") || invRoles.includes("admin") || invRoles.includes("boss"))) {
    redirect("/");
  }

  // 2026-12-22 品聘借鉴: 业务视图筛选 (全部 / 待审批 / 已开票未到款 / 已收款)
  const sp = (await searchParams) || {};
  const statusFilter = ["requested", "issued", "paid"].includes(String(sp.status || "")) ? String(sp.status) : "";

  // 2026-12-10 修 P0: 原写死 "ws-default-001", 生产真实 id 是 "ws-demo-001"
  // (ws-default-001 在清理生产库时已被删除) ⇒ 发票列表永远为空。
  const where: any = { workspaceId: await resolveDefaultWorkspaceId() };
  if (user.role === "advisor" || user.role === "leader" || user.role === "boss") {
    where.requestedById = user.id;
  }
  // finance + admin 看全部

  if (statusFilter) where.status = statusFilter;

  const invoices = await (prisma as any).invoice.findMany({
    where,
    include: {
      client: { select: { id: true, name: true } },
      requestedBy: { select: { id: true, name: true } },
      // 2026-12-22 品聘借鉴: 多对多 offer 关联 + 业绩分配 (含分步发放)
      offerLinks: {
        include: {
          offer: {
            select: {
              id: true,
              candidate: { select: { id: true, name: true } },
            },
          },
        },
      },
      allocations: true,
    },
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  const totalAmount = invoices.reduce((s: number, inv: any) => s + (inv.amount || 0), 0);
  const pendingAmount = invoices
    .filter((inv: any) => inv.status === "requested")
    .reduce((s: number, inv: any) => s + (inv.amount || 0), 0);

  return (
    <div className="adv-page">
      <PageHeader
        title="发票管理"
        description={roleDescription(user.role)}
        actions={
          <div className="adv-stats-2">
            <StatTile label="总金额" value={`¥${totalAmount.toLocaleString()}`} />
            <StatTile label="待审批" value={`¥${pendingAmount.toLocaleString()}`} tone="warn" />
          </div>
        }
      />

      <div className="adv-row adv-row--wrap adv-mb-3">
        {[
          { v: "", label: "全部" },
          { v: "requested", label: "待审批" },
          { v: "issued", label: "已开票未到款" },
          { v: "paid", label: "已收款" },
        ].map((f) => (
          <Link
            key={f.v}
            href={f.v ? `/advisor/invoices?status=${f.v}` : "/advisor/invoices"}
            className={statusFilter === f.v ? "ds-btn ds-btn--primary ds-btn--sm" : "ds-btn ds-btn--default ds-btn--sm"}
          >
            {f.label}
          </Link>
        ))}
      </div>

      <Card padded={false}>
        <CardBody>
          {invoices.length === 0 ? (
            <EmptyState title="暂无发票记录" description="有新的发票申请后会显示在这里" />
          ) : (
            <DataTable
              flush
              minWidth={880}
              head={
                <>
                  <th>客户</th>
                  <th className="adv-invoice-th-right">金额</th>
                  <th className="adv-invoice-th-right">税额</th>
                  <th>状态</th>
                  <th>申请人</th>
                  <th>时间</th>
                  <th>操作</th>
                </>
              }
              footer={`共 ${invoices.length} 张发票`}
            >
              {invoices.map((inv: any) => {
                const candidateNames = linkedCandidateNames(inv);
                const allocSummary = allocationSummary(inv);
                return (
                  <tr key={inv.id}>
                    <td data-label="客户">
                      <Link href={`/advisor/clients/${inv.clientId}`} className="adv-link">
                        {inv.client?.name || inv.clientId}
                      </Link>
                      {candidateNames.length > 0 ? (
                        <div className="adv-sub">候选人：{candidateNames.join("、")}</div>
                      ) : null}
                    </td>
                    <td data-label="金额" className="adv-money adv-money--strong">
                      ¥{(inv.amount || 0).toLocaleString()}
                      {inv.paidAmount != null ? (
                        <div className="adv-sub">已收 ¥{Number(inv.paidAmount).toLocaleString()}</div>
                      ) : null}
                      {allocSummary ? <div className="adv-sub">分配：{allocSummary}</div> : null}
                    </td>
                    <td data-label="税额" className="adv-money adv-muted">
                      ¥{(inv.taxAmount || 0).toLocaleString()}
                    </td>
                    <td data-label="状态">
                      <Tag tone={STATUS_TONE[inv.status] || "neutral"} size="sm">
                        {STATUS_LABEL[inv.status] || inv.status}
                      </Tag>
                      {Number(inv.refundAmount) > 0 ? (
                        <div className="adv-sub">
                          <Tag
                            tone={Number(inv.refundAmount) >= (Number(inv.amount) || 0) ? "danger" : "warn"}
                            size="sm"
                          >
                            {Number(inv.refundAmount) >= (Number(inv.amount) || 0) ? "已退款" : "部分退款"}
                          </Tag>{" "}
                          ¥{Number(inv.refundAmount).toLocaleString()}
                          {inv.refundedAt
                            ? `（${new Date(inv.refundedAt).toLocaleDateString("zh-CN")}）`
                            : ""}
                        </div>
                      ) : null}
                      {Number(inv.refundAmount) > 0 && inv.refundNote ? (
                        <div className="adv-sub">退款备注：{inv.refundNote}</div>
                      ) : null}
                      {inv.kind ? <div className="adv-sub">{inv.kind}</div> : null}
                      {inv.invoiceNumber ? <div className="adv-sub">发票号 {inv.invoiceNumber}</div> : null}
                    </td>
                    <td data-label="申请人">{inv.requestedBy?.name || inv.requestedById}</td>
                    <td data-label="时间">
                      <span className="adv-sub">
                        {new Date(inv.createdAt).toLocaleString("zh-CN", { hour12: false })}
                      </span>
                      {inv.dueDate ? (
                        <div className="adv-sub">
                          预计收款 {new Date(inv.dueDate).toLocaleDateString("zh-CN")}
                        </div>
                      ) : null}
                      {inv.issuedAt ? (
                        <div className="adv-sub">
                          开票 {new Date(inv.issuedAt).toLocaleDateString("zh-CN")}
                        </div>
                      ) : null}
                      {inv.paidAt ? (
                        <div className="adv-sub">
                          收款 {new Date(inv.paidAt).toLocaleDateString("zh-CN")}
                        </div>
                      ) : null}
                    </td>
                    <td data-label="操作">
                      <InvoiceActions
                        invoice={{
                          id: inv.id,
                          status: inv.status,
                          amount: Number(inv.amount) || 0,
                          invoiceNumber: inv.invoiceNumber ?? null,
                          requestedById: inv.requestedById,
                          financeApprovedAt: inv.financeApprovedAt ? new Date(inv.financeApprovedAt).toISOString() : null,
                          paidAt: inv.paidAt ? new Date(inv.paidAt).toISOString() : null,
                          paidAmount: inv.paidAmount ?? null,
                          // 2026-12-27 保证期未通过退款/红冲
                          refundAmount: inv.refundAmount ?? null,
                          refundedAt: inv.refundedAt ? new Date(inv.refundedAt).toISOString() : null,
                          refundNote: inv.refundNote ?? null,
                        }}
                        allocations={[...(inv.allocations || [])].sort((a: any, b: any) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()).map((a: any) => ({
                          id: a.id,
                          userName: a.userName ?? null,
                          percent: a.percent ?? null,
                          amount: a.amount ?? null,
                          payStep: a.payStep ?? 1,
                          paidAt: a.paidAt ? new Date(a.paidAt).toISOString() : null,
                        }))}
                        role={user.role}
                        userId={user.id}
                      />
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          )}
        </CardBody>
      </Card>

      <div className="adv-note adv-mt-3 adv-text-right">
        财务与管理员仅负责审批与查看发票
      </div>
    </div>
  );
}
