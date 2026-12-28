// AI Hunter · Active Role helpers (v0.8.48 新增)
//
// 用途:
//   - UI 切角色写 cookie activeRole, 鉴权按 activeRole 判
//   - 兼容老代码: cookie 没设 activeRole 时, fallback = User.role (TEAM_MEMBERS 静态数组走老逻辑)
//   - 实际 cookie 名字: ai-hunter-active-role (跟 userId cookie 同生命周期)
//
// 用法:
//   import { getActiveRoleFromCookie, setActiveRoleCookie, COOKIE_NAMES } from "@/lib/active-role";
//
//   // Server component / route handler:
//   const cookieStore = cookies();
//   const activeRole = getActiveRoleFromCookie(cookieStore);
//
//   // NextRequest (Edge middleware / route):
//   const activeRole = getActiveRoleFromRequest(req);
//
// 设计:
//   - 跟 COOKIE_NAMES 统一管理 (auth.ts)
//   - Edge runtime 友好 (只用 cookie.get / cookie.set, 不依赖 prisma)
//   - hasActiveRole() 校验 role 合法性 (跟 user-roles.isValidRole 同步)
//
// ── 2026-12-04 安全加固: cookie 改为服务端签名 ──
//
// 问题: 原来 cookie 值是【明文 role】(encodeURIComponent(role)), 读时只做白名单校验。
//   ⇒ 任何人在浏览器控制台执行
//        document.cookie = "ai-hunter-active-role=admin; path=/"
//     就能改写鉴权依据, 完全绕过 /api/me/switch-role 里的 hasRole(user.id, role) 校验
//     (那个接口本身是对的, 但 cookie 本身没签名 ⇒ 谁都能自己造一个)。
//   受影响: requireBusinessUser (finance 用户可绕过「不录业务数据」禁令)
//          requireAdvisorOrLeader (boss 用户可拿到 advisor 权限)
//          requireNonAdmin (admin 用户可切 advisor —— 这条本就是设计意图)
//          requirePermission / requireAnyPermission (配了 ROLE_PERMISSION_MAP 后 admin 全权限)
//   注意: requireAdmin 判的是 user.role 而非 activeRole ⇒ admin 权限本身提不了权。
//
// 改法: cookie 值改成 `<role>.<hmac>`，签名 key 从 AUTH_SECRET 派生 (不新增 env 依赖)。
//   读时验签, 验不过就当没设 (fallback 到 user.role) ⇒ fail-closed。
//   ⚠️ 旧明文 cookie 会立即失效, 用户需重新切一次角色 (本来也是 24h 生命周期)。
//   ⚠️ 本模块用了 node:crypto (同步 HMAC), 所以【不能再被 Edge middleware 引入】——
//      当前 middleware.ts 没有引入它, 引入时需改用 Web Crypto 异步版。

import type { NextRequest } from "next/server";
import { isValidRole, type Role } from "@/lib/user-roles";
import { createHmac, timingSafeEqual } from "node:crypto";

// v0.8.48: activeRole cookie 名字 (跟 userId cookie 同生命周期, 24h)
export const ACTIVE_ROLE_COOKIE = "ai-hunter-active-role";

/** Cookie 默认寿命: 24h (跟 session 一致) */
const ACTIVE_ROLE_MAX_AGE = 24 * 60 * 60;

// ============== 签名 (2026-12-04) ==============

/** 签名 key 从 AUTH_SECRET 派生 (domain separation: 不与 session token 混用) */
function signingKey(): Buffer {
  const secret = process.env.AUTH_SECRET || "";
  return createHmac("sha256", secret).update("ai-hunter:active-role:v1").digest();
}

/** 给 role 签名 → `<role>.<sig>` */
export function signActiveRole(role: string): string {
  const sig = createHmac("sha256", signingKey()).update(role).digest("hex").slice(0, 32);
  return `${role}.${sig}`;
}

/**
 * 验签并解出 role; 验不过返回 null (fail-closed ⇒ 调用方 fallback 到 user.role)
 */
