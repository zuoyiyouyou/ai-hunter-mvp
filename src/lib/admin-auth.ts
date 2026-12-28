// AI Hunter · Admin 鉴权 (D1 工具 #10)
// 用途: requireAdmin(session) 鉴权,返 User 或抛 401/403
//
// 适配说明:
//   项目当前没有 NextAuth (MVP 阶段),CURRENT_USER 是 data.ts 静态 mock
//   本模块做一个"软鉴权"包装,优先级:
//     1. Header: x-user-id
//     2. Cookie: ai-hunter-user-id
//     3. Query:  ?userId=xxx (便于 dev/curl 测试,生产可关)
//     4. 兜底:   data.ts 的 CURRENT_USER
//   然后从 TEAM_MEMBERS 里查 user
//
// 决策: src/lib/data.ts 是项目唯一的"用户表" (MVP 阶段),后续接入 NextAuth
//       只需要替换 getSession() 的实现,requireAdmin() 接口不变

import { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { CURRENT_USER, TEAM_MEMBERS, type User, type Role } from "@/lib/data";
import { PermissionCode, hasPermission } from "@/lib/permission-codes";
import { verifySession, COOKIE_NAMES } from "@/lib/auth";
import { verifyActiveRoleValue } from "@/lib/active-role";
import { isInactiveUserStatus } from "@/lib/user-status";
import { hasCapability } from "@/lib/capabilities";

// ============== 错误类 ==============

export class AuthError extends Error {
  status: number;
  code: string;
  constructor(code: "unauthorized" | "forbidden" | "not_found", message: string, status: 401 | 403 | 404 = code === "unauthorized" ? 401 : code === "forbidden" ? 403 : 404) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "AuthError";
  }
}

/**
 * 2026-11-26 越权收口 (维护者授权): 生产环境只认 HMAC session token
 *   - x-user-id header / ai-hunter-user-id 裸 cookie / ?userId= query 在生产一律不作为身份来源
 *   - 这三条明文路径只在 NODE_ENV=development 生效 (本地调试 / 老 RoleSwitcher 兼容)
 *   - 原因: 明文 cookie 任意可伪造 — D-131 实测 "Cookie: ai-hunter-user-id=u-9" 即可冒充 admin 身份
 *   - 生产唯一可信身份来源: ai-hunter-session (HMAC-SHA256 服务端签名, 无法伪造)
 *
 * 2026-11-26 strict 收口 (维护者拍板 "生产只认 HMAC session"):
 *   - 生产环境没有【有效】HMAC session 时, getSession / getSessionFromCookies 一律返回 null
 *   - 不再兜底 u-1 (示例用户 advisor) — 兜底等于"无凭证拿到一个真实身份"
 *     实测漏洞: Cookie: ai-hunter-session=u-9.99999999999999.deadbeef (乱签)
 *     → 旧代码验签失败后兜底 u-1 → /api/tasks 返 200 而不是 401
 *   - 明文路径 (header / 裸 cookie / query) 仍只在 dev 生效, 且 dev 保留 u-1 兜底
 *   - cron / agent 旁路 (X-Cron-Secret) 不受影响: 走 getCronActor(), 身份显式化
 */
export const PLAIN_CREDENTIALS_ALLOWED = process.env.NODE_ENV !== "production";

/**
 * cron / agent 旁路的固定执行身份
 *   - 仅在 X-Cron-Secret 验签通过的旁路里使用 (withDualAuth 的 cron 分支)
 *   - 跟旧兜底一致取 u-1 ⇒ 零行为变更 (cron 产出的记录归属不变)
 *   - 与"无凭证兜底"区别: 这个身份是服务端在【强凭证通过后】显式指定的, 不是猜的
 */
export function getCronActor(): User {
  return TEAM_MEMBERS.find((m) => m.id === "u-1" && !isInactiveUserStatus(m.status)) ?? CURRENT_USER;
}

// ============== Session 解析 ==============

/**
 * 2026-09-11 交接优化: 明文凭证路径的 deprecation 警告 (进程级节流, 每个身份只 warn 一次)
 *   用途: 观察还有谁在用明文 cookie/header 身份 — 待 tools (maimai_import 等) 改造为
 *   携带 HMAC session token 后, 明文路径将只在 dev 模式保留
 */
const _plainCredWarned = new Set<string>();
function warnPlainCredentialOnce(cred: string): void {
  if (_plainCredWarned.has(cred)) return;
  _plainCredWarned.add(cred);
  console.warn(
    `[getSession] ⚠️ 明文身份路径使用中 (${cred}), HMAC session token 未提供/无效 — 兼容模式, 后续将收紧`,
  );
}


// ============== 用户状态快照 (2026-12-04 第二批-c) ==============
//
// 为什么需要: getSession 是【同步】的 (120+ 路由在用), 不能 await 查 prisma;
//   而离职 / 禁用 / 锁定状态只存在于 prisma —— TEAM_MEMBERS 是静态 mock, 10 个成员全都没有 status 字段
//   ⇒ 之前 7 处 `status !== "offboarded"` 检查的对象 u.status 恒为 undefined ⇒ 检查恒真
//   ⇒ 被禁用 / 离职的用户, 只要 session 还有效, 仍能正常进系统。
//
// 做法: 进程内 TTL 快照 —— 登录成功时立即写入该用户, 之后每 60s 兜底重查一次全表。
//   代价: 禁用后最多 60s 仍可访问 (session 本身有效期 24h / 7d, 60s 只是其中很短的一段)。
//   更彻底的方案是 session 版本号 + 服务端吊销, 工程量大, 建议单独排期。
const STATUS_SNAPSHOT_TTL_MS = 60_000;
// 2026-12-15: 快照状态挂到 globalThis —— Next 下不同 route bundle 的 admin-auth 可能是
//   不同模块实例: 登录路由里 primeUserSnapshot 写的是"登录模块自己的 Map", 而 /api/auth/me
//   等路由读的是另一个实例 ⇒ 不在 TEAM_MEMBERS 名单里的真实/测试账号, 登录后首个请求
//   落在快照刷新完成之前会 401 (v0733 A1 偶发 401 的根因)。
//   共用一份全局状态后, 登录时的 priming 对所有路由立即生效。
type AuthSnapshotState = {
  statusSnapshot: Map<string, string | null>;
  statusSnapshotAt: number;
  userSnapshot: Map<string, User>;
};
const _authSnapGlobal = globalThis as any;
const _authSnap: AuthSnapshotState =
  _authSnapGlobal.__AIHUNTER_AUTH_SNAP__ ||
  (_authSnapGlobal.__AIHUNTER_AUTH_SNAP__ = {
    statusSnapshot: new Map<string, string | null>(),
    statusSnapshotAt: 0,
    userSnapshot: new Map<string, User>(),
  });

