// AI Hunter · 备注 / 沟通统计页 (2026-12-28 品聘借鉴 第 5 项)
//
// /reports/notes — 按顾问统计候选人沟通记录、客户联系记录（近 6 个月），以及按类型分布。
// 口径:
//   - 按 viewer.workspaceId 隔离
//   - 候选人沟通 = Communication（落在近 6 个月 occurredAt 内；归属顾问 = 候选人 ownerId，取不到归「未知顾问」）
//     非全量 scope 时按 Candidate.ownerId ∈ userIds 过滤
//   - 客户联系记录 = ClientContactLog（落在近 6 个月 contactedAt 内；归属顾问 = createdById）
//     非全量 scope 时按 createdById ∈ userIds 过滤
//   - 类型分布：Communication.type / ClientContactLog.type（未知类型直接显示原值）
//   - 表格最多展示 200 行
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + StatTile + Card + DataTable + Tag + EmptyState

import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
  getReportScopeUserIds,
  scopeLabel,
  fmtPct,
  lastNMonths,
} from "@/lib/reports-scope";
import { NavTabs, REPORT_TABS } from "@/components/NavTabs";
import { ReportScopeSwitch } from "@/components/ReportScopeSwitch";
import { ExportCsvButton } from "@/components/ExportCsvButton";
import { COMM_TYPE_LABEL } from "@/lib/labels";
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

/** 统计窗口月份数 */
const WINDOW_MONTHS = 6;
/** 单张表最多展示的行数 */
const TABLE_TAKE = 200;

/** 客户联系记录类型标签（ClientContactLog.type） */
const CONTACT_LOG_TYPE_LABEL: Record<string, string> = {
  call: "电话",
  visit: "拜访",
  wechat: "微信",
  email: "邮件",
  note: "备注",
};

function commTypeLabel(t: string): string {
  const k = (t ?? "").trim();
  if (!k) return "未分类";
  return COMM_TYPE_LABEL[k] ?? k;
}

function logTypeLabel(t: string): string {
  const k = (t ?? "").trim();
  if (!k) return "未分类";
  return CONTACT_LOG_TYPE_LABEL[k] ?? k;
}

function bump(map: Map<string, number>, key: string) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

type AdvisorRow = {
  advisorId: string;
  advisor: string;
  comm: number;
  logs: number;
  total: number;
};

type TypeRow = {
  source: string;
  type: string;
  count: number;
};

