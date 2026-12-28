// AI Hunter · 老板端「战略规划」
// 结构: 页头 + 战略建议 + (关键决策项 / OKR + 行业情报)
// 视觉: 设计系统 v2 (ds-* 组件) + pages/misc.css

import {
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  PageHeader,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ExportCsvButton } from "@/components/ExportCsvButton";
// 2026-12-11: 战略决策与 OKR 改为**真实数据**
//   - 决策建议: 复用 boss-metrics 的真实洞察
//   - OKR: 读 prisma Okr 表 (原来 4 条全写死: 营收 ¥14.8M / 新增客户 60 家 / 团队扩至 70 人)
import { loadBossMetrics } from "@/lib/boss-metrics";
import { NavTabs, BOSS_TABS } from "@/components/NavTabs";
import { prisma } from "@/lib/prisma";

/** 进度条: 纯色, 不带渐变 */
function Progress({ value, label, tone }: { value: number; label?: string; tone?: "ok" | "warn" | "danger" }) {
  const width = Math.max(0, Math.min(100, value));
  return (
    <div className="misc-progress">
      <div className="misc-progress__track">
        <div
          className={`misc-progress__fill${tone ? ` misc-progress__fill--${tone}` : ""}`}
          style={{ width: `${width}%` }}
        />
      </div>
      <span className="misc-progress__num">{label ?? value}</span>
    </div>
  );
}

export default async function BossStrategyPage() {
  const m = await loadBossMetrics();
  // ---- 当前季度 (按服务器日期动态计算, 不再写死 Q3) ----
  const now = new Date();
  const year = now.getFullYear();
  const quarter = Math.floor(now.getMonth() / 3) + 1;
  // ---- 真实 OKR ----
  const okrRows = await (prisma as any).okr.findMany({
    where: { status: { not: "archived" } },
    select: { id: true, objective: true, progress: true, health: true, user: { select: { name: true } } },
    orderBy: { updatedAt: "desc" },
    take: 12,
  });
  const OKRS = okrRows.map((o: any) => ({
    id: o.id,
    o: "OKR",
    title: o.objective,
    k: Math.round((o.progress || 0) * 100),
    txt: `负责人 ${o.user?.name || "—"}`,
    tone: (o.health === "off_track" ? "danger" : o.health === "at_risk" ? "warn" : "ok") as "ok" | "warn" | "danger",
  }));
  // ---- 真实决策建议 (由真实数据推导) ----
  const DECISIONS = m.insights.map((t, i) => ({
    id: `d-${i}`,
    tag: i === 0 ? "关注" : "提示",
    tone: (i === 0 ? "warn" : "accent") as any,
    title: `提示 #${i + 1}`,
    body: t,
  }));
  return (
    <div className="misc-page ds-page">
      <PageHeader
        title={`${year} Q${quarter} 战略规划`}
        description="基于内部经营数据汇总"
        actions={
          <>
            <ExportCsvButton filename="战略规划" label="导出 CSV" />
            <Button variant="primary" size="md" disabled title="即将上线">
              小有 · 重新规划
            </Button>
          </>
        }
      />

      {/* 2026-12-19: 归入「经营总览」合并入口, 页内 tab 互切 */}
      <NavTabs items={BOSS_TABS} active="strategy" />

      {/* 战略建议 (数据源: boss-metrics 真实洞察) */}
      <div className="misc-ai">
        <div className="misc-ai__hd">
          <span className="misc-ai__label">
            <Icon name="robot" size={16} />
            {year} Q{quarter} 战略建议（由小有综合分析）
          </span>
          <span className="misc-ai__ts">基于当前经营数据</span>
        </div>
        <div className="misc-ai__body">
          {m.insights.length > 0 ? (
            <>
              <p>
                根据当前经营数据，共 <strong>{m.insights.length}</strong> 项需要关注：
              </p>
              <ol className="misc-ai__list">
                {m.insights.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ol>
            </>
          ) : (
            <p>当前经营数据未发现需要立即处理的战略事项。</p>
          )}
        </div>
        <div className="misc-ai__actions">
          <Button variant="primary" size="sm" disabled title="即将上线">
            生成详细行动计划
          </Button>
          <Button variant="default" size="sm" disabled title="即将上线">
            查看历史决策
          </Button>
        </div>
      </div>

      <div className="misc-grid misc-grid--wide">
        {/* 关键决策项 */}
        <Card padded={false}>
          <CardHeader
            title={`关键决策项 · ${DECISIONS.length} 项`}
            description="根据当前经营数据自动汇总"
          />
          <CardBody>
            {DECISIONS.length > 0 ? (
              DECISIONS.map((d) => (
                <div key={d.id} className="misc-item">
                  <div className="misc-item__hd">
                    <Tag tone={d.tone} size="sm">
                      {d.tag}
                    </Tag>
                    <span className="misc-item__title">{d.title}</span>
                  </div>
                  <p className="misc-item__body">{d.body}</p>
                </div>
              ))
            ) : (
              <EmptyState
                title="暂无待确认的决策项"
                description="当前经营数据未发现需要立即处理的战略事项。"
                icon={<Icon name="inbox" size={24} />}
              />
            )}
          </CardBody>
        </Card>

        <div className="misc-stack">
          {/* OKR */}
          <Card>
            <CardHeader title="OKR" description="目标进度与关键结果" />
            <CardBody>
              {OKRS.length > 0 ? (
                OKRS.map((g) => (
                  <div key={g.id} className="misc-okr">
                    <div className="misc-okr__hd">
                      <Tag tone="accent" size="sm">
                        {g.o}
                      </Tag>
                      <span className="misc-okr__title">{g.title}</span>
                    </div>
                    <Progress value={g.k} label={`KR: ${g.k}%`} tone={g.tone} />
                    <div className="misc-okr__txt">{g.txt}</div>
                  </div>
                ))
              ) : (
                <EmptyState
                  title="还没有录入 OKR"
                  description="录入目标与关键结果后会在这里显示进度。"
                  icon={<Icon name="target" size={24} />}
                />
              )}
            </CardBody>
          </Card>

          {/* 行业情报 */}
          <div className="misc-ai">
            <div className="misc-ai__hd">
              <span className="misc-ai__label">
                <Icon name="globe" size={16} />
                行业情报
              </span>
              <span className="misc-ai__ts">即将上线</span>
            </div>
            <div className="misc-ai__body">
              <p>行业情报数据源尚未接入，暂不展示外部行业动态。</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
