// AI Hunter · 目标完成情况报表页 (2026-12-28 报表优化项 10 新增)
//
// /reports/targets — 接 OKR 模块 (/advisor/okr), 展示目标完成率与关键结果达成。
// 口径:
//   - 按 viewer.workspaceId 隔离; scope 非全量时按 Okr.userId 过滤
//   - 已归档 (archived) OKR 不参与统计; 按 periodStart 倒序最多取 50 条
//   - 完成率 = Okr.progress (0-1) 折算百分比; 达标 = progress >= 1 或 health === "done"
//   - 需关注 = health 为 at_risk / behind
//   - 关键结果取自 Okr.keyResults JSON 数组, 每个 KR 一行, 总行数上限 150
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + StatTile + Card + DataTable + EmptyState

import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
  getReportScopeUserIds,
  scopeLabel,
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

/** OKR 周期 → 中文名 */
const OKR_PERIOD_LABEL: Record<string, string> = {
  weekly: "周",
  monthly: "月",
  quarterly: "季",
};

/** OKR 状态 → 中文 + Tag 色 (其余状态走中性) */
const OKR_STATUS_META: Record<string, { label: string; tone: "ok" | "accent" | "neutral" }> = {
  active: { label: "进行中", tone: "ok" },
  completed: { label: "已完成", tone: "accent" },
};

/** OKR 健康度 → 中文 + Tag 色 (未知值走中性) */
const OKR_HEALTH_META: Record<string, { label: string; tone: "ok" | "warn" | "danger" | "neutral" }> = {
  on_track: { label: "正常", tone: "ok" },
  at_risk: { label: "有风险", tone: "warn" },
  behind: { label: "落后", tone: "danger" },
  done: { label: "完成", tone: "ok" },
};

/** 列表最多展示的 OKR 数 */
const OKR_TAKE = 50;
/** 关键结果表最多展示的行数 */
const KR_ROW_LIMIT = 150;
/** 目标文案截断长度 (完整内容走 title 悬浮提示) */
const OBJECTIVE_MAX = 60;

/** 关键结果项 (keyResults JSON 数组元素) */
interface KrItem {
  id?: string;
  name?: string;
  title?: string;
  target?: number;
  current?: number;
  weight?: number;
  unit?: string;
}

/** 关键结果表的一行 (扁平化) */
interface KrRow {
  key: string;
  ownerName: string;
  objective: string;
  krName: string;
  current: number;
  target: number;
  unit: string;
  rate: string;
}

/** 解析 keyResults JSON: 容错, 非数组一律返回空数组 */
function parseKeyResults(json: string | null | undefined): KrItem[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as KrItem[]) : [];
  } catch {
    return [];
  }
}

