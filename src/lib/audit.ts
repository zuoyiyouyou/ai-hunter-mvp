// AI Hunter · 审计日志写入 helper (v0.7.33 新增)
// 路线 C 来源: 维护者 2026-07-23 spec (app/middleware/audit.py 适配版)
//
// 为什么不用 Next.js middleware.ts 写:
//   - middleware.ts 跑在 Edge runtime, 不能用 Prisma / Node fs
//   - audit 需要写到 SQLite, 必须在 Node runtime
//
// 用法 (API route):
//   import { auditLog } from "@/lib/audit";
//
//   export async function POST(req: NextRequest) {
//     const user = requireUser(req);
//     const body = await req.json();
//     const result = await prisma.candidate.create(...);
//     await auditLog({
//       action: "CREATE_CANDIDATE",
//       method: req.method,
//       path: req.nextUrl.pathname,
//       resourceType: "candidate",
//       resourceId: result.id,
//       newValue: body,
//       statusCode: 200,
//       req,
//       user,
//     });
//     return NextResponse.json(result);
//   }
//
// 或者用 withAudit() wrapper 自动埋点:
//   export const POST = withAudit(async (req, { params }) => {
//     // ... 业务逻辑
//     return NextResponse.json(result);
//   }, { action: "CREATE_CANDIDATE", resourceType: "candidate" });
//
// v0.7.33 决策:
//   - 不强制改造所有 API (向后兼容)
//   - 关键写 API 优先接入: candidate/project/offer/invoice 增删改
//   - 失败不阻塞响应 (audit 写失败不能让 API 也失败)
//   - 异步 fire-and-forget (Promise 不 await 给 caller)
//
// 字段对齐 prisma AuditLog model + init-db TABLES_TO_ALTER

import { NextRequest } from "next/server";
import { prisma } from "./prisma";
import { COOKIE_NAMES } from "./auth";
import { resolveDefaultWorkspaceIdSync } from "@/lib/workspace-default";

export interface AuditEntry {
  /** 业务动作 (e.g. "CREATE_CANDIDATE", "UPDATE_PROJECT", "DELETE_OFFER") */
  action: string;
  /** HTTP method */
  method: string;
  /** URL path */
  path: string;
  /** 资源类型 (e.g. "candidate", "project", "offer", "invoice") */
  resourceType?: string;
  /** 资源 ID */
  resourceId?: string;
  /** 旧值 (PATCH/DELETE 时) */
  oldValue?: any;
  /** 新值 (POST/PATCH 时) */
  newValue?: any;
  /** HTTP status code */
  statusCode?: number;
  /** 错误信息 (statusCode >= 400 时) */
  errorMsg?: string;
  /** 处理耗时 (毫秒) */
  durationMs?: number;
  /** req 对象 (用于取 IP / UA / cookie userId) */
  req?: NextRequest;
  /** 已 require 过的 user 对象 (optional, 没传会从 cookie 取) */
  user?: { id: string; name?: string; role?: string };
  /** workspaceId (单 workspace 写 ws-default-001) */
  workspaceId?: string;
}

// 2026-12-08: 生产真实 workspace id 是 ws-demo-001, 不再写死
const DEFAULT_WORKSPACE = resolveDefaultWorkspaceIdSync();

/**
 * 同步写 audit log (出错不抛,只 console.warn)
 * 用 try/catch 包住,防止 audit 失败影响业务
 */
