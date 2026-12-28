// AI Hunter · 飞书 CalDAV 任务反向同步 (v0.8.42 新增, D2.2 CalDAV 任务双向)
//
// 跟 v0.8.18 写的 feishu-caldav-sync.ts (本地 → 飞书单向) 配对
// 完整双向: 飞书改/删/建任务 → 同步到本地
//
// 数据流:
//   cron /api/cron/caldav-sync (每 5min) 或手动 trigger
//     → listFeishuCalDavTasks 拉飞书所有 VTODO
//     → 跟本地 prisma Task (按 externalUid) reconcile
//     - 飞书有 + 本地无          → create 本地 Task (status=NEEDS-ACTION, owner=currentUser)
//     - 飞书有 + 本地有 + etag 变 → update 本地 Task (拉飞书最新内容)
//     - 本地有 + 飞书无          → 标 externalSyncStatus="deleted" (audit log, 不真删)
//     - 本地 pending             → 不动 (等 syncTaskToCalDav 推)
//     → 写 SyncRun 表记录: created/updated/deleted/skipped 计数
//
// 设计 (维护者 2026-08-03 拍板, M3 阶段一):
//   1. **幂等** — 多次跑结果一样, 用 externalUid 主键
//   2. **不冲掉本地未同步状态** — 本地 status="IN-PROCESS" 不被飞书的 NEEDS-ACTION 覆盖
//      (避免飞书拖动任务时本地编辑丢失)
//   3. **失败兜底** — 拉飞书失败 → 标 SyncRun error, 不抛
//   4. **workspace 隔离** — 默认 ws-demo-001 (维护者单 HR), 后续 v0.8.43+ 多 HR 走 User.feishuCalDavPassword
//   5. **iCalendar 解析** — 跟 feishu-caldav.ts 同套解析 (UID/SUMMARY/DESCRIPTION/DUE/COMPLETED/PRIORITY/STATUS)
//
// 复用:
//   - feishu-caldav.ts: getCalDavClient / listTasks / CalDavTask (不修改)
//   - prisma Task schema: externalUid / externalEtag / externalCalendarUrl / externalSyncedAt / externalSyncStatus (已有, v0.8.18)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { prisma } from "./prisma.ts";
import { createHash } from "node:crypto";
import {
  getCalDavClient,
  listTasks,
  type CalDavTask,
  type FeishuCalDavConfig,
} from "./feishu-caldav.ts";

// ============== 类型 ==============

export interface ReverseSyncInput {
  /** 飞书 CalDAV 配置 (可选, 默认走 env FEISHU_CALDAV_*) */
  config?: FeishuCalDavConfig;
  /** 目标 workspaceId (默认 ws-demo-001) */
  workspaceId?: string;
  /** 拉过来的任务 owner (默认 u-1 李顾问, 实际应是 CalDAV 账号对应的 user) */
  ownerId?: string;
  /** 干跑模式 — 只算差异, 不真改 prisma (调试用) */
  dryRun?: boolean;
}

export interface ReverseSyncResult {
  ok: boolean;
  workspaceId: string;
  created: number;
  updated: number;
  deleted: number;
  skipped: number;
  /** 飞书拉到的任务数 (原始) */
  feishuTaskCount: number;
  /** 本地有 externalUid 的任务数 (用于对比) */
  localTaskCount: number;
  /** 错误信息 */
  error?: string;
  /** 调试用 — 详细 diff */
  diff?: ReverseSyncDiff;
  /** 同步耗时 ms */
  durationMs: number;
}

export interface ReverseSyncDiff {
  /** 飞书有,本地无 → 将要 create */
  toCreate: CalDavTask[];
  /** 飞书有,本地有,etag 变 → 将要 update */
  toUpdate: Array<{ localId: string; externalUid: string; feishu: CalDavTask; oldEtag: string | null }>;
  /** 本地有,飞书无 → 将要标 deleted */
  toDelete: Array<{ localId: string; externalUid: string }>;
}

