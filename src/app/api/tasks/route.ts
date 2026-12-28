// AI Hunter · /api/tasks (v0.8.18 新增, D2.3 CalDAV 任务双向 #3)
// 范围: Task 整模块新建, 跟 v0.7.5x Communication 同等量级
//
// GET  /api/tasks        列出当前用户的任务 (支持 ?scope=mine/watching/shared/completed/all 分类视图, 返回 watchedByMe)
// POST /api/tasks        创建任务
// 鉴权: requireUser (任何登录角色能用)
//
// 设计 (维护者 2026-07-30 拍板):
//   1. 简化版: 列表 + 创建 + 状态切换 (D2.2 飞书同步留 v0.8.19+)
//   2. 权限: owner / assignee 角色看自己任务; admin 看全部
//   3. 不做软删除, v0.8.19+ 加 archive 字段
//   4. status 流转: NEEDS-ACTION → IN-PROCESS → COMPLETED / CANCELLED (单向)

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { syncTaskToCalDav } from "@/lib/feishu-caldav-sync";


export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 便签分类视图 scope (2026-12-28 品聘借鉴 #8)
const TASK_SCOPES = ["mine", "watching", "shared", "completed", "all"] as const;
type TaskScope = (typeof TASK_SCOPES)[number];

// ============== GET 列表 ==============
export async function GET(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { searchParams } = new URL(req.url);
  const status = searchParams.get("status");
  const candidateId = searchParams.get("candidateId");
  const isAdminOrBoss = user.role === "admin" || user.role === "boss";
  const includeAll = searchParams.get("includeAll") === "true" && isAdminOrBoss;
  const scopeParam = searchParams.get("scope");

  // ============== 便签分类口径 (2026-12-28 品聘借鉴 #8) ==============
  //   mine      我的便签:     ownerId = 我 或 assigneeId = 我
  //   watching  关注的便签:   我在 TaskWatch 里关注的任务
  //   shared    共享给我的便签: assigneeId = 我 且 ownerId ≠ 我
  //   completed 已完成:       可见范围内 status = COMPLETED 或 completedAt 非空
  //   all       全部便签:     看得到的任务 —— workspace 内 ownerId/assigneeId 是我 或 我关注;
  //                           管理员/老板可看全 workspace
  // 不带 scope 时保持旧行为: includeAll=true(admin/boss) 等价 all, 其余等价 mine
  let scope: TaskScope;
  if (scopeParam) {
    if (!(TASK_SCOPES as readonly string[]).includes(scopeParam)) {
      return NextResponse.json(
        { ok: false, error: "invalid_scope", message: `scope 必须是 ${TASK_SCOPES.join("/")} 之一` },
        { status: 400 }
      );
    }
    scope = scopeParam as TaskScope;
  } else {
    scope = includeAll ? "all" : "mine";
  }

  try {
    // 我关注的任务 id 列表 (watching/all/completed 的可见范围 + watchedByMe 都靠它)
    const watchRows = await prisma.taskWatch.findMany({
      where: { userId: user.id },
      select: { taskId: true },
    });
    const watchedTaskIds = watchRows.map((w: { taskId: string }) => w.taskId);

    const where: any = {
      workspaceId: await resolveDefaultWorkspaceId(),
    };

    // 可见范围: 管理员/老板看全 workspace; 其他人看 workspace 内 owner/assignee/我关注
    const visibleOr = [
      { ownerId: user.id },
      { assigneeId: user.id },
      { id: { in: watchedTaskIds } },
    ];

    if (scope === "mine") {
      where.OR = [{ ownerId: user.id }, { assigneeId: user.id }];
    } else if (scope === "watching") {
      where.id = { in: watchedTaskIds };
    } else if (scope === "shared") {
      where.assigneeId = user.id;
      where.ownerId = { not: user.id };
    } else if (scope === "completed") {
      if (!isAdminOrBoss) where.OR = visibleOr;
      where.AND = [{ OR: [{ status: "COMPLETED" }, { completedAt: { not: null } }] }];
    } else {
      // scope === "all"
      if (!isAdminOrBoss) where.OR = visibleOr;
    }

    // completed 分类自带状态口径, 不再叠加 status 参数
    if (status && scope !== "completed") where.status = status;
    if (candidateId) where.candidateId = candidateId;

    const rawTasks = await prisma.task.findMany({
      where,
      orderBy: [{ dueDate: "asc" }, { createdAt: "desc" }],
      take: 200,
      include: {
        // M5 P4 P1 完整 (2026-09-02): 返 candidate name 给前端显示
        candidate: { select: { id: true, name: true } },
      },
    });

    const watchedSet = new Set(watchedTaskIds);
    const tasks = rawTasks.map((t: any) => ({
      ...t,
      watchedByMe: watchedSet.has(t.id),
    }));

    return NextResponse.json({
      ok: true,
      tasks,
      total: tasks.length,
      scope,
    });
  } catch (e: any) {
    console.error("[api/tasks GET] 失败:", e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
}

// ============== POST 创建 ==============
export async function POST(req: NextRequest) {
  let user;
  try {
    user = requireUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体必须是 application/json" },
      { status: 400 }
    );
  }

  // 校验必填
  if (!body.title || typeof body.title !== "string" || body.title.trim().length === 0) {
    return NextResponse.json(
      { ok: false, error: "missing_title", message: "title 必填" },
      { status: 400 }
    );
  }
  if (body.title.length > 200) {
    return NextResponse.json(
      { ok: false, error: "title_too_long", message: "title 不能超过 200 字符" },
      { status: 400 }
    );
  }

  // 校验 priority
  const priority = Number(body.priority) || 5;
  if (priority < 1 || priority > 9) {
    return NextResponse.json(
      { ok: false, error: "invalid_priority", message: "priority 必须是 1-9" },
      { status: 400 }
    );
  }

  // 校验 dueDate
  let dueDate: Date | null = null;
  if (body.dueDate) {
    const d = new Date(body.dueDate);
    if (isNaN(d.getTime())) {
      return NextResponse.json(
        { ok: false, error: "invalid_dueDate", message: "dueDate 必须是合法 ISO 8601" },
        { status: 400 }
      );
    }
    dueDate = d;
  }

  // 校验 candidateId (可选, 但如果传了必须存在)
  if (body.candidateId) {
    const cand = await prisma.candidate.findUnique({
      where: { id: body.candidateId },
      select: { id: true },
    });
    if (!cand) {
      return NextResponse.json(
        { ok: false, error: "candidate_not_found", message: `candidate ${body.candidateId} 不存在` },
        { status: 400 }
      );
    }
  }

  try {
    const task = await prisma.task.create({
      data: {
        workspaceId: (await resolveDefaultWorkspaceId()),
        title: body.title.trim(),
        description: body.description?.trim() || null,
        dueDate,
        priority,
        status: "NEEDS-ACTION",
        assigneeId: body.assigneeId || null,
        candidateId: body.candidateId || null,
        ownerId: user.id,
        externalSyncStatus: "pending",  // 等 D2.2 飞书同步
      },
    });

    // v0.8.18: fire-and-forget 同步到飞书 CalDAV (D2.2 #2)
    // 失败不阻塞, sync 失败写 prisma.externalSyncStatus="failed"
    setImmediate(() => {
      void syncTaskToCalDav({ taskId: task.id });
    });

    return NextResponse.json({ ok: true, task });
  } catch (e: any) {
    console.error("[api/tasks POST] 失败:", e);
    return NextResponse.json(
      { ok: false, error: "internal_error", message: e?.message?.slice(0, 200) },
      { status: 500 }
    );
  }
}
