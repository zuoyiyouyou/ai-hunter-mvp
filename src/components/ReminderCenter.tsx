// AI Hunter · 提醒中心 (2026-12-27 报表优化项 11 新增)
//
// 用途: 把 7 类业务提醒聚合到 /notifications 顶部 (对齐品聘「提醒中心」), 全部按 workspaceId 隔离、实时计算:
//   1. 面试提醒         Interview scheduled 且 scheduledAt 在未来 48 小时内
//   2. 预计上班提醒     Offer accepted / invoiced 且 startDate 非空: 7 天内即将上班 + 逾期未入职
//   3. 入职后跟进提醒   ProjectCandidate stage ∈ hired/onJob/placed 且入职日距今 30 天内
//   4. 试用期/保证期提醒 ProjectCandidate stage=hired、outcome 空、probationEndDate 14 天内或已过期
//   5. 业绩分配预计申请发票 Offer accepted / invoiced 且未关联任何发票
//   6. 合同到期提醒     Contract signed 且 endDate 在 30 天内 (含已过期)
//   7. 流程超时提醒     Project active 且 stalledDays >= 7 或超过 14 天未更新
//
// 每类独立 try/catch, 单个查询失败降级为 0 条, 不影响其它卡片。
// 设计: 设计系统 v2 —— Card + CardHeader + CardBody + Tag + misc-grid / ai-stack / ai-row / ds-btn

import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { Card, CardBody, CardHeader, Tag } from "@/components/ds";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** 已入职阶段 (与入职后跟进 / 预计上班口径保持一致) */
const ONBOARDED_STAGES = ["hired", "onJob", "placed"];

/** 面试轮次文案 */
const ROUND_LABEL: Record<number, string> = {
  1: "初试",
  2: "复试",
  3: "终试",
  4: "HR 面",
  5: "其他",
};

type ReminderTagTone = "neutral" | "warn" | "danger";

type ReminderItem = {
  id: string;
  title: string;
  sub: string;
  tagText?: string;
  tagTone?: ReminderTagTone;
};

type ReminderCardData = {
  title: string;
  count: number;
  items: ReminderItem[];
  linkHref: string;
  linkLabel: string;
};

function pad2(n: number): string {
  return n < 10 ? "0" + n : String(n);
}

/** 日期文本: YYYY-MM-DD */
function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return "—";
  return `${t.getFullYear()}-${pad2(t.getMonth() + 1)}-${pad2(t.getDate())}`;
}

/** 时间文本: M/D HH:mm */
function fmtDateTime(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const t = new Date(d);
  if (Number.isNaN(t.getTime())) return "—";
  return `${t.getMonth() + 1}/${t.getDate()} ${pad2(t.getHours())}:${pad2(t.getMinutes())}`;
}

/** 金额文本: 万元或元 */
function fmtMoney(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v) || v <= 0) return "未填";
  if (v >= 10000) return `${(v / 10000).toFixed(1)} 万`;
  return `${Math.round(v)} 元`;
}

/** 从某时刻到 now 已过天数 (向下取整, 最小 0) */
function daysSince(from: Date, now: Date): number {
  const diff = now.getTime() - from.getTime();
  if (diff <= 0) return 0;
  return Math.floor(diff / DAY_MS);
}

/** 距目标时刻还有多少天 (向上取整, 最小 0) */
function daysUntil(target: Date, now: Date): number {
  const diff = target.getTime() - now.getTime();
  if (diff <= 0) return 0;
  return Math.ceil(diff / DAY_MS);
}

function warnScope(scope: string, e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e);
  console.warn(`[ReminderCenter] ${scope} 查询失败, 已降级为空: ${msg.slice(0, 120)}`);
}

// 1. 面试提醒: scheduled 且 scheduledAt ∈ [now, now + 48h]
async function loadInterviewReminders(workspaceId: string, now: Date): Promise<ReminderCardData> {
  const base: ReminderCardData = {
    title: "面试提醒",
    count: 0,
    items: [],
    linkHref: "/interviews",
    linkLabel: "查看面试记录",
  };
  try {
    const in48h = new Date(now.getTime() + 48 * HOUR_MS);
    const where = {
      status: "scheduled",
      scheduledAt: { gte: now, lte: in48h },
      projectCandidate: { project: { workspaceId } },
    };
    const [count, rows] = await Promise.all([
      prisma.interview.count({ where }),
      prisma.interview.findMany({
        where,
        orderBy: { scheduledAt: "asc" },
        take: 3,
        select: {
          id: true,
          round: true,
          scheduledAt: true,
          projectCandidate: {
            select: {
              candidate: { select: { name: true } },
              project: { select: { title: true } },
            },
          },
        },
      }),
    ]);
    return {
      ...base,
      count,
      items: rows.map((r) => {
        const roundLabel = ROUND_LABEL[r.round];
        return {
          id: r.id,
          title: `${r.projectCandidate?.candidate?.name || "(未知候选人)"} · ${r.projectCandidate?.project?.title || "(未知项目)"}`,
          sub: `${fmtDateTime(r.scheduledAt)} · 第 ${r.round} 轮${roundLabel ? `（${roundLabel}）` : ""}`,
        };
      }),
    };
  } catch (e) {
    warnScope("面试提醒", e);
    return base;
  }
}

