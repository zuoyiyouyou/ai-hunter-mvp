// AI Hunter · 飞书通讯录集成 (M2-7 飞书工具集完整版, 2026-08-01)
//
// 范围: 按姓名/邮箱/open_id 解析飞书用户
// 走 飞书 OpenAPI: https://open.feishu.cn/open-apis/contact/v3/
//   - batch get by open_id:  POST /contact/v3/users/batch_get
//   - batch get by email:    POST /contact/v3/users/batch_get
//   - batch get by mobile:   POST /contact/v3/users/batch_get
//   - simple list (by dept): GET  /contact/v3/users?department_id=...
//   - search (飞书花名册, 受限): GET /contact/v3/users/search
//
// 缓存: 进程内 LRU (10min TTL, 容量 500), 减少 API 调用
//
// 鉴权: 复用 feishu-notify.ts 的 tenant_access_token 缓存
//
// 注意:
//   1. contact API 在「飞书花名册」视角是 bot 身份受限的 (只读自己企业的用户)
//   2. by-name 查询需用 "search" 接口, 该接口对 tenant_access_token 权限较严,
//      如果不可用, 走 fallback: 列部门所有用户 + 内存 substring 匹配
//   3. 缓存 key 含查询类型 (name/email/open_id) + value, 避免 name="A" 命中 email="A"
//
// 复用:
//   - src/lib/feishu-notify.ts: getTenantAccessToken (M2-7 抽出来的共享 token)

import { getTenantAccessToken } from "./feishu-notify";

const FEISHU_BASE = "https://open.feishu.cn/open-apis";

function getAppId(): string {
  return process.env.FEISHU_AI_HUNTER_APP_ID || "";
}
function getAppSecret(): string {
  return process.env.FEISHU_AI_HUNTER_APP_SECRET || "";
}

const CACHE_TTL_MS = 10 * 60 * 1000; // 10 min
const CACHE_MAX = 500;

/** 飞书用户 (精简) */
export interface FeishuUser {
  openId: string;
  unionId?: string;
  userId?: string;
  name: string;
  enName?: string;
  email?: string;
  mobile?: string;
  avatarUrl?: string;
  departmentIds?: string[];
  title?: string;
  /** 缓存命中时间 (ms), 调试用 */
  cachedAt?: number;
  raw?: unknown;
}

export type ContactErrorCode =
  | "no_config"
  | "api_error"
  | "not_found"
  | "invalid_args"
  | "unknown";

export interface ContactOkResult<T = unknown> {
  ok: true;
  data: T;
  /** 是否从缓存返回 (调试用) */
  fromCache?: boolean;
}

export interface ContactErrorResult {
  ok: false;
  error: ContactErrorCode;
  code: number;
  message: string;
  details?: unknown;
}

export type ContactResult<T = unknown> = ContactOkResult<T> | ContactErrorResult;

// ============== LRU 缓存 ==============

interface CacheEntry<T = any> {
  value: T;
  expiresAt: number;
  insertedAt: number;
}

class TtlCache {
  private map = new Map<string, CacheEntry>();
  constructor(private readonly ttlMs: number, private readonly max: number) {}

  get<T = any>(key: string): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (e.expiresAt < Date.now()) {
      this.map.delete(key);
      return undefined;
    }
    // LRU: 重新插入到尾部 (Map 保留插入顺序)
    this.map.delete(key);
    this.map.set(key, { ...e, insertedAt: Date.now() });
    return e.value as T;
  }

  set<T = any>(key: string, value: T): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, {
      value,
      expiresAt: Date.now() + this.ttlMs,
      insertedAt: Date.now(),
    });
    if (this.map.size > this.max) {
      // 淘汰最旧 (Map 头部)
      const firstKey = this.map.keys().next().value;
      if (firstKey) this.map.delete(firstKey);
    }
  }

  clear(): void {
    this.map.clear();
  }

  size(): number {
    return this.map.size;
  }

  /** 测试/调试用: 返回当前快照 */
  snapshot(): { size: number; keys: string[] } {
    return { size: this.map.size, keys: Array.from(this.map.keys()) };
  }
}

const userCache = new TtlCache(CACHE_TTL_MS, CACHE_MAX);

export function _resetContactCacheForTest(): void {
  userCache.clear();
}

export function _getContactCacheSnapshot() {
  return userCache.snapshot();
}

// ============== 内部: 通用 fetch ==============

