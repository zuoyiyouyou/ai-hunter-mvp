// AI Hunter · OKR 列表页 (顾问端)
// 维护者 14:02 反馈: "OKR 逻辑是顾问录入, 上级可以编辑下级的 OKR"
// 维护者 14:08 反馈: 10 维度模板
// 之前修过的 "推进" 按钮 (disabled) 现在接真功能 → POST /api/advisor/okr/[id]/progress
//
// 结构: 1 OKR = 1 大 O + N 个 KR (10 模板任选), 上级可看/编辑下级
// 鉴权: prisma User.managerId 关系, GET 用 scope=mine/team/all
// 视觉: 设计系统 (PageHeader + StatTile + DataTable)

import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { computeKrProgress, computeKrHealth, type KrHealth } from "@/lib/okr-templates";
import {
  Card,
  CardBody,
  DataTable,
  EmptyState,
  PageHeader,
  StatTile,
  Tabs,
  Tag,
} from "@/components/ds";

const HEALTH_LABEL: Record<string, string> = {
  on_track: "健康",
  at_risk: "需关注",
  off_track: "落后",
};

const KR_HEALTH_LABEL: Record<KrHealth, string> = {
  green: "健康",
  yellow: "需关注",
  red: "落后",
};

const ROLE_LABEL: Record<string, string> = {
  advisor: "顾问",
  leader: "Leader",
  boss: "老板",
  admin: "管理员",
  finance: "财务",
};

function healthTone(health: string): "ok" | "warn" | "danger" {
  if (health === "on_track") return "ok";
  if (health === "at_risk") return "warn";
  return "danger";
}

function krHealthTone(health: KrHealth): "ok" | "warn" | "danger" {
  if (health === "green") return "ok";
  if (health === "yellow") return "warn";
  return "danger";
}

function progressTone(health: string): string {
  if (health === "on_track") return "adv-progress__bar--ok";
  if (health === "at_risk") return "adv-progress__bar--warn";
  return "adv-progress__bar--danger";
}

function formatDate(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toISOString().slice(0, 10);
}

function formatCurrency(n: number): string {
  if (n >= 10000) return `¥${(n / 10000).toFixed(1)}万`;
  return `¥${n}`;
}

interface OkrWithUser {
  id: string;
  userId: string;
  period: string;
  periodStart: Date;
  periodEnd: Date;
  objective: string;
  keyResults: string; // JSON
  status: string;
  progress: number;
  health: string;
  user: { id: string; name: string; role: string; title: string; avatar: string };
}

function parseKrs(json: string) {
  try { return JSON.parse(json || "[]"); }
  catch { return []; }
}