/**
 * 2026-12-11: 真实用户的**身份快照** (不只是 status)。
 *
 * 起因 (真缺陷): getSession 拿到有效 HMAC session 后, 只在【TEAM_MEMBERS】里找这个人 ——
 *   而 TEAM_MEMBERS 是写死的 10 人静态 mock 名单 (u-1 ~ u-10)。
 *   ⇒ 生产里任何**后台新建的账号** (id 不在名单里) 登录后一律 401 ——
 *     也就是说「设置 → 用户 → 新增账号」这个功能在生产是无效的, 以后招新顾问也一样。
 *   (维护者的 u-9 恰好在名单里, 所以一直用着没问题。)
 *
 * 修法 (不动安全模型): session token 是**服务端 HMAC 签名**的, 验过就说明 userId 不可伪造 ——
 *   它才是信任根; TEAM_MEMBERS 只是"展示字段的来源", 不该当身份白名单。
 *   ⇒ 名单里没有时, 回落到 prisma 快照 (登录时写入 + 60s 兜底刷新), 同样校验"存在且未禁用/离职/锁定"。
 */

/** 登录成功时立即写入 (免掉一次全表刷新) */
export function primeUserSnapshot(u: {
  id: string;
  name?: string | null;
  role?: string | null;
  title?: string | null;
  email?: string | null;
  avatar?: string | null;
  initials?: string | null;
  status?: string | null;
}): void {
  if (!u?.id) return;
  _authSnap.userSnapshot.set(u.id, {
    id: u.id,
    name: u.name || u.id,
    role: (u.role as any) || "advisor",
    title: u.title || "",
    email: u.email || "",
    avatar: u.avatar || "var(--ds-accent)",
    initials: u.initials || (u.name || u.id).slice(0, 1),
    status: (u.status as any) ?? "active",
  } as User);
}

/** 登录成功时立即写入 (免掉一次全表刷新) */
export function primeUserStatus(userId: string, status?: string | null): void {
  _authSnap.statusSnapshot.set(userId, status ?? null);
}

async function refreshUserStatusSnapshot(): Promise<void> {
  try {
    const rows = await (_prismaForAuth as any).user.findMany({
      select: { id: true, status: true, name: true, role: true, title: true, email: true, avatar: true },
    });
    const next = new Map<string, string | null>();
    for (const r of rows) next.set(r.id, r.status ?? null);
    _authSnap.statusSnapshot.clear();
    for (const [k, v] of next) _authSnap.statusSnapshot.set(k, v);
    // 2026-12-11: 身份快照同步刷新 (见 userSnapshot 注释)
    _authSnap.userSnapshot.clear();
    for (const r of rows) primeUserSnapshot(r);
    _authSnap.statusSnapshotAt = Date.now();
  } catch {
    // 快照刷新失败 ⇒ 保持旧值 (fail-open 于可用性, 不放行已知禁用用户)
  }
}

/** 取用户的 prisma 状态; undefined = 快照里没有这个人 (⇒ 不据此拦截) */
function getUserStatus(userId: string): string | null | undefined {
  if (Date.now() - _authSnap.statusSnapshotAt > STATUS_SNAPSHOT_TTL_MS) {
    _authSnap.statusSnapshotAt = Date.now(); // 先打时间戳, 防并发重复刷
    void refreshUserStatusSnapshot();
  }
  return _authSnap.statusSnapshot.get(userId);
}

/** 该用户是否被禁用 / 离职 / 锁定 */
function isUserBlocked(userId: string): boolean {
  return isInactiveUserStatus(getUserStatus(userId));
}

// ============== prisma 感知的会话解析 (2026-12-04 第二批-c) ==============
//
// 原在 src/lib/session.ts, 现统一到本文件 —— 全仓只留【一套】会话解析。
//
// 修「身份坍缩」: 原 mapPrismaUserToTeamMember 在 id 不匹配时按 role 取 TEAM_MEMBERS 的第一个
//   ⇒ role=advisor 有 6 人 (u-1/u-2/u-3/u-4/u-5/u-6) ⇒ 任何 prisma advisor 用户都被映射成 u-1
//   ⇒ 本地库 7 个 advisor 真实用户全部坍缩成 u-1 (实测), 审计日志 / ownerId 归属全错。
// 改法: id 精确匹配就用 TEAM_MEMBERS 的展示字段; 匹配不上就用 prisma 真实身份,
//   【绝不】按 role 去认领别人的账号。
async function resolvePrismaSessionUser(userId: string): Promise<User | null> {
  try {
    const u = await (_prismaForAuth as any).user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, role: true, title: true, email: true, avatar: true, status: true },
    });
    if (!u) return null;
    // 2026-12-04: 离职 / 禁用 / 锁定 一律不可登录 (词表见 src/lib/user-status.ts)
    if (isInactiveUserStatus(u.status)) return null;
    const exact = TEAM_MEMBERS.find((m) => m.id === u.id);
    if (exact) {
      return {
        ...exact,
        name: u.name || exact.name,
        role: (u.role || exact.role) as Role,
        title: u.title ?? exact.title,
        email: u.email ?? exact.email,
        avatar: u.avatar ?? exact.avatar,
        status: "active" as const,
      };
    }
    // 没有 id 匹配 ⇒ 用 prisma 真实身份, 不按 role 认领别人
    return {
      id: u.id,
      name: u.name,
      role: u.role as Role,
      title: u.title ?? "",
      email: u.email ?? "",
      avatar: u.avatar ?? "",
      initials: (u.name || "?").slice(0, 1),
      status: "active" as const,
    };
  } catch {
    return null;
  }
}

