// AI Hunter · 人才分布 + 简历来源统计页 (2026-12-28 品聘借鉴 第 5 项)
//
// /reports/talent — 人才库城市 / 学历 / 行业 / 职能分布 + 简历来源统计。
// 口径:
//   - 按 viewer.workspaceId 隔离; scope 非全量时按 Candidate.ownerId ∈ userIds 过滤
//   - 城市 = Candidate.location 去空白后分组, 空值归「未填写」
//   - 学历 = Education.degree, 每位候选人取其 order 最小 (最近一段) 的非空学历, 无教育记录归「未填写」
//   - 行业 = Candidate.industryExp, 兼容 JSON 数组 (如 ["互联网","电商"]) 与自由文本 (逗号 / 顿号 / 斜杠分隔),
//     去掉末尾「X 年」年限描述后按项计数; 一位候选人可命中多个行业, 因此行业合计可能大于候选人数 (占比分母为候选人数)
//   - 职能 = Candidate.currentPosition 按关键词粗归到 技术研发 / 产品 / 设计 / 运营 / 销售商务 / 市场 / 人力资源 / 财务 / 其他,
//     空值归「未填写」
//   - 简历来源: Candidate 没有独立 source 字段, 从 sourceUrl 的协议头 / 域名归一:
//     feishu:// → 飞书, email:// → 邮件, manual:// → 手动录入, 招聘平台域名 → 平台名, 其他 http(s) → 网页链接, 空 → 未填写
//   - 本月新增 = Candidate.createdAt 落在当月 1 日 0 点之后
//   - 表格最多展示 TOP_TAKE / TABLE_TAKE (=200) 行
//
// 设计: 设计系统 v2 —— PageHeader + NavTabs + ReportScopeSwitch + StatTile + Card + DataTable + Tag + EmptyState

import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import {
  getReportViewer,
  parseReportScope,
  availableReportScopes,
  getReportScopeUserIds,
  scopeLabel,
  monthKeyOf,
  fmtPct,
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

/** 每个分布维度最多展示的行数 */
const TOP_TAKE = 15;
/** 单张表最多展示的行数 */
const TABLE_TAKE = 200;

/** 职能归类关键词 (按顺序命中即止, 未命中归「其他」) */
const ROLE_KEYWORDS: Array<{ label: string; re: RegExp }> = [
  { label: "技术研发", re: /(技术|研发|开发|工程师|架构|算法|测试|运维|数据|前端|后端|全栈|客户端|devops|engineer)/i },
  { label: "产品", re: /(产品|product)/i },
  { label: "设计", re: /(设计|design|ui|ux)/i },
  { label: "运营", re: /(运营|operation)/i },
  { label: "销售商务", re: /(销售|商务|bd|拓展|客户经理|大客户)/i },
  { label: "市场", re: /(市场|品牌|公关|marketing|growth)/i },
  { label: "人力资源", re: /(人力|招聘|recruit|人事|\bhr\b)/i },
  { label: "财务", re: /(财务|会计|finance)/i },
];

/** 招聘平台域名 → 来源名 */
const SOURCE_PLATFORMS: Array<{ re: RegExp; label: string }> = [
  { re: /(zhipin|boss)/i, label: "BOSS直聘" },
  { re: /liepin/i, label: "猎聘" },
  { re: /linkedin/i, label: "LinkedIn" },
  { re: /lagou/i, label: "拉勾" },
  { re: /51job/i, label: "前程无忧" },
  { re: /zhaopin/i, label: "智联招聘" },
  { re: /maimai/i, label: "脉脉" },
];

function bump(map: Map<string, number>, key: string) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function toSortedRows(map: Map<string, number>): Array<{ name: string; count: number }> {
  return Array.from(map.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
}

function cityOf(location: string | null): string {
  const s = (location ?? "").trim();
  return s || "未填写";
}

/** industryExp 归一成行业名列表: 支持 JSON 数组 / 对象, 或自由文本按分隔符拆 */
function industriesOf(raw: string | null): string[] {
  const s = (raw ?? "").trim();
  if (!s || s === "[]" || s === "{}") return ["未填写"];
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(s);
  } catch {
    parsed = null;
  }
  const out: string[] = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (typeof item === "string" && item.trim()) out.push(item.trim());
    }
  } else if (parsed && typeof parsed === "object") {
    for (const val of Object.values(parsed as Record<string, unknown>)) {
      if (typeof val === "string" && val.trim()) out.push(val.trim());
    }
  } else {
    for (const part of s.split(/[,，、;/]/)) {
      const cleaned = part
        .trim()
        .replace(/\s*\d+(\.\d+)?\s*年.*$/, "")
        .trim();
      if (cleaned) out.push(cleaned);
    }
  }
  const uniq = Array.from(new Set(out));
  return uniq.length > 0 ? uniq : ["未填写"];
}

