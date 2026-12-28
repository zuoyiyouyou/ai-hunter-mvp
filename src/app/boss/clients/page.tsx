// AI Hunter · 老板端「客户全景」
// 结构: 页头 + 流失预警 + 客户价值矩阵 + 客户列表
// 视觉: 设计系统 v2 (ds-* 组件) + pages/misc.css

import {
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  PageHeader,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
// 2026-12-11: 客户列表改为**真实数据** (原来是 6 家 mock 客户: 蚂蚁/字节/小红书…)
import { prisma } from "@/lib/prisma";
import { CLIENT_TAG_LABEL, labelOf } from "@/lib/labels";
import { NavTabs, BOSS_TABS } from "@/components/NavTabs";

/** 价值矩阵的一格: 颜色表示深浅, 文字是客户简称 */
export default async function BossClientsPage() {
  const clients = await (prisma as any).client.findMany({
    select: {
      id: true, name: true, industry: true, size: true, funding: true,
      tag: true, health: true, keyContact: true, revenue: true,
      createdAt: true, updatedAt: true,
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  // 每个客户的在招职位数 (真实 Project 数)
  const projCounts = await Promise.all(
    clients.map(async (c: any) => {
      const n = await (prisma as any).project.count({ where: { clientId: c.id, status: "active" } });
      return [c.id, n] as const;
    }),
  );
  const projMap = new Map(projCounts);
  const CLIENTS = clients.map((c: any) => ({
    id: c.id,
    name: c.name,
    industry: c.industry || "—",
    size: c.size || "",
    funding: c.funding || "",
    tag: (c.tag || "PS").toUpperCase(),
    health: (c.health || "GOOD").toLowerCase(),
    openPositions: projMap.get(c.id) ?? 0,
    revenue: c.revenue || "—",
    keyContact: c.keyContact || "—",
    // 2026-12-21: 原「最近互动」实际取的是 createdAt (建档时间) 且用字符串 includes 判超期,
    // 改为如实展示 updatedAt「最近更新」, 超过 30 天未更新再标红
    updatedAt: c.updatedAt ? new Date(c.updatedAt).toLocaleDateString("zh-CN") : "—",
    stale: c.updatedAt
      ? Date.now() - new Date(c.updatedAt).getTime() > 30 * 24 * 3600 * 1000
      : false,
    initials: (c.name || "?").slice(0, 1),
    avatar: "var(--ds-text-3)",
  }));
  const RISK = CLIENTS.filter((c) => c.health === "poor" || c.health === "fair");
  // 价值矩阵: 按**真实客户**铺 (最多 32 格, 不重复), 底色按客户健康度区分
  const MATRIX_LEVEL: Record<string, string> = { good: "b1", fair: "warn", poor: "danger" };
  const MATRIX_CLIENTS = CLIENTS.slice(0, 32);
  // 客户列表标签统计: 按 CLIENTS 真实 tag 计数 (只列有数据的 tag), 风险数取 RISK.length
  const TAG_ORDER = ["KA", "PS", "PRO", "MPC"];
  const tagCounts = new Map<string, number>();
  for (const c of CLIENTS) tagCounts.set(c.tag, (tagCounts.get(c.tag) || 0) + 1);
  const TAG_STATS = [
    ...TAG_ORDER.filter((t) => (tagCounts.get(t) || 0) > 0),
    ...[...tagCounts.keys()].filter((t) => !TAG_ORDER.includes(t)),
  ].map((t) => ({ tag: t, count: tagCounts.get(t) || 0 }));
  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="客户全景"
        description={`${CLIENTS.length} 家客户 · 按服务模式分布 · 健康度来自客户档案`}
        actions={
          <>
            <Button variant="default" size="md" disabled title="即将上线">
              导出
            </Button>
            <Button variant="primary" size="md" disabled title="即将上线">
              小有 · 流失预警
            </Button>
          </>
        }
      />

      {/* 2026-12-19: 归入「经营总览」合并入口, 页内 tab 互切 */}
      <NavTabs items={BOSS_TABS} active="clients" />

      {/* 流失预警 */}
      <div className="misc-ai">
        <div className="misc-ai__hd">
          <span className="misc-ai__label">
            <Icon name="alert" size={16} />
            客户流失预警
          </span>
          <span className="misc-ai__ts">基于 {CLIENTS.length} 家客户档案健康度</span>
        </div>
        <div className="misc-ai__body">
          {RISK.length === 0 ? (
            <>当前没有健康度为「差」或「中」的客户。</>
          ) : (
            <>
              监测到 <strong>{RISK.length} 家客户</strong>存在流失风险（客户档案里健康度标为「差」或「中」）：
              <ul className="misc-ai__list">
                {RISK.map((c) => (
                  <li key={c.id}>
                    <strong>{c.name}</strong> · 健康度{c.health === "poor" ? "差" : "中"} · 关键人{c.keyContact} · 在跟职位 {c.openPositions} 个
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
        <div className="misc-ai__actions">
          <Button variant="primary" size="sm" disabled title="即将上线">
            一键生成挽留方案
          </Button>
          <Button variant="default" size="sm" disabled title="即将上线">
            查看历史
          </Button>
        </div>
      </div>

      {/* 客户价值矩阵 */}
      <Card>
        <CardHeader
          title="客户价值矩阵"
          description="按客户展示，底色表示客户健康度（浅蓝 优 · 黄 中 · 红 差）"
        />
        <CardBody>
          {MATRIX_CLIENTS.length === 0 ? (
            <div className="misc-note">还没有录入客户，暂无价值矩阵。</div>
          ) : (
            <>
              <div className="misc-matrix">
                {MATRIX_CLIENTS.map((c) => {
                  const level = MATRIX_LEVEL[c.health] || "";
                  return (
                    <div
                      key={c.id}
                      className={`misc-matrix__cell${level ? ` misc-matrix__cell--${level}` : ""}`}
                    >
                      {c.name}
                    </div>
                  );
                })}
              </div>
              <div className="misc-matrix__axis">
                <span>
                  共 {MATRIX_CLIENTS.length} 家客户{CLIENTS.length > 32 ? "（仅展示前 32 家）" : ""}
                </span>
                <span>底色 = 客户健康度</span>
              </div>
            </>
          )}
        </CardBody>
      </Card>

      {/* 客户列表 */}
      <Card padded={false}>
        <CardHeader
          title={`客户列表 · ${CLIENTS.length} 家`}
          description="健康度、职位与营收一览"
          extra={
            <>
              <Tag tone="accent" size="sm">
                全部 {CLIENTS.length}
              </Tag>
              {TAG_STATS.map((s) => (
                <Tag key={s.tag} tone="neutral" size="sm">
                  {labelOf(CLIENT_TAG_LABEL, s.tag)} {s.count}
                </Tag>
              ))}
              <Tag tone="danger" size="sm">
                风险 {RISK.length}
              </Tag>
            </>
          }
        />
        <CardBody>
          <DataTable
            flush
            minWidth={900}
            head={
              <>
                <th>客户</th>
                <th>服务模式</th>
                <th>健康度</th>
                <th>本月职位</th>
                <th>累计营收</th>
                <th>关键人</th>
                <th>最近更新</th>
              </>
            }
            footer={`共 ${CLIENTS.length} 家客户`}
          >
            {CLIENTS.length === 0 ? (
              <tr>
                <td colSpan={7} data-label="客户">
                  <div className="misc-person__meta">
                    还没有录入客户。到「我的客户」新增客户公司后，这里会显示真实客户列表。
                  </div>
                </td>
              </tr>
            ) : (
            CLIENTS.map((c) => {
              return (
                <tr key={c.id} className={c.health === "poor" ? "misc-row--danger" : ""}>
                  <td data-label="客户">
                    <div className="misc-person">
                      <div className="h-avatar misc-avatar--md" style={{ background: c.avatar }}>
                        {c.initials}
                      </div>
                      <div>
                        <span className="misc-inline">
                          <span className="misc-person__name">{c.name}</span>
                          {c.health === "poor" ? (
                            <span className="misc-value--danger">
                              <Icon name="alert" size={12} />
                            </span>
                          ) : null}
                        </span>
                        <div className="misc-person__meta">{c.industry}</div>
                      </div>
                    </div>
                  </td>
                  <td data-label="服务模式">
                    <span className={`misc-client-tag misc-client-tag--${c.tag.toLowerCase()}`}>
                      {labelOf(CLIENT_TAG_LABEL, c.tag)}
                    </span>
                  </td>
                  <td data-label="健康度">
                    <Tag
                      tone={c.health === "good" ? "ok" : c.health === "fair" ? "warn" : "danger"}
                      size="sm"
                    >
                      {c.health === "good" ? "优" : c.health === "fair" ? "中" : "差"}
                    </Tag>
                  </td>
                  <td data-label="本月职位">{c.openPositions} 个</td>
                  <td data-label="累计营收">
                    <strong>{c.revenue}</strong>
                  </td>
                  <td data-label="关键人">{c.keyContact}</td>
                  <td data-label="最近更新">
                    <span
                      className={c.stale ? "misc-value--danger" : "misc-person__meta"}
                      title={c.stale ? "超过 30 天未更新" : undefined}
                    >
                      {c.updatedAt}
                    </span>
                  </td>
                </tr>
              );
            })
            )}
          </DataTable>
        </CardBody>
      </Card>
    </div>
  );
}