/** 从 NextRequest 解析当前 user (prisma 感知, 异步) */
export async function getSessionAsync(req: NextRequest): Promise<User | null> {
  const sessionUserId = verifySession(req.cookies.get(COOKIE_NAMES.session)?.value);
  if (sessionUserId) {
    const u = await resolvePrismaSessionUser(sessionUserId);
    if (u) return u;
  }
  // Authorization: Bearer —— 与同步版 getSession 同一套容错 (纯值 / 带前缀都认)
  const bearer = readBearerSession(req);
  if (bearer) {
    const bearerUserId = verifySession(bearer);
    if (bearerUserId) {
      const u = await resolvePrismaSessionUser(bearerUserId);
      if (u) return u;
    }
  }
  if (!PLAIN_CREDENTIALS_ALLOWED) return null;
  const headerId = req.headers.get("x-user-id");
  if (headerId) {
    const u = TEAM_MEMBERS.find((m) => m.id === headerId);
    if (u && !isInactiveUserStatus(u.status)) return u;
  }
  const cookieId = req.cookies.get(COOKIE_NAMES.userId)?.value;
  if (cookieId) {
    const u = TEAM_MEMBERS.find((m) => m.id === cookieId);
    if (u && !isInactiveUserStatus(u.status)) return u;
  }
  if (process.env.NODE_ENV === "development") {
    try {
      const qId = new URL(req.url).searchParams.get("userId");
      if (qId) {
        const u = TEAM_MEMBERS.find((m) => m.id === qId);
        if (u && !isInactiveUserStatus(u.status)) return u;
      }
    } catch { /* ignore */ }
  }
  return TEAM_MEMBERS.find((m) => m.id === "u-1" && !isInactiveUserStatus(m.status)) ?? CURRENT_USER;
}

/** 从 next/headers cookies() 解析当前 user (prisma 感知, 异步) */
export async function getSessionFromCookiesAsync(): Promise<User | null> {
  const cookieStore = await cookies();
  const sessionUserId = verifySession(cookieStore.get(COOKIE_NAMES.session)?.value);
  if (sessionUserId) {
    const u = await resolvePrismaSessionUser(sessionUserId);
    if (u) return u;
  }
  if (!PLAIN_CREDENTIALS_ALLOWED) return null;
  const cookieId = cookieStore.get(COOKIE_NAMES.userId)?.value;
  if (cookieId) {
    const u = TEAM_MEMBERS.find((m) => m.id === cookieId);
    if (u && !isInactiveUserStatus(u.status)) return u;
    const { prisma: prismaDb } = await import("@/lib/prisma");
    const dbUser = await prismaDb.user.findUnique({ where: { id: cookieId } });
    if (dbUser) {
      if (isInactiveUserStatus(dbUser.status)) return null;
      return {
        id: dbUser.id,
        name: dbUser.name,
        role: dbUser.role as Role,
        title: dbUser.title ?? "",
        email: dbUser.email ?? "",
        avatar: dbUser.avatar ?? "",
        initials: (dbUser.name || "?").slice(0, 1),
        status: "active" as const,
      };
    }
  }
  return TEAM_MEMBERS.find((m) => m.id === "u-1" && !isInactiveUserStatus(m.status)) ?? CURRENT_USER;
}

/**
 * 从 request 解析当前 user
 *
 * 2026-11-26 strict (维护者拍板 "生产只认 HMAC session"):
 *   返回 User | null —— 生产环境只有【有效 HMAC session】才认身份;
 *   验签失败 / 无 session / 只有明文凭证 → 一律 null (由 requireUser 转 401)
 *   dev 保留明文路径 + u-1 兜底 (本地调试 / 老 RoleSwitcher 兼容)
 *
 * 优先顺序 (dev): header > cookie > query > u-1 兜底
 * v0.7.7.2 改: 离职用户 (status=offboarded) 不能用自己的身份, 全部 fallback 兜底 u-1
 *   - cookie u-X (X 是离职 user) → fallback u-1
 *   - header x-user-id: u-X (X 是离职 user) → fallback u-1
 *   - query ?userId=u-X → fallback u-1
 *   - 等价于"该身份作废, 用 u-1 默认身份进系统"
 */