// 2. 预计上班提醒: Offer accepted / invoiced 且 startDate 非空
//    - 即将上班: startDate ∈ [now, now + 7d]
//    - 逾期未入职: startDate < now 且同一 (projectId, candidateId) 尚未入职
async function loadStartReminders(workspaceId: string, now: Date): Promise<ReminderCardData> {
  const base: ReminderCardData = {
    title: "预计上班提醒",
    count: 0,
    items: [],
    linkHref: "/post-hire",
    linkLabel: "查看入职跟进",
  };
  try {
    const offers = await prisma.offer.findMany({
      where: {
        workspaceId,
        status: { in: ["accepted", "invoiced"] },
        startDate: { not: null },
      },
      orderBy: { startDate: "asc" },
      take: 200,
      select: {
        id: true,
        candidateId: true,
        projectId: true,
        startDate: true,
        candidate: { select: { name: true } },
        project: { select: { title: true } },
      },
    });

    const pairs = offers
      .filter((o) => o.startDate != null)
      .map((o) => ({ projectId: o.projectId, candidateId: o.candidateId }));
    const pcs =
      pairs.length > 0
        ? await prisma.projectCandidate.findMany({
            where: { OR: pairs },
            select: { projectId: true, candidateId: true, stage: true, onboardDate: true },
          })
        : [];

    // 视为已入职: 存在同 (project, candidate) 的 ProjectCandidate 且 stage 在入职阶段 或 已有入职日
    const onboarded = new Set<string>();
    for (const pc of pcs) {
      if (ONBOARDED_STAGES.includes(pc.stage) || pc.onboardDate != null) {
        onboarded.add(`${pc.projectId}:${pc.candidateId}`);
      }
    }

    const nowMs = now.getTime();
    const weekLaterMs = nowMs + 7 * DAY_MS;
    const overdue: ReminderItem[] = [];
    const upcoming: ReminderItem[] = [];

    for (const o of offers) {
      if (!o.startDate) continue;
      const start = new Date(o.startDate);
      const startMs = start.getTime();
      if (Number.isNaN(startMs)) continue;
      const key = `${o.projectId}:${o.candidateId}`;
      const title = `${o.candidate?.name || "(未知候选人)"} · ${o.project?.title || "(未知项目)"}`;
      if (startMs < nowMs) {
        if (onboarded.has(key)) continue;
        overdue.push({
          id: o.id,
          title,
          sub: `预计上班日 ${fmtDate(start)} · 已过 ${daysSince(start, now)} 天`,
          tagText: "逾期未入职",
          tagTone: "danger",
        });
      } else if (startMs <= weekLaterMs) {
        upcoming.push({
          id: o.id,
          title,
          sub: `预计上班日 ${fmtDate(start)} · 还有 ${daysUntil(start, now)} 天`,
          tagText: "即将上班",
          tagTone: "warn",
        });
      }
    }

    const combined = [...overdue, ...upcoming];
    return {
      ...base,
      count: combined.length,
      items: combined.slice(0, 3),
    };
  } catch (e) {
    warnScope("预计上班提醒", e);
    return base;
  }
}

// 3. 入职后跟进提醒: stage ∈ hired/onJob/placed 且 onboardDate 在最近 30 天内
async function loadOnboardFollowups(workspaceId: string, now: Date): Promise<ReminderCardData> {
  const base: ReminderCardData = {
    title: "入职后跟进提醒",
    count: 0,
    items: [],
    linkHref: "/post-hire",
    linkLabel: "查看入职跟进",
  };
  try {
    const since30 = new Date(now.getTime() - 30 * DAY_MS);
    const where = {
      stage: { in: ONBOARDED_STAGES },
      onboardDate: { gte: since30, lte: now },
      project: { workspaceId },
    };
    const [count, rows] = await Promise.all([
      prisma.projectCandidate.count({ where }),
      prisma.projectCandidate.findMany({
        where,
        orderBy: { onboardDate: "desc" },
        take: 3,
        select: {
          id: true,
          onboardDate: true,
          candidate: { select: { name: true } },
          project: { select: { title: true } },
        },
      }),
    ]);
    return {
      ...base,
      count,
      items: rows.map((r) => {
        const onboard = r.onboardDate ? new Date(r.onboardDate) : null;
        return {
          id: r.id,
          title: `${r.candidate?.name || "(未知候选人)"} · ${r.project?.title || "(未知项目)"}`,
          sub: `入职日 ${fmtDate(onboard)} · 已入职 ${onboard ? daysSince(onboard, now) : 0} 天`,
        };
      }),
    };
  } catch (e) {
    warnScope("入职后跟进提醒", e);
    return base;
  }
}

