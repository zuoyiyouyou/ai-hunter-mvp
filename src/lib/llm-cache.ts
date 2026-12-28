// AI Hunter · LLM 结果缓存 (2026-12-10)
//
// ============== 为什么做这个 ==============
//
// 实测基线 (2026-12-10, lh 本机):
//   简历解析      ~75s   (调 1 次 M3.1-Flash, 速率 91~125 tok/s)
//   AI 推荐报告   ~29.8s (completion ~4500 token)
// 而页面渲染只要 8ms —— 也就是说**这个系统 99.9% 的用户等待都在等 LLM**。
//
// 「100x faster」在单次调用上做不到: 9000 token 的报告, 按 125 tok/s 的上限也要 72s。
// 但**重复调用**可以做到 100x —— 甚至 10000x:
//   同一份简历反复解析 (顾问重复上传、批量导入、重复点「重新解析」)
//   同一个 (候选人 × 项目) 反复生成报告 (换句话说、重新生成、发给不同人)
// 这些在真实使用里非常常见, 而每次都是白烧一次完整 LLM 调用。
//
// 命中缓存后: 75s → ~10ms (读一个本地文件), 29.8s → ~10ms。
// 而且省下的是**真金白银的 token** —— Token Plan 额度池本来就撞过 3 次 429。
//
// ============== 设计取舍 ==============
//
// 1) 为什么用文件缓存而不是 prisma 表?
//    加表 = 改 schema = 走 schema-deploy.sh 四道护栏 + 生产演练, 风险和耗时都大得多。
//    文件缓存零 schema 变更、零迁移, 出问题删目录即可。
//
// 2) 为什么不放内存?
//    生产是 `next start` 单进程, 内存缓存重启即失, 且多副本部署时不共享。
//    文件缓存在单实例下更简单, 且重启后仍然有效 (这正是"重复上传同一份简历"想要的)。
//
// 3) 缓存失效靠什么?
//    key = sha256(namespace + version + 输入各部分)。version 是**手写常量**,
//    改 prompt 或换模型时**必须**手动 bump —— 否则会命中旧缓存, 看到"改了怎么没变"。
//    这一点写在这里, 也写在调用点旁边。
//
// 4) 并发击穿怎么办?
//    同一个 key 同时到达时, 只有第一个真的去调 LLM, 其余等它的 Promise。
//    (in-flight Map, 单进程内有效 —— 生产就是单进程)
//
// 5) 什么不缓存?
//    只缓存**成功**的结果。失败 (含 429 额度耗尽) 每次都重试, 不落盘。
//
// ============== 安全 ==============
//
// 缓存内容含简历原文 (PII)。目录 700 / 文件 600。
// 全局关闭开关: LLM_CACHE_DISABLED=1

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

// ============== 配置 ==============

const CACHE_DIR =
  process.env.LLM_CACHE_DIR || path.join(process.cwd(), ".cache", "llm");

/** 缓存总量上限 (字节)。超了按创建时间删最老的。 */
const MAX_TOTAL_BYTES = Number(process.env.LLM_CACHE_MAX_BYTES || 200 * 1024 * 1024);

/** 每写入 N 次, 顺手做一次过期清理 + 容量检查 */
const CLEANUP_EVERY = 50;

let writeCount = 0;

// ============== key 计算 ==============

/**
 * 算缓存 key。
 * @param namespace 业务域, 如 "resume-parse" / "fcg-report"
 * @param version  版本号 —— **改 prompt 或换模型时必须 bump**
 * @param parts     决定结果的输入各部分
 */
export function llmCacheKey(
  namespace: string,
  version: string,
  parts: (string | number | null | undefined)[],
): string {
  const h = createHash("sha256");
  h.update(namespace);
  h.update("\u0000");
  h.update(version);
  h.update("\u0000");
  for (const p of parts) {
    h.update(p === null || p === undefined ? "\u0001" : String(p));
    h.update("\u0000");
  }
  return h.digest("hex").slice(0, 40);
}
// ============== 读写 ==============

interface CacheEnvelope<T> {
  key: string;
  namespace: string;
  version: string;
  createdAt: number;
  expiresAt: number;
  value: T;
}

function cacheFile(key: string): string {
  return path.join(CACHE_DIR, `${key}.json`);
}

function ensureDir(): boolean {
  try {
    if (!fs.existsSync(CACHE_DIR)) {
      fs.mkdirSync(CACHE_DIR, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(CACHE_DIR, 0o700);
      } catch {
        /* 权限收紧失败不致命 */
      }
    }
    return true;
  } catch {
    return false;
  }
}

function readCache<T>(key: string): T | null {
  try {
    const f = cacheFile(key);
    if (!fs.existsSync(f)) return null;
    const env = JSON.parse(fs.readFileSync(f, "utf8")) as CacheEnvelope<T>;
    if (!env || typeof env.expiresAt !== "number") return null;
    if (Date.now() > env.expiresAt) {
      // 过期即删
      try {
        fs.unlinkSync(f);
      } catch {
        /* ignore */
      }
      return null;
    }
    return env.value;
  } catch {
    // 坏文件直接当未命中, 并清掉
    try {
      fs.unlinkSync(cacheFile(key));
    } catch {
      /* ignore */
    }
    return null;
  }
}

