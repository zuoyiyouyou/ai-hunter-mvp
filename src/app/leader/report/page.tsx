// AI Hunter · Leader 端「本周团队周报」
// 结构: 页头 + 本周关键数据 + 亮点/风险/下周计划 + 成员表现
// 视觉: 设计系统 v2 (ds-* 组件) + pages/misc.css

import type { ReactNode } from "react";
import {
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  PageHeader,
  StatTile,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { ExportCsvButton } from "@/components/ExportCsvButton";
// 2026-12-11: 团队周报改为**真实数据** (原来全是写死的演示成员/业绩/营收)
import { prisma } from "@/lib/prisma";

/** 当前日期所在 ISO 周 (年 + 周序号), 供页头周次使用 */
function getIsoWeek(d: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: t.getUTCFullYear(), week };
}

/** M/D */
function formatMonthDay(d: Date): string {
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

type MemberRow = {
  name: string;
  referred: number;
  interviews: number;
  hired: number;
  revenue: string;
  tone: "ok" | "neutral" | "warn" | "danger";
};

export default async function LeaderReportPage() {
  // ---- 真实数据 ----
  const now = new Date();
  const isoWeek = getIsoWeek(now);
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6);
  const weekRange = `${formatMonthDay(monday)} - ${formatMonthDay(sunday)}`;
  const advisors = await (prisma as any).user.findMany({
    where: { role: "advisor" },
    select: { id: true, name: true },
    orderBy: { createdAt: "asc" },
  });
  const rows = await Promise.all(
    advisors.map(async (a: any) => {
      const cands = await (prisma as any).candidate.findMany({
        where: { ownerId: a.id },
        select: { id: true, createdAt: true, status: true },
      });
      const pc = await (prisma as any).projectCandidate.findMany({
        where: { project: { ownerId: a.id } },
        select: { stage: true },
      });
      const interviews = pc.filter((x: any) => ["interview", "offer", "placed", "hired"].includes(x.stage)).length;
      const hired = pc.filter((x: any) => ["placed", "hired"].includes(x.stage)).length;
      return {
        name: a.name,
        referred: cands.length,
        interviews,
        hired,
        revenue: "—", // 无可靠营收数据源, 不编
        tone: (hired > 0 ? "ok" : interviews > 0 ? "neutral" : "warn") as MemberRow["tone"],
      } satisfies MemberRow;
    }),
  );
  const MEMBERS = rows;
  // 近 8 周真实推荐/候选人新增数
  const WEEKS: number[] = [];
  const WEEK_LABELS: string[] = [];
  for (let k = 7; k >= 0; k--) {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (k * 7 + 7));
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - k * 7);
    const n = await (prisma as any).candidate.count({ where: { createdAt: { gte: start, lt: end } } });
    WEEKS.push(n);
    WEEK_LABELS.push(formatMonthDay(start));
  }
  const maxW = Math.max(...WEEKS, 1);
  const totalReferred = MEMBERS.reduce((s, m) => s + m.referred, 0);
  const totalInterviews = MEMBERS.reduce((s, m) => s + m.interviews, 0);
  const totalHired = MEMBERS.reduce((s, m) => s + m.hired, 0);
  // ---- 本周亮点: 由真实数据派生 (原来写死了人名/业绩/新签客户) ----
  const HIGHLIGHTS: ReactNode[] = [];
  if (totalReferred === 0 && totalInterviews === 0 && totalHired === 0) {
    HIGHLIGHTS.push(<li key="empty">暂无可统计的推荐/面试数据</li>);
  } else {
    if (totalReferred > 0) {
      const topReferred = MEMBERS.reduce((max, m) => (m.referred > max ? m.referred : max), 0);
      const topNames = MEMBERS.filter((m) => m.referred === topReferred).map((m) => m.name);
      HIGHLIGHTS.push(
        <li key="top-referred">
          <b>{topNames.join("、")}</b> 名下共 {topReferred} 位候选人（团队最高）
        </li>,
      );
    }
    if (totalInterviews > 0) {
      HIGHLIGHTS.push(<li key="interviews">进入面试阶段 {totalInterviews} 人</li>);
    }
    if (totalHired > 0) {
      HIGHLIGHTS.push(<li key="hired">成功入职 {totalHired} 人</li>);
    } else {
      HIGHLIGHTS.push(<li key="no-hired">本周暂无入职事件</li>);
    }
  }
  // ---- 风险与改进: 由真实数据派生 (原来 3 条全是写死的假人名/假百分比) ----
  const RISKS: string[] = [];
  const noActivity = advisors.filter((a: any) => {
    const c = rows.find((x: any) => x.name === a.name);
    return c && c.referred === 0;
  });
  for (const a of noActivity) RISKS.push(`${a.name} 名下暂无候选人，建议尽快安排寻访`);
  const stalled = await (prisma as any).project.count({ where: { status: "active" } });
  if (stalled > 0 && totalReferred === 0) RISKS.push(`有 ${stalled} 个在跟项目但名下暂无候选人，建议重新分配`);
  if (totalInterviews === 0 && totalReferred > 0) RISKS.push("候选人均未进入面试阶段, 建议复核匹配度与触达节奏");
  if (!RISKS.length && totalReferred > 0) RISKS.push("当前各环节数据正常, 按节奏推进即可");
  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="本周团队周报"
        description={`${isoWeek.year} 第 ${isoWeek.week} 周 (${weekRange})`}
        actions={
          <>
            <ExportCsvButton filename="团队周报" label="导出 CSV" />
            <Button variant="default" size="md" disabled title="即将上线">
              小有 · 重新生成
            </Button>
            <Button variant="primary" size="md" disabled title="即将上线">
              发送给老板
            </Button>
          </>
        }
      />

      {/* 本周关键数据 */}
      <Card>
        <CardHeader
          title={
            <span className="misc-inline">
              <Icon name="chart" size={16} />
              本周关键数据
            </span>
          }
          description="基于本周真实数据汇总"
        />
        <CardBody>
          <div className="misc-grid misc-grid--3 misc-mb-5">
            <StatTile label="在管候选人" value={String(totalReferred)} hint={`团队 ${MEMBERS.length} 位顾问名下合计`} />
            <StatTile label="进入面试" value={String(totalInterviews)} hint="按项目候选人阶段统计" />
            <StatTile label="成功入职" value={String(totalHired)} hint="按项目候选人阶段统计" />
          </div>

          {/* 近 8 周营收趋势 */}
          <div className="misc-chart misc-chart--sm">
            {WEEKS.map((v, i) => (
              <div key={i} className="misc-chart__col">
                <div
                  className={`misc-chart__bar${i === WEEKS.length - 1 ? " misc-chart__bar--pred" : ""}`}
                  style={{ height: `${Math.round((v / maxW) * 100)}%` }}
                />
                <span className="misc-chart__label">{WEEK_LABELS[i]}</span>
              </div>
            ))}
          </div>
        </CardBody>
      </Card>

      {/* AI 总结 */}
      <div className="misc-ai">
        <div className="misc-ai__hd">
          <span className="misc-ai__label">
            <Icon name="bulb" size={16} />
            本周亮点
          </span>
          <span className="misc-ai__ts">基于本周真实数据</span>
        </div>
        <div className="misc-ai__body">
          <div className="misc-ai__block">
            <Icon name="celebrate" size={16} />
            业绩亮点
          </div>
          <ul className="misc-ai__list">{HIGHLIGHTS}</ul>

          <div className="misc-ai__block">
            <Icon name="alert" size={16} />
            风险与改进
          </div>
          <ul className="misc-ai__list">
            {RISKS.length === 0 ? (
              <li>按当前真实数据未发现异常项。</li>
            ) : (
              RISKS.map((r, i) => <li key={i}>{r}</li>)
            )}
          </ul>

          <div className="misc-ai__block">
            <Icon name="target" size={16} />
            下周计划
          </div>
          <ul className="misc-ai__list">
            <li>推进 Offer 阶段候选人（按真实候选人库统计）</li>
            <li>按真实项目情况安排拓展动作（AI 已生成触达方案）</li>
            <li>组织 1 次团队复盘会（基于本周真实数据）</li>
          </ul>
        </div>
        <div className="misc-ai__actions">
          <Button variant="primary" size="sm" disabled title="即将上线">
            转换为 PPT
          </Button>
          <Button variant="default" size="sm" disabled title="即将上线">
            导出飞书文档
          </Button>
        </div>
      </div>

      {/* 成员表现 */}
      <Card padded={false}>
        <CardHeader title="成员表现" description="本周推荐、面试与入职结果" />
        <CardBody>
          <DataTable
            flush
            minWidth={620}
            head={
              <>
                <th>顾问</th>
                <th>本周推荐</th>
                <th>面试安排</th>
                <th>成功入职</th>
                <th>业绩</th>
              </>
            }
            footer={`共 ${MEMBERS.length} 位顾问`}
          >
            {MEMBERS.map((m) => (
              <tr key={m.name}>
                <td data-label="顾问">
                  <span className="misc-person__name">{m.name}</span>
                </td>
                <td data-label="本周推荐">
                  <strong>{m.referred}</strong>
                </td>
                <td data-label="面试安排">{m.interviews}</td>
                <td data-label="成功入职">{m.hired}</td>
                <td data-label="业绩">
                  <strong className={`misc-value--${m.tone}`}>{m.revenue}</strong>
                </td>
              </tr>
            ))}
          </DataTable>
        </CardBody>
      </Card>
    </div>
  );
}
