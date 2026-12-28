// AI Hunter · 扩展专用访问令牌 (2026-12-10)
//
// ============== 定位 ==============
//
// 浏览器扩展 (ego(lite) 上的 AI Hunter Connector) 要把简历录进系统, 需要一个
// **不依赖人的会话凭据**的身份。理由:
//
//   - 扩展若复用顾问 session cookie ⇒ 等于把人的会话密钥放进扩展 (凭据外泄面变大)
//   - CRON_SECRET 权限太大 (能打 cron 端点)
//   - LLMKey 是模型调用凭据, 语义不对
//
// 所以: 扩展令牌 = **只有"查重 + 录入"权限**的窄身份, 库里只存 hash, 可过期可撤销。
//
// ============== 安全铁律 ==============
//
// 1. 库里**只存 sha256 hash**, 不存明文 ⇒ 库被读也拿不到可用 token
// 2. 明文只在**签发那一次**返回给调用方 (扩展存进 chrome.storage.local)
// 3. scopes 是**白名单**, 不在白名单的动作直接拒
// 4. 过期/撤销 ⇒ 立即失效
// 5. 签发端点要限速 (按 phone|ip), 否则等于开了个撞库入口

import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { prisma } from "@/lib/prisma";

/** 扩展令牌能做的事 (最小权限白名单) */
export const EXTENSION_SCOPES = [
  /** 查重 */
  "dup:check",
  /** 解析简历文本 → 结构化字段 (扩展要先解析再录入) */
  "resume:parse",
  /** 新建候选人 */
  "candidate:create",
  /** 更新已有候选人 */
  "candidate:update",
  /** 把新简历存成附件 (不建新 candidate) */
  "attachment:save",
] as const;

export type ExtensionScope = (typeof EXTENSION_SCOPES)[number];

export const DEFAULT_EXTENSION_SCOPES: ExtensionScope[] = ["dup:check", "resume:parse", "candidate:create"];

/** 令牌前缀 (便于识别与吊销扫描) */
export const TOKEN_PREFIX = "aiext_";

/** 默认有效期 (天) */
export const DEFAULT_TOKEN_TTL_DAYS = 30;

/** 签发时可申请的最长有效期 (天) —— 防止"签一枚永久令牌" */
export const MAX_TOKEN_TTL_DAYS = 180;

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export function generateToken(): string {
  return `${TOKEN_PREFIX}${randomBytes(24).toString("hex")}`;
}

/** 常量时间比较 (避免时序侧信道) */
function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

/** 校验 scope 字符串是否在白名单内 (纯函数, 可被性质测试覆盖) */
export function normalizeScopes(input: unknown): ExtensionScope[] {
  const raw = Array.isArray(input)
    ? input
    : typeof input === "string"
      ? input.split(",").map((s) => s.trim())
      : [];
  const out: ExtensionScope[] = [];
  for (const s of raw) {
    const v = String(s).trim();
    if ((EXTENSION_SCOPES as readonly string[]).includes(v) && !out.includes(v as ExtensionScope)) {
      out.push(v as ExtensionScope);
    }
  }
  return out.length ? out : [...DEFAULT_EXTENSION_SCOPES];
}

/**
 * 签发一枚扩展令牌。
 * 返回明文 token —— **只在这里出现一次**, 调用方负责马上存起来。
 */
export async function issueExtensionToken(opts: {
  name: string;
  scopes?: unknown;
  ttlDays?: number;
  createdById?: string | null;
}): Promise<{ token: string; id: string; scopes: ExtensionScope[]; expiresAt: Date }> {
  const name = String(opts.name || "").trim().slice(0, 60);
  if (!name) throw new Error("issueExtensionToken: 缺少 name (给这个令牌起个名字, 便于日后识别与吊销)");

  const ttl = Math.min(Math.max(Number(opts.ttlDays ?? DEFAULT_TOKEN_TTL_DAYS) || DEFAULT_TOKEN_TTL_DAYS, 1), MAX_TOKEN_TTL_DAYS);
  const scopes = normalizeScopes(opts.scopes);
  const token = generateToken();

  const row = await prisma.extensionToken.create({
    data: {
      name,
      tokenHash: hashToken(token),
      scopes: scopes.join(","),
      expiresAt: new Date(Date.now() + ttl * 24 * 3600 * 1000),
      createdById: opts.createdById ?? null,
    },
  });

  return { token, id: row.id, scopes, expiresAt: row.expiresAt };
}

export interface VerifiedExtensionToken {
  id: string;
  name: string;
  scopes: ExtensionScope[];
}

/**
 * 校验一枚扩展令牌。
 * 失败一律返回 null (fail-closed): 不解释"为什么失败", 免得泄露信息。
 */
export async function verifyExtensionToken(raw: string | null | undefined): Promise<VerifiedExtensionToken | null> {
  if (!raw || typeof raw !== "string") return null;
  if (!raw.startsWith(TOKEN_PREFIX)) return null;
  const hash = hashToken(raw);

  const row = await prisma.extensionToken.findUnique({ where: { tokenHash: hash } });
  if (!row) return null;
  if (row.revokedAt) return null;
  if (row.expiresAt.getTime() <= Date.now()) return null;

  // 顺带记录使用时间 (fire-and-forget, 失败不影响鉴权)
  prisma.extensionToken
    .update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
    .catch(() => {});

  return { id: row.id, name: row.name, scopes: normalizeScopes(row.scopes) };
}

/** 从请求头里取出扩展令牌 (Authorization: Bearer aiext_xxx) */
export function extractBearer(req: { headers: { get(name: string): string | null } }): string | null {
  const h = req.headers.get("authorization") || req.headers.get("Authorization");
  if (!h) return null;
  const m = /^Bearer\s+(.+)$/i.exec(h.trim());
  const v = m ? m[1].trim() : null;
  return v && v.startsWith(TOKEN_PREFIX) ? v : null;
}

/** 纯函数: 判断 scope 是否被授予 (供性质测试) */
export function hasScope(granted: string[] | null | undefined, need: ExtensionScope): boolean {
  return Array.isArray(granted) && granted.includes(need);
}

/** 纯函数: 恒定时间比较两个 token hash (供性质测试) */
export function equalHash(a: string, b: string): boolean {
  return safeEqualHex(a, b);
}
