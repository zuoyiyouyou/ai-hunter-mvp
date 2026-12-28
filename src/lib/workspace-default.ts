// AI Hunter · 默认 workspace 解析 (2026-12-08)
//
// ============== 为什么需要这个文件 ==============
//
// 事故 (2026-12-08 生产实测):
//   全仓有 **40+ 处** 把 workspaceId 的默认值写死成 "ws-default-001",
//   而生产库真实的 workspace id 是 **"ws-demo-001"** (name = 本公司)。
//   而且生产 .env 里**没有** DEFAULT_WORKSPACE_ID ⇒ 所有 fallback 都落到了那个不存在的 id。
//
//   后果 (实测, 不是推测):
//     - POST /api/advisor/projects → 500 "Foreign key constraint failed"
//       (建出来的 project 挂在不存在的 workspace 上)
//     - GET /api/advisor/projects / okr / invoices / clients / offers
//       → 一律按 workspaceId = "ws-default-001" 过滤 ⇒ **永远返回空**
//     - 顾问端的「项目 / OKR / 发票 / 客户 / Offer」五个模块在生产**全是空的**,
//       而且新建的项目会因外键失败而报错。
//
//   为什么之前没暴露: 清理生产库之前, 库里同时存在 ws-default-001 与 ws-demo-001,
//   数据挂在后者、写死在前者, 于是"看着有数据其实读不到"。
//   12-08 清理测试数据后 ws-default-001 被删掉 ⇒ 硬编码全部暴露。
//
// ============== 本文件的定位 ==============
// **唯一权威实现**: resolveDefaultWorkspaceId()
//   优先级:
//     1. 环境变量 DEFAULT_WORKSPACE_ID (显式配置优先)
//     2. 库里第一个 workspace (按 createdAt 最早) —— 生产的真实 id
//     3. 兜底 "ws-default-001" (保持与历史行为一致, 且 init-db 建的库用它)
//
// 用途: 把散落各处的 `|| "ws-default-001"` / `= "ws-default-001"`
//       换成 `await resolveDefaultWorkspaceId()`。
//
// ============== 为什么不做进程级缓存 ==============
//   workspace 表在生产是稳定的, 但**缓存会让"库里第一个 workspace 变了"这件事
//   要等到进程重启才生效** —— 而这类 id 错配的排查恰恰发生在紧急时刻。
//   与 workspace-guard.ts 保持一致: **每次现查**。
//   (代价: 每次多一次极轻量的 indexed 查询, 可接受)

import { prisma } from "@/lib/prisma";

/** 兜底值: 与 init-db.mjs 建库时用的 id 一致 */
const FALLBACK_WORKSPACE_ID = "ws-default-001";

/**
 * 取当前应当使用的 workspaceId。
 *
 * @returns workspaceId 字符串
 */
export async function resolveDefaultWorkspaceId(): Promise<string> {
  // 1. 显式配置优先
  const fromEnv = process.env.DEFAULT_WORKSPACE_ID?.trim();
  if (fromEnv) return fromEnv;

  // 2. 库里第一个 workspace (生产的真实 id)
  try {
    const first = await prisma.workspace.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (first?.id) return first.id;
  } catch (e: any) {
    // 查不到就往下走兜底, 不让这个辅助函数把业务打断
    console.warn(
      `[workspace-default] 查库失败, 用兜底 workspaceId: ${String(e?.message || e).slice(0, 100)}`,
    );
  }

  // 3. 兜底
  return FALLBACK_WORKSPACE_ID;
}

/**
 * **同步**版本 —— 给那些对外契约是同步的函数用 (validateInput / validateXxxInput)。
 *
 * 为什么需要同步版:
 *   这些校验函数是同步 API, 改成 async 会破坏所有调用方 (连带一堆业务链)。
 *   而它们原本只是把 workspaceId 透传下去 —— 调用方通常自己会传。
 *   所以同步版只做「env 优先, 否则兜底」, **不查库** (查库需要 await)。
 *
 * ⚠️ 代价: 同步版在生产拿不到真实 workspace id 时会退回 "ws-default-001"。
 *   ⇒ 这类调用方**必须自己传 workspaceId**, 或改用异步版。
 *   实测: post-hire / interview-scheduler 这几条链的调用方都会传 workspaceId,
 *   所以实际不受影响 (见 src/lib/post-hire-types.ts 与 interview-scheduler.ts 的调用点)。
 */
export function resolveDefaultWorkspaceIdSync(): string {
  const fromEnv = process.env.DEFAULT_WORKSPACE_ID?.trim();
  return fromEnv || FALLBACK_WORKSPACE_ID;
}
