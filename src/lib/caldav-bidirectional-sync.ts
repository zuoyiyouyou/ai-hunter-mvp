// AI Hunter · CalDAV 任务双向同步包装器 (v0.8.42 新增, D2.2)
//
// 串起本地 → 飞书 (syncTaskToCalDav) + 飞书 → 本地 (syncFeishuCalDavToLocal)
// 一次调用跑完整双向
//
// 数据流:
//   cron /api/cron/caldav-sync (每 5min) 或 settings/calendar 手动 button
//     → runCalDavBidirectionalSync()
//     1. 推 pending 任务到飞书 (本地 → 飞书 单向, fire-and-forget)
//     2. 拉飞书 reconcile 本地 (飞书 → 本地 reconcile)
//     → 返 { pushed, created, updated, deleted, skipped, ... }
//
// 设计 (维护者 2026-08-03 拍板):
//   1. **两步顺序跑** — 先推后拉, 避免推完立刻被拉回来覆盖 (单步内幂等)
//   2. **失败不抛** — 任意一步失败返 ok: false, 但不 throw (caller 写 log)
//   3. **限速** — 推不超过 20 个/次 (cron 5min 一次, 防止 push 风暴)
//   4. **workspaceId 走 prisma 拿当前 user 的** (跟 feishu-caldav-reverse-sync 一样用 ws-demo-001)
//
// 复用:
//   - feishu-caldav-sync.ts: syncTaskToCalDav (本地 → 飞书, 不修改)
//   - feishu-caldav-reverse-sync.ts: syncFeishuCalDavToLocal (飞书 → 本地, 不修改)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { prisma } from "./prisma.ts";
import { syncTaskToCalDav } from "./feishu-caldav-sync.ts";
import { syncFeishuCalDavToLocal } from "./feishu-caldav-reverse-sync.ts";
import type { FeishuCalDavConfig } from "./feishu-caldav.ts";

// ============== 类型 ==============

export interface BidirectionalSyncInput {
  /** CalDAV 配置 (默认 env) */
  config?: FeishuCalDavConfig;
  /** 推步的 limit (默认 20) */
  pushLimit?: number;
  /** workspaceId (默认 ws-demo-001) */
  workspaceId?: string;
  /** ownerId (默认 u-1) */
  ownerId?: string;
  /** 干跑模式 — 只算差异, 不真改 */
  dryRun?: boolean;
}

export interface BidirectionalSyncResult {
  ok: boolean;
  workspaceId: string;
  /** 推步: 推了几个 pending 任务到飞书 */
  pushed: number;
  /** 推步: 跳过几个 (已 synced) */
  pushSkipped: number;
  /** 拉步: 新建几个本地 Task */
  created: number;
  /** 拉步: 更新几个本地 Task */
  updated: number;
  /** 拉步: 标 deleted 几个 */
  deleted: number;
  /** 总耗时 ms */
  durationMs: number;
  /** 错误信息 */
  error?: string;
  /** 详细步骤 */
  steps: {
    push: { attempted: number; synced: number; failed: number; skipped: number; errors: string[] };
    pull: { created: number; updated: number; deleted: number; skipped: number; error?: string };
  };
}

const DEFAULT_WORKSPACE_ID = await resolveDefaultWorkspaceId();
const DEFAULT_OWNER_ID = "u-1";
const DEFAULT_PUSH_LIMIT = 20;

// ============== 主入口 ==============

/**
 * 跑 CalDAV 双向同步完整流程
 *  1. 推: 本地 pending Task 推到飞书
 *  2. 拉: 飞书任务 reconcile 本地
 *
 * 失败不抛 — 返 ok: false + error 字段, caller 写 log
 */