export function getSession(req: NextRequest): User | null {
  // 0. HMAC session token (2026-09-11 交接优化: 最高优先, 防明文 cookie 伪造)
  //    设计: 有有效 token 的请求直接信任 token 里的 userId (服务端签名, 无法伪造),
  //          即使请求同时带了被篡改的明文 cookie 也被 token 压制。
  //    兼容: token 无效/缺失时回退下方明文路径 (工具/curl 场景), 但打 deprecation 警告
  const sessionToken = req.cookies.get(COOKIE_NAMES.session)?.value;
  const sessionUserId = verifySession(sessionToken);
  if (sessionUserId) {
    // 2026-12-11: 名单里没有就查 prisma 身份快照 (见 userSnapshot 注释)。
    //   信任根是 HMAC 签名 (不可伪造), 不是 TEAM_MEMBERS 这个静态名单。
    const u = TEAM_MEMBERS.find((m) => m.id === sessionUserId) || _authSnap.userSnapshot.get(sessionUserId);
    // 2026-12-04 (第二批-c): 同时查 prisma 状态 —— 离职 / 禁用 / 锁定 一律拒 (原来只查 mock 的 status, 恒真)
    if (u && !isInactiveUserStatus(u.status) && !isUserBlocked(sessionUserId)) return u;
    // token 有效但 id 查不到人 (既不在名单也不在快照) → 继续走下方兼容路径
  }

  // 0.5 Authorization: Bearer —— 2026-12-11 新增 (给外部 Agent 用的入口)
  //
  //   为什么加: 外部 Agent 拿到的往往只是一个**字符串**, 塞进环境变量后怎么拼
  //   由对方的脚本决定 —— 有的拼 `Cookie: ai-hunter-session=$VAR` (要纯值),
  //   有的拼 `Cookie: $VAR` (要带前缀的完整串)。服务端两边都认, 就不用猜。
  //
  //   安全性不变: 这里验的仍然是**服务端 HMAC 签名的 session token**,
  //   值从 cookie 还是 header 来都一样不可伪造; 只是多了一个取值来源。
  const bearer = readBearerSession(req);
  if (bearer) {
    const bearerUserId = verifySession(bearer);
    if (bearerUserId) {
      const u = TEAM_MEMBERS.find((m) => m.id === bearerUserId) || _authSnap.userSnapshot.get(bearerUserId);
      if (u && !isInactiveUserStatus(u.status) && !isUserBlocked(bearerUserId)) return u;
    }
  }

  // 生产环境 (2026-11-26 strict): 没有有效 HMAC session ⇒ 不是任何人的身份
  //   明文 cookie / header / query 任意可伪造, 不能当身份来源
  //   也不再兜底 u-1 —— 兜底 = 无凭证拿到一个真实身份 (实测乱签 token → 200)
  if (!PLAIN_CREDENTIALS_ALLOWED) return null;

  // 1. Header (便于 curl / 服务间调用) — 仅 dev 生效
  //    2026-11-26 越权收口: 生产环境 header 可被任意伪造, 不再作为身份来源
  const headerId = PLAIN_CREDENTIALS_ALLOWED ? req.headers.get("x-user-id") : null;
  if (headerId) {
    warnPlainCredentialOnce(`header:${headerId}`);
    const u = TEAM_MEMBERS.find((m) => m.id === headerId);
    if (u) {
      // v0.7.7.2: 离职 user 跳过, 走兜底
      // 2026-12-15: 同步查 DB 状态快照 (原来只看静态 mock 的 status, 库里的 offboarded 不算数)
      if (u.status === "offboarded" || isUserBlocked(headerId)) {
        // 落到下方兜底
      } else {
        return u;
      }
    }
  }

  // 2. Cookie (浏览器场景) — 仅 dev 生效
  //    2026-11-26 越权收口: 裸 cookie 明文可伪造, 生产不再作为身份来源
  const cookieId = PLAIN_CREDENTIALS_ALLOWED ? req.cookies.get("ai-hunter-user-id")?.value : undefined;
  if (cookieId) {
    warnPlainCredentialOnce(`cookie:${cookieId}`);
    const u = TEAM_MEMBERS.find((m) => m.id === cookieId);
    if (u) {
      // v0.7.7.2: 离职 user 跳过, 走兜底
      if (u.status === "offboarded" || isUserBlocked(cookieId)) {
        // 落到下方兜底
      } else {
        return u;
      }
    }
  }

  // 3. Query (dev / curl 调试,生产可考虑禁用)
  if (process.env.NODE_ENV === "development") {
    const url = new URL(req.url);
    const qId = url.searchParams.get("userId");
    if (qId) {
      const u = TEAM_MEMBERS.find((m) => m.id === qId);
      if (u) {
        // v0.7.7.2: 离职 user 跳过, 走兜底
        if (u.status === "offboarded" || isUserBlocked(qId)) {
          // 落到下方兜底
        } else {
          return u;
        }
      }
    }
  }

  // 4. 兜底 — v0.7.6+ 默认 u-1 (示例用户 advisor), 维护者"实战第一视角"决策
  //    v0.7.7.2: 兜底也跳过 offboarded (防止兜底本身就是离职)
  const defaultFallback = TEAM_MEMBERS.find((m) => m.id === "u-1" && !isInactiveUserStatus(m.status)) ?? CURRENT_USER;
  return defaultFallback;
}

/**
 * v0.7.6+ 新增: 不依赖 NextRequest, 直接从 cookie 字符串解析 (给 server component layout 用)
 * 用法: layout.tsx 里 import { getSessionFromCookies } from "@/lib/admin-auth"
 *       const session = getSessionFromCookies(cookies());
 *
 * 为什么需要: Next.js 14 server component 拿 cookie 走 next/headers 的 cookies(),
 *   不是 NextRequest.cookies, 但 TEAM_MEMBERS / fallback 逻辑要复用, 所以抽个 helper
 * v0.7.7.2 改: 离职 user 跳过, 兜底 u-1
 *
 * 2026-11-26 strict: 生产环境无有效 HMAC session ⇒ 返回 null (同 getSession)
 */
export function getSessionFromCookies(cookieStore: { get(name: string): { value: string } | undefined }): User | null {
  // 0. HMAC session token (2026-11-26 越权收口: 生产环境唯一可信身份来源)
  const sessionUserId = verifySession(cookieStore.get(COOKIE_NAMES.session)?.value);
  if (sessionUserId) {
    const u = TEAM_MEMBERS.find((m) => m.id === sessionUserId);
    if (u && !isInactiveUserStatus(u.status)) return u;
  }

  // 生产环境 (2026-11-26 strict): 没有有效 HMAC session ⇒ null
  if (!PLAIN_CREDENTIALS_ALLOWED) return null;

  // 1. Cookie (浏览器场景 — 最常见) — 仅 dev 生效
  //    2026-11-26 越权收口: 裸 cookie 明文可伪造, 生产不再作为身份来源
  const cookieId = PLAIN_CREDENTIALS_ALLOWED ? cookieStore.get("ai-hunter-user-id")?.value : undefined;
  if (cookieId) {
    const u = TEAM_MEMBERS.find((m) => m.id === cookieId);
    if (u) {
      // v0.7.7.2: 离职 user 跳过
      if (u.status === "offboarded") {
        // 落到下方兜底
      } else {
        return u;
      }
    }
  }

  // 2. 兜底 — v0.7.6+ 默认 u-1 (示例用户 advisor) — 实战第一视角
  //    v0.7.7.2: 兜底跳过 offboarded
  return TEAM_MEMBERS.find((m) => m.id === "u-1" && !isInactiveUserStatus(m.status)) ?? CURRENT_USER;
}