function configMissingResult(): ContactErrorResult {
  return {
    ok: false,
    error: "no_config",
    code: 0,
    message: "[feishu-contact] FEISHU_AI_HUNTER_APP_SECRET 未配置, 跳过调用",
  };
}

function errorResult(
  code: ContactErrorCode,
  apiCode: number,
  message: string,
  details?: unknown,
): ContactErrorResult {
  return { ok: false, error: code, code: apiCode, message, details };
}

interface FeishuApiResponse<T = unknown> {
  code: number;
  msg: string;
  data?: T;
}

async function callFeishuContact<T = unknown>(
  method: "GET" | "POST",
  path: string,
  opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {}
): Promise<FeishuApiResponse<T> | { __error: ContactErrorResult }> {
  if (!getAppSecret()) {
    return { __error: configMissingResult() };
  }
  let token: string;
  try {
    token = await getTenantAccessToken();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    return { __error: errorResult("api_error", 0, `get token failed: ${msg}`) };
  }
  const qs = opts.query
    ? "?" +
      Object.entries(opts.query)
        .filter(([, v]) => v !== undefined && v !== null && v !== "")
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join("&")
    : "";
  const url = `${FEISHU_BASE}${path}${qs}`;

  try {
    const res = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Authorization: `Bearer ${token}`,
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    if (!res.ok) {
      return { __error: errorResult("api_error", res.status, `HTTP ${res.status}`) };
    }
    return (await res.json()) as FeishuApiResponse<T>;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[feishu-contact]", msg);
    return { __error: errorResult("api_error", 0, msg) };
  }
}

// ============== 归一化: 飞书原始 user -> FeishuUser ==============

function normalizeUser(raw: Record<string, any>): FeishuUser {
  return {
    openId: raw.open_id || "",
    unionId: raw.union_id,
    userId: raw.user_id,
    name: raw.name || raw.en_name || "(无名)",
    enName: raw.en_name,
    email: raw.email,
    mobile: raw.mobile,
    avatarUrl: raw.avatar?.avatar_origin || raw.avatar?.avatar_240 || raw.avatar_url,
    departmentIds: raw.department_ids,
    title: raw.job_title || raw.title,
    raw,
  };
}

// ============== 1. getUserByOpenId ==============

/**
 * 按 open_id 反查用户
 * 走 POST /contact/v3/users/batch_get (支持 open_id 数组, 传 1 个即可)
 * @returns 命中返 FeishuUser, 找不到返 {ok:false, error:not_found}
 */
export async function getUserByOpenId(openId: string): Promise<ContactResult<FeishuUser>> {
  if (!openId) {
    return errorResult("invalid_args", 0, "openId 必填");
  }
  const cacheKey = `open:${openId}`;
  const cached = userCache.get<FeishuUser>(cacheKey);
  if (cached) {
    return { ok: true, data: { ...cached, cachedAt: Date.now() }, fromCache: true };
  }

  const resp = await callFeishuContact<{ items?: Array<Record<string, any>> }>(
    "POST",
    "/contact/v3/users/batch_get",
    {
      body: { open_ids: [openId] },
    }
  );

  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    if (resp.code === 99991400) {
      return errorResult("not_found", resp.code, `open_id ${openId} 找不到`);
    }
    return errorResult("api_error", resp.code, `飞书 batch_get 失败: ${resp.msg}`);
  }
  const items = resp.data?.items || [];
  if (!items.length) {
    return errorResult("not_found", resp.code, `open_id ${openId} 找不到`);
  }
  const user = normalizeUser(items[0]);
  if (user.openId) userCache.set(`open:${user.openId}`, user);
  if (user.email) userCache.set(`email:${user.email.toLowerCase()}`, user);
  return { ok: true, data: user };
}

// ============== 2. getUserByEmail ==============

