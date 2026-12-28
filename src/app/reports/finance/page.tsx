// AI Hunter · 财务汇总页 (2026-12-28 报表优化项 5 新增)
//
// /reports/finance — 发票应收/到款/逾期/退款汇总 + 最近应收 + 退款发票 + 业绩分配未申请发票。
// 口径:
//   - 按 viewer.workspaceId 隔离; scope 非全量时发票按 requestedById 过滤, Offer 按 createdById 过滤
//   - 申请中 = status requested; 未到款 = status issued; 逾期未到款 = issued 且 dueDate < now
//   - 已到款 = status paid, 金额取 paidAmount ?? amount
//   - 退款 = paid 且 refundAmount > 0; 全部退款 = refundAmount >= (paidAmount ?? amount), 其余为部分退款
//   - 业绩分配未申请发票 = Offer 状态 accepted / invoiced 且 invoiceId 为空、发票关联为空
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + StatTile + Card + DataTable + EmptyState

import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
  getReportScopeUserIds,
  scopeLabel,
  fmtMoney,
  fmtDate,
} from "@/lib/reports-scope";
import { NavTabs, REPORT_TABS } from "@/components/NavTabs";
import { ReportScopeSwitch } from "@/components/ReportScopeSwitch";
import { ExportCsvButton } from "@/components/ExportCsvButton";
import {
  PageHeader,
  Card,
  CardHeader,
  CardBody,
  DataTable,
  StatTile,
  Tag,
  EmptyState,
} from "@/components/ds";

export const dynamic = "force-dynamic";

/** 最近应收展示条数 */
const RECEIVABLE_TAKE = 10;

/** Offer 状态文案 */
const OFFER_STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  issued: "已发 Offer",
  accepted: "已接受",
  invoiced: "已开票",
  closed: "已关闭",
};

/** Offer 状态标签色 */
const OFFER_STATUS_TONE: Record<string, "neutral" | "info" | "ok" | "accent" | "warn"> = {
  draft: "neutral",
  issued: "info",
  accepted: "ok",
  invoiced: "accent",
  closed: "neutral",
};

/** 从 Offer.statusHistory 里找最后一次 to === "accepted" 的时间, 解析失败返回 null */
function lastAcceptedAt(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    let found: string | null = null;
    for (const item of arr) {
      if (item && typeof item === "object" && (item as { to?: unknown }).to === "accepted") {
        const at = (item as { at?: unknown }).at;
        if (typeof at === "string" && at) found = at;
      }
    }
    return found;
  } catch {
    return null;
  }
}