/**
 * 2026-09-01 鉴权加固: 检测请求是否带了"明确凭证" (排除 getSession 兜底)
 *   - 显式凭证 3 种: ai-hunter-user-id cookie + x-user-id header + ?userId= query
 *   - 返回 true 表示"调用方明确表示要这个身份", false 表示"啥都没带, 走兜底"
 * 用法: withAuth/withDualAuth 改 requireExplicitCredentials: true 后,
 *       lh 端公网请求无 cookie/header 时 401 而不是 u-1
 * 实战教训 (2026-08-28 报告, 8/19 老 cron 静默失效复盘):
 *   lh 端公网无 cookie/cron secret 时, getSession 兜底返 u-1 (admin), withAuth 系 401 路径实际不可达
 *   修法: 强制显式凭证 (cookie/header/query), 兜底仅在 dev 模式 + 不走 prod
 */
export function hasExplicitCredentials(req: NextRequest): boolean {
  // 生产环境 (2026-11-26 越权收口): 只有 HMAC session token 算"明确凭证"
  //   明文 cookie / header / query 可任意伪造, 不能作为放行依据
  if (!PLAIN_CREDENTIALS_ALLOWED) {
    if (verifySession(req.cookies.get(COOKIE_NAMES.session)?.value)) return true;
    // Authorization: Bearer 里的 HMAC session token 同样是明确凭证 (2026-12-11)
    const bearer = readBearerSession(req);
    if (bearer && verifySession(bearer)) return true;
    return false;
  }
  // 1. cookie
  if (req.cookies.get("ai-hunter-user-id")?.value) return true;
  // 2. header (dev 调试常用)
  if (req.headers.get("x-user-id")) return true;
  // 3. query (dev 调试)
  try {
    const url = new URL(req.url);
    if (url.searchParams.get("userId")) return true;
  } catch { /* ignore */ }
  return false;
}

/**
 * 2026-09-02 鉴权加固盲点 (M5 P4 #2): 解析凭证声明的 userId
 * 用于 fail-closed 校验: getSession 拿的 user.id 必须跟凭证声明的 id 匹配
 * 优先级: cookie > header > query
 * 没凭证 → null
 */
export function resolveUserIdFromRequest(req: NextRequest): string | null {
  // 生产环境 (2026-11-26 越权收口): 凭证声明的 id 以 HMAC session token 为准
  if (!PLAIN_CREDENTIALS_ALLOWED) {
    return verifySession(req.cookies.get(COOKIE_NAMES.session)?.value);
  }
  return (
    req.cookies.get("ai-hunter-user-id")?.value ??
    req.headers.get("x-user-id") ??
    (() => {
      try {
        const url = new URL(req.url);
        return url.searchParams.get("userId");
      } catch { return null; }
    })() ??
    null
  );
}

// ============== 鉴权 ==============

/** 鉴权 — 返 User 或抛 AuthError */
export function requireUser(req: NextRequest): User {
  const user = getSession(req);
  if (!user) {
    throw new AuthError("unauthorized", "未登录", 401);
  }
  return user;
}

/**
 * 从 `Authorization: Bearer <...>` 里取出 session token (2026-12-11 新增)。
 *
 * **容错两种格式** —— 外部 Agent 拿到的往往只是一个字符串, 塞进环境变量后怎么拼
 * 由对方的脚本决定, 我们不猜:
 *   - 纯值:            `u-9.1797....`          → 直接用
 *   - 带 cookie 名前缀: `ai-hunter-session=u-9...` → 剥掉前缀再用
 * 另外容忍 `Cookie` 这种被误当成 Bearer 传进来的写法。
 */
export function readBearerSession(req: { headers: Headers }): string | null {
  const raw = req.headers.get("authorization") || req.headers.get("Authorization");
  if (!raw) return null;
  let v = raw.trim();
  const m = /^Bearer\s+(.+)$/i.exec(v);
  if (m) v = m[1].trim();
  else if (/^cookie$/i.test(v)) return null;
  // 误传成整串 cookie: "ai-hunter-session=xxx; ai-hunter-user-id=u-9"
  const semi = v.indexOf(";");
  if (semi !== -1) v = v.slice(0, semi).trim();
  // 带 cookie 名前缀 → 剥掉
  const eq = v.indexOf("=");
  if (eq !== -1 && /^ai-hunter-session$/i.test(v.slice(0, eq).trim())) {
    v = v.slice(eq + 1).trim();
  }
  return v || null;
}

/**
 * 2026-09-02 鉴权加固盲点: 强制显式凭证 (M5 P4 #2)
 * 区别于 requireUser:
 *   - requireUser: getSession 永远兜底 u-1, 陌生人调用也能拿到 fallback user
 *   - requireExplicitUser: 陌生人 (无 cookie/header/query) 直接 401, 不走兜底
 * 适用:
 *   - /api/auth/me 这种"拉当前用户信息"的端点 — 没登录就不该有 user
 *   - 任何不希望陌生人通过兜底拿到 user 的端点
 * 不适用:
 *   - server component 的 layout.tsx (用 getSessionFromCookies, 设计上有意兜底)
 *   - /api/auth/login (没登录才能调)
 */
export function requireExplicitUser(req: NextRequest): User {
  if (!hasExplicitCredentials(req)) {
    throw new AuthError("unauthorized", "请先登录 (鉴权加固 · 2026-09-02)", 401);
  }
  const user = getSession(req);
  if (!user) {
    throw new AuthError("unauthorized", "未登录", 401);
  }
  // 2026-09-02 鉴权加固 (M5 P4 #2): fail-closed 校验
  // 防止 "陌生人带 Cookie: ai-hunter-user-id=u-999999" 等无效凭证, getSession 找不到 user
  // 仍走兜底 u-1 的盲点。getSession 拿的 user.id 必须 == 凭证声明的 id, 否则 401。
  const claimedId = resolveUserIdFromRequest(req);
  if (claimedId && user.id !== claimedId) {
    throw new AuthError(
      "unauthorized",
      `凭证无效 (声明 ${claimedId}, 实际 ${user.id})`,
      401
    );
  }
  return user;
}

