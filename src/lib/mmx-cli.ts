// AI Hunter · MMX-CLI 统一 wrapper (M5-1 寻源 + 后续 OCR 复用)
//
// mmx-cli 是 MiniMax 官方出的全模态 CLI 工具, 2026/4/9 发布
// - GitHub: github.com/MiniMax-AI/cli
// - 7 大能力: text / image / video / speech / music / vision / search
// - Agent 友好: stdout 干净 JSON, 语义化 Exit Code, --async 异步
// - 鉴权: ~/.mmx/config.json (API key 或 OAuth, 跟 MiniMax Token Plan 配额)
//
// 集成策略:
//   - 不调 mmx text (重复, 已有 pi-agent-core Agent)
//   - 当前只接 2 个能力: search (M5-1 寻源) + vision (Phase 3 OCR)
//   - 未来可接 image / speech / video / music (维护者拍板)
//
// 设计 (跟 D-101 实战铁律一致):
//   - 用 child_process.execFileSync 调 mmx 二进制 (不是 npx, 避免 npx 网络抖动)
//   - 全部带 --output json + --quiet (Agent 友好输出, 拿 stdout JSON 即可)
//   - 错误降级: 抛 MmxError 带 Exit Code + stderr 摘要, 上层 try/catch 兜底
//   - 跟 D-12 阶段 4 兼容: handleApiError 5xx 兜底
//   - 跟 D-108 兼容: e2e 走 readFileSync + 正则 (跳过 child_process)
//
// 维护者 8/19 15:10 拍板:
//   - Phase 1: M5-1 寻源接 mmx search (当前 PR)
//   - Phase 2: 飞书语音播报 (跳过, 不做)
//   - Phase 3: 简历脱敏 v0.5 OCR 接 mmx vision (排队中, 看完 Phase 1 数据再定)

import { execFileSync } from "node:child_process";

// ============== 类型 ==============

/** mmx search 返的单个 organic 结果 */
export interface MmxSearchResult {
  title: string;
  link: string;
  snippet: string;
  date?: string;
}

/** mmx search 完整响应 (跟 --output json 格式一致) */
export interface MmxSearchResponse {
  organic: MmxSearchResult[];
  // 后续 mmx 升级可能加: knowledgeGraph / relatedSearches / answerBox 等
  [key: string]: any;
}

/** mmx vision describe 返的描述 (跟 --output json 格式一致)
 * 实战 (D-110): mmx 1.0.16 实跑返 {content, base_resp}, content 才是 OCR 文字
 */
export interface MmxVisionResponse {
  content: string;
  base_resp?: { status_code: number; status_msg: string };
  // 后续可能加: usage / model 等
  [key: string]: any;
}