// 4. 试用期/保证期结束提醒: stage=hired 且 outcome 为空 且 probationEndDate 存在
//    - 即将到期: [now, now + 14d]; 已过期待收尾: < now
async function loadProbationReminders(workspaceId: string, now: Date): Promise<ReminderCardData> {
  const base: ReminderCardData = {
    title: "试用期 / 保证期提醒",
    count: 0,
    items: [],
    linkHref: "/post-hire/summary",
    linkLabel: "查看入职汇总",
  };
  try {
    const in14d = new Date(now.getTime() + 14 * DAY_MS);
    const baseWhere = {
      stage: "hired",
      outcome: null,
      probationEndDate: { not: null },
      project: { workspaceId },
    };
    const [overdueCount, dueSoonCount, rows] = await Promise.all([
      prisma.projectCandidate.count({
        where: { ...baseWhere, probationEndDate: { lt: now } },
      }),
      prisma.projectCandidate.count({
        where: { ...baseWhere, probationEndDate: { gte: now, lte: in14d } },
      }),
      prisma.projectCandidate.findMany({
        where: { ...baseWhere, probationEndDate: { lte: in14d } },
        orderBy: { probationEndDate: "asc" },
        take: 3,
        select: {
          id: true,
          probationEndDate: true,
          candidate: { select: { name: true } },
          project: { select: { title: true } },
        },
      }),
    ]);
    const nowMs = now.getTime();
    return {
      ...base,
      count: overdueCount + dueSoonCount,
      items: rows.map((r) => {
        const end = r.probationEndDate ? new Date(r.probationEndDate) : null;
        const expired = end != null && end.getTime() < nowMs;
        return {
          id: r.id,
          title: `${r.candidate?.name || "(未知候选人)"} · ${r.project?.title || "(未知项目)"}`,
          sub: expired
            ? `保证期结束日 ${fmtDate(end)} · 已过期 ${end ? daysSince(end, now) : 0} 天未收尾`
            : `保证期结束日 ${fmtDate(end)} · 还剩 ${end ? daysUntil(end, now) : 0} 天`,
          tagText: expired ? "已过期" : "即将到期",
          tagTone: expired ? "danger" : "warn",
        };
      }),
    };
  } catch (e) {
    warnScope("试用期 / 保证期提醒", e);
    return base;
  }
}

// 5. 业绩分配预计申请发票: Offer accepted / invoiced 且未关联任何发票
async function loadPendingInvoiceOffers(workspaceId: string, now: Date): Promise<ReminderCardData> {
  const base: ReminderCardData = {
    title: "业绩分配预计申请发票",
    count: 0,
    items: [],
    linkHref: "/reports/finance",
    linkLabel: "查看财务汇总",
  };
  try {
    const where = {
      workspaceId,
      status: { in: ["accepted", "invoiced"] },
      invoiceId: null,
      invoiceLinks: { none: {} },
    };
    const [count, rows] = await Promise.all([
      prisma.offer.count({ where }),
      prisma.offer.findMany({
        where,
        orderBy: { updatedAt: "desc" },
        take: 3,
        select: {
          id: true,
          position: true,
          salary: true,
          fee: true,
          candidate: { select: { name: true } },
          project: { select: { title: true } },
        },
      }),
    ]);
    return {
      ...base,
      count,
      items: rows.map((r) => ({
        id: r.id,
        title: `${r.candidate?.name || "(未知候选人)"} · ${r.project?.title || "(未知项目)"}`,
        sub: `${r.position || "(未知职位)"} · 年薪 ${fmtMoney(r.salary)}${r.fee != null && r.fee > 0 ? ` · 承诺费用 ${fmtMoney(r.fee)}` : ""}`,
      })),
    };
  } catch (e) {
    warnScope("业绩分配预计申请发票", e);
    return base;
  }
}