/**
 * M5 P4 #3 R1 Mapping 角色权限 (2026-09-02 维护者 22:54 继续)
 * 权限矩阵:
 *   - admin:    全管 (所有项目)
 *   - leader:   可写全组 (ProjectMember role IN 'owner','consultant' OR Project.ownerId=userId)
 *   - advisor:  仅自己 ownerId 匹配的项目
 *   - boss:     只读 (R1 设计稿明确) — 改操作返 403
 *   - finance:  无业务权限 (返 403)
 *
 * 行为: 给定 user + projectId, 返 { canRead, canWrite, reason }
 * 适用: R1 Mapping 6 API (GET/POST/PATCH/POST promote/POST maimai) + UI 隐藏/禁用
 */
export interface MappingAccess {
  canRead: boolean;
  canWrite: boolean;
  role: "admin" | "leader" | "advisor" | "boss" | "finance" | "none";
  reason?: string;
}

export async function getMappingAccess(
  user: User,
  projectId: string
): Promise<MappingAccess> {
  // admin 全管
  if (user.role === "admin") {
    return { canRead: true, canWrite: true, role: "admin" };
  }

  // boss 只读
  if (user.role === "boss") {
    return { canRead: true, canWrite: false, role: "boss", reason: "boss 只读, 不可改 Mapping" };
  }

  // finance 无业务权限
  if (user.role === "finance") {
    return { canRead: false, canWrite: false, role: "finance", reason: "finance 无 Mapping 权限" };
  }

  // leader + advisor 需查 project 关联
  if (user.role === "leader" || user.role === "advisor") {
    const { prisma } = await import("./prisma");
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      select: {
        ownerId: true,
        mainConsultantId: true,
        members: { where: { userId: user.id }, select: { id: true } },
      },
    });
    if (!project) {
      return { canRead: false, canWrite: false, role: user.role as any, reason: "项目不存在" };
    }
    // advisor: 必须是项目 owner 或 member
    if (user.role === "advisor") {
      const isOwner = project.ownerId === user.id || project.mainConsultantId === user.id;
      const isMember = project.members.length > 0;
      if (isOwner || isMember) {
        return { canRead: true, canWrite: true, role: "advisor" };
      }
      return { canRead: false, canWrite: false, role: "advisor", reason: "advisor 不是项目 owner/member" };
    }
    // leader: 必须有项目关联 (owner/member)
    const isOwner = project.ownerId === user.id || project.mainConsultantId === user.id;
    const isMember = project.members.length > 0;
    if (isOwner || isMember) {
      return { canRead: true, canWrite: true, role: "leader" };
    }
    return { canRead: false, canWrite: false, role: "leader", reason: "leader 不是项目 owner/member" };
  }

  return { canRead: false, canWrite: false, role: "none", reason: `未知角色: ${user.role}` };
}

/** 写权限校验快捷方式: 抛 403 AuthError */
export async function requireMappingWrite(
  user: User,
  projectId: string
): Promise<MappingAccess> {
  const access = await getMappingAccess(user, projectId);
  if (!access.canWrite) {
    throw new AuthError(
      "forbidden",
      access.reason || "无 Mapping 写权限",
      403
    );
  }
  return access;
}

/** 鉴权 admin — 返 User 或抛 AuthError(401/403) */
export function requireAdmin(req: NextRequest): User {
  const user = requireUser(req);
  if (user.role !== "admin") {
    throw new AuthError(
      "forbidden",
      `需要 admin 权限,当前角色: ${user.role} (${user.name})`,
      403
    );
  }
  return user;
}

/**
 * v0.7.7.16 新增: 鉴权 — 排除 admin, advisor/leader/boss/finance 都能用
 * 用途: 业务操作 (录客户/录项目/录候选人) 应该是顾问核心工作, 不是后台管理
 * 决策: 维护者 13:24 反馈 "录入客户需要 admin 权限, 改为除了系统管理员, 其他角色都可以录入"
 *   严格执行字面: admin ✗, advisor/leader/boss ✓ (v0.7.9 起 finance 也可, 只排除 admin)
 *
 * 能力化改: 按用户角色并集判定能力 business.operate (advisor/leader/boss/finance),
 *   不再读 activeRole —— 一人多角色只要拥有任一业务角色即可, 无需切角色
 */
export async function requireNonAdmin(req: NextRequest): Promise<User> {
  const user = requireUser(req);
  if (!(await hasCapability(user.id, "business.operate"))) {
    throw new AuthError(
      "forbidden",
      "该操作需要业务角色（顾问 / Leader / 老板 / 财务）；当前账号未持有",
      403
    );
  }
  return user;
}

/**
 * v0.7.9 新增: 鉴权 — 排除 admin/finance (维护者 14:46 决策: 财务/管理员不录业务)
 * 用途: 业务操作 (录客户/录项目/录候选人)
 * 注: finance role 也有 admin 类似的后台管理职责, 不录业务数据
 *     但 finance 可以看 Invoice (v0.7.9.3 发票审批), 不跟 requireNonAdmin 冲突
 *
 * 能力化改: 按用户角色并集判定能力 business.write (advisor/leader/boss),
 *   不再读 activeRole —— 一人多角色只要拥有任一业务写角色即可, 无需切角色
 */
export async function requireBusinessUser(req: NextRequest): Promise<User> {
  const user = requireUser(req);
  if (!(await hasCapability(user.id, "business.write"))) {
    throw new AuthError(
      "forbidden",
      "该操作需要业务角色（顾问 / Leader / 老板）；当前账号未持有",
      403
    );
  }
  return user;
}