function roleBucketOf(position: string | null): string {
  const s = (position ?? "").trim();
  if (!s) return "未填写";
  for (const k of ROLE_KEYWORDS) {
    if (k.re.test(s)) return k.label;
  }
  return "其他";
}

function sourceOf(sourceUrl: string | null): string {
  const raw = (sourceUrl ?? "").trim();
  if (!raw) return "未填写";
  const schemeMatch = raw.match(/^([a-z][a-z0-9+.-]*):\/\//i);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme === "feishu") return "飞书";
    if (scheme === "email") return "邮件";
    if (scheme === "manual") return "手动录入";
    if (scheme === "http" || scheme === "https") {
      const host = raw.slice(schemeMatch[0].length).split(/[/?#]/)[0] ?? "";
      for (const p of SOURCE_PLATFORMS) {
        if (p.re.test(host)) return p.label;
      }
      return "网页链接";
    }
    return "其他";
  }
  for (const p of SOURCE_PLATFORMS) {
    if (p.re.test(raw)) return p.label;
  }
  return "其他";
}

type DistRow = { name: string; count: number };

export default async function ReportsTalentPage(props: {
  searchParams: Promise<{ scope?: string }>;
}) {
  const viewer = await getReportViewer();
  if (!viewer) redirect("/login?from=/reports/talent");

  const sp = await props.searchParams;
  const scope = parseReportScope(viewer, sp.scope);
  const userIds = await getReportScopeUserIds(viewer, scope);

  const candidateWhere = {
    workspaceId: viewer.workspaceId,
    ...(userIds ? { ownerId: { in: userIds } } : {}),
  };

  const [candidates, educations] = await Promise.all([
    prisma.candidate.findMany({
      where: candidateWhere,
      select: {
        id: true,
        ownerId: true,
        location: true,
        createdAt: true,
        totalWorkYears: true,
        industryExp: true,
        currentPosition: true,
        sourceUrl: true,
      },
    }),
    prisma.education.findMany({
      where: { candidate: candidateWhere },
      select: { candidateId: true, degree: true },
      orderBy: { order: "asc" },
    }),
  ]);

  // 每位候选人取 order 最小的非空学历
  const degreeByCandidate = new Map<string, string>();
  for (const edu of educations) {
    if (degreeByCandidate.has(edu.candidateId)) continue;
    const d = (edu.degree ?? "").trim();
    if (d) degreeByCandidate.set(edu.candidateId, d);
  }

  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const monthKey = monthKeyOf(now);

  const cityMap = new Map<string, number>();
  const degreeMap = new Map<string, number>();
  const industryMap = new Map<string, number>();
  const roleMap = new Map<string, number>();
  const sourceMap = new Map<string, number>();

  let newThisMonth = 0;
  let yearsSum = 0;
  let yearsCount = 0;

  for (const c of candidates) {
    if (c.createdAt >= monthStart) newThisMonth += 1;
    const y = c.totalWorkYears;
    if (typeof y === "number" && Number.isFinite(y) && y > 0) {
      yearsSum += y;
      yearsCount += 1;
    }
    bump(cityMap, cityOf(c.location));
    bump(degreeMap, degreeByCandidate.get(c.id) ?? "未填写");
    for (const ind of industriesOf(c.industryExp)) bump(industryMap, ind);
    bump(roleMap, roleBucketOf(c.currentPosition));
    bump(sourceMap, sourceOf(c.sourceUrl));
  }

  const total = candidates.length;
  const avgYears = yearsCount > 0 ? yearsSum / yearsCount : null;

  const cityRows: DistRow[] = toSortedRows(cityMap);
  const degreeRows: DistRow[] = toSortedRows(degreeMap);
  const industryRows: DistRow[] = toSortedRows(industryMap);
  const roleRows: DistRow[] = toSortedRows(roleMap);
  const sourceRows: DistRow[] = toSortedRows(sourceMap);

  const cityVisible = cityRows.slice(0, TOP_TAKE);
  const sourceVisible = sourceRows.slice(0, TABLE_TAKE);

  // 画像分布拼成一张「维度 / 取值 / 人数 / 占比」表 (学历 + 行业 + 职能, 各取 Top N)
  const dimRows: Array<{ dim: string; name: string; count: number }> = [
    ...degreeRows.slice(0, TOP_TAKE).map((r) => ({ dim: "学历", ...r })),
    ...industryRows.slice(0, TOP_TAKE).map((r) => ({ dim: "行业", ...r })),
    ...roleRows.slice(0, TOP_TAKE).map((r) => ({ dim: "职能", ...r })),
  ].slice(0, TABLE_TAKE);

  const topCity = cityRows[0];

  return (
    <div className="misc-page ds-page">
      <PageHeader
        title="人才分布"
        description={`人才库城市、学历、行业、职能分布与简历来源统计 · 当前范围：${scopeLabel(scope)}`}
        actions={<ExportCsvButton filename="人才分布" />}
      />

      <div className="ai-row pg-mb-4">
        <NavTabs items={REPORT_TABS} active="talent" />
        <ReportScopeSwitch
          basePath="/reports/talent"
          options={availableReportScopes(viewer)}
          current={scope}
        />
      </div>

      <div className="pg-stat-row pg-mb-4">
        <StatTile
          label="候选人数"
          value={total}
          tone="info"
          hint={`当前范围：${scopeLabel(scope)}`}
        />
        <StatTile
          label="本月新增"
          value={newThisMonth}
          tone="ok"
          hint={`${monthKey} 入库`}
        />
        <StatTile
          label="Top 城市"
          value={topCity ? topCity.name : "—"}
          hint={topCity ? `${topCity.count} 人` : "暂无城市数据"}
        />
        <StatTile
          label="平均工作年限"
          value={avgYears != null ? `${avgYears.toFixed(1)} 年` : "—"}
          hint={`${yearsCount} 人有年限数据`}
        />
      </div>

      {total === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              title="暂无人才数据"
              description="当前查看范围内还没有候选人，切换查看范围或录入候选人后再回来查看。"
            />
          </CardBody>
        </Card>
      ) : (
        <div className="ai-stack">
          <Card>
            <CardHeader
              title="人才分布 · 城市 Top"
              description={`按 Candidate.location 分组，取人数前 ${TOP_TAKE} 个城市`}
              extra={
                <Tag tone="accent" size="sm">
                  {cityRows.length} 个城市
                </Tag>
              }
            />
            <CardBody>
              <DataTable
                flush
                minWidth={640}
                footer={`共 ${cityRows.length} 个城市${cityRows.length > cityVisible.length ? `，仅显示前 ${cityVisible.length} 个` : ""}`}
                head={
                  <>
                    <th>城市</th>
                    <th>候选人数</th>
                    <th>占比</th>
                  </>
                }
              >
                {cityVisible.map((row) => (
                  <tr key={row.name}>
                    <td data-label="城市" className="ai-cell-title">
                      {row.name}
                    </td>
                    <td data-label="候选人数">{row.count}</td>
                    <td data-label="占比">{fmtPct(row.count, total)}</td>
                  </tr>
                ))}
              </DataTable>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="人才画像分布 · 学历 / 行业 / 职能"
              description="学历取候选人最近一段教育经历; 行业取 industryExp 标签 (可多选); 职能按 currentPosition 关键词归类"
              extra={
                <Tag tone="neutral" size="sm">
                  {dimRows.length} 行
                </Tag>
              }
            />
            <CardBody>
              <DataTable
                flush
                minWidth={760}
                footer={`共 ${dimRows.length} 行分布 · 行业按标签计数，一位候选人可命中多个行业，占比分母为候选人数`}
                head={
                  <>
                    <th>维度</th>
                    <th>取值</th>
                    <th>候选人数</th>
                    <th>占比</th>
                  </>
                }
              >
                {dimRows.map((row) => (
                  <tr key={`${row.dim}:${row.name}`}>
                    <td data-label="维度">
                      <Tag tone="neutral" size="sm">
                        {row.dim}
                      </Tag>
                    </td>
                    <td data-label="取值" className="ai-cell-title">
                      {row.name}
                    </td>
                    <td data-label="候选人数">{row.count}</td>
                    <td data-label="占比">{fmtPct(row.count, total)}</td>
                  </tr>
                ))}
              </DataTable>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="简历来源统计"
              description="按 Candidate.sourceUrl 协议头 / 域名归一来源（feishu / email / manual / 招聘平台 / 网页链接）"
              extra={
                <Tag tone="accent" size="sm">
                  {sourceRows.length} 个来源
                </Tag>
              }
            />
            <CardBody>
              <DataTable
                flush
                minWidth={640}
                footer={`共 ${sourceRows.length} 个来源${sourceRows.length > sourceVisible.length ? `，仅显示前 ${sourceVisible.length} 个` : ""}`}
                head={
                  <>
                    <th>来源</th>
                    <th>候选人数</th>
                    <th>占比</th>
                  </>
                }
              >
                {sourceVisible.map((row) => (
                  <tr key={row.name}>
                    <td data-label="来源" className="ai-cell-title">
                      {row.name}
                    </td>
                    <td data-label="候选人数">{row.count}</td>
                    <td data-label="占比">{fmtPct(row.count, total)}</td>
                  </tr>
                ))}
              </DataTable>
            </CardBody>
          </Card>

          <div className="ai-muted">
            口径：城市按 location 去空白分组；学历取 Education.degree 最近一段，无记录归「未填写」；行业取 industryExp
            标签（JSON 数组或逗号分隔自由文本），一位候选人可命中多个行业；职能按 currentPosition
            关键词归类；简历来源从 sourceUrl 协议头 / 域名归一（为空归「未填写」）；本月新增按 createdAt
            落在当月统计。
          </div>
        </div>
      )}
    </div>
  );
}
