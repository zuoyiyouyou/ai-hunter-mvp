// AI Hunter · 老板端「经营看板」
// 结构: 页头 + 战略洞察 + 指标 + (营收预测 / 客户结构) + (团队健康度 / 关键项目)
// 视觉: 设计系统 v2 (ds-* 组件) + pages/misc.css

import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getUserRoles } from "@/lib/user-roles";
import {
  Card,
  CardBody,
  CardHeader,
  DataTable,
  PageHeader,
  StatTile,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
// 2026-12-11: 经营指标一律取**真实数据**, 没有数据显示"暂无数据" (原来全是写死的演示数字)
import { loadBossMetrics, fmtMoney } from "@/lib/boss-metrics";
import { CLIENT_TAG_LABEL, labelOf } from "@/lib/labels";
import { NavTabs, BOSS_TABS } from "@/components/NavTabs";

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

export default async function BossDashboard() {
  // 2026-12-31: 角色守卫 —— 经营看板只给老板 / 管理员（原来 leader 直接输网址也能进）
  const session = await getSessionFromCookiesAsync().catch(() => null);
  if (!session) redirect("/login?from=/boss");
  const roles = await getUserRoles(session.id).catch(() => [session.role]);
  if (!(roles.includes("boss") || roles.includes("admin"))) redirect("/");

  const m = await loadBossMetrics();
  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="经营看板"
        description={m.hasData ? `公司本月营收 ${fmtMoney(m.revenueThisMonth)} · 活跃客户 ${m.activeClients} 家` : "尚无经营数据 · 录入客户与项目后这里会显示真实经营指标"}
        actions={
          <Link href="/boss/strategy" className="ds-btn ds-btn--primary ds-btn--md">
            小有 · 战略建议
          </Link>
        }
      />

      {/* 2026-12-19: 经营总览 + 客户全景 + 战略决策 合并为「经营总览」入口, 页内 tab 互切 */}
      <NavTabs items={BOSS_TABS} active="overview" />

      {/* 战略洞察 */}
      <div className="misc-ai">
        <div className="misc-ai__hd">
          <span className="misc-ai__label">
            <Icon name="robot" size={16} />
            小有 · 战略洞察
          </span>
          <span className="misc-ai__ts">基于当前经营数据</span>
        </div>
        <div className="misc-ai__body">
          {m.hasData ? (
            <>
              <p>当前有 {m.insights.length} 项需要您关注：</p>
              <ol className="misc-ai__list">
                {m.insights.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ol>
            </>
          ) : (
            <>
              <p>经营看板还没有真实数据。</p>
              <ol className="misc-ai__list">
                <li>先到「<strong>我的客户</strong>」录入客户公司，再建项目挂到客户下</li>
                <li>发票开出后，这里会自动出现营收与回款率</li>
                <li>本页不再展示任何演示数字</li>
              </ol>
            </>
          )}
        </div>
        <div className="misc-ai__actions">
          <Link href="/boss/strategy" className="ds-btn ds-btn--primary ds-btn--sm">
            查看详细预测
          </Link>
          <Link href="/boss/clients" className="ds-btn ds-btn--default ds-btn--sm">
            查看客户全景
          </Link>
        </div>
      </div>

      {/* 指标 */}
      <div className="misc-grid misc-grid--4">
        <Link href="/boss/strategy" className="misc-stat-link" aria-label="本月营收 · 查看策略">
          <StatTile
            label="本月营收"
            value={fmtMoney(m.revenueThisMonth)}
            hint={m.revenueThisMonth == null ? "本月没有已开票记录" : "已开票金额 (issued + paid)"}
          />
        </Link>
        <Link href="/boss/clients" className="misc-stat-link" aria-label="活跃客户 · 查看客户全景">
          <StatTile
            label="活跃客户"
            value={String(m.activeClients)}
            hint={m.totalClients ? m.clientMix.map((c) => `${labelOf(CLIENT_TAG_LABEL, c.tag)} ${c.count}`).join(" · ") : "还没有录入客户"}
          />
        </Link>
        <Link href="/boss/strategy" className="misc-stat-link" aria-label="顾问人效 · 查看策略">
          <StatTile
            label="顾问人效"
            value={
              m.revenueThisMonth != null && m.advisorCount > 0
                ? fmtMoney(m.revenueThisMonth / m.advisorCount)
                : "—"
            }
            hint={m.revenueThisMonth == null ? "无营收数据" : `本月营收 ÷ ${m.advisorCount} 位顾问`}
          />
        </Link>
        <Link
          href="/boss/clients?filter=overdue"
          className="misc-stat-link"
          aria-label="回款率 · 查看拖款客户"
        >
          <StatTile
            label="回款率"
            value={m.collectedRate == null ? "—" : `${m.collectedRate}%`}
            hint={m.overdueClients > 0 ? `${m.overdueClients} 张已开票未回款` : "暂无拖款"}
            tone={m.overdueClients > 0 ? "warn" : undefined}
          />
        </Link>
      </div>

      <div className="misc-grid misc-grid--wide">
        {/* 营收走势 */}
        <Card>
          <CardHeader
            title="营收走势"
            description={`近 ${m.monthly.length} 个月已开票金额走势`}
          />
          <CardBody>
            <div className="misc-chart">
              {m.monthly.map((x, i) => {
                const max = Math.max(...m.monthly.map((y) => y.v), 1);
                return (
                  <div key={i} className="misc-chart__col">
                    <div
                      className="misc-chart__bar"
                      style={{ height: `${Math.round((x.v / max) * 100)}%` }}
                    />
                    <span className="misc-chart__label">{x.m}</span>
                  </div>
                );
              })}
            </div>
            {m.monthly.every((x) => x.v === 0) && (
              <div className="misc-note">近 {m.monthly.length} 个月没有已开票记录, 暂无营收数据。</div>
            )}
            <div className="misc-legend misc-mb-3">
              <span>
                <span className="misc-legend__dot misc-legend__dot--actual" />
                实际已开票
              </span>
            </div>
            <div className="misc-note">
              <b>说明：</b>柱状图为近 {m.monthly.length} 个月真实开票金额（万元）。
              AI 营收预测需要连续 6 个月以上的真实营收样本，当前图表只展示已开票的实际值，不给出预测。
            </div>
          </CardBody>
        </Card>

        {/* 客户结构 */}
        <Card>
          <CardHeader title="客户结构" description="按服务模式分布" />
          <CardBody>
            {m.clientMix.length === 0 ? (
              <div className="misc-note">还没有录入客户, 暂无客户结构数据。</div>
            ) : (
              m.clientMix.map((c) => (
                <div key={c.tag} className="misc-kv">
                  <span className={`misc-client-tag misc-client-tag--${c.tone}`}>{labelOf(CLIENT_TAG_LABEL, c.tag)}</span>
                  <span className="misc-kv__value">{c.count} 家</span>
                  <span className="misc-kv__pct">{c.pct}%</span>
                </div>
              ))
            )}
            <div className="misc-note misc-mt-4">
              {m.clientMix.length
                ? `共 ${m.totalClients} 家客户, 分布在 ${m.clientMix.length} 种服务模式。`
                : "录入客户后这里会显示真实的服务模式分布。"}
            </div>
          </CardBody>
        </Card>
      </div>

      <div className="misc-grid misc-grid--side">
        {/* 团队健康度 */}
        <Card>
          <CardHeader title="团队健康度" description="产能、满意度与流失风险综合评估" />
          <CardBody>
            <div className="misc-score">
              <div className="misc-score__ring">{m.advisorCount || 0}</div>
              <div className="misc-score__meta">
                <div className="misc-score__title">在册顾问 {m.advisorCount} 人</div>
                <div className="misc-score__sub">本月新增 {m.newThisMonth} · 离职 {m.leavedThisMonth}</div>
                <div className="misc-tags">
                  <Tag tone="ok" size="sm">
                    本月新增 {m.newThisMonth}
                  </Tag>
                  <Tag tone="warn" size="sm">
                    已停用 {m.leavedThisMonth}
                  </Tag>
                </div>
              </div>
            </div>
            <div className="misc-grid misc-grid--2">
              <div className="misc-metric">
                <div className="misc-metric__label">本月新增</div>
                <div className="misc-metric__value">{m.newThisMonth} 人</div>
              </div>
              <div className="misc-metric">
                <div className="misc-metric__label">本月流失</div>
                <div className="misc-metric__value misc-metric__value--warn">{m.leavedThisMonth} 人</div>
              </div>
              <div className="misc-metric">
                <div className="misc-metric__label">平均工龄</div>
                <div className="misc-metric__value">{m.avgTenureYears == null ? "—" : `${m.avgTenureYears} 年`}</div>
              </div>
              <div className="misc-metric">
                <div className="misc-metric__label">NPS</div>
                <div className="misc-metric__value">未接入</div>
              </div>
            </div>
          </CardBody>
        </Card>

        {/* 关键项目 */}
        <Card padded={false}>
          <CardHeader
            title="关键项目"
            description="在跟项目的候选人与预计收入"
          />
          <CardBody>
            <DataTable
              flush
              minWidth={520}
              head={
                <>
                  <th>项目</th>
                  <th>类型</th>
                  <th>预计收入</th>
                </>
              }
              footer={`共 ${m.keyProjects.length} 个在跟项目`}
            >
              {m.keyProjects.length === 0 ? (
                <tr>
                  <td colSpan={3} data-label="项目">
                    <div className="misc-person__meta">暂无在跟项目。建项目后这里会显示真实项目与预计收入。</div>
                  </td>
                </tr>
              ) : (
                m.keyProjects.map((p) => (
                <tr key={p.id} className={p.danger ? "misc-row--danger" : ""}>
                  <td data-label="项目">
                    <div className="misc-person__name">{p.name}</div>
                    <div className="misc-person__meta">
                      {p.danger ? (
                        <span className="misc-inline misc-value--danger">
                          <Icon name="alert" size={12} />
                          {p.sub}
                        </span>
                      ) : (
                        p.sub
                      )}
                    </div>
                  </td>
                  <td data-label="类型">
                    <span className={`misc-client-tag misc-client-tag--${p.tagTone}`}>{labelOf(CLIENT_TAG_LABEL, p.tag)}</span>
                  </td>
                  <td data-label="预计收入">
                    <Progress
                      value={p.progress}
                      label={p.amount}
                      tone={p.tone === "ok" ? "ok" : "danger"}
                    />
                  </td>
                </tr>
                ))
              )}
            </DataTable>
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