export async function auditLog(entry: AuditEntry): Promise<void> {
  try {
    const userId = entry.user?.id || entry.req?.cookies.get(COOKIE_NAMES.userId)?.value || null;
    const ipAddress =
      entry.req?.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      entry.req?.headers.get("x-real-ip") ||
      entry.req?.headers.get("cf-connecting-ip") ||
      null;
    const userAgent = entry.req?.headers.get("user-agent") || null;

    await (prisma as any).auditLog.create({
      data: {
        userId: userId || undefined,
        action: entry.action,
        method: entry.method,
        path: entry.path,
        resourceType: entry.resourceType || null,
        resourceId: entry.resourceId || null,
        oldValue: entry.oldValue ? JSON.stringify(entry.oldValue) : null,
        newValue: entry.newValue ? JSON.stringify(entry.newValue) : null,
        statusCode: entry.statusCode || null,
        ipAddress: ipAddress || null,
        userAgent: userAgent || null,
        durationMs: entry.durationMs || null,
        errorMsg: entry.errorMsg || null,
        workspaceId: entry.workspaceId || DEFAULT_WORKSPACE,
      },
    });
  } catch (e: any) {
    // audit 失败不抛, 业务继续
    console.warn("[audit] failed:", e?.message || e);
  }
}

/**
 * Fire-and-forget 版:不 await,业务不阻塞
 * 用于"我能容忍 audit 偶尔丢"的场景 (90% 的写操作)
 */
export function auditLogAsync(entry: AuditEntry): void {
  auditLog(entry).catch((e) => console.warn("[audit] async failed:", e?.message));
}

/**
 * Wrapper:自动计时 + 自动 audit (适合业务稳定的 endpoint)
 *
 * 用法:
 *   export const POST = withAudit(async (req, { params }) => {
 *     const user = requireUser(req);
 *     const body = await req.json();
 *     const c = await prisma.candidate.create({ data: { ...body, ownerId: user.id } });
 *     return NextResponse.json({ ok: true, candidate: c }, { status: 201 });
 *   }, { action: "CREATE_CANDIDATE", resourceType: "candidate" });
 *
 *   // resourceId 从响应 JSON 提取:支持 { ok: true, candidate: { id: "xxx" } } 或 { id: "xxx" }
 *   // 自动计时 + 自动 audit
 */
export function withAudit<T = any>(
  handler: (req: NextRequest, ctx: any) => Promise<Response>,
  opts: {
    action: string;
    resourceType?: string;
    /** 从 response JSON 提取 resourceId 的字段路径, e.g. ["candidate", "id"] 或 "id" */
    resourceIdPath?: string | string[];
    /** 是否从 response JSON 提取 newValue */
    captureNewValue?: boolean;
  },
): (req: NextRequest, ctx: any) => Promise<Response> {
  return async (req: NextRequest, ctx: any) => {
    const start = Date.now();
    let response: Response;
    let body: any = null;

    // 缓存 body (handler 通常会读 body)
    try {
      const cloned = req.clone();
      body = await cloned.json().catch(() => null);
    } catch {}

    try {
      response = await handler(req, ctx);
    } catch (e: any) {
      const durationMs = Date.now() - start;
      auditLogAsync({
        action: opts.action,
        method: req.method,
        path: req.nextUrl.pathname,
        resourceType: opts.resourceType,
        oldValue: body,
        statusCode: 500,
        errorMsg: e?.message,
        durationMs,
        req,
      });
      throw e;
    }

    const durationMs = Date.now() - start;

    // 读 response body 拿 resourceId
    let newValue: any = undefined;
    let resourceId: string | undefined;
    if (response.ok) {
      try {
        const cloned = response.clone();
        const json = await cloned.json().catch(() => null);
        if (json) {
          newValue = opts.captureNewValue ? json : undefined;
          if (opts.resourceIdPath) {
            const path = Array.isArray(opts.resourceIdPath) ? opts.resourceIdPath : [opts.resourceIdPath];
            let cur: any = json;
            for (const p of path) {
              cur = cur?.[p];
              if (cur === undefined) break;
            }
            resourceId = typeof cur === "string" ? cur : undefined;
          }
        }
      } catch {}
    }

    auditLogAsync({
      action: opts.action,
      method: req.method,
      path: req.nextUrl.pathname,
      resourceType: opts.resourceType,
      resourceId,
      oldValue: body,
      newValue,
      statusCode: response.status,
      durationMs,
      req,
    });

    return response;
  };
}