export default async function ReportsNotesPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/notes");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);

  // 近 6 个月窗口起点：lastNMonths 返回从早到晚，取第一个月的 start（当月 1 日 0 点）
  const windowMonths = lastNMonths(WINDOW_MONTHS);
  const since = windowMonths[0].start;

  const candidateWhere = {
    workspaceId: viewer.workspaceId,
    ...(userIds ? { ownerId: { in: userIds } } : {}),
  };

  const [comms, logs, users] = await Promise.all([
    prisma.communication.findMany({
      where: {
        occurredAt: { gte: since },
        candidate: candidateWhere,
      },
      select: {
        id: true,
        type: true,
        candidate: { select: { ownerId: true } },
      },
    }),
    prisma.clientContactLog.findMany({
      where: {
        workspaceId: viewer.workspaceId,
        contactedAt: { gte: since },
        ...(userIds ? { createdById: { in: userIds } } : {}),
      },
      select: { id: true, type: true, createdById: true },
    }),
    prisma.user.findMany({
      where: { workspaceId: viewer.workspaceId },
      select: { id: true, name: true },
    }),
  ]);

  const userNameById = new Map<string, string>(
    users.map((u) => [u.id, u.name] as [string, string]),
  );

  const commByAdvisor = new Map<string, number>();
  const logByAdvisor = new Map<string, number>();
  const commTypeMap = new Map<string, number>();
  const logTypeMap = new Map<string, number>();

  for (const c of comms) {
    const ownerId = c.candidate?.ownerId ?? "";
    bump(commByAdvisor, ownerId || "__unknown__");
    bump(commTypeMap, commTypeLabel(c.type));
  }
  for (const l of logs) {
    bump(logByAdvisor, l.createdById || "__unknown__");
    bump(logTypeMap, logTypeLabel(l.type));
  }

  const advisorIds = new Set<string>([
    ...commByAdvisor.keys(),
    ...logByAdvisor.keys(),
  ]);

  const allAdvisorRows: AdvisorRow[] = Array.from(advisorIds)
    .map((id) => {
      const comm = commByAdvisor.get(id) ?? 0;
      const lg = logByAdvisor.get(id) ?? 0;
      return {
        advisorId: id,
        advisor: id === "__unknown__" ? "未知顾问" : (userNameById.get(id) ?? "未知顾问"),
        comm,
        logs: lg,
        total: comm + lg,
      };
    })
    .sort((a, b) => b.total - a.total || a.advisor.localeCompare(b.advisor, "zh-CN"));

  const advisorRows = allAdvisorRows.slice(0, TABLE_TAKE);

  const allTypeRows: TypeRow[] = [
    ...Array.from(commTypeMap.entries()).map(([type, count]) => ({
      source: "候选人沟通",
      type,
      count,
    })),
    ...Array.from(logTypeMap.entries()).map(([type, count]) => ({
      source: "客户联系",
      type,
      count,
    })),
  ].sort((a, b) => b.count - a.count || a.source.localeCompare(b.source, "zh-CN"));

  const typeRows = allTypeRows.slice(0, TABLE_TAKE);

  const totalComm = comms.length;
  const totalLogs = logs.length;
  const totalAll = totalComm + totalLogs;
  const topAdvisor = allAdvisorRows[0];

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="备注统计"
        description={`候选人沟通与客户联系记录（近 ${WINDOW_MONTHS} 个月） · 当前范围：${scopeLabel(scope)}`}
        actions={<ExportCsvButton filename="备注统计" />}
      />

      <div className="ai-row pg-mb-4">
        <NavTabs items={REPORT_TABS} active="notes" />
        <ReportScopeSwitch
          basePath="/reports/notes"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="候选人沟通"
          value={totalComm}
          tone="info"
          hint={`近 ${WINDOW_MONTHS} 个月 Communication 记录数`}
        />
        <StatTile
          label="客户联系记录"
          value={totalLogs}
          tone="ok"
          hint={`近 ${WINDOW_MONTHS} 个月 ClientContactLog 记录数`}
        />
        <StatTile
          label="合计"
          value={totalAll}
          hint={`当前范围：${scopeLabel(scope)}`}
        />
        <StatTile
          label="最活跃顾问"
          value={topAdvisor ? topAdvisor.advisor : "—"}
          hint={topAdvisor ? `${topAdvisor.total} 条` : "暂无沟通记录"}
        />
      </div>

      {totalAll === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              title="暂无沟通与联系记录"
              description="当前查看范围内近 6 个月还没有候选人沟通或客户联系记录，切换查看范围或录入记录后再回来查看。"
            />
          </CardBody>
        </Card>
      ) : (
        <div className="ai-stack">
          <Card>
            <CardHeader
              title="按顾问统计"
              description={`候选人沟通归属候选人 ownerId，客户联系记录归属创建人 · 近 ${WINDOW_MONTHS} 个月`}
              extra={
                <Tag tone="accent" size="sm">
                  {allAdvisorRows.length} 位顾问
                </Tag>
              }
            />
            <CardBody>
              <DataTable
                flush
                minWidth={640}
                footer={`共 ${allAdvisorRows.length} 位顾问${allAdvisorRows.length > advisorRows.length ? `，仅显示前 ${advisorRows.length} 位` : ""}`}
                head={
                  <>
                    <th>顾问</th>
                    <th>候选人沟通</th>
                    <th>客户联系记录</th>
                    <th>合计</th>
                  </>
                }
              >
                {advisorRows.map((row) => (
                  <tr key={row.advisorId}>
                    <td data-label="顾问" className="ai-cell-title">
                      {row.advisor}
                    </td>
                    <td data-label="候选人沟通">{row.comm}</td>
                    <td data-label="客户联系记录">{row.logs}</td>
                    <td data-label="合计">{row.total}</td>
                  </tr>
                ))}
              </DataTable>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="按类型分布"
              description="候选人沟通按 Communication.type；客户联系按 ClientContactLog.type"
              extra={
                <Tag tone="neutral" size="sm">
                  {allTypeRows.length} 行
                </Tag>
              }
            />
            <CardBody>
              <DataTable
                flush
                minWidth={640}
                footer={`共 ${allTypeRows.length} 行类型分布${allTypeRows.length > typeRows.length ? `，仅显示前 ${typeRows.length} 行` : ""}`}
                head={
                  <>
                    <th>来源</th>
                    <th>类型</th>
                    <th>条数</th>
                    <th>占比</th>
                  </>
                }
              >
                {typeRows.map((row) => (
                  <tr key={`${row.source}:${row.type}`}>
                    <td data-label="来源">
                      <Tag tone="neutral" size="sm">
                        {row.source}
                      </Tag>
                    </td>
                    <td data-label="类型" className="ai-cell-title">
                      {row.type}
                    </td>
                    <td data-label="条数">{row.count}</td>
                    <td data-label="占比">{fmtPct(row.count, totalAll)}</td>
                  </tr>
                ))}
              </DataTable>
            </CardBody>
          </Card>

          <div className="ai-muted">
            口径：候选人沟通为 Communication 记录（按 occurredAt 落在近 6 个月，归属候选人 ownerId）；客户联系记录为
            ClientContactLog 记录（按 contactedAt 落在近 6 个月，归属创建人）；类型分布按两种记录各自的 type
            归类；占比分母为两类记录合计条数。
          </div>
        </div>
      )}
    </div>
  );
}
