// AI Hunter · 问题反馈的客户端诊断工具 (2026-12-30, 参考 DS Bot 问题反馈)
//
// 用途: /settings/feedback「问题反馈」页用
//   1) 记录浏览器端的最近错误 (页面脚本错误 + 失败/报错的接口请求), 存在 sessionStorage, 最多 20 条
//   2) 脱敏 (手机号 / 邮箱 / 用户目录 / API Key / Bearer 令牌 / URL 里的 token 参数)
//   3) 生成「诊断信息」markdown (版本 / 构建 / 运行方式 / 页面 / 浏览器 / 语言 / 时区 / 最近错误)
//   4) 生成 GitHub 新建 issue 的 URL (bug.yml 模板, 预填 title / version / what / logs)
//      — 超长时回退为「事实 + 已复制到剪贴板」的短版, 由调用方把完整诊断信息写入剪贴板
//
// 设计原则:
//   - 不发送任何数据: 只有用户点「在 GitHub 上报告」时, 浏览器自己打开 GitHub 新建 issue 页
//   - 不记录请求体 / 响应体原文: 接口失败只记 HTTP 状态 + 错误码 + 错误消息 (已截断)
//   - 只在客户端生效 (typeof window 守卫), 服务端渲染时不报错

export type ClientErrorEntry = {
  time: number;
  level: "error" | "warn";
  source: "page" | "api";
  text: string;
  /** 接口错误: 请求方法与路径, 如 POST /api/fcg-recommend */
  where?: string;
  /** 错误码 (接口返回的 error 字段 / HTTP 状态) */
  code?: string;
};

export const FEEDBACK_REPO = "zuoyiyouyou/ai-hunter-mvp";
export const FEEDBACK_ISSUE_TEMPLATE = "bug.yml";
export const FEEDBACK_ISSUE_BASE = `https://github.com/${FEEDBACK_REPO}/issues/new`;

const STORAGE_KEY = "aih-client-errors";
export const MAX_CLIENT_ERRORS = 20;
const MAX_TEXT = 280;
const MAX_CODE = 40;
const REPORT_ENTRIES = 8;
export const WHAT_MAX = 2000;
/** GitHub 新建 issue 的 URL 长度上限 (超过就只带事实, 其余放剪贴板) */
export const ISSUE_URL_LIMIT = 7000;

export const PASTE_NOTE = "AI Hunter 已把完整诊断信息复制到剪贴板，请粘贴到本段末尾。";

// ============== 脱敏 ==============

