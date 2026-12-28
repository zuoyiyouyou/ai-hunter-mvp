// AI Hunter · D-12 refactor 阶段 2: 鉴权 helper 统一 (2026-08-17 维护者拍板)
//
// 现状 (D-12 阶段 1 调研):
//   - 354 处 requireUser 重复调用 (D-12 调研 2026-08-17)
//   - 5+ 处 authErrorResponse 散落 try-catch
//   - 5 个鉴权函数: requireUser / requireAdmin / requireNonAdmin / requireBusinessUser / requireAdvisorOrLeader
//   - 5 agent route (source/greet/followup/im-trigger + 未来) 走 cron OR cookie 双鉴权
//
// 设计 (维护者 8/17 17:46 拍板):
//   - 3 个高阶函数: withAuth / withCronAuth / withDualAuth
//   - 失败自动转 apiError (D-12 阶段 1 helper, 跟阶段 1 试水 5 route 联动)
//   - 试水 5 route (fcg-recommend + agent/*) 验证
//
// 关联:
//   - admin-auth.ts: 5 鉴权函数 + AuthError (本层依赖)
//   - api-errors.ts: apiError helper (D-12 阶段 1)
//   - data.ts: User/Role type (getSession 兜底)

import { NextRequest, NextResponse } from "next/server";
import { type User } from "@/lib/data";
import {
  requireUser,
  requireAdmin,
  requireNonAdmin,
  requireBusinessUser,
  requireAdvisorOrLeader,
  authErrorResponse,
  getSession,
  getCronActor,
  hasExplicitCredentials,
} from "@/lib/admin-auth";
import { apiError, handleApiError } from "@/lib/api-errors";
import { getOrGenTraceId, ensureTraceId } from "./trace-id.ts";

// ============== 类型定义 ==============

/** 鉴权函数签名: (req) → User (失败抛 AuthError) */
type AuthFn = (req: NextRequest) => User;

/** 已鉴权 handler 签名: (req, user) → Response */
type AuthedHandler = (
  req: NextRequest,
  user: User
) => Promise<NextResponse | Response> | NextResponse | Response;

/** cron-only handler (无 user 入参, 5 agent cron 调) */
type CronHandler = (req: NextRequest) => Promise<NextResponse | Response> | NextResponse | Response;

// ============== 常量 ==============

const CRON_SECRET = process.env.CRON_SECRET || "";

/** 检查是否 cron secret 鉴权 (X-Cron-Secret / Bearer CRON_SECRET) */
function isCronAuth(req: NextRequest): boolean {
  if (!CRON_SECRET) return false;
  const auth = req.headers.get("authorization") || "";
  const headerSecret = req.headers.get("x-cron-secret") || "";
  if (headerSecret && headerSecret === CRON_SECRET) return true;
  if (auth === `Bearer ${CRON_SECRET}`) return true;
  return false;
}

// ============== withAuth: 通用 cookie 鉴权 wrapper ==============

/**
 * 通用 cookie 鉴权 wrapper
 *   - 自动调用 authFn (默认 requireUser)
 *   - 失败 AuthError → apiError (auth_error category)
 *   - 成功: handler(req, user)
 *
 * 用法:
 *   export const POST = withAuth(async (req, user) => {
 *     return NextResponse.json({ ok: true, by: user.id });
 *   });
 *
 *   // advisor + leader
 *   export const POST = withAuth(handler, requireAdvisorOrLeader);
 *
 *   // 2026-09-01 鉴权加固 (维护者 8/28 报告预存问题修复):
 *     requireExplicit 默认 true, 无明确凭证 (cookie/header/query) 时 401 拒绝兜底
 *     浏览器 + cookie 场景不受影响; 内部 layout/server component 用 requireExplicit: false
 */
export interface WithAuthOptions {
  /** 强制要求明确凭证 (cookie/header/query); false 允许 getSession 兜底, 仅 dev 内部用 */
  requireExplicit?: boolean;
}

