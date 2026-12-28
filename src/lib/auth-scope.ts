// AI Hunter · 鉴权范围查询 helpers (2026-09-11 从 admin-auth.ts 拆分)
//
// 内容: manager 链图加载 / 上级链走链 / getScopedUserIds (范围过滤)
// 拆出原因: admin-auth.ts 892 行, 本模块是独立的"用户组织图查询"域,
//   内部仅依赖 prisma, 无其他 admin-auth 符号, 边界干净
// 注意: admin-auth.ts re-export getScopedUserIds, 外部 import 路径不变

import { prisma as _prismaForAuth } from "./prisma";

/**
 * 2026-09-11 交接优化: 一次全量拉 id+managerId, 内存组 manager 链 / 下级树
 *   原实现痛点: 上级链 while 逐条 findUnique (最深 10 次串行往返) + getScopedUserIds BFS 逐层 findMany,
 *   每个批量 API 请求都触发数次串行查询。
 *   团队规模 <100 人, 全表一次拉取 (仅 2 列) 远快于多次点查。
 *   每请求现拉 (无缓存), manager 变更即时生效, 判定语义与原实现一致。
 */
export async function loadUserManagerGraph(): Promise<Map<string, string | null>> {
  const rows = await (_prismaForAuth as any).user.findMany({
    select: { id: true, managerId: true },
  });
  return new Map(rows.map((r: any) => [r.id, r.managerId ?? null]));
}

/** 内存走上级链: 返回从 startId 沿 managerId 向上的 id 序列 (含 startId, 最多 maxDepth 层) */
export function walkUpChain(
  graph: Map<string, string | null>,
  startId: string | null,
  maxDepth = 10,
): string[] {
  const chain: string[] = [];
  let current = startId;
  let depth = 0;
  while (current && depth <= maxDepth) {
    chain.push(current);
    current = graph.get(current) ?? null;
    depth++;
  }
  return chain;
}

/**
 * 递归查 user.id + 所有下级 user.id (manager chain 向下)
 * 包含 admin/finance 例外 (看全部, 返 null 让 caller 跳过过滤)
 */
export async function getScopedUserIds(
  userId: string,
  maxDepth = 10,
): Promise<string[] | null> {
  // admin/finance 例外: 返 null = 不过滤
  const me = await (_prismaForAuth as any).user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
  if (!me) return [userId];
  if (me.role === "admin" || me.role === "finance") return null;

  // 2026-09-11 交接优化: BFS 逐层 findMany → 一次全量拉取 + 内存 BFS
  const graph = await loadUserManagerGraph();
  // 反向索引: managerId -> children[]
  const childrenOf = new Map<string, string[]>();
  for (const [id, managerId] of graph) {
    if (!managerId) continue;
    const arr = childrenOf.get(managerId) || [];
    arr.push(id);
    childrenOf.set(managerId, arr);
  }

  const result: string[] = [userId];
  const queue: Array<{ id: string; depth: number }> = [{ id: userId, depth: 0 }];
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