/** 截断长文案 */
function truncateText(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…`;
}

/** 数值安全转数字 (非有限数按 0, 避免除零 / NaN) */
function toNum(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

export default async function ReportsTargetsPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/targets");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);

  // OKR 范围过滤: 按 workspaceId 隔离 + 范围 userIds + 排除已归档
  const okrs = await prisma.okr.findMany({
    where: {
      workspaceId: viewer.workspaceId,
      ...(userIds !== null ? { userId: { in: userIds } } : {}),
      status: { not: "archived" },
    },
    orderBy: { periodStart: "desc" },
    take: OKR_TAKE,
  });

  // 人员姓名: 按 userId 去重后一次取回
  const ownerIds = Array.from(new Set(okrs.map((o) => o.userId)));
  const owners =
    ownerIds.length > 0
      ? await prisma.user.findMany({
          where: { id: { in: ownerIds } },
          select: { id: true, name: true, role: true },
        })
      : [];
  const ownerNameById = new Map<string, string>();
  for (const u of owners) ownerNameById.set(u.id, u.name || "—");

  // 顶部指标: 目标数 / 平均完成率 / 达标 / 需关注
  const totalCount = okrs.length;
  const avgProgressText =
    totalCount > 0
      ? `${Math.round(
          (okrs.reduce((sum, o) => sum + toNum(o.progress), 0) / totalCount) * 100,
        )}%`
      : "—";
  const achievedCount = okrs.filter(
    (o) => toNum(o.progress) >= 1 || o.health === "done",
  ).length;
  const attentionCount = okrs.filter(
    (o) => o.health === "at_risk" || o.health === "behind",
  ).length;

  // 关键结果扁平化: 每个 KR 一行, 总行数上限 KR_ROW_LIMIT
  const krRows: KrRow[] = [];
  let krTotal = 0;
  for (const o of okrs) {
    const krs = parseKeyResults(o.keyResults);
    for (let i = 0; i < krs.length; i++) {
      const kr = krs[i] ?? {};
      krTotal += 1;
      if (krRows.length >= KR_ROW_LIMIT) continue;
      const current = toNum(kr.current);
      const target = toNum(kr.target);
      krRows.push({
        key: `${o.id}-${i}`,
        ownerName: ownerNameById.get(o.userId) ?? "—",
        objective: o.objective,
        krName: kr.name || kr.title || "—",
        current,
        target,
        unit: kr.unit ?? "",
        rate: target > 0 ? `${Math.round((current / target) * 100)}%` : "—",
      });
    }
  }

  const krFooter =
    krTotal > krRows.length
      ? `共 ${krTotal} 个关键结果，仅显示前 ${krRows.length} 个（上限 ${KR_ROW_LIMIT}）`
      : `共 ${krRows.length} 个关键结果`;

  const emptyOkrNode = (
    <EmptyState
      title="暂无 OKR 目标"
      description="到 OKR 模块（/advisor/okr）录入月/季度目标后，这里会自动显示目标完成率"
    />
  );

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="目标完成情况"
        description={`目标完成率与关键结果达成 · 当前范围：${scopeLabel(scope)}`}
        actions={
          <>
            <Link href="/advisor/okr" className="ds-btn ds-btn--default ds-btn--sm">
              录入 OKR
            </Link>
            <ExportCsvButton filename="目标完成" />
          </>
        }
      />

      <div className="ai-row pg-mb-4">
        <NavTabs items={REPORT_TABS} active="targets" />
        <ReportScopeSwitch
          basePath="/reports/targets"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="目标数"
          value={totalCount}
          tone="info"
          hint={`当前范围：${scopeLabel(scope)}`}
        />
        <StatTile label="平均完成率" value={avgProgressText} />
        <StatTile label="达标" value={achievedCount} tone="ok" />
        <StatTile
          label="需关注"
          value={attentionCount}
          tone={attentionCount > 0 ? "warn" : "neutral"}
        />
      </div>

      <div className="ai-stack">
        <Card>
          <CardHeader
            title="目标完成情况"
            description={`当前范围内未归档 OKR，按周期起始时间倒序最多显示 ${OKR_TAKE} 条`}
            extra={
              <Tag tone="accent" size="sm">
                {totalCount} 个目标
              </Tag>
            }
          />
          <CardBody>
            {totalCount === 0 ? (
              emptyOkrNode
            ) : (
              <DataTable
                flush
                minWidth={980}
                footer={`共 ${totalCount} 个目标`}
                head={
                  <>
                    <th>顾问</th>
                    <th>目标</th>
                    <th>周期</th>
                    <th>周期起止</th>
                    <th>完成率</th>
                    <th>状态</th>
                    <th>健康度</th>
                  </>
                }
              >
                {okrs.map((o) => {
                  const statusMeta = OKR_STATUS_META[o.status] ?? {
                    label: o.status || "—",
                    tone: "neutral" as const,
                  };
                  const healthMeta = OKR_HEALTH_META[o.health] ?? {
                    label: o.health || "—",
                    tone: "neutral" as const,
                  };
                  const progressPct = Math.round(toNum(o.progress) * 100);
                  return (
                    <tr key={o.id}>
                      <td data-label="顾问" className="ai-cell-title">
                        {ownerNameById.get(o.userId) ?? "—"}
                      </td>
                      <td data-label="目标" title={o.objective}>
                        {truncateText(o.objective, OBJECTIVE_MAX)}
                      </td>
                      <td data-label="周期">{OKR_PERIOD_LABEL[o.period] ?? o.period}</td>
                      <td data-label="周期起止" className="ai-cell-sub">
                        {`${fmtDate(o.periodStart)} ~ ${fmtDate(o.periodEnd)}`}
                      </td>
                      <td data-label="完成率">{`${progressPct}%`}</td>
                      <td data-label="状态">
                        <Tag tone={statusMeta.tone} size="sm">
                          {statusMeta.label}
                        </Tag>
                      </td>
                      <td data-label="健康度">
                        <Tag tone={healthMeta.tone} size="sm">
                          {healthMeta.label}
                        </Tag>
                      </td>
                    </tr>
                  );
                })}
              </DataTable>
            )}
            <div className="ai-muted">
              目标完成率接 OKR 模块（/advisor/okr），以 Okr.progress（0–1）折算百分比；关键结果取自 keyResults JSON；已归档 OKR 不参与统计。
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="关键结果达成"
            description="逐条列出当前范围内 OKR 的关键结果（keyResults）与达成率"
            extra={
              <Tag tone="neutral" size="sm">
                {krRows.length} 条关键结果
              </Tag>
            }
          />
          <CardBody>
            {totalCount === 0 ? (
              emptyOkrNode
            ) : krRows.length === 0 ? (
              <EmptyState
                title="暂无关键结果"
                description="当前范围内的 OKR 还没有录入关键结果（keyResults）。"
              />
            ) : (
              <DataTable
                flush
                minWidth={1000}
                footer={krFooter}
                head={
                  <>
                    <th>顾问</th>
                    <th>目标</th>
                    <th>关键结果</th>
                    <th>当前</th>
                    <th>目标值</th>
                    <th>单位</th>
                    <th>达成率</th>
                  </>
                }
              >
                {krRows.map((row) => (
                  <tr key={row.key}>
                    <td data-label="顾问" className="ai-cell-title">
                      {row.ownerName}
                    </td>
                    <td data-label="目标" title={row.objective}>
                      {truncateText(row.objective, OBJECTIVE_MAX)}
                    </td>
                    <td data-label="关键结果">{row.krName}</td>
                    <td data-label="当前">{row.current}</td>
                    <td data-label="目标值">{row.target}</td>
                    <td data-label="单位" className="ai-cell-sub">
                      {row.unit || "—"}
                    </td>
                    <td data-label="达成率">{row.rate}</td>
                  </tr>
                ))}
              </DataTable>
            )}
            <div className="ai-muted">
              关键结果取自 Okr.keyResults JSON（name / current / target / unit）；达成率 = current ÷ target（target 大于 0 时计算，否则显示 —）；
              每个 OKR 的关键结果逐条展开，最多显示 {KR_ROW_LIMIT} 行。
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