export function redactSensitive(input: string): string {
  let s = String(input ?? "");
  // 手机号 (大陆 11 位)
  s = s.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[手机号]");
  // 邮箱
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[邮箱]");
  // API Key / Bearer 令牌
  s = s.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, "[密钥]");
  s = s.replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[令牌]");
  // URL 里的敏感 query 参数 (token / key / secret / password ...)
  s = s.replace(/([?&](?:token|key|secret|signature|sig|password|pwd|code)=)[^&#\s]+/gi, "$1[已隐藏]");
  // 用户目录
  s = s.replace(/\/Users\/[^\s"'<>]+/g, "/Users/[用户目录]");
  s = s.replace(/\/home\/[^\s"'<>]+/g, "/home/[用户目录]");
  s = s.replace(/[A-Za-z]:\\Users\\[^\s"'<>]+/g, "[用户目录]");
  return s;
}

// ============== 客户端错误记录 (环形缓冲) ==============

let cache: ClientErrorEntry[] | null = null;
let installed = false;

function isValidEntry(x: any): x is ClientErrorEntry {
  return !!x && typeof x.time === "number" && typeof x.text === "string" && (x.source === "page" || x.source === "api");
}

function loadErrors(): ClientErrorEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(isValidEntry) : [];
  } catch {
    return [];
  }
}

function persist(list: ClientErrorEntry[]): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // 隐私模式 / 配额满: 只保留内存副本
  }
}

export function getClientErrors(): ClientErrorEntry[] {
  if (typeof window === "undefined") return [];
  if (cache === null) cache = loadErrors();
  return cache;
}

export function recordClientError(entry: {
  source: "page" | "api";
  text: string;
  level?: "error" | "warn";
  where?: string;
  code?: string;
}): void {
  if (typeof window === "undefined") return;
  const list = getClientErrors();
  const text = redactSensitive(entry.text || "").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  if (!text) return;
  const next: ClientErrorEntry = {
    time: Date.now(),
    level: entry.level || "error",
    source: entry.source,
    text,
  };
  if (entry.where) next.where = entry.where.slice(0, 120);
  if (entry.code) next.code = String(entry.code).slice(0, MAX_CODE);
  list.push(next);
  while (list.length > MAX_CLIENT_ERRORS) list.shift();
  persist(list);
}

export function clearClientErrors(): void {
  cache = [];
  if (typeof window !== "undefined") {
    try {
      window.sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

// ============== 全局错误采集 (AppShell 挂载一次) ==============

function apiWhere(input: any, init?: any): string {
  try {
    const url = typeof input === "string" ? input : input?.url || "";
    const method = (init?.method || input?.method || "GET").toUpperCase();
    const path = url.startsWith("http") ? new URL(url).pathname : String(url).split("?")[0];
    return `${method} ${path}`;
  } catch {
    return "API";
  }
}

export function installErrorCapture(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (e) => {
    const msg = (e as ErrorEvent)?.message || "页面脚本错误";
    recordClientError({ source: "page", text: msg });
  });

  window.addEventListener("unhandledrejection", (e) => {
    const r = (e as PromiseRejectionEvent)?.reason;
    const text = r instanceof Error ? `${r.name}: ${r.message}` : String(r ?? "未处理的 Promise 异常");
    recordClientError({ source: "page", text });
  });

  // 接口失败 (4xx/5xx) 记 HTTP 状态 + 错误码 + 错误消息; 不动请求本身, 不影响任何调用方
  try {
    const origFetch = window.fetch.bind(window);
    const wrapped = async (input: any, init?: any) => {
      const res = await origFetch(input, init);
      if (res && res.ok === false) {
        const where = apiWhere(input, init);
        const status = res.status;
        // 轮询/健康检查类的 404/401 噪声不记 (对反馈没价值)
        try {
          const ct = res.headers.get("content-type") || "";
          if (ct.includes("application/json")) {
            res
              .clone()
              .json()
              .then((j: any) => {
                const errCode = j?.error ? String(j.error) : `HTTP_${status}`;
                const msg = j?.message ? String(j.message) : "请求失败";
                recordClientError({
                  source: "api",
                  text: `${where} · HTTP ${status} · ${msg}`,
                  where,
                  code: errCode,
                  level: status >= 500 ? "error" : "warn",
                });
              })
              .catch(() => {
                recordClientError({ source: "api", text: `${where} · HTTP ${status}`, where, code: `HTTP_${status}`, level: status >= 500 ? "error" : "warn" });
              });
          } else {
            recordClientError({ source: "api", text: `${where} · HTTP ${status}`, where, code: `HTTP_${status}`, level: status >= 500 ? "error" : "warn" });
          }
        } catch {
          // ignore
        }
      }
      return res;
    };
    (window as any).fetch = wrapped;
  } catch {
    // 某些环境 fetch 不可改写: 忽略, 页面错误仍会记
  }
}

/** 仅测试用: 重置安装标记 (重新挂监听) */
export function __resetForTest(): void {
  installed = false;
  cache = null;
}

// ============== 诊断信息 (markdown) ==============

export function formatErrorLine(e: ClientErrorEntry): string {
  const d = new Date(e.time);
  const clock = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
  const src = e.source === "api" ? "接口" : "页面";
  const code = e.code ? ` [${e.code}]` : "";
  return `${clock} [${src}]${code} ${e.text}`;
}

let healthCache: { version: string; buildId: string } | null = null;

async function readHealth(): Promise<{ version: string; buildId: string }> {
  if (healthCache) return healthCache;
  try {
    const r = await fetch("/api/health", { credentials: "same-origin" });
    if (r.ok) {
      const j = await r.json();
      healthCache = { version: String(j?.version || ""), buildId: String(j?.buildId || "") };
      return healthCache;
    }
  } catch {
    // 拿不到就留空
  }
  return { version: "", buildId: "" };
}

export function __resetHealthCacheForTest(): void {
  healthCache = null;
}

/** 取当前应用版本（/api/health 返回的 version; 拿不到返回空串） */
export async function readAppVersion(): Promise<string> {
  const h = await readHealth();
  return h.version || "";
}

export async function buildDiagnosticsMarkdown(path?: string): Promise<string> {
  const health = await readHealth();
  const nav: any = typeof navigator !== "undefined" ? navigator : {};
  const loc: any = typeof location !== "undefined" ? location : {};
  const win: any = typeof window !== "undefined" ? window : {};
  const host = loc.hostname || "";
  const isLocal = host === "127.0.0.1" || host === "localhost" || host === "::1";
  const surface = isLocal ? `本机（${host}）` : `服务部署（${host}）`;
  const route = path || loc.pathname || "";
  let tz = "";
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    // ignore
  }
  const screenStr = win.screen ? `${win.screen.width}x${win.screen.height}${win.devicePixelRatio ? ` @${win.devicePixelRatio}x` : ""}` : "";

  const row = (label: string, value: string) => (value ? `| ${label} | ${String(value).replace(/\|/g, "\\|")} |` : null);
  const lines = [
    "| | |",
    "|---|---|",
    row("版本", health.version || "未知"),
    row("构建", health.buildId),
    row("运行方式", surface),
    row("页面", route),
    row("浏览器", redactSensitive(String(nav.userAgent || ""))),
    row("语言", String(nav.language || "")),
    row("时区", tz),
    row("屏幕", screenStr),
  ].filter(Boolean) as string[];

  const errors = getClientErrors().slice(-REPORT_ENTRIES);
  const out = [...lines, ""];
  out.push(errors.length === 0 ? "最近没有记录到错误。" : `最近错误（最近 ${errors.length} 条，共 ${getClientErrors().length} 条）:`);
  if (errors.length > 0) {
    out.push("```");
    for (const e of errors) out.push(formatErrorLine(e));
    out.push("```");
  }
  return out.join("\n");
}

/** 第一段事实 (不含最近错误) —— URL 太长时只带这一段 */
function factsOnly(diagnostics: string): string {
  const idx = diagnostics.indexOf("\n\n");
  return idx >= 0 ? diagnostics.slice(0, idx) : diagnostics;
}

export function buildIssueUrl(opts: { what: string; diagnostics: string; version?: string }): { url: string; inline: boolean } {
  const text = String(opts.what || "").trim().slice(0, WHAT_MAX);
  const title = text.split("\n")[0].slice(0, 80);
  const versionText = opts.version || "";

  const build = (logs: string) => {
    const p = new URLSearchParams();
    p.set("template", FEEDBACK_ISSUE_TEMPLATE);
    if (title) p.set("title", title);
    if (versionText) p.set("version", versionText);
    if (text) p.set("what", text);
    p.set("logs", logs);
    return `${FEEDBACK_ISSUE_BASE}?${p.toString()}`;
  };

  const full = build(opts.diagnostics);
  if (full.length <= ISSUE_URL_LIMIT) return { url: full, inline: true };
  const shortLogs = `${factsOnly(opts.diagnostics)}\n\n${PASTE_NOTE}`;
  const short = build(shortLogs);
  if (short.length <= ISSUE_URL_LIMIT) return { url: short, inline: false };
  return { url: build(PASTE_NOTE), inline: false };
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through
  }
  return false;
}
