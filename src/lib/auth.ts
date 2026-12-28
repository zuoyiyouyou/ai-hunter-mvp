// AI Hunter · 账号密码认证 (v0.7.7.5 新增)
// 决策: 最小可用, 0 新依赖 (用 Node 内置 crypto.scrypt + createHmac)
//
// 密码哈希: scrypt(salt + password) → 64 bytes, 格式 `$scrypt$<saltHex>$<hashHex>`
//   - salt 16 bytes 随机 (每个 user 独立, 防 rainbow table)
//   - scrypt N=16384 (Node 默认), 64 bytes output
//   - 验证时重新算 hash + timingSafeEqual 比对
//
// Session: 写 2 个 cookie
//   - `ai-hunter-user-id`: 当前 userId (兼容老代码, RoleSwitcher 写)
//   - `ai-hunter-session`: HMAC 签名的 session token (`<userId>.<expiry>.<sig>`)
//     - 用 AUTH_SECRET 签名 (从 .env 读, fallback 静态 dev key)
//     - 服务端中间件 / getSession 优先读 session, 验证 HMAC + expiry 通过
//     - RoleSwitcher 切角色时同时重写 session token (admin 才能切)
//
// 设计取舍:
//   - 没装 bcrypt (避免 prisma 4 + node-gyp native build 在 lighthouse 折腾)
//   - 没装 jose/jsonwebtoken (HMAC 几行搞定, 0 依赖)
//   - 没做 refresh token (24h 过期, 简单够用)
//   - 没做 rate limit (MVP 阶段, 后续加)

import { scryptSync, randomBytes, createHmac, timingSafeEqual } from "crypto";

// ============== 配置 ==============

/**
 * HMAC 签名密钥: 优先从 env 读
 *
 * 2026-11-26 strict (维护者拍板 "生产只认 HMAC session"):
 *   生产环境 AUTH_SECRET 缺失 ⇒ fail-closed, 不再静默用源码内置 dev key
 *   风险背景: dev key 是公开明文, 任何人可据此伪造 ai-hunter-session token
 *             (形如 <userId>.<expiry>.<hmac>) 直接冒充 admin
 *   行为: 生产缺 secret ⇒ signSession 抛错 (登录失败) + verifySession 一律返 null
 *         ⇒ 既发不出合法会话, 也不认任何伪造会话 (不认 = 掉线, 不认空 key 的 HMAC)
 */
const AUTH_SECRET = process.env.AUTH_SECRET || "";
const IS_PROD = process.env.NODE_ENV === "production";

/** 仅本地开发用的兜底 key (源码公开, 生产绝不使用) */
const DEV_FALLBACK_SECRET = "ai-hunter-dev-secret-change-in-prod-2026-07-19";

/** 实际用于签名的 key — 生产缺失时返回空串, 由调用方 fail-closed */
function activeSecret(): string {
  if (AUTH_SECRET) return AUTH_SECRET;
  return IS_PROD ? "" : DEV_FALLBACK_SECRET;
}

if (!AUTH_SECRET) {
  if (IS_PROD) {
    console.error(
      "[auth] ❌ 生产环境 AUTH_SECRET 未配置 — 已 fail-closed: 无法签发会话, 且不认任何 session token (请在 .env 里配置强随机 AUTH_SECRET)",
    );
  } else {
    console.warn(
      "[auth] ⚠️ AUTH_SECRET 未配置, 使用源码内置 dev key 签名 session (仅限本地开发, 生产会 fail-closed)",
    );
  }
}

/** session 有效期: 24h (默认值; "记住我"登录会传 7 天) */
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/** cookie name (2026-09-11 拆到 auth-constants.ts 供 Edge middleware 引用, 此处 re-export 保持兼容) */
export { COOKIE_NAMES } from "./auth-constants";

// ============== 密码哈希 ==============

/**
 * 哈希密码: 生成随机 salt + scrypt (显式 N/r/p 跨平台一致) → 格式 `$scrypt$<saltHex>$<hashHex>`
 *
 * v0.7.50.3 铁律 (新): Node v22 scrypt 默认 N=16384 vs macOS 默认 N=1048576 不一样
 *   macOS 端算的 hash 在 lighthouse Linux 端 verify 永远 false
 *   修法: 显式指定 N=16384 r=8 p=1 maxmem=64MB, 让两端算法参数一致
 */