function writeCache<T>(
  key: string,
  namespace: string,
  version: string,
  ttlMs: number,
  value: T,
): void {
  if (!ensureDir()) return;
  const env: CacheEnvelope<T> = {
    key,
    namespace,
    version,
    createdAt: Date.now(),
    expiresAt: Date.now() + ttlMs,
    value,
  };
  const f = cacheFile(key);
  const tmp = `${f}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(env), { mode: 0o600 });
    fs.renameSync(tmp, f); // 原子替换, 避免读到半截文件
    try {
      fs.chmodSync(f, 0o600);
    } catch {
      /* ignore */
    }
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  }

  writeCount++;
  if (writeCount % CLEANUP_EVERY === 0) pruneCache();
}

/** 清理过期文件 + 容量控制 (超出上限按最老删) */
export function pruneCache(): { removed: number; bytes: number } {
  let removed = 0;
  let bytes = 0;
  let entries: { file: string; createdAt: number; size: number }[] = [];
  try {
    if (!fs.existsSync(CACHE_DIR)) return { removed, bytes };
    for (const f of fs.readdirSync(CACHE_DIR)) {
      if (!f.endsWith(".json")) continue;
      const full = path.join(CACHE_DIR, f);
      try {
        const st = fs.statSync(full);
        const env = JSON.parse(fs.readFileSync(full, "utf8")) as CacheEnvelope<unknown>;
        if (Date.now() > env.expiresAt) {
          fs.unlinkSync(full);
          removed++;
          continue;
        }
        entries.push({ file: full, createdAt: env.createdAt || st.mtimeMs, size: st.size });
        bytes += st.size;
      } catch {
        try {
          fs.unlinkSync(full);
          removed++;
        } catch {
          /* ignore */
        }
      }
    }
    if (bytes > MAX_TOTAL_BYTES) {
      entries.sort((a, b) => a.createdAt - b.createdAt);
      for (const e of entries) {
        if (bytes <= MAX_TOTAL_BYTES) break;
        try {
          fs.unlinkSync(e.file);
          bytes -= e.size;
          removed++;
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  return { removed, bytes };
}

// ============== in-flight 去重 ==============

const inflight = new Map<string, Promise<unknown>>();

// ============== 对外接口 ==============

export interface LlmCacheOptions<T> {
  namespace: string;
  version: string;
  /**
   * **本次调用实际用的模型名** —— 必填, 且必须进 key。
   *
   * 为什么必填 (2026-12-10): 一旦接第二个 LLM 供给源 (magpie 的
   * `workbuddy/deepseek-v4.1-flash` / `minimax-cn-2/MiniMax-M3.1-Flash` 等),
   * 同一个 namespace + 同一份输入, 不同模型会产出**不同**结果 ——
   * 而缓存 key 若不含模型, A 模型的结果会被当成 B 模型的结果返回。
   *   那种错不会报错, 只会让输出静默地不对。
   * 所以: 模型名进 key, 而且这里强制必填, 不给"忘了填"留口子。
   */
  model: string;
  keyParts: (string | number | null | undefined)[];
  ttlMs: number;
  produce: () => Promise<T>;
  /**
   * 跳过**读**缓存 (但仍会写入)。
   *
   * 用途: 「重新生成」按钮的语义是"再来一版", 如果命中缓存它会变成空操作。
   *   所以显式的"重新生成"走 noCache —— 既保住语义, 又让普通调用享受缓存。
   */
  noCache?: boolean;
}

export interface LlmCacheResult<T> {
  value: T;
  cached: boolean;
  elapsedMs: number;
}

/**
 * 带缓存地跑一个 LLM 调用。
 *
 * - 命中 ⇒ 直接返回落盘的结果 (不调 LLM)
 * - 未命中 ⇒ 调 producer, 成功后落盘
 * - 同 key 并发 ⇒ 只有第一个真的调 LLM, 其余等它 (避免击穿)
 */
export async function withLlmCache<T>(opts: LlmCacheOptions<T>): Promise<LlmCacheResult<T>> {
  const t0 = Date.now();
  const disabled = process.env.LLM_CACHE_DISABLED === "1";

  if (disabled) {
    const value = await opts.produce();
    return { value, cached: false, elapsedMs: Date.now() - t0 };
  }

  const key = llmCacheKey(opts.namespace, opts.version, [opts.model, ...opts.keyParts]);

  if (!opts.noCache) {
    const hit = readCache<T>(key);
    if (hit !== null && hit !== undefined) {
      return { value: hit, cached: true, elapsedMs: Date.now() - t0 };
    }
  }

  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) {
    const value = await existing;
    return { value, cached: true, elapsedMs: Date.now() - t0 };
  }

  const p = (async () => {
    const value = await opts.produce();
    // 只缓存成功结果
    writeCache(key, opts.namespace, opts.version, opts.ttlMs, value);
    return value;
  })();

  inflight.set(key, p);
  try {
    const value = await p;
    return { value, cached: false, elapsedMs: Date.now() - t0 };
  } finally {
    inflight.delete(key);
  }
}

/** 缓存统计 (给运维看) */
export function llmCacheStats(): { dir: string; files: number; bytes: number } {
  let files = 0;
  let bytes = 0;
  try {
    if (fs.existsSync(CACHE_DIR)) {
      for (const f of fs.readdirSync(CACHE_DIR)) {
        if (!f.endsWith(".json")) continue;
        files++;
        try {
          bytes += fs.statSync(path.join(CACHE_DIR, f)).size;
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  return { dir: CACHE_DIR, files, bytes };
}