export async function getUserByEmail(email: string): Promise<ContactResult<FeishuUser>> {
  if (!email || !email.includes("@")) {
    return errorResult("invalid_args", 0, "email 非法");
  }
  const key = email.toLowerCase();
  const cacheKey = `email:${key}`;
  const cached = userCache.get<FeishuUser>(cacheKey);
  if (cached) {
    return { ok: true, data: { ...cached, cachedAt: Date.now() }, fromCache: true };
  }

  const resp = await callFeishuContact<{ items?: Array<Record<string, any>> }>(
    "POST",
    "/contact/v3/users/batch_get",
    {
      body: { emails: [key] },
    }
  );

  if ("__error" in resp) return resp.__error;
  if (resp.code !== 0) {
    return errorResult("api_error", resp.code, `飞书 batch_get(email) 失败: ${resp.msg}`);
  }
  const items = resp.data?.items || [];
  if (!items.length) {
    return errorResult("not_found", resp.code, `email ${email} 找不到`);
  }
  const user = normalizeUser(items[0]);
  if (user.openId) userCache.set(`open:${user.openId}`, user);
  if (user.email) userCache.set(`email:${user.email.toLowerCase()}`, user);
  return { ok: true, data: user };
}

// ============== 3. getUserByName (走 search 走不通, fallback 列部门) ==============

/**
 * 按姓名查 open_id
 * 优先级: 缓存 → 飞书 search → 列部门 fallback
 * 注意: search 接口在飞书花名册是 bot 身份, 不一定有权
 */
export async function getUserByName(name: string, opts: { departmentId?: string } = {}): Promise<ContactResult<FeishuUser>> {
  if (!name || name.trim().length < 1) {
    return errorResult("invalid_args", 0, "name 必填");
  }
  const key = name.trim();
  const cacheKey = `name:${key.toLowerCase()}`;
  const cached = userCache.get<FeishuUser>(cacheKey);
  if (cached) {
    return { ok: true, data: { ...cached, cachedAt: Date.now() }, fromCache: true };
  }

  // 1) 优先 search
  const searchResp = await callFeishuContact<{
    items?: Array<Record<string, any>>;
  }>("GET", "/contact/v3/users/search", { query: { query: key, page_size: 10 } });

  if (!("__error" in searchResp) && searchResp.code === 0) {
    const items = searchResp.data?.items || [];
    const match = items.find((u) => (u.name || "").trim() === key) || items[0];
    if (match) {
      const user = normalizeUser(match);
      if (user.openId) userCache.set(`open:${user.openId}`, user);
      userCache.set(cacheKey, user);
      return { ok: true, data: user };
    }
  }

  // 2) fallback: 列指定部门
  const listResp = await callFeishuContact<{
    items?: Array<Record<string, any>>;
  }>("GET", "/contact/v3/users", {
    query: {
      department_id: opts.departmentId || "0", // 0 = 根部门
      page_size: 100,
    },
  });

  if ("__error" in listResp) return listResp.__error;
  if (listResp.code !== 0) {
    return errorResult("api_error", listResp.code, `飞书 list users 失败: ${listResp.msg}`);
  }
  const items = listResp.data?.items || [];
  const match = items.find((u) => (u.name || "").trim() === key);
  if (!match) {
    return errorResult("not_found", 0, `name "${key}" 找不到 (search + list 都未命中)`);
  }
  const user = normalizeUser(match);
  if (user.openId) userCache.set(`open:${user.openId}`, user);
  userCache.set(cacheKey, user);
  return { ok: true, data: user };
}

// ============== 4. batchResolveUsers ==============

/** 批量解析入参 */
export type ContactQuery =
  | { type: "open_id"; value: string }
  | { type: "email"; value: string }
  | { type: "name"; value: string; departmentId?: string };

export interface BatchResolveResult {
  /** 顺序对应 queries (成功) */
  users: Array<FeishuUser | null>;
  /** 顺序对应 queries (失败原因) */
  errors: Array<ContactErrorResult | null>;
  /** 缓存命中次数 */
  cacheHits: number;
}

/**
 * 批量解析 (最多 50 个)
 * - open_id 走 batch_get 一次 (飞书支持批量)
 * - email 走 batch_get 一次
 * - name 逐个查询 (search API 不支持批量 + 缓存降级)
 */