export function hashPassword(plain: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(plain, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  return `$scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

/**
 * 验证密码: 从存储的 hash 提取 salt + 重新算 hash, timingSafeEqual 比对
 * @returns true = 密码正确
 */
export function verifyPassword(plain: string, stored: string): boolean {
  // v0.7.50.1 修: v0.7.28 改的 regex literal `/^\$scrypt\$.../` 在 V8 不同版本行为不一致
  //   macOS dev 端 match OK, Linux lighthouse 端 match 返 null (Node v22.23.1 实测)
  //   改用 split + startsWith + 子 regex 解析, 完全规避 literal 末尾 $ 转义
  if (!stored.startsWith("$scrypt$")) {
    console.error("[verifyPassword] invalid stored hash format");
    return false;
  }
  const parts = stored.split("$");
  // 格式 `$scrypt$<32 hex salt>$<128 hex hash>` → split 后 4 段: ["", "scrypt", "<salt>", "<hash>"]
  if (parts.length !== 4 || !/^[a-f0-9]{32}$/.test(parts[2]) || !/^[a-f0-9]{128}$/.test(parts[3])) {
    console.error("[verifyPassword] malformed scrypt hash");
    return false;
  }
  const salt = Buffer.from(parts[2], "hex");
  const expected = Buffer.from(parts[3], "hex");
  // v0.7.50.3: verify 也用显式参数 (跟 hashPassword 一致), 跨平台一致
  const actual = scryptSync(plain, salt, expected.length, {
    N: 16384,
    r: 8,
    p: 1,
    maxmem: 64 * 1024 * 1024,
  });
  const result = actual.length === expected.length && timingSafeEqual(actual, expected);
  // 2026-09-11 交接优化: 移除原 DEBUG 日志 (打印 plain.length/stored 尾部等敏感信息, 生产日志泄露)
  return result;
}

// ============== Session 签名 ==============

/**
 * 生成 session token: `<userId>.<expiry>.<sig>`
 *   - expiry: 毫秒时间戳
 *   - sig: HMAC-SHA256(secret, `${userId}.${expiry}`) hex
 */
export function signSession(userId: string, ttlMs: number = SESSION_TTL_MS): string {
  // 2026-11-26 strict: 生产缺 AUTH_SECRET ⇒ 不签发任何会话 (fail-closed)
  const secret = activeSecret();
  if (!secret) {
    throw new Error("AUTH_SECRET 未配置, 无法签发 session (生产 fail-closed)");
  }
  const expiry = Date.now() + ttlMs;
  const payload = `${userId}.${expiry}`;
  const sig = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${sig}`;
}

/**
 * 验证 session token: 解析 + 验签 + 查 expiry
 * @returns userId 或 null (无效/过期)
 */
export function verifySession(token: string | undefined | null): string | null {
  if (!token) return null;
  // 2026-11-26 strict: 生产缺 AUTH_SECRET ⇒ 一律不认 (fail-closed)
  const secret = activeSecret();
  if (!secret) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [userId, expiryStr, sig] = parts;
  const expiry = Number(expiryStr);
  if (!Number.isFinite(expiry) || expiry < Date.now()) return null;
  const expected = createHmac("sha256", secret).update(`${userId}.${expiryStr}`).digest("hex");
  // timingSafeEqual 要求等长
  if (sig.length !== expected.length) return null;
  const ok = timingSafeEqual(Buffer.from(sig, "hex"), Buffer.from(expected, "hex"));
  return ok ? userId : null;
}

// ============== 手机号校验 ==============

/** 中国大陆 11 位手机号 (13/14/15/16/17/18/19 开头) */
const PHONE_RE = /^1[3-9]\d{9}$/;

export function isValidPhone(phone: string): boolean {
  return PHONE_RE.test(phone);
}

// ============== 密码强度 (基础) ==============

/**
 * 密码强度检查: 至少 6 位, 含字母+数字
 * v0.7.7.5 MVP: 不强制复杂度, 只做基础校验
 */
export function isValidPassword(pwd: string): { ok: boolean; reason?: string } {
  if (pwd.length < 6) return { ok: false, reason: "密码至少 6 位" };
  if (pwd.length > 64) return { ok: false, reason: "密码最多 64 位" };
  // MVP 阶段不强求字母+数字, 后续可加
  return { ok: true };
}