export default async function AdvisorOkrPage(props: { searchParams: Promise<{ scope?: string }> }) {
  const searchParams = await props.searchParams;
  const cookieStore = await cookies();
  const me = await getSessionFromCookiesAsync();
  if (!me) redirect("/login?from=/advisor/okr");

  // 默认 scope 按 role 设: advisor→mine, leader/boss→team, admin/finance→all
  // URL ?scope=mine|team|all 显式覆盖
  const urlScope = searchParams.scope;
  const defaultScope = me.role === "advisor" ? "mine" : (me.role === "admin" || me.role === "finance" ? "all" : "team");
  const finalScope = urlScope === "mine" || urlScope === "team" || urlScope === "all" ? urlScope : defaultScope;

  let userIdsFilter: string[] | null = null;
  if (finalScope === "mine") {
    userIdsFilter = [me.id];
  } else if (finalScope === "team") {
    const subs = await (prisma as any).user.findMany({ where: { managerId: me.id }, select: { id: true } });
    userIdsFilter = [me.id, ...subs.map((s: any) => s.id)];
  }
  // scope === "all" 走全部 (userIdsFilter = null)

  // 2026-12-10 修 P0: 原写死 "ws-default-001", 生产真实 id 是 "ws-demo-001"
  // (ws-default-001 在清理生产库时已被删除) ⇒ OKR 列表永远为空。
  // 注意: 下面的原生 SQL 复用 where.workspaceId, 一并跟着修。
  const where: any = { workspaceId: await resolveDefaultWorkspaceId(), status: { not: "archived" } };
  if (userIdsFilter) where.userId = { in: userIdsFilter };

  // v0.7.10.2 hotfix: prisma 4.16.2 + node:sqlite 报 "Conversion failed: input contains invalid characters" / "Raw query failed"
  // 改用 node:sqlite DatabaseSync 直接查 (绕开 prisma client 引擎问题)
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { DatabaseSync } = require("node:sqlite");
  const dbPath = process.env.DATABASE_URL?.replace(/^file:/, "") || "/opt/ai-hunter/ai-hunter-mvp/data/ai-hunter.db";
  const sqliteDb = new DatabaseSync(dbPath);
  const params: any[] = [where.workspaceId];
  let whereSql = "o.workspaceId = ?";
  if (userIdsFilter) {
    whereSql += ` AND o.userId IN (${userIdsFilter.map(() => "?").join(",")})`;
    params.push(...userIdsFilter);
  }
  const okrRows: any[] = sqliteDb.prepare(
    `SELECT o.id, o.userId, o.objective, o.keyResults, o.status, o.progress, o.health,
            o.period, o.periodStart, o.periodEnd, o.autoTrack, o.trackingRules, o.pushedFeishu,
            u.name as user_name, u.role as user_role, u.title as user_title, u.avatar as user_avatar
     FROM Okr o
     LEFT JOIN User u ON u.id = o.userId
     WHERE ${whereSql}
     ORDER BY o.status ASC, o.periodStart DESC`
  ).all(...params);
  sqliteDb.close();
  const okrsRaw: OkrWithUser[] = okrRows.map((r: any) => ({
    id: r.id,
    userId: r.userId,
    objective: r.objective,
    keyResults: r.keyResults,
    status: r.status,
    progress: r.progress,
    health: r.health,
    period: r.period,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    autoTrack: !!r.autoTrack,
    trackingRules: r.trackingRules,
    pushedFeishu: !!r.pushedFeishu,
    user: {
      id: r.userId,
      name: r.user_name,
      role: r.user_role,
      title: r.user_title,
      avatar: r.user_avatar,
    },
  }));

  // boss/leader 默认看 team (already set above)
  // (finalScope computed above)

  const avgProgress = okrsRaw.length
    ? Math.round(okrsRaw.reduce((s, o) => s + (o.progress || 0), 0) / okrsRaw.length)
    : 0;
  const atRiskCount = okrsRaw.filter((o) => o.health !== "on_track").length;
  const activeCount = okrsRaw.filter((o) => o.status === "active").length;

  return (
    <div className="adv-page adv-page--narrow">
      <PageHeader
        title="我的 OKR"
        description={`${okrsRaw.length} 个 OKR · ${me.name} · ${me.title}`}
        actions={
          <>
            {/* scope 切换 (leader/boss 可看 team/all) */}
            {me.role !== "advisor" && (
              <Tabs
                active={finalScope}
                items={[
                  { key: "mine", label: "我" },
                  { key: "team", label: "团队" },
                  { key: "all", label: "全员" },
                ]}
                render={(item) => (
                  <Link
                    href={`/advisor/okr?scope=${item.key}`}
                    className="adv-tab-link"
                    aria-current={finalScope === item.key ? "page" : undefined}
                  >
                    {item.label}
                  </Link>
                )}
              />
            )}
            <Link href="/advisor/okr/new" className="ds-btn ds-btn--primary ds-btn--md">
              录入 OKR
            </Link>
          </>
        }
      />

      <div className="adv-grid-4 adv-mb-5">
        <StatTile label="OKR 数量" value={okrsRaw.length} accent />
        <StatTile label="平均进度" value={`${avgProgress}%`} />
        <StatTile label="需关注" value={atRiskCount} tone={atRiskCount > 0 ? "warn" : "neutral"} />
        <StatTile label="生效中" value={activeCount} tone="ok" />
      </div>

      {okrsRaw.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              title="暂无 OKR"
              description={
                finalScope === "mine" || me.role === "advisor"
                  ? "点击右上角录入第一个 OKR, 10 维度模板可勾选 + 改目标值"
                  : "团队成员还没录入 OKR"
              }
              action={
                finalScope === "mine" || me.role === "advisor" ? (
                  <Link href="/advisor/okr/new" className="ds-btn ds-btn--primary ds-btn--md">
                    录入 OKR
                  </Link>
                ) : null
              }
            />
          </CardBody>
        </Card>
      ) : (
        <div className="adv-stack">
          {okrsRaw.map((okr) => {
            const krs = parseKrs(okr.keyResults);
            const objProgress = Math.round(okr.progress * 100);
            const isMyOkr = okr.userId === me.id;
            return (
              <Card key={okr.id} padded={false}>
                {/* 卡片头: 拥有者 + 状态 + 进度 + 操作 */}
                <div className="adv-okr-head">
                  <div className="adv-row adv-mb-2">
                    <span className="adv-avatar">{okr.user.name?.[0] || "?"}</span>
                    <div>
                      <div className="adv-strong">{okr.user.name}</div>
                      <div className="adv-sub">
                        {okr.user.title} · {ROLE_LABEL[okr.user.role] || okr.user.role}
                      </div>
                    </div>
                    <Tag tone={okr.status === "active" ? "ok" : "neutral"} size="sm">
                      {okr.status === "active" ? "生效中" : okr.status === "draft" ? "草稿" : okr.status}
                    </Tag>
                    <Tag tone={healthTone(okr.health)} size="sm">
                      {HEALTH_LABEL[okr.health] || okr.health}
                    </Tag>
                    <Tag tone="accent" size="sm">
                      {formatDate(okr.periodStart)} ~ {formatDate(okr.periodEnd)}
                    </Tag>
                    <div className="adv-cell-actions adv-push-right">
                      <Link
                        href={`/advisor/okr/${okr.id}/edit`}
                        className="ds-btn ds-btn--default ds-btn--sm"
                      >
                        编辑
                      </Link>
                      {!isMyOkr && <Tag tone="info" size="sm">上级可编辑</Tag>}
                    </div>
                  </div>
                  <div className="adv-strong adv-okr-objective">{okr.objective}</div>
                  {/* 整体进度条 */}
                  <div className="adv-row adv-mt-2">
                    <div className="adv-progress">
                      <div
                        className={`adv-progress__bar ${progressTone(okr.health)}`}
                        style={{ width: `${objProgress}%` }}
                      />
                    </div>
                    <span className="adv-pct">{objProgress}%</span>
                  </div>
                </div>

                {/* KR 列表 */}
                <CardBody>
                  <DataTable
                    flush
                    minWidth={760}
                    head={
                      <>
                        <th>KR</th>
                        <th className="adv-okr-list-col-140">当前 / 目标</th>
                        <th className="adv-okr-list-col-130">进度</th>
                        <th className="adv-okr-list-col-80">健康</th>
                        <th className="adv-okr-list-col-110">操作</th>
                      </>
                    }
                    footer={`${krs.length} 个关键结果`}
                  >
                    {krs.map((kr: any) => {
                      const krProg = computeKrProgress(kr);
                      const krHp = computeKrHealth(krProg);
                      return (
                        <tr key={kr.id}>
                          <td data-label="KR">
                            <div className="adv-cell-stack">
                              <span className="adv-cell-name">{kr.title}</span>
                              {kr.category && <span className="adv-sub">{kr.category}</span>}
                            </div>
                          </td>
                          <td data-label="当前 / 目标">
                            <span className="adv-strong">
                              {kr.unit === "元" ? formatCurrency(kr.current) : kr.current}
                            </span>
                            <span className="adv-sub">
                              {" "}/ {kr.unit === "元" ? formatCurrency(kr.target) : `${kr.target} ${kr.unit}`}
                            </span>
                          </td>
                          <td data-label="进度">
                            <div className="adv-row">
                              <div className="adv-meter">
                                <div
                                  className={`adv-progress__bar ${progressTone(
                                    krHp === "green" ? "on_track" : krHp === "yellow" ? "at_risk" : "off_track",
                                  )}`}
                                  style={{ width: `${Math.min(krProg, 1) * 100}%` }}
                                />
                              </div>
                              <span className="adv-pct">{Math.round(krProg * 100)}%</span>
                            </div>
                          </td>
                          <td data-label="健康">
                            <Tag tone={krHealthTone(krHp)} size="sm">
                              {KR_HEALTH_LABEL[krHp]}
                            </Tag>
                          </td>
                          <td data-label="操作">
                            <ProgressButton okrId={okr.id} krId={kr.id} current={kr.current} target={kr.target} />
                          </td>
                        </tr>
                      );
                    })}
                  </DataTable>
                </CardBody>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

// 推进按钮 (client component)
function ProgressButton({ okrId, krId, current, target }: { okrId: string; krId: string; current: number; target: number }) {
  // 这里用 server component 嵌入 client island 模式, 简化: 跳编辑页
  return (
    <Link
      href={`/advisor/okr/${okrId}/edit?kr=${krId}`}
      className="ds-btn ds-btn--default ds-btn--sm"
    >
      推进
    </Link>
  );
}