/**
 * v0.7.28.1 新增: 鉴权 — 仅 advisor + leader (D1 #22 朋友圈招聘分享链接权限)
 * 用途: T3.4 朋友圈招聘分享链接生成 (advisor 实际发招聘 + leader 审批/管理)
 * 决策: 维护者 16:50 反馈 "权限是顾问和项目leader都有权限"
 * 排除: admin (太宽) / boss (不实操发圈) / finance (不管招聘)
 *
 * 能力化改: 按用户角色并集判定能力 share.create (advisor/leader),
 *   不再读 activeRole —— 一人多角色只要拥有任一命中角色即可, 无需切角色
 */
export async function requireAdvisorOrLeader(req: NextRequest): Promise<User> {
  const user = requireUser(req);
  if (!(await hasCapability(user.id, "share.create"))) {
    throw new AuthError(
      "forbidden",
      "该操作需要顾问或 Leader 角色；当前账号未持有",
      403
    );
  }
  return user;
}

// ============== v0.7.33 权限码装饰器 (路线 C 抽象) ==============

/**
 * 装饰器风格: requirePermission(code) 统一替代 requireUser/Admin/BusinessUser
 * 替代: 散在 50+ API 的 requireUser + 角色字符串判断
 * 路线 C 来源: 维护者 2026-07-23 spec, PermissionCode + ROLE_PERMISSION_MAP
 *
 * 用法:
 *   import { requirePermission } from "@/lib/admin-auth";
 *   import { PermissionCode } from "@/lib/permission-codes";
 *
 *   const user = requirePermission(req, PermissionCode.CLIENT_EDIT);
 *   // 403 forbidden if user.role 没 PermissionCode.CLIENT_EDIT 权限
 *
 * v0.7.33 决策:
 *   - 不破坏现有 requireUser/requireAdmin/requireBusinessUser (向后兼容)
 *   - 新 API 优先用 requirePermission
 *   - role 字符串从 cookie 来, 走 ROLE_PERMISSION_MAP 矩阵
 *   - 暂不支持 user-level 覆盖 (permissions JSONB 字段后续 v0.7.35+)
 *
 * v0.8.48 改: 读 activeRole 而不是 user.role (鉴权按 activeRole 判)
 *
 * 返: User (抛 AuthError forbidden if 没权限)
 */
export function requirePermission(req: NextRequest, code: PermissionCode): User {
  const user = requireUser(req);
  const activeRole = getActiveRole(req);
  if (!hasPermission(activeRole, code)) {
    throw new AuthError(
      "forbidden",
      `缺少权限 ${code}, 当前 activeRole: ${activeRole} (${user.name})`,
      403
    );
  }
  return user;
}

// ============== v0.7.9 业务对象鉴权 helpers (15 条规则) ==============

/**
 * 客户维护人鉴权 (#11 4 页面鉴权)
 * 允许: 客户维护人 (Client.maintainerId) OR 维护人的上级 (递归 manager chain) OR admin
 * 拒绝: 其他 (boss 不在维护人链上, 不允许; finance 不在业务操作范围)
 *
 * 返回: { allowed, user (me), client, reason }
 */
import { prisma as _prismaForAuth } from "./prisma";

export async function checkClientMaintainer(
  req: NextRequest,
  clientId: string,
): Promise<{ allowed: boolean; user: User; client: any; reason?: string }> {
  const user = requireUser(req);
  const client = await (_prismaForAuth as any).client.findUnique({ where: { id: clientId } });
  if (!client) {
    throw new AuthError("not_found", "客户不存在", 404);
  }

  // admin 例外 (可看所有客户的财务/合同)
  if (user.role === "admin") {
    return { allowed: true, user, client };
  }

  // 客户维护人本人
  if (client.maintainerId === user.id) {
    return { allowed: true, user, client };
  }

  // 维护人上级链 (u-1 → u-7 → u-8 → null)
  if (client.maintainerId) {
    // 2026-09-11 交接优化: while 逐条 findUnique (最深 10 次串行往返) → 全表一次拉取 + 内存走链
    const graph = await loadUserManagerGraph();
    const chain = walkUpChain(graph, client.maintainerId);
    if (chain.slice(1).includes(user.id)) return { allowed: true, user, client };
  }

  return {
    allowed: false,
    user,
    client,
    reason: `无权访问该客户的 4 页面 (您 ${user.role}, 维护人 ${client.maintainerId || "未指定"})`,
  };
}

/**
 * 项目编辑权限鉴权 (#4 项目修改权限)
 * 允许: 项目创建者 (ownerId) OR 主项目顾问 (mainConsultantId) OR 创建者的上级 (递归)
 * 拒绝: 其他
 */
export async function checkProjectEditor(
  req: NextRequest,
  projectId: string,
): Promise<{ allowed: boolean; user: User; project: any; reason?: string }> {
  const user = requireUser(req);
  const project = await (_prismaForAuth as any).project.findUnique({ where: { id: projectId } });
  if (!project) {
    throw new AuthError("not_found", "项目不存在", 404);
  }

  // admin 例外
  if (user.role === "admin") {
    return { allowed: true, user, project };
  }

  // 创建者
  if (project.ownerId === user.id) {
    return { allowed: true, user, project };
  }

  // 主项目顾问
  if (project.mainConsultantId === user.id) {
    return { allowed: true, user, project };
  }

  // 2026-12-24: 顾问可多位 — ProjectMember role="owner"(主顾问) 也具备项目编辑/管成员权限
  const ownMembership = await (_prismaForAuth as any).projectMember
    .findUnique({
      where: { projectId_userId: { projectId, userId: user.id } },
      select: { role: true },
    })
    .catch(() => null);
  if (ownMembership && ownMembership.role === "owner") {
    return { allowed: true, user, project };
  }

  // 创建者上级链 + 主顾问上级链 (2026-09-11 交接优化: 两次全表拉取合并为一次, 内存走链)
  const chainGraph = await loadUserManagerGraph();
  for (const rootId of [project.ownerId, project.mainConsultantId]) {
    if (!rootId) continue;
    const chain = walkUpChain(chainGraph, rootId);
    if (chain.slice(1).includes(user.id)) return { allowed: true, user, project };
  }

  return {
    allowed: false,
    user,
    project,
    reason: `不是项目创建者/主项目顾问/部门权限人 (您 ${user.role}, owner ${project.ownerId})`,
  };
}