export async function runCalDavBidirectionalSync(
  input: BidirectionalSyncInput = {}
): Promise<BidirectionalSyncResult> {
  const startedAt = Date.now();
  const workspaceId = input.workspaceId || DEFAULT_WORKSPACE_ID;
  const ownerId = input.ownerId || DEFAULT_OWNER_ID;
  const pushLimit = input.pushLimit ?? DEFAULT_PUSH_LIMIT;
  const dryRun = !!input.dryRun;

  const steps: BidirectionalSyncResult["steps"] = {
    push: { attempted: 0, synced: 0, failed: 0, skipped: 0, errors: [] },
    pull: { created: 0, updated: 0, deleted: 0, skipped: 0 },
  };

  // 1) 推步: 拉本地 pending Task (externalSyncStatus="pending" + externalUid 还没建好)
  //   简化: 拿 status="pending" 的所有 task, 一个个推
  let pendingTasks: Array<{ id: string; status: string }> = [];
  try {
    pendingTasks = await prisma.task.findMany({
      where: {
        workspaceId,
        // 待推: status=pending, 或者 completed/cancelled 但 externalSyncStatus 还没 synced
        OR: [
          { externalSyncStatus: "pending" },
          { externalSyncStatus: "failed" },
        ],
      },
      select: { id: true, status: true },
      take: pushLimit,
      orderBy: { updatedAt: "asc" }, // FIFO, 老任务优先推
    });
  } catch (e: any) {
    return {
      ok: false,
      workspaceId,
      pushed: 0,
      pushSkipped: 0,
      created: 0,
      updated: 0,
      deleted: 0,
      durationMs: Date.now() - startedAt,
      error: `push_query_failed: ${e?.message}`,
      steps,
    };
  }

  steps.push.attempted = pendingTasks.length;

  if (dryRun) {
    // 干跑: 跳过 push, 跳到 pull 也不跑
    return {
      ok: true,
      workspaceId,
      pushed: 0,
      pushSkipped: 0,
      created: 0,
      updated: 0,
      deleted: 0,
      durationMs: Date.now() - startedAt,
      steps,
    };
  }

  // 2) 推: 串行推 pending 任务 (避免 tsdav 并发锁)
  for (const t of pendingTasks) {
    try {
      const result = await syncTaskToCalDav({ taskId: t.id });
      if (result.ok && !result.skipped) {
        steps.push.synced++;
      } else if (result.skipped) {
        steps.push.skipped++;
      } else {
        steps.push.failed++;
        if (result.error) steps.push.errors.push(`${t.id}: ${result.error}`);
      }
    } catch (e: any) {
      steps.push.failed++;
      steps.push.errors.push(`${t.id}: ${e?.message || "unknown"}`);
    }
  }

  // 3) 拉步: 飞书 → 本地 reconcile
  try {
    const pullResult = await syncFeishuCalDavToLocal({
      config: input.config,
      workspaceId,
      ownerId,
    });
    if (pullResult.ok) {
      steps.pull.created = pullResult.created;
      steps.pull.updated = pullResult.updated;
      steps.pull.deleted = pullResult.deleted;
      steps.pull.skipped = pullResult.skipped;
    } else {
      steps.pull.error = pullResult.error;
    }
  } catch (e: any) {
    steps.pull.error = e?.message || "pull_unknown_error";
  }

  return {
    ok: !steps.pull.error, // 推步失败不阻塞, 拉步失败算整轮失败
    workspaceId,
    pushed: steps.push.synced,
    pushSkipped: steps.push.skipped,
    created: steps.pull.created,
    updated: steps.pull.updated,
    deleted: steps.pull.deleted,
    durationMs: Date.now() - startedAt,
    error: steps.pull.error,
    steps,
  };
}

/**
 * 快速检查 CalDAV 链路是否通 (settings/calendar UI 测试连接按钮用)
 * @returns { ok, calendars, sample, error, message }
 */
export async function testCalDavLink(
  config?: FeishuCalDavConfig
): Promise<{
  ok: boolean;
  calendars: number;
  sample?: unknown;
  error?: string;
  message: string;
}> {
  const { getCalDavClient, listTasks } = await import("./feishu-caldav");
  const client = await getCalDavClient(config);
  if (!client) {
    return {
      ok: false,
      calendars: 0,
      error: "caldav_not_configured",
      message: "CalDAV 凭证未配置 (env FEISHU_CALDAV_USERNAME / FEISHU_CALDAV_PASSWORD)",
    };
  }
  try {
    const calendars = await client.fetchCalendars();
    const taskResult = await listTasks(config);
    if (!taskResult.ok) {
      return {
        ok: false,
        calendars: calendars.length,
        error: taskResult.error,
        message: `连接成功但拉任务失败: ${taskResult.error}`,
      };
    }
    return {
      ok: true,
      calendars: calendars.length,
      sample: taskResult.data?.[0],
      message: `连接成功, ${calendars.length} 个 calendar, ${taskResult.data?.length || 0} 个任务`,
    };
  } catch (e: any) {
    return {
      ok: false,
      calendars: 0,
      error: e?.message || "test_failed",
      message: `连接失败: ${e?.message || "unknown"}`,
    };
  }
}