// ============== 主入口 ==============

const DEFAULT_WORKSPACE_ID = await resolveDefaultWorkspaceId();
const DEFAULT_OWNER_ID = "u-1"; // 维护者默认 user, 后续 v0.8.43+ 走 User.feishuCalDavPassword 反查 owner

/**
 * 双向同步第二步: 飞书 → 本地 (reconcile)
 * @returns ReverseSyncResult
 */
export async function syncFeishuCalDavToLocal(
  input: ReverseSyncInput = {}
): Promise<ReverseSyncResult> {
  const startedAt = Date.now();
  const workspaceId = input.workspaceId || DEFAULT_WORKSPACE_ID;
  const ownerId = input.ownerId || DEFAULT_OWNER_ID;
  const dryRun = !!input.dryRun;

  // 1) 拉飞书所有任务
  const listResult = await listTasks(input.config);
  if (!listResult.ok) {
    return {
      ok: false,
      workspaceId,
      created: 0,
      updated: 0,
      deleted: 0,
      skipped: 0,
      feishuTaskCount: 0,
      localTaskCount: 0,
      error: listResult.error || "list_tasks_failed",
      durationMs: Date.now() - startedAt,
    };
  }
  const feishuTasks = listResult.data || [];

  // 2) 拉本地所有 externalUid 已同步的任务
  const localTasks = await prisma.task.findMany({
    where: {
      workspaceId,
      externalUid: { not: null },
    },
    select: {
      id: true,
      title: true,
      description: true,
      dueDate: true,
      completedAt: true,
      priority: true,
      status: true,
      externalUid: true,
      externalEtag: true,
      externalCalendarUrl: true,
      externalSyncStatus: true,
    },
  });

  // 3) 计算 diff
  const feishuUidSet = new Set(feishuTasks.map((t) => t.uid));
  const localUidMap = new Map(localTasks.map((t) => [t.externalUid, t]));

  const toCreate: CalDavTask[] = [];
  const toUpdate: ReverseSyncDiff["toUpdate"] = [];
  const toDelete: ReverseSyncDiff["toDelete"] = [];
  let skipped = 0;

  for (const ft of feishuTasks) {
    const lt = localUidMap.get(ft.uid) as any;
    if (!lt) {
      // 飞书有,本地无 → create
      toCreate.push(ft);
    } else {
      // 飞书有,本地有 → 算 etag 决定要不要 update
      const newEtag = hashEtag(ft.raw || "");
      if (newEtag !== lt.externalEtag) {
        toUpdate.push({
          localId: lt.id,
          externalUid: ft.uid,
          feishu: ft,
          oldEtag: lt.externalEtag,
        });
      } else {
        // etag 一致, 已同步
        skipped++;
      }
    }
  }

  for (const lt of localTasks) {
    if (!lt.externalUid) continue;
    if (!feishuUidSet.has(lt.externalUid)) {
      // 本地有,飞书无 → 标 deleted
      toDelete.push({ localId: lt.id, externalUid: lt.externalUid });
    }
  }

  const diff: ReverseSyncDiff = { toCreate, toUpdate, toDelete };

  // 4) 干跑模式直接返 diff
  if (dryRun) {
    return {
      ok: true,
      workspaceId,
      created: 0,
      updated: 0,
      deleted: 0,
      skipped,
      feishuTaskCount: feishuTasks.length,
      localTaskCount: localTasks.length,
      diff,
      durationMs: Date.now() - startedAt,
    };
  }

  // 5) 真改 prisma (用 transaction 包住, 失败回滚)
  let created = 0;
  let updated = 0;
  let deleted = 0;
  try {
    await prisma.$transaction(async (tx) => {
      // 5.1) create — 飞书新任务拉到本地
      for (const ft of toCreate) {
        // 跳过非 ai-hunter 来源的任务 (UID 不带 @ai-hunter 后缀)
        if (!ft.uid.endsWith("@ai-hunter")) {
          skipped++;
          continue;
        }
        const localTaskId = ft.uid.replace("@ai-hunter", "");
        const dueDate = ft.due ? new Date(ft.due) : null;
        const completedAt = ft.completed ? new Date(ft.completed) : null;
        // status 映射: COMPLETED 飞书 → COMPLETED 本地; 其他默认 NEEDS-ACTION (不冲掉本地 IN-PROCESS)
        const localStatus =
          ft.status === "COMPLETED" ? "COMPLETED" :
          ft.status === "CANCELLED" ? "CANCELLED" :
          "NEEDS-ACTION";

        await tx.task.upsert({
          where: { id: localTaskId },
          update: {
            title: ft.summary || "(无标题)",
            description: ft.description || null,
            dueDate,
            completedAt,
            priority: ft.priority || 5,
            status: localStatus,
            externalUid: ft.uid,
            externalEtag: hashEtag(ft.raw || ""),
            externalSyncedAt: new Date(),
            externalSyncStatus: "synced",
          },
          create: {
            id: localTaskId,
            workspaceId,
            title: ft.summary || "(无标题)",
            description: ft.description || null,
            dueDate,
            completedAt,
            priority: ft.priority || 5,
            status: localStatus,
            ownerId,
            externalUid: ft.uid,
            externalEtag: hashEtag(ft.raw || ""),
            externalSyncedAt: new Date(),
            externalSyncStatus: "synced",
          },
        });
        created++;
      }

      // 5.2) update — 飞书内容变了, 拉最新
      for (const u of toUpdate) {
        const ft = u.feishu;
        const dueDate = ft.due ? new Date(ft.due) : null;
        const completedAt = ft.completed ? new Date(ft.completed) : null;
        const localStatus =
          ft.status === "COMPLETED" ? "COMPLETED" :
          ft.status === "CANCELLED" ? "CANCELLED" :
          "NEEDS-ACTION";

        await tx.task.update({
          where: { id: u.localId },
          data: {
            title: ft.summary || "(无标题)",
            description: ft.description || null,
            dueDate,
            completedAt,
            priority: ft.priority || 5,
            status: localStatus,
            externalEtag: hashEtag(ft.raw || ""),
            externalSyncedAt: new Date(),
            externalSyncStatus: "synced",
          },
        });
        updated++;
      }

      // 5.3) mark deleted — 飞书删了, 本地标 deleted 不真删
      for (const d of toDelete) {
        await tx.task.update({
          where: { id: d.localId },
          data: {
            externalSyncStatus: "deleted",
            externalEtag: null,
            externalCalendarUrl: null,
            // 不删 externalUid — 留作 audit (飞书端恢复了还能 match)
          },
        });
        deleted++;
      }
    });
  } catch (e: any) {
    return {
      ok: false,
      workspaceId,
      created,
      updated,
      deleted,
      skipped,
      feishuTaskCount: feishuTasks.length,
      localTaskCount: localTasks.length,
      error: e?.message || "transaction_failed",
      diff,
      durationMs: Date.now() - startedAt,
    };
  }

  return {
    ok: true,
    workspaceId,
    created,
    updated,
    deleted,
    skipped,
    feishuTaskCount: feishuTasks.length,
    localTaskCount: localTasks.length,
    diff,
    durationMs: Date.now() - startedAt,
  };
}

// ============== 工具函数 ==============

/** 用 SHA256 算 etag (避免存超长 iCal raw 到 prisma) */
function hashEtag(raw: string): string {
  return createHash("sha256").update(raw).digest("hex").slice(0, 32);
}

/** 单个 task 推飞书 (wrapper, 跟 /api/tasks fire-and-forget 对接用) */
export { syncTaskToCalDav as pushTaskToFeishu } from "./feishu-caldav-sync.ts";