export async function batchResolveUsers(
  queries: ContactQuery[]
): Promise<ContactResult<BatchResolveResult>> {
  if (!Array.isArray(queries) || queries.length === 0) {
    return errorResult("invalid_args", 0, "queries 必填, 非空数组");
  }
  if (queries.length > 50) {
    return errorResult("invalid_args", 0, "单批最多 50 个");
  }
  if (!getAppSecret()) {
    return configMissingResult();
  }

  const users: Array<FeishuUser | null> = new Array(queries.length).fill(null);
  const errors: Array<ContactErrorResult | null> = new Array(queries.length).fill(null);
  let cacheHits = 0;

  // 1) 先按类型分组, open_id 走批量
  const openIdIdx: number[] = [];
  const openIdList: string[] = [];
  const emailIdx: number[] = [];
  const emailList: string[] = [];
  const nameIdx: number[] = [];

  for (let i = 0; i < queries.length; i++) {
    const q = queries[i];
    if (q.type === "open_id") {
      const cached = userCache.get<FeishuUser>(`open:${q.value}`);
      if (cached) {
        users[i] = { ...cached, cachedAt: Date.now() };
        cacheHits++;
      } else {
        openIdIdx.push(i);
        openIdList.push(q.value);
      }
    } else if (q.type === "email") {
      const k = q.value.toLowerCase();
      const cached = userCache.get<FeishuUser>(`email:${k}`);
      if (cached) {
        users[i] = { ...cached, cachedAt: Date.now() };
        cacheHits++;
      } else {
        emailIdx.push(i);
        emailList.push(k);
      }
    } else if (q.type === "name") {
      const k = q.value.toLowerCase();
      const cached = userCache.get<FeishuUser>(`name:${k}`);
      if (cached) {
        users[i] = { ...cached, cachedAt: Date.now() };
        cacheHits++;
      } else {
        nameIdx.push(i);
      }
    } else {
      errors[i] = errorResult("invalid_args", 0, `未知 query.type: ${(q as any).type}`);
    }
  }

  // 2) 批量查 open_id
  if (openIdList.length) {
    const resp = await callFeishuContact<{ items?: Array<Record<string, any>> }>(
      "POST",
      "/contact/v3/users/batch_get",
      { body: { open_ids: openIdList } }
    );
    if ("__error" in resp) {
      // 整批失败: 把错误填到所有 open_id idx
      for (const i of openIdIdx) errors[i] = resp.__error;
    } else if (resp.code !== 0) {
      for (const i of openIdIdx) errors[i] = errorResult("api_error", resp.code, resp.msg);
    } else {
      const items = resp.data?.items || [];
      for (let j = 0; j < openIdIdx.length; j++) {
        const i = openIdIdx[j];
        const item = items.find((u) => u.open_id === openIdList[j]);
        if (item) {
          const u = normalizeUser(item);
          users[i] = u;
          if (u.openId) userCache.set(`open:${u.openId}`, u);
          if (u.email) userCache.set(`email:${u.email.toLowerCase()}`, u);
        } else {
          errors[i] = errorResult("not_found", 0, `open_id ${openIdList[j]} 找不到`);
        }
      }
    }
  }

  // 3) 批量查 email
  if (emailList.length) {
    const resp = await callFeishuContact<{ items?: Array<Record<string, any>> }>(
      "POST",
      "/contact/v3/users/batch_get",
      { body: { emails: emailList } }
    );
    if ("__error" in resp) {
      for (const i of emailIdx) errors[i] = resp.__error;
    } else if (resp.code !== 0) {
      for (const i of emailIdx) errors[i] = errorResult("api_error", resp.code, resp.msg);
    } else {
      const items = resp.data?.items || [];
      for (let j = 0; j < emailIdx.length; j++) {
        const i = emailIdx[j];
        const item = items.find((u) => (u.email || "").toLowerCase() === emailList[j]);
        if (item) {
          const u = normalizeUser(item);
          users[i] = u;
          if (u.openId) userCache.set(`open:${u.openId}`, u);
          if (u.email) userCache.set(`email:${u.email.toLowerCase()}`, u);
        } else {
          errors[i] = errorResult("not_found", 0, `email ${emailList[j]} 找不到`);
        }
      }
    }
  }

  // 4) name 逐个 (缓存 + 串行查, 数量大时调高并发可能撞 rate limit, 这里保守 1)
  for (const i of nameIdx) {
    const q = queries[i] as Extract<ContactQuery, { type: "name" }>;
    const result = await getUserByName(q.value, { departmentId: q.departmentId });
    if (result.ok) {
      users[i] = result.data;
      if (result.fromCache) cacheHits++;
    } else {
      errors[i] = result;
    }
  }

  return { ok: true, data: { users, errors, cacheHits } };
}

// ============== 配置自检 ==============

export function getContactConfig() {
  return {
    appId: getAppId(),
    hasSecret: Boolean(getAppSecret()),
    cacheTtlMs: CACHE_TTL_MS,
    cacheMax: CACHE_MAX,
    cacheSize: userCache.size(),
  };
}