export default async function ReportsFinancePage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/finance");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);
  const now = new Date();

  const invoiceWhere = {
    workspaceId: viewer.workspaceId,
    ...(userIds ? { requestedById: { in: userIds } } : {}),
  };

  const [invoices, offers] = await Promise.all([
    prisma.invoice.findMany({
      where: invoiceWhere,
      include: {
        client: { select: { name: true } },
        allocations: true,
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.offer.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        status: { in: ["accepted", "invoiced"] },
        ...(userIds ? { createdById: { in: userIds } } : {}),
      },
      select: {
        id: true,
        status: true,
        position: true,
        salary: true,
        fee: true,
        feeRate: true,
        invoiceId: true,
        note: true,
        statusHistory: true,
        createdAt: true,
        updatedAt: true,
        candidate: { select: { name: true } },
        project: { select: { title: true, client: { select: { name: true } } } },
        createdBy: { select: { name: true } },
        invoiceLinks: { select: { invoiceId: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
    }),
  ]);

  // 发票指标聚合
  let requestedCount = 0;
  let requestedAmount = 0;
  let issuedCount = 0;
  let issuedAmount = 0;
  let overdueCount = 0;
  let overdueAmount = 0;
  let paidCount = 0;
  let paidTotal = 0;
  let refundCount = 0;
  let refundTotal = 0;
  let refundFullCount = 0;
  let refundPartialCount = 0;
  let cancelledCount = 0;

  const isOverdue = (inv: { dueDate: Date | null; status: string }) =>
    inv.dueDate != null && inv.dueDate.getTime() < now.getTime() && (inv.status === "issued" || inv.status === "requested");

  for (const inv of invoices) {
    const amount = Number(inv.amount) || 0;
    if (inv.status === "requested") {
      requestedCount += 1;
      requestedAmount += amount;
    } else if (inv.status === "issued") {
      issuedCount += 1;
      issuedAmount += amount;
    } else if (inv.status === "paid") {
      const paid = inv.paidAmount ?? amount;
      paidCount += 1;
      paidTotal += paid;
      const refund = inv.refundAmount ?? 0;
      if (refund > 0) {
        refundCount += 1;
        refundTotal += refund;
        if (refund >= paid) refundFullCount += 1;
        else refundPartialCount += 1;
      }
    } else if (inv.status === "cancelled") {
      cancelledCount += 1;
    }
    if (inv.status === "issued" && isOverdue(inv)) {
      overdueCount += 1;
      overdueAmount += amount;
    }
  }

  // 最近应收: requested / issued 按 dueDate 升序 (null 排最后) 取前 10
  const recentReceivables = invoices
    .filter((inv) => inv.status === "requested" || inv.status === "issued")
    .slice()
    .sort((a, b) => {
      const ta = a.dueDate ? a.dueDate.getTime() : Number.POSITIVE_INFINITY;
      const tb = b.dueDate ? b.dueDate.getTime() : Number.POSITIVE_INFINITY;
      return ta - tb;
    })
    .slice(0, RECEIVABLE_TAKE);

  // 退款发票: 已到款且有退款金额
  const refundInvoices = invoices.filter(
    (inv) => inv.status === "paid" && (inv.refundAmount ?? 0) > 0,
  );

  // 业绩分配未申请发票: accepted / invoiced 且未关联任何发票
  const pendingOffers = offers.filter(
    (o) => !o.invoiceId && o.invoiceLinks.length === 0,
  );

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="财务汇总"
        description={`发票申请、未到款、逾期未到款、已到款与退款一页看清 · 当前范围：${scopeLabel(scope)}`}
        actions={<ExportCsvButton filename="财务汇总" />}
      />

      <div className="ai-row">
        <NavTabs items={REPORT_TABS} active="finance" />
        <ReportScopeSwitch
          basePath="/reports/finance"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile label="申请中" value={fmtMoney(requestedAmount)} tone="info" hint={`${requestedCount} 笔`} />
        <StatTile label="未到款" value={fmtMoney(issuedAmount)} tone="warn" hint={`${issuedCount} 笔`} />
        <StatTile label="逾期未到款" value={fmtMoney(overdueAmount)} tone="danger" hint={`${overdueCount} 笔`} />
        <StatTile label="已到款" value={fmtMoney(paidTotal)} tone="ok" hint={`${paidCount} 笔`} />
        <StatTile
          label="退款合计"
          value={fmtMoney(refundTotal)}
          tone="warn"
          hint={`全部 ${refundFullCount} / 部分 ${refundPartialCount} 笔`}
        />
      </div>

      <div className="ai-stack">
        <div className="ai-muted">
          口径：已到款金额取实收（无实收取发票金额）；逾期未到款 = 已开票且预计收款日早于今天仍未收款；退款按已到款发票的退款金额统计（全部退款 = 退款金额不小于实收）；已取消发票 {cancelledCount} 笔不计入以上指标。
        </div>

        <Card>
          <CardHeader
            title="最近应收"
            description="申请中与已开票待收款的发票，按预计收款日从近到远排列"
            extra={
              <Tag tone="accent" size="sm">
                {recentReceivables.length} 条
              </Tag>
            }
          />
          <CardBody>
            {recentReceivables.length === 0 ? (
              <EmptyState
                title="暂无应收发票"
                description="当前查看范围内没有申请中或已开票待收款的发票。"
              />
            ) : (
              <DataTable
                flush
                minWidth={760}
                footer={`共 ${recentReceivables.length} 条`}
                head={
                  <>
                    <th>客户</th>
                    <th>金额</th>
                    <th>状态</th>
                    <th>预计收款日</th>
                    <th>是否逾期</th>
                  </>
                }
              >
                {recentReceivables.map((inv) => {
                  const overdue = isOverdue(inv);
                  return (
                    <tr key={inv.id}>
                      <td data-label="客户" className="ai-cell-title">
                        {inv.client?.name ?? "—"}
                      </td>
                      <td data-label="金额">{fmtMoney(inv.amount)}</td>
                      <td data-label="状态">
                        <Tag tone={inv.status === "requested" ? "warn" : "info"} size="sm">
                          {inv.status === "requested" ? "申请中" : "已开票待收款"}
                        </Tag>
                      </td>
                      <td data-label="预计收款日" className="ai-cell-sub">
                        {fmtDate(inv.dueDate)}
                      </td>
                      <td data-label="是否逾期">
                        {overdue ? (
                          <Tag tone="danger" size="sm">逾期</Tag>
                        ) : (
                          <span className="ai-muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="退款发票"
            description="已到款发票中发生退款（全部 / 部分）的记录"
            extra={
              <Tag tone="warn" size="sm">
                {refundInvoices.length} 条
              </Tag>
            }
          />
          <CardBody>
            {refundInvoices.length === 0 ? (
              <EmptyState title="暂无退款记录" description="当前查看范围内还没有发生退款的发票。" />
            ) : (
              <DataTable
                flush
                minWidth={980}
                footer={`共 ${refundInvoices.length} 条`}
                head={
                  <>
                    <th>客户</th>
                    <th>发票金额</th>
                    <th>实收</th>
                    <th>退款金额</th>
                    <th>类型</th>
                    <th>退款日期</th>
                    <th>备注</th>
                  </>
                }
              >
                {refundInvoices.map((inv) => {
                  const paid = inv.paidAmount ?? inv.amount;
                  const refund = inv.refundAmount ?? 0;
                  const full = refund >= paid;
                  return (
                    <tr key={inv.id}>
                      <td data-label="客户" className="ai-cell-title">
                        {inv.client?.name ?? "—"}
                      </td>
                      <td data-label="发票金额">{fmtMoney(inv.amount)}</td>
                      <td data-label="实收">{fmtMoney(paid)}</td>
                      <td data-label="退款金额">{fmtMoney(refund)}</td>
                      <td data-label="类型">
                        <Tag tone={full ? "danger" : "warn"} size="sm">
                          {full ? "全部退款" : "部分退款"}
                        </Tag>
                      </td>
                      <td data-label="退款日期" className="ai-cell-sub">
                        {fmtDate(inv.refundedAt)}
                      </td>
                      <td data-label="备注" className="ai-cell-sub">
                        {inv.refundNote || "—"}
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="业绩分配未申请发票"
            description="已接受或已开票但尚未关联任何发票的 Offer"
            extra={
              <Tag tone="info" size="sm">
                {pendingOffers.length} 条
              </Tag>
            }
          />
          <CardBody>
            <div className="ai-muted">
              口径：Offer 状态为「已接受」或「已开票」，且尚未关联任何发票（未挂主发票、也没有发票关联记录）即视为待申请开票。
            </div>
            {pendingOffers.length === 0 ? (
              <EmptyState
                title="暂无待开票 Offer"
                description="当前查看范围内所有已接受 / 已开票的 Offer 都已关联发票。"
              />
            ) : (
              <DataTable
                flush
                minWidth={1080}
                footer={`共 ${pendingOffers.length} 条`}
                head={
                  <>
                    <th>候选人</th>
                    <th>项目</th>
                    <th>客户</th>
                    <th>职位</th>
                    <th>Offer 状态</th>
                    <th>承诺费用</th>
                    <th>年薪</th>
                    <th>接受时间</th>
                    <th>顾问</th>
                  </>
                }
              >
                {pendingOffers.map((o) => {
                  const acceptedAt = lastAcceptedAt(o.statusHistory);
                  return (
                    <tr key={o.id}>
                      <td data-label="候选人" className="ai-cell-title">
                        {o.candidate?.name ?? "—"}
                      </td>
                      <td data-label="项目" className="ai-cell-sub">
                        {o.project?.title ?? "—"}
                      </td>
                      <td data-label="客户" className="ai-cell-sub">
                        {o.project?.client?.name ?? "—"}
                      </td>
                      <td data-label="职位" className="ai-cell-sub">
                        {o.position || "—"}
                      </td>
                      <td data-label="Offer 状态">
                        <Tag tone={OFFER_STATUS_TONE[o.status] ?? "neutral"} size="sm">
                          {OFFER_STATUS_LABEL[o.status] ?? o.status}
                        </Tag>
                      </td>
                      <td data-label="承诺费用">
                        {o.fee != null ? fmtMoney(o.fee) : "—"}
                      </td>
                      <td data-label="年薪">{fmtMoney(o.salary)}</td>
                      <td data-label="接受时间" className="ai-cell-sub">
                        {fmtDate(acceptedAt ?? o.updatedAt)}
                      </td>
                      <td data-label="顾问" className="ai-cell-sub">
                        {o.createdBy?.name ?? "—"}
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