export function verifyActiveRoleValue(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const dot = decoded.lastIndexOf(".");
  if (dot <= 0) return null; // 没有签名 ⇒ 旧的明文 cookie 或伪造的
  const role = decoded.slice(0, dot);
  const sig = decoded.slice(dot + 1);
  if (!isValidRole(role)) return null;
  const expected = createHmac("sha256", signingKey()).update(role).digest("hex").slice(0, 32);
  if (sig.length !== expected.length) return null;
  // 2026-12-10 (property test 抓到): 必须严格校验 hex 字符集, 且只接受【小写】。
  //   起因: Buffer.from(x, "hex") 是**大小写不敏感**的 —— 把签名里的 d 改成 D,
  //   解出来是【完全相同的 16 字节】⇒ timingSafeEqual 认为相等 ⇒ 验签照样通过。
  //   ⇒ 同一个有效签名有 2^32 种等价表示, 签名的规范性被破坏:
  //   任何「按 cookie 字符串做比对」的地方 (审计去重、拉黑、幂等键) 都能被绕过。
  //   修法: 签名前先拒绝非 [0-9a-f] 的 sig —— 既堵大小写变体, 也堵非法字符
  //   (Buffer.from 对非法字符是【静默截断】而不是报错, 靠它兜底并不可靠)。
  if (!/^[0-9a-f]+$/.test(sig)) return null;
  try {
    if (!timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"))) return null;
  } catch {
    return null;
  }
  return role;
}

/**
 * 从 NextRequest 拿 activeRole, fallback = null (调用方决定怎么处理)
 */
export function getActiveRoleFromRequest(req: NextRequest): string | null {
  return verifyActiveRoleValue(req.cookies.get(ACTIVE_ROLE_COOKIE)?.value);
}

/**
 * 从 cookies() (server component / app router) 拿 activeRole
 */
export function getActiveRoleFromCookieStore(
  cookieStore: { get(name: string): { value: string } | undefined }
): string | null {
  return verifyActiveRoleValue(cookieStore.get(ACTIVE_ROLE_COOKIE)?.value);
}

/**
 * 解析 activeRole, fallback 到 user.role (兜底)
 *
 * @param userRole User.role 主角色 (兜底值)
 * @param activeRole 从 cookie 读的 activeRole (可为 null)
 * @returns 有效的 role 字符串 (保证非空且合法)
 */
export function resolveActiveRole(userRole: string | null | undefined, activeRole: string | null): string {
  if (activeRole && isValidRole(activeRole)) return activeRole;
  if (userRole && isValidRole(userRole)) return userRole;
  return "advisor"; // 最兜底 (跟 schema User.role 默认值一致)
}

/**
 * 设置 activeRole cookie (route handler 用)
 *
 * 2026-12-04: 值改为【签名格式】`<role>.<hmac>` —— 防止客户端直接伪造 cookie 绕过
 *   /api/me/switch-role 的 hasRole 校验 (详见文件头)。
 *
 * @param cookies NextResponse.cookies (可写)
 * @param role 要设置的 role
 */
export function setActiveRoleCookie(
  cookies: { set: (name: string, value: string, opts?: { path?: string; maxAge?: number; sameSite?: "lax" | "strict" | "none"; httpOnly?: boolean }) => void },
  role: Role | string
): void {
  if (!isValidRole(role)) {
    throw new Error(`无效 role: ${role}`);
  }
  cookies.set(ACTIVE_ROLE_COOKIE, encodeURIComponent(signActiveRole(role)), {
    path: "/",
    maxAge: ACTIVE_ROLE_MAX_AGE,
    sameSite: "lax",
    httpOnly: false, // 允许前端 JS 读 (RoleSwitcher UI 拿来显示)
  });
}

/**
 * 清 activeRole cookie (route handler 用)
 */
export function clearActiveRoleCookie(
  cookies: { set: (name: string, value: string, opts?: { path?: string; maxAge?: number }) => void }
): void {
  cookies.set(ACTIVE_ROLE_COOKIE, "", {
    path: "/",
    maxAge: 0,
  });
}