/** mmx-cli 错误 (语义化 Exit Code, 跟 mmx 内部设计一致) */
export class MmxError extends Error {
  code: string;
  exitCode: number;
  stderr: string;
  constructor(code: string, message: string, exitCode: number, stderr: string) {
    super(message);
    this.name = "MmxError";
    this.code = code;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

// ============== 内部 helper ==============

/**
 * 清空 AI Hunter 内部 LLM env (避免跟 mmx 的 MiniMax 平台 endpoint 冲突)
 * - 实战 (D-109): AI Hunter 用 api.minimax.chat/v1 (M3 LLM), mmx 用 api.minimax.io / api.minimaxi.com
 *   - 不清会导致 mmx 调错 endpoint 返 404
 */
function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.MINIMAX_BASE_URL;
  delete env.MINIMAX_API_KEY_PRIMARY;
  delete env.MINIMAX_API_KEY_SECONDARY;
  delete env.MINIMAX_API_KEY;
  delete env.MINIMAX_MODEL;
  delete env.MINIMAX_QUOTA_ALERT_PERCENT;
  return env;
}

/**
 * 调 mmx 命令, 拿 stdout JSON 解析
 * - 必带 --output json + --quiet (Agent 友好)
 * - Exit Code 非 0 抛 MmxError (语义化错误, 上层 try/catch)
 * - 5xx 兜底走 D-12 阶段 4 handleApiError
 */
function runMmxJson<T = any>(args: string[], timeoutMs: number = 30000): T {
  let stdout: string;
  let stderr: string;
  let exitCode: number;

  try {
    stdout = execFileSync("mmx", args, {
      timeout: timeoutMs,
      encoding: "utf-8",
      maxBuffer: 10 * 1024 * 1024, // 10MB 上限
      stdio: ["ignore", "pipe", "pipe"],
      env: cleanEnv(), // 隔离 AI Hunter LLM env (D-109 实战铁律)
    });
    stderr = "";
    exitCode = 0;
  } catch (e: any) {
    // child_process.execFileSync 失败: 包含 stdout / stderr / status
    stdout = e.stdout?.toString() || "";
    stderr = e.stderr?.toString() || "";
    exitCode = e.status ?? -1;

    // 语义化错误码 (跟 mmx 内部 Exit Code 约定)
    let code = "mmx_exec_failed";
    if (exitCode === 2) code = "mmx_invalid_args";
    else if (exitCode === 3) code = "mmx_auth_failed";
    else if (exitCode === 4) code = "mmx_rate_limited";
    else if (exitCode === 5) code = "mmx_timeout";
    else if (exitCode === 6) code = "mmx_network";
    else if (exitCode === 127) code = "mmx_not_installed";

    throw new MmxError(
      code,
      `mmx ${args[0]} 失败: ${e.message?.slice(0, 200)}`,
      exitCode,
      stderr.slice(0, 500),
    );
  }

  // 解析 stdout JSON
  try {
    return JSON.parse(stdout) as T;
  } catch (e: any) {
    throw new MmxError(
      "mmx_invalid_json",
      `mmx ${args[0]} 返非 JSON: ${stdout.slice(0, 200)}`,
      exitCode,
      stderr.slice(0, 500),
    );
  }
}

// ============== 7 大能力 wrapper ==============

/**
 * mmx search - 网页搜索 (M5-1 寻源核心)
 * @param query 搜索关键词 (例: "字节跳动 P7 架构师 北京")
 * @param options.limit 返回条数, 默认 10
 * @returns MmxSearchResponse (organic 数组)
 */
export async function mmxSearch(
  query: string,
  options: { limit?: number; timeoutMs?: number } = {},
): Promise<MmxSearchResponse> {
  if (!query || typeof query !== "string") {
    throw new MmxError("mmx_invalid_args", "query 必填 (string)", 2, "");
  }

  const limit = options.limit ?? 10;
  // mmx search query 子命令只接 --q (不接受 --limit, 不接受 --quiet 中文 query 触发 404)
  // 注: mmx search 没 limit 参数, 走 client 侧 slice
  const args = ["search", "query", "--q", query, "--output", "json"];

  const response = await runMmxJson<MmxSearchResponse>(args, options.timeoutMs ?? 30000);
  // client 侧 slice (因为 mmx 不支持 --limit)
  if (response.organic && response.organic.length > limit) {
    response.organic = response.organic.slice(0, limit);
  }
  return response;
}

/**
 * mmx vision describe - 图片理解 (Phase 3 OCR 核心)
 * @param imagePathOrUrl 本地路径或 URL
 * @param prompt 提问 (例: "提取这张图片的所有文字内容")
 * @param options.timeoutMs
 * @returns MmxVisionResponse (content 字段含 OCR 文字)
 */
export async function mmxVisionDescribe(
  imagePathOrUrl: string,
  prompt: string = "Describe the image.",
  options: { timeoutMs?: number } = {},
): Promise<MmxVisionResponse> {
  if (!imagePathOrUrl || typeof imagePathOrUrl !== "string") {
    throw new MmxError("mmx_invalid_args", "imagePathOrUrl 必填 (string)", 2, "");
  }

  const args = [
    "vision", "describe",
    "--image", imagePathOrUrl,
    "--prompt", prompt,
    "--output", "json",
  ];

  return runMmxJson<MmxVisionResponse>(args, options.timeoutMs ?? 60000);
}

/** mmx file upload 返的 file_id + url */
export interface MmxFileUploadResponse {
  file_id?: string;
  id?: string;
  url?: string;
  bytes?: number;
  purpose?: string;
  [key: string]: any;
}

/**
 * mmx file upload - 上传文件到 MiniMax 存储 (用于 base64 OCR 等场景)
 * @param filePath 本地文件路径
 * @param options.purpose 文件用途 (默认 "vision")
 * @param options.timeoutMs
 * @returns MmxFileUploadResponse (含 file_id)
 */
export async function mmxFileUpload(
  filePath: string,
  options: { purpose?: string; timeoutMs?: number } = {},
): Promise<MmxFileUploadResponse> {
  if (!filePath || typeof filePath !== "string") {
    throw new MmxError("mmx_invalid_args", "filePath 必填 (string)", 2, "");
  }

  const purpose = options.purpose ?? "vision";
  const args = [
    "file", "upload",
    "--file", filePath,
    "--purpose", purpose,
    "--output", "json",
  ];

  return runMmxJson<MmxFileUploadResponse>(args, options.timeoutMs ?? 30000);
}

// ============== 鉴权检查 ==============

/**
 * 检查 mmx 是否已 auth (D-101 实战: 启动时调一次, 失败不阻塞但给警告)
 * 实战: `mmx auth status --output json` 返认证信息
 */
export interface MmxAuthStatus {
  authenticated: boolean;
  region?: "global" | "cn";
  method?: "api_key" | "oauth";
  user?: string;
  error?: string;
}

export function mmxAuthStatus(): MmxAuthStatus {
  try {
    const result = runMmxJson<any>(["auth", "status", "--output", "json", "--quiet"], 5000);
    return {
      authenticated: true,
      region: result.region,
      method: result.method,
      user: result.user || result.email,
    };
  } catch (e: any) {
    if (e instanceof MmxError && e.code === "mmx_auth_failed") {
      return { authenticated: false, error: e.message };
    }
    return { authenticated: false, error: e.message || String(e) };
  }
}

/**
 * mmx quota - 看配额余额 (维护者拍板用, 避免超额)
 */
export interface MmxQuota {
  plan?: string;
  remaining?: number;
  total?: number;
  resetAt?: string;
  [key: string]: any;
}

export function mmxQuota(): MmxQuota {
  try {
    return runMmxJson<MmxQuota>(["quota", "show", "--output", "json", "--quiet"], 5000);
  } catch (e: any) {
    return { error: e.message || String(e) };
  }
}
