// AI Hunter · 入职后汇总页 (2026-12-27 优化项 5 新增)
//
// /post-hire/summary — 拉 /api/post-hire/summary
//   顶部统计: 保证期中 / 已通过保证期 / 未通过保证期 / 逾期未入职
//   状态筛选 + 列表 (候选人 / 项目 / 顾问 / 入职日期 / 保证期至 / 状态)
//
// 设计: 设计系统 v2 —— PageHeader + Card + StatTile + Tag + Button
// 只使用 @/components/ds 组件 + 全局 class / 内联 style var(--ds-*)

"use client";

import { useState, useEffect, useCallback } from "react";
import { PageHeader, Card, CardBody, CardHeader, DataTable, StatTile, Tag, Button, Banner } from "@/components/ds";

type StatusKey = "probationing" | "passed" | "failed" | "overdue";

interface SummaryRow {
  candidateId: string;
  candidateName: string;
  projectId: string;
  projectTitle: string;
  advisorName: string;
  statusKey: StatusKey;
  statusLabel: string;
  onboardDate: string | null;
  probationEndDate: string | null;
  outcome: string | null;
  startDate: string | null;
}

interface SummaryStats {
  probationing: number;
  passed: number;
  failed: number;
  overdueOnboard: number;
  overdueGuarantee: number;
}

const STATUS_LABELS: Record<StatusKey, string> = {
  probationing: "保证期中",
  passed: "已通过保证期",
  failed: "未通过保证期",
  overdue: "逾期未入职",
};

const STATUS_TONE: Record<StatusKey, "accent" | "ok" | "danger" | "warn"> = {
  probationing: "accent",
  passed: "ok",
  failed: "danger",
  overdue: "warn",
};

const FILTERS: Array<{ key: StatusKey | ""; label: string }> = [
  { key: "", label: "全部" },
  { key: "probationing", label: "保证期中" },
  { key: "passed", label: "已通过保证期" },
  { key: "failed", label: "未通过保证期" },
  { key: "overdue", label: "逾期未入职" },
];

function formatLocalDate(iso: string | null): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function PostHireSummaryPage() {
  const [status, setStatus] = useState<StatusKey | "">("");
  const [rows, setRows] = useState<SummaryRow[]>([]);
  const [stats, setStats] = useState<SummaryStats>({
    probationing: 0,
    passed: 0,
    failed: 0,
    overdueOnboard: 0,
    overdueGuarantee: 0,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchSummary = useCallback(async (statusKey: StatusKey | "") => {
    setLoading(true);
    setError(null);
    try {
      const qs = statusKey ? `?status=${encodeURIComponent(statusKey)}` : "";
      const res = await fetch(`/api/post-hire/summary${qs}`);
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.message || j.error || `HTTP ${res.status}`);
      setRows(j.rows || []);
      setStats(
        j.stats || { probationing: 0, passed: 0, failed: 0, overdueOnboard: 0, overdueGuarantee: 0 },
      );
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSummary(status);
  }, [fetchSummary, status]);

  return (
    <div>
      <PageHeader
        title="入职后汇总"
        description="保证期到期 / 逾期未入职 / 转正结果一页看清"
        actions={
          <Button
            variant="default"
            onClick={() => fetchSummary(status)}
            disabled={loading}
          >
            {loading ? "刷新中..." : "刷新"}
          </Button>
        }
      />

      <div className="ai-stack">
        {error && (
          <Banner tone="danger" title="加载失败">
            {error}
          </Banner>
        )}

        {/* 顶部统计 */}
        <div className="pg-stat-row pg-mb-4">
          <StatTile label="保证期中" value={stats.probationing} tone="info" />
          <StatTile label="已通过保证期" value={stats.passed} tone="ok" />
          <StatTile label="未通过保证期" value={stats.failed} tone="danger" />
          <StatTile label="逾期未入职" value={stats.overdueOnboard} tone="warn" />
        </div>

        {/* 状态筛选按钮 */}
        <div className="ai-row">
          {FILTERS.map((f) => (
            <Button
              key={f.key || "all"}
              variant={status === f.key ? "primary" : "default"}
              size="sm"
              onClick={() => setStatus(f.key)}
            >
              {f.label}
            </Button>
          ))}
        </div>

        {/* 列表 */}
        <Card>
          <CardHeader
            title="入职后明细"
            extra={<Tag tone="accent" size="sm">{rows.length} 条</Tag>}
          />
          <CardBody>
            {loading && rows.length === 0 ? (
              <div className="ai-muted">加载中...</div>
            ) : rows.length === 0 ? (
              <div className="ai-muted">暂无记录</div>
            ) : (
              <DataTable
                flush
                minWidth={760}
                footer={`共 ${rows.length} 条`}
                head={
                  <>
                    <th>候选人</th>
                    <th>项目</th>
                    <th>顾问</th>
                    <th>入职日期</th>
                    <th>保证期至</th>
                    <th>状态</th>
                  </>
                }
              >
                {rows.map((r) => (
                  <tr key={`${r.candidateId}:${r.projectId}:${r.statusKey}`}>
                    <td data-label="候选人">{r.candidateName || "-"}</td>
                    <td data-label="项目" className="ai-cell-sub">{r.projectTitle || "-"}</td>
                    <td data-label="顾问" className="ai-cell-sub">{r.advisorName || "-"}</td>
                    <td data-label="入职日期" className="ai-cell-sub">
                      {formatLocalDate(r.onboardDate || r.startDate)}
                    </td>
                    <td data-label="保证期至" className="ai-cell-sub">
                      {formatLocalDate(r.probationEndDate)}
                    </td>
                    <td data-label="状态">
                      <Tag tone={STATUS_TONE[r.statusKey] || "neutral"} size="sm">
                        {r.statusLabel}
                      </Tag>
                    </td>
                  </tr>
                ))}
              </DataTable>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