// 6. 合同到期提醒: Contract signed 且 endDate <= now + 30d (含已过期)
async function loadContractReminders(workspaceId: string, now: Date): Promise<ReminderCardData> {
  const base: ReminderCardData = {
    title: "合同到期提醒",
    count: 0,
    items: [],
    linkHref: "/advisor/clients",
    linkLabel: "查看客户列表",
  };
  try {
    const in30d = new Date(now.getTime() + 30 * DAY_MS);
    const where = {
      workspaceId,
      status: "signed",
      endDate: { not: null, lte: in30d },
    };
    const [count, rows] = await Promise.all([
      prisma.contract.count({ where }),
      prisma.contract.findMany({
        where,
        orderBy: { endDate: "asc" },
        take: 3,
        select: {
          id: true,
          title: true,
          endDate: true,
          client: { select: { name: true } },
        },
      }),
    ]);
    const nowMs = now.getTime();
    return {
      ...base,
      count,
      items: rows.map((r) => {
        const end = r.endDate ? new Date(r.endDate) : null;
        const expired = end != null && end.getTime() < nowMs;
        return {
          id: r.id,
          title: `${r.client?.name || "(未知客户)"} · ${r.title || "(未命名合同)"}`,
          sub: expired
            ? `到期日 ${fmtDate(end)} · 已过期 ${end ? daysSince(end, now) : 0} 天`
            : `到期日 ${fmtDate(end)} · 还剩 ${end ? daysUntil(end, now) : 0} 天`,
          tagText: expired ? "已过期" : "30 天内到期",
          tagTone: expired ? "danger" : "warn",
        };
      }),
    };
  } catch (e) {
    warnScope("合同到期提醒", e);
    return base;
  }
}

// 7. 流程超时提醒: Project active 且 stalledDays >= 7 或 updatedAt < now - 14d
async function loadStalledProjects(workspaceId: string, now: Date): Promise<ReminderCardData> {
  const base: ReminderCardData = {
    title: "流程超时提醒",
    count: 0,
    items: [],
    linkHref: "/leader",
    linkLabel: "查看负责人视图",
  };
  try {
    const before14d = new Date(now.getTime() - 14 * DAY_MS);
    const where = {
      workspaceId,
      status: "active",
      OR: [{ stalledDays: { gte: 7 } }, { updatedAt: { lt: before14d } }],
    };
    const [count, rows] = await Promise.all([
      prisma.project.count({ where }),
      prisma.project.findMany({
        where,
        orderBy: { updatedAt: "asc" },
        take: 3,
        select: {
          id: true,
          title: true,
          updatedAt: true,
          owner: { select: { name: true } },
        },
      }),
    ]);
    return {
      ...base,
      count,
      items: rows.map((r) => {
        const updated = new Date(r.updatedAt);
        const stalled = Number.isNaN(updated.getTime()) ? 0 : daysSince(updated, now);
        return {
          id: r.id,
          title: r.title || "(未命名项目)",
          sub: `负责人 ${r.owner?.name || "未指定"} · 停滞 ${stalled} 天`,
          tagText: "流程超时",
          tagTone: "warn",
        };
      }),
    };
  } catch (e) {
    warnScope("流程超时提醒", e);
    return base;
  }
}

export async function ReminderCenter({ workspaceId }: { workspaceId: string }) {
  const now = new Date();
  const cards = await Promise.all([
    loadInterviewReminders(workspaceId, now),
    loadStartReminders(workspaceId, now),
    loadOnboardFollowups(workspaceId, now),
    loadProbationReminders(workspaceId, now),
    loadPendingInvoiceOffers(workspaceId, now),
    loadContractReminders(workspaceId, now),
    loadStalledProjects(workspaceId, now),
  ]);

  return (
    <section className="ai-stack">
      <Card>
        <CardHeader
          title="提醒中心"
          description="7 类业务提醒 · 按当前数据实时计算"
        />
      </Card>
      <div className="misc-grid misc-grid--3">
        {cards.map((card) => (
          <Card key={card.title}>
            <CardHeader
              title={card.title}
              extra={
                <Tag size="sm" tone={card.count > 0 ? "warn" : "neutral"}>
                  {card.count} 件
                </Tag>
              }
            />
            <CardBody>
              <div className="ai-stack ai-stack--tight">
                {card.items.length === 0 ? (
                  <div className="ai-muted">暂无</div>
                ) : (
                  card.items.map((item) => (
                    <div key={item.id}>
                      <div className="ai-row ai-row--between">
                        <span className="ai-cell-title">{item.title}</span>
                        {item.tagText ? (
                          <Tag size="sm" tone={item.tagTone || "neutral"}>
                            {item.tagText}
                          </Tag>
                        ) : null}
                      </div>
                      <div className="ai-cell-sub">{item.sub}</div>
                    </div>
                  ))
                )}
                <div>
                  <Link href={card.linkHref} className="ds-btn ds-btn--default ds-btn--sm">
                    {card.linkLabel}
                  </Link>
                </div>
              </div>
            </CardBody>
          </Card>
        ))}
      </div>
    </section>
  );
}
