// AI Hunter · 首页经营区块 (2026-12-28 品聘借鉴第 4 项)
// 1) 经营指标条: 10 个经营指标 x (本月值 / 本年累计 / 环比% / 今日数)
// 2) 阶段快捷入口: 面试1面 / 面试2面 / 更多轮 / 签Offer / 入职 (跳转到已存在列表页)
// 3) 顾问排行榜: 本季度 / 本年度 按已到款金额排名 Top 8, 附 OKR 完成率
//
// 服务端组件 (async), 不标 use client; 范围与指标口径见 @/lib/home-kpi-stats 顶部注释。
// 设计: 设计系统 v2 组件 (Card / StatTile / DataTable / Tag / EmptyState), 不写内联 style, 不画图。

import Link from "next/link";
import {
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  StatTile,
  Tag,
} from "@/components/ds";
import { fmtMoney } from "@/lib/reports-scope";
import {
  loadHomeKpiBoard,
  type HomeKpiMetric,
  type LeaderboardRow,
} from "@/lib/home-kpi-stats";

/** 阶段快捷入口: 跳转到已存在的列表页 (不伪造页面不支持的 query 参数) */
export const HOME_STAGE_LINKS = [
  { key: "interview-1", label: "面试1面", href: "/interviews", note: "进入面试记录列表（现有页面暂不支持按轮次筛选）" },
  { key: "interview-2", label: "面试2面", href: "/interviews", note: "进入面试记录列表（现有页面暂不支持按轮次筛选）" },
  { key: "interview-more", label: "更多轮", href: "/interviews", note: "进入面试记录列表（现有页面暂不支持按轮次筛选）" },
  { key: "offer-signed", label: "签Offer", href: "/advisor/offers", note: "进入 Offer 管理列表" },
  { key: "onboard", label: "入职", href: "/post-hire", note: "进入入职跟进列表" },
] as const;

/** 排行榜最多展示人数 */
export const LEADERBOARD_LIMIT = 8;

function fmtKpiValue(metric: HomeKpiMetric, value: number): string {
  return metric.unit === "money" ? fmtMoney(value) : String(value);
}

function fmtMom(pct: number | null): string {
  if (pct == null) return "—";
  return `${pct > 0 ? "+" : ""}${pct}%`;
}

function metricTone(metric: HomeKpiMetric): "neutral" | "ok" | "warn" | "info" {
  if (metric.key === "paid") return "ok";
  if (metric.key === "unpaid") return "warn";
  if (metric.key === "interview") return "info";
  return "neutral";
}

function LeaderboardBlock({ title, rows }: { title: string; rows: LeaderboardRow[] }) {
  return (
    <div className="ai-stack ai-stack--tight">
      <div className="ai-row ai-row--between">
        <div className="ai-cell-title">{title}</div>
        <Tag tone="accent" size="sm">
          {rows.length} 位
        </Tag>
      </div>
      {rows.length === 0 ? (
        <EmptyState
          title="暂无排行数据"
          description="当前范围内该周期还没有已到款记录，产生回款后这里会自动出现排名。"
        />
      ) : (
        <DataTable
          flush
          minWidth={520}
          footer={`Top ${rows.length} · 按已到款金额降序`}
          head={
            <>
              <th>排名</th>
              <th>顾问</th>
              <th>已到款</th>
              <th>OKR 完成率</th>
            </>
          }
        >
          {rows.map((row) => (
            <tr key={row.userId}>
              <td data-label="排名">{row.rank}</td>
              <td data-label="顾问" className="ai-cell-title">
                {row.name}
              </td>
              <td data-label="已到款">{fmtMoney(row.paid)}</td>
              <td data-label="OKR 完成率" className="ai-cell-sub">
                {row.okrPct == null ? "—" : `${row.okrPct}%`}
              </td>
            </tr>
          ))}
        </DataTable>
      )}
    </div>
  );
}

export default async function HomeKpiStrip() {
  const board = await loadHomeKpiBoard();
  if (!board) return null;

  return (
    <section className="ai-stack pg-mb-4" aria-label="经营指标与快捷入口">
      <Card>
        <CardHeader
          title="经营指标"
          description={`本月值 · 本年累计 · 环比（本月 vs 上月）· 今日数 · 当前范围：${board.scopeLabel}`}
          extra={
            <Tag tone="accent" size="sm">
              {board.scopeLabel}
            </Tag>
          }
        />
        <CardBody>
          <div className="ai-stack ai-stack--tight">
            <div className="pg-stat-row">
              {board.metrics.map((metric) => (
                <StatTile
                  key={metric.key}
                  label={metric.label}
                  value={fmtKpiValue(metric, metric.month)}
                  hint={`本年 ${fmtKpiValue(metric, metric.year)} · 环比 ${fmtMom(metric.momPct)} · 今日 ${fmtKpiValue(metric, metric.today)}`}
                  tone={metricTone(metric)}
                />
              ))}
            </div>
            <div className="ai-muted">
              口径：已到款 = 已收款发票实收金额（按收款日落月）；未到款 = 已开票未收款发票金额（按开票日落月）；入职按入职日期落月；Offer 按创建时间落月；客户面试按面试时间落月（不含已取消）；推荐按发送时间落月；新增项目 / 客户 / 人才按创建时间落月；项目人选按加入项目时间落月。环比 = (本月 - 上月) ÷ 上月，上月为 0 显示 —。
            </div>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="阶段快捷入口"
          description="按招聘流程阶段直达对应列表页"
        />
        <CardBody>
          <div className="ai-stack ai-stack--tight">
            <div className="ai-row">
              {HOME_STAGE_LINKS.map((item) => (
                <Link
                  key={item.key}
                  href={item.href}
                  className="ds-btn ds-btn--default ds-btn--sm"
                  title={item.note}
                >
                  {item.label}
                </Link>
              ))}
            </div>
            <div className="ai-muted">
              说明：面试记录页（/interviews）当前只支持按状态筛选，不支持按轮次筛选；Offer 管理（/advisor/offers）与入职跟进（/post-hire）暂不支持按状态或阶段传参，因此各入口直接跳转到对应基础列表页。
            </div>
          </div>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="顾问排行榜"
          description="按已到款金额（实收）排名，口径与 /reports/finance、/reports/team 一致；完成率取 OKR 模块 progress"
          extra={
            <Link href="/reports/team" className="misc-link">
              查看员工业务统计 →
            </Link>
          }
        />
        <CardBody>
          <div className="misc-grid misc-grid--2">
            <LeaderboardBlock title={`本季度 · ${board.quarter.label}`} rows={board.quarter.rows} />
            <LeaderboardBlock title={`本年度 · ${board.year.label}`} rows={board.year.rows} />
          </div>
        </CardBody>
      </Card>
    </section>
  );
}