export function withAuth(handler: AuthedHandler, authFn: AuthFn = requireUser, options: WithAuthOptions = {}) {
  const requireExplicit = options.requireExplicit ?? true;
  return async (req: NextRequest): Promise<NextResponse> => {
    // D-12 阶段 4: trace id 透传 (从 X-Trace-Id 拿或生成)
    const traceId = getOrGenTraceId(req);
    // 2026-09-01 鉴权加固: 无明确凭证拒绝 (避免公网无 cookie 走 getSession 兜底)
    if (requireExplicit && !hasExplicitCredentials(req)) {
      return apiError(
        "auth_error",
        "unauthorized" as any,
        "需要登录凭证 (cookie/header/query), 请先登录",
        401,
        undefined,
        traceId
      );
    }
    try {
      const user = authFn(req);
      return (await handler(req, user)) as NextResponse;
    } catch (e: any) {
      // AuthError → apiError (D-12 阶段 1 helper + 阶段 4 traceId 透传)
      const r = authErrorResponse(e);
      if (r) {
        const subCode = r.status === 401 ? "unauthorized" :
          r.status === 403 ? "forbidden" :
          "audit_not_found";
        return apiError(
          "auth_error",
          subCode as any,
          r.body.message,
          r.status,
          undefined,
          traceId
        );
      }
      // 非 AuthError, 走 handleApiError 兜底 (5xx + traceId 透传)
      return handleApiError(e, "withAuth", "unhandled_error", traceId);
    }
  };
}

// ============== withCronAuth: cron secret 鉴权 wrapper ==============

/**
 * cron secret 鉴权 wrapper (mac wrapper / 飞书 IM 触发 / 定时任务)
 *   - 检查 X-Cron-Secret 或 Authorization: Bearer CRON_SECRET
 *   - 失败 → apiError (auth_error + invalid_cron_secret, 401)
 *   - 成功: handler(req) (无 user 入参, cron 不需要 user identity)
 *
 * 用法:
 *   export const POST = withCronAuth(async (req) => {
 *     return NextResponse.json({ ok: true });
 *   });
 */
export function withCronAuth(handler: CronHandler) {
  return async (req: NextRequest): Promise<NextResponse> => {
    // D-12 阶段 4: trace id 透传
    const traceId = getOrGenTraceId(req);
    if (!isCronAuth(req)) {
      return apiError(
        "auth_error",
        "invalid_cron_secret",
        "X-Cron-Secret 缺失或不匹配",
        401,
        undefined,
        traceId
      );
    }
    try {
      return (await handler(req)) as NextResponse;
    } catch (e: any) {
      return handleApiError(e, "withCronAuth", "unhandled_error", traceId);
    }
  };
}

// ============== withDualAuth: cron OR cookie 双鉴权 ==============

/**
 * 双鉴权 wrapper (5 agent route 用: cron 通过 → 走 getSession 兜底, cookie 通过 → 走 authFn)
 *   - 优先 cron secret (X-Cron-Secret / Bearer)
 *   - 失败 fallback cookie (requireUser/Admin/...)
 *   - 双鉴权通过: handler(req, user)
 *
 * 用法 (D-12 阶段 2 试水 5 agent route 实战):
 *   export const POST = withDualAuth(async (req, user) => {
 *     return NextResponse.json({ ok: true, by: user.id });
 *   });
 *
 *   // advisor+ (boss/leader/admin/finance 都可) 双鉴权
 *   export const POST = withDualAuth(handler, requireUser);
 */
export function withDualAuth(handler: AuthedHandler, authFn: AuthFn = requireUser, options: WithAuthOptions = {}) {
  const requireExplicit = options.requireExplicit ?? true;
  return async (req: NextRequest): Promise<NextResponse> => {
    // D-12 阶段 4: trace id 透传 (用 getOrGenTraceId 而非重新 generate, 保证同一个请求 traceId 一致)
    const traceId = getOrGenTraceId(req);
    if (isCronAuth(req)) {
      // cron secret 已是显式凭证, 不再要求额外 cookie/header
      // 2026-11-26 strict: 生产环境 getSession 只认有效 HMAC session;
      //   cron 旁路没有用户 cookie ⇒ 用 getCronActor() 显式指定执行身份 (仍取 u-1, 零行为变更)
      const user = getSession(req) ?? getCronActor();
      try {
        return (await handler(req, user)) as NextResponse;
      } catch (e: any) {
        return handleApiError(e, "withDualAuth", "unhandled_error", traceId);
      }
    }
    // cookie 鉴权路径: 强制显式凭证 (避免公网无 cookie 走 getSession 兜底)
    if (requireExplicit && !hasExplicitCredentials(req)) {
      return apiError(
        "auth_error",
        "unauthorized" as any,
        "需要登录凭证 (cookie/header/query), 请先登录",
        401,
        undefined,
        traceId
      );
    }
    // cookie 鉴权路径: 把 traceId 透传给 withAuth, 用 ensureTraceId 保证一致
    req.headers.set("x-trace-id", traceId);
    return withAuth(handler, authFn, options)(req);
  };
}

// ============== 5 鉴权函数 re-export (供 route 直接引用) ==============

export {
  requireUser,
  requireAdmin,
  requireNonAdmin,
  requireBusinessUser,
  requireAdvisorOrLeader,
};