// ============== v0.7.30.1 项目级访问 (业务操作权限核心楼板) ==============

/**
 * 项目级访问权限 (给 requireBusinessUser 后再调一次)
 * 用途: 加入/移除候选人、改 stage、查项目进度 —— 业务用户做业务操作
 *
 * 允许顺序 (短路,先匹配先返):
 *  1. admin 例外 (后台管理可看所有)
 *  2. 项目 ownerId == user.id
 *  3. 项目 mainConsultantId == user.id
 *  4. user 是 ProjectMember (role owner|consultant) — contributor 不在
 *  5. ownerId/mainConsultantId 上级链 (managerId 递归)
 *
 * 拒绝: 其他 contributor / 完全不相关用户
 *
 * 返回: { allowed, user, project, reason }
 * 抛: AuthError(not_found) 仅 project 不存在
 */
export async function checkProjectMemberOrEditor(
  req: NextRequest,
  projectId: string,
): Promise<{ allowed: boolean; user: User; project: any; reason?: string }> {
  const user = requireUser(req);
  const project = await (_prismaForAuth as any).project.findUnique({ where: { id: projectId } });
  if (!project) {
    throw new AuthError("not_found", "项目不存在", 404);
  }

  // 1. admin 例外
  if (user.role === "admin") {
    return { allowed: true, user, project };
  }

  // 2. 创建者本人
  if (project.ownerId === user.id) {
    return { allowed: true, user, project };
  }

  // 3. 主项目顾问
  if (project.mainConsultantId === user.id) {
    return { allowed: true, user, project };
  }

  // 4. ProjectMember 表 consultant/owner role
  const membership = await (_prismaForAuth as any).projectMember.findUnique({
    where: { projectId_userId: { projectId, userId: user.id } },
  });
  if (membership && membership.role !== "contributor") {
    return { allowed: true, user, project };
  }

  // 5. ownerId 上级链 + 6. mainConsultantId 上级链 (2026-09-11 交接优化: 内存走链, 一次全量拉取)
  const chainGraph = await loadUserManagerGraph();
  for (const rootId of [project.ownerId, project.mainConsultantId]) {
    if (!rootId) continue;
    const chain = walkUpChain(chainGraph, rootId);
    if (chain.slice(1).includes(user.id)) return { allowed: true, user, project };
  }

  return {
    allowed: false,
    user,
    project,
    reason: `无权操作该项目 (您 ${user.role}:${user.id}, owner ${project.ownerId}, member=${
      membership?.role || "none"
    })`,
  };
}

// ============== 响应助手 ==============

/** 把 AuthError 转成 NextResponse.json */
export function authErrorResponse(e: unknown): { status: number; body: { error: string; message: string } } | null {
  if (e instanceof AuthError) {
    return {
      status: e.status,
      body: { error: e.code, message: e.message },
    };
  }
  return null;
}

// ============== v0.8.48 多角色鉴权 helpers (activeRole-based) ==============

/**
 * v0.8.48: 拿当前请求的 activeRole
 * 优先级: cookie ai-hunter-active-role → User.role 兜底
 *
 * 注: admin-auth 走 TEAM_MEMBERS 静态数组 (老架构), 跟 prisma UserRole 多对多解耦
 *     所以这里只校验 cookie 合法性, 不校验 user 是否"声明拥有"该 role
 *     (校验在 /api/me/switch-route 内层走 hasRole)
 */
export function getActiveRole(req: NextRequest): string {
  // 2026-12-04 安全加固: activeRole cookie 改为服务端签名 (src/lib/active-role.ts)。
  //   原来这里内联解析【明文 cookie】只做白名单校验 ⇒ 客户端控制台直接写 cookie
  //   就能改写鉴权依据, 绕过 /api/me/switch-role 的 hasRole 校验。
  //   现在统一走 verifyActiveRoleValue: 验签不过 ⇒ 当没设 ⇒ fallback 到 user.role (fail-closed)。
  //   (原注释说"内联解析避免循环 import" —— active-role.ts 只 import user-roles, 不 import admin-auth ⇒ 无循环)
  const activeRole = verifyActiveRoleValue(req.cookies.get("ai-hunter-active-role")?.value);
  if (activeRole) return activeRole;
  // 2026-11-26 strict: 生产环境无有效 session ⇒ getSession 返 null
  //   没有 user 就没有"主角色" —— 抛 401 (调用方都是 requireUser 之后才调, 正常不会到这)
  const user = getSession(req);
  if (!user) {
    throw new AuthError("unauthorized", "未登录", 401);
  }
  return user.role;
}

// ============== v0.7.57 飞书反向通道 helper ==============

// 2026-09-11 交接优化: getUserByOpenId / inferRecentContextForUser 拆到 auth-feishu.ts
// 本文件仅 re-export (公共 API 不变)
export { getUserByOpenId, inferRecentContextForUser } from "./auth-feishu";

// ============== 角色检查工具 (供 UI 用) ==============

/** 检查 user 是否有指定 role 之一 */
export function hasRole(user: User, ...roles: Role[]): boolean {
  return roles.includes(user.role);
}

/** 检查是否是 admin */
export function isAdmin(user: User): boolean {
  return user.role === "admin";
}

// ============== v0.7.10 范围过滤 helpers (#8 Pipeline 范围 + #6 Offer 隐私) ==============

// 2026-09-11 交接优化: getScopedUserIds / loadUserManagerGraph / walkUpChain 拆到 auth-scope.ts
// 本文件仅 re-export (公共 API 不变), 3 处访问检查函数 import 使用
export { getScopedUserIds } from "./auth-scope";
import { loadUserManagerGraph, walkUpChain } from "./auth-scope";
