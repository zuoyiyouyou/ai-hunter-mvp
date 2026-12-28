// AI Hunter · 报表模块公共口径 (2026-12-28 报表优化 1-6)
//
// 统一各报表页的「查看范围」与格式化, 避免每个页面各写一套:
//   - 角色 → 可看范围: admin/boss/finance 可看 all/team/mine; leader 可看 team/mine; 其余仅 mine
//   - URL ?scope= 非授权值一律回落角色默认, 服务端按 scope 算 userIdsFilter 再查库 (不信任前端)
//   - 范围定义: mine = 自己; team = 自己 + 所有下级 (managerId BFS); all = 全公司 (userIdsFilter = null)
//
// 注意: 这里只做「人 id 过滤」; 各表归属人字段不同 (Interview.kpiUserId / Offer.createdById /
//   Invoice.requestedById / ProjectCandidate → Project.ownerId|mainConsultantId 等), 由页面自己映射。

import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getUserRoles } from "@/lib/user-roles";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { loadUserManagerGraph } from "@/lib/auth-scope";

export type ReportScope = "mine" | "team" | "all";

export interface ReportViewer {
  id: string;
  name: string;
  /** 主角色 (User.role) */
  primaryRole: string;
  /** 角色并集 (UserRole + User.role) */
  roles: string[];
  workspaceId: string;
}

/** 按 userId 构造查看人 (API route 用 requireUser 拿到 user 后复用同一套范围口径) */
export async function buildReportViewer(
  userId: string,
  fallback?: { name?: string | null; role?: string | null },
): Promise<ReportViewer | null> {
  const dbUser = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, workspaceId: true, role: true },
  });
  if (!dbUser && !fallback) return null;
  const roles = await getUserRoles(userId);
  const workspaceId = dbUser?.workspaceId ?? (await resolveDefaultWorkspaceId());
  const primaryRole = dbUser?.role ?? fallback?.role ?? "advisor";
  return {
    id: userId,
    name: dbUser?.name || fallback?.name || "未命名",
    primaryRole,
    roles: roles.length ? roles : [primaryRole],
    workspaceId,
  };
}

/** 从登录态解析当前查看人; 未登录返回 null (页面自行 redirect 到 /login) */
export async function getReportViewer(): Promise<ReportViewer | null> {
  const me = await getSessionFromCookiesAsync();
  if (!me) return null;
  return buildReportViewer(me.id, { name: me.name, role: me.role });
}

/** 可看全量 (admin / boss / finance) */
export function canViewAllReports(v: ReportViewer): boolean {
  return v.roles.some((r) => r === "admin" || r === "boss" || r === "finance");
}

/** 可看团队 (leader 或可看全量的人) */
export function canViewTeamReports(v: ReportViewer): boolean {
  return canViewAllReports(v) || v.roles.includes("leader");
}

/** 该查看人可用的范围顺序 (切换条按此渲染) */
export function availableReportScopes(v: ReportViewer): ReportScope[] {
  if (canViewAllReports(v)) return ["all", "team", "mine"];
  if (canViewTeamReports(v)) return ["team", "mine"];
  return ["mine"];
}

/** 角色默认范围: 全量角色→all; leader→team; 其余→mine */
export function defaultReportScope(v: ReportViewer): ReportScope {
  if (canViewAllReports(v)) return "all";
  if (canViewTeamReports(v)) return "team";
  return "mine";
}

/** 解析 URL ?scope=; 不在可用范围内的值一律回落到角色默认 (越权请求拿不到更宽的数据) */
export function parseReportScope(v: ReportViewer, raw: string | string[] | null | undefined): ReportScope {
  const val = Array.isArray(raw) ? raw[0] : raw;
  const allowed = availableReportScopes(v);
  if (val && (allowed as string[]).includes(val)) return val as ReportScope;
  return defaultReportScope(v);
}

/** 自己 + 所有下级 (managerId 向下 BFS, 最多 maxDepth 层) */
export async function listTeamUserIds(rootId: string, maxDepth = 10): Promise<string[]> {
  const graph = await loadUserManagerGraph();
  const childrenOf = new Map<string, string[]>();
  for (const [id, managerId] of graph) {
    if (!managerId) continue;
    const arr = childrenOf.get(managerId) || [];
    arr.push(id);
    childrenOf.set(managerId, arr);
  }
  const result: string[] = [rootId];
  const queue: Array<{ id: string; depth: number }> = [{ id: rootId, depth: 0 }];
  while (queue.length > 0) {
    const { id, depth } = queue.shift()!;
    if (depth >= maxDepth) continue;
    for (const childId of childrenOf.get(id) || []) {
      if (!result.includes(childId)) {
        result.push(childId);
        queue.push({ id: childId, depth: depth + 1 });
      }
    }
  }
  return result;
}

/** 按范围取人 id 列表; 返回 null = 不过滤 (全量) */
export async function getReportScopeUserIds(v: ReportViewer, scope: ReportScope): Promise<string[] | null> {
  if (scope === "all") return null;
  if (scope === "mine") return [v.id];
  return listTeamUserIds(v.id);
}

export function scopeLabel(scope: ReportScope): string {
  if (scope === "all") return "全量";
  if (scope === "team") return "团队";
  return "我的";
}

/** 最近 n 个月 (从早到晚): key=YYYY-MM, label=「1月」, start=当月1日0点, end=下月1日0点 */
export function lastNMonths(
  n: number,
  now: Date = new Date(),
): Array<{ key: string; label: string; start: Date; end: Date }> {
  const out: Array<{ key: string; label: string; start: Date; end: Date }> = [];
  for (let i = n - 1; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
    const key = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, "0")}`;
    out.push({ key, label: `${start.getMonth() + 1}月`, start, end });
  }
  return out;
}

/** 某时间点落在哪个月 key (YYYY-MM) */
export function monthKeyOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** 金额: 12345 → ¥12,345; 空值 → ¥0 */
export function fmtMoney(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "¥0";
  return `¥${Math.round(n).toLocaleString("zh-CN")}`;
}

/** 日期: YYYY-MM-DD; 空值 → — */
export function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return "—";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** 百分比整数: 分子/分母 → 60%; 分母为 0 → — */
export function fmtPct(num: number, den: number): string {
  if (!den) return "—";
  return `${Math.round((num / den) * 100)}%`;
}
