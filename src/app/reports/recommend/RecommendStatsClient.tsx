// AI Hunter · 推荐统计客户端组件 (2026-12-28 报表优化项 6 新增)
//
// 按 scope 拉取 /api/recommendations/stats:
//   - 顶部 4 个指标: 已发送 / 客户已读 / 约面 / 已拒绝
//   - 拒绝原因分布表 + 画像反哺建议
// 注意: 本组件不得 import "@/lib/reports-scope" (依赖 prisma, server-only), 中文标签在本地维护。

"use client";

import { useEffect, useState } from "react";
import {
  Banner,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  StatTile,
  Tag,
} from "@/components/ds";

type Funnel = { sent: number; read: number; interview: number; rejected: number; total: number };

type RejectReasonRow = { reason: string; count: number; percent: number };

type Suggestion = { reason: string; count: number; percent: number; advice: string };

type StatsData = {
  funnel: Funnel;
  rejectReasons: RejectReasonRow[];
  suggestions: Suggestion[];
};

const EMPTY_FUNNEL: Funnel = { sent: 0, read: 0, interview: 0, rejected: 0, total: 0 };

// 拒绝原因中文映射 (与后端 5 类对齐); 未命中的原因显示原值
const REASON_LABEL: Record<string, string> = {
  salary: "薪资",
  experience: "经验",
  stability: "稳定性",
  culture: "文化",
  other: "其他",
};

function reasonLabel(reason: string): string {
  return REASON_LABEL[reason] || reason;
}

export default function RecommendStatsClient({ scope }: { scope: string }) {
  const [data, setData] = useState<StatsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const res = await fetch(`/api/recommendations/stats?scope=${encodeURIComponent(scope)}`);
        const j = await res.json();
        if (!res.ok || !j.ok) throw new Error(j.message || j.error || `HTTP ${res.status}`);
        if (cancelled) return;
        setData({
          funnel: j.funnel || EMPTY_FUNNEL,
          rejectReasons: j.rejectReasons || [],
          suggestions: j.suggestions || [],
        });
      } catch (e: any) {
        if (!cancelled) setError(e?.message || "加载失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [scope]);

  const funnel = data?.funnel || EMPTY_FUNNEL;
  const rejectReasons = data?.rejectReasons || [];
  const suggestions = data?.suggestions || [];
  const totalRejects = rejectReasons.reduce((a, r) => a + r.count, 0);

  return (
    <div className="ai-stack">
      {error && (
        <Banner tone="danger" title="加载失败">
          {error}
        </Banner>
      )}

      {loading && !data ? (
        <div className="ai-muted">加载中...</div>
      ) : (
        <>
          <div className="pg-stat-row pg-mb-4">
            <StatTile label="已发送" value={funnel.sent} tone="info" hint={`合计 ${funnel.total} 条`} />
            <StatTile label="客户已读" value={funnel.read} />
            <StatTile label="约面" value={funnel.interview} tone="ok" />
            <StatTile label="已拒绝" value={funnel.rejected} tone="danger" />
          </div>

          <div className="ai-muted">
            按推荐的当前状态统计（sent 已发送 → read 客户已读 → interview 约面 / rejected 已拒绝）。
          </div>

          <Card>
            <CardHeader
              title="拒绝原因分布"
              description="客户标记已拒绝时填写的拒绝原因占比"
              extra={
                <Tag tone="accent" size="sm">
                  {rejectReasons.length} 类
                </Tag>
              }
            />
            <CardBody>
              {rejectReasons.length === 0 ? (
                <EmptyState
                  title="暂无拒绝记录"
                  description="当前查看范围内还没有填写过拒绝原因的反馈记录。"
                />
              ) : (
                <DataTable
                  flush
                  minWidth={480}
                  footer={`共 ${totalRejects} 条拒绝记录`}
                  head={
                    <>
                      <th>原因</th>
                      <th>数量</th>
                      <th>占比</th>
                    </>
                  }
                >
                  {rejectReasons.map((r) => (
                    <tr key={r.reason}>
                      <td data-label="原因">{reasonLabel(r.reason)}</td>
                      <td data-label="数量">{r.count}</td>
                      <td data-label="占比">{r.percent}%</td>
                    </tr>
                  ))}
                </DataTable>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="画像反哺建议"
              description="同一项目 Top1 拒绝原因占比 ≥ 50% 且样本 ≥ 3 时给出画像修正建议"
            />
            <CardBody>
              {suggestions.length === 0 ? (
                <EmptyState
                  title="暂无画像反哺建议"
                  description="需要同一项目 Top1 拒绝原因占比 ≥ 50% 且样本 ≥ 3 时才会给出建议"
                />
              ) : (
                <div className="ai-stack ai-stack--tight">
                  {suggestions.map((s, idx) => (
                    <div key={`${s.reason}-${idx}`} className="ai-row">
                      <Tag tone="warn" size="sm">
                        {reasonLabel(s.reason)}
                      </Tag>
                      <span className="ai-cell-title">
                        {s.count} 条 / {s.percent}%
                      </span>
                      <span>{s.advice}</span>
                    </div>
                  ))}
                </div>
              )}
            </CardBody>
          </Card>
        </>
      )}
    </div>
  );
}
