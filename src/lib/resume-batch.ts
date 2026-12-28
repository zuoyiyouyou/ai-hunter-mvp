// AI Hunter · 简历批量导入的作业管理 (2026-12-11)
//
// 为什么需要 (维护者 12-11): 「现在简历录入不支持批量录入吗, 比如一批 PDF 一起录入」
//   原来一次只能拖一份, 一份要跑 3 轮 LLM (~75s), 20 份串行 = 半小时 ⇒ 必须并发 + 异步。
//
// 设计要点:
//   1. **后端只做「抽文本 + 解析 + 查重」** (纯读)。
//      入库仍由前端逐条调 /api/extension/ingest (已上线并验证过的写入路径) ——
//      这样批量功能不碰核心写入逻辑, 风险最低; 同时守住"写操作必须由人点"这条铁律。
//   2. 作业状态放**进程内 Map** (跟现有 loginFailBuckets / 各处限速的做法一致;
//      生产是单进程 next start, 所以状态是共享的)。
//   3. 解析走 **regex 优先**: 先正则, 置信度 < 0.7 才 fallback LLM ——
//      与单份录入 (默认 mode=auto) 和 /api/resume/parse?mode=auto 完全同一套判定。
//      批量场景下这是速度与成本的关键 (单份 LLM ~75s + 3 万 token, regex <1s + 0 token)。
//      另外 parseResumeFromInput 内有 LLM 结果缓存, 同一份简历重复上传不烧额度。
//   4. 查重用 quickCheckDuplicate (同一个 lib, 与扩展通道一致的口径)。

import { preprocessToText, parseResumeFromInput } from "./resume-parser";
import { parseResumeByRegex, regexResultTo30Fields, shouldFallbackToLLM } from "./resume-regex";
import { nameFromFileName, locationFromResumeText } from "./resume-postprocess";
import { quickCheckDuplicate } from "./dedup";
import { resolveDefaultWorkspaceId } from "./workspace-default";

export type BatchItemStatus =
  | "pending"
  | "extracting"
  | "parsing"
  | "done"
  | "error";

export interface BatchItem {
  index: number;
  fileName: string;
  status: BatchItemStatus;
  chars: number;
  error?: string;
  /** 解析出的 30 字段 (与 /api/resume/parse 同结构) */
  parsed?: Record<string, any>;
  /** 解析路线: regex = 正则快解析 (没调模型), llm = 模型深度解析 */
  parsePath?: "regex" | "llm" | "regex-fallback";
  /** 正则路线的置信度 (0~1) */
  confidence?: number;
  /** 查重结果 */
  dup?: { isDuplicate: boolean; candidate?: { id: string; name: string; currentCompany?: string } };
  /** 入库结果 (前端逐条调 ingest 后回填) */
  imported?: boolean;
  importedId?: string;
  importError?: string;
}

export interface BatchJob {
  id: string;
  createdAt: number;
  ownerId: string;
  total: number;
  status: "running" | "done";
  items: BatchItem[];
}

/** 作业表 (进程内) */
const jobs = new Map<string, BatchJob>();

/** 过期作业清理: 1 小时后删, 免得内存涨 */
const JOB_TTL_MS = 60 * 60 * 1000;

function gcJobs() {
  const now = Date.now();
  for (const [id, job] of jobs) {
    if (now - job.createdAt > JOB_TTL_MS) jobs.delete(id);
  }
}

/** 单份解析超时上限 (含 LLM 兜底) */
const PER_FILE_TIMEOUT_MS = 180_000;

/** 并发数: 3 —— 再高会撞 LLM 限流, 再低太慢 */
const CONCURRENCY = 3;

export const BATCH_MAX_FILES = 20;

/**
 * 上传体积的真实上限。
 *
 * ⚠️ 这里踩过一个坑 (2026-12-11): 原来写的是「单份 ≤10MB / 整批 ≤60MB」,
 * 但那两条检查**根本走不到** —— Next.js 的 `req.formData()` 对**整个请求体**
 * 有 10MB 硬上限 (next/server/web/spec-extension/request.js 的 MAX_BODY_SIZE),
 * 超过就直接抛异常, 连"这个文件多大"都来不及看。
 *
 * 实测 (生产): 9.5MB 单份能进, 10MB 单份就报 "请用 multipart/form-data 上传"。
 * nginx 那边是 client_max_body_size 20M, 不是瓶颈。
 *
 * 所以:
 *   - 批量是**一次请求**传全部文件 ⇒ 整批受同一个 10MB 请求体上限管,
 *     "整批 60MB" 这种数根本不可能达到;
 *   - 真正能给用户的承诺是: 单份 ≤9MB, 整批 ≤9MB (留 1MB 给 multipart 包装)。
 */
export const MAX_UPLOAD_BYTES = 9 * 1024 * 1024;

/**
 * 请求体超限时给出**说人话**的提示。
 *
 * 原来超限是 formData() 抛异常 → 统一落到 "请用 multipart/form-data 上传",
 * 用户看到的是一句完全对不上号的提示 (他确实是用 multipart 传的)。
 *
 * 返回 null 表示没超, 可以继续走 formData()。
 */
export function checkUploadSize(req: { headers: Headers }): { message: string } | null {
  const raw = req.headers.get("content-length");
  const len = Number(raw || 0);
  if (Number.isFinite(len) && len > 0 && len > MAX_UPLOAD_BYTES) {
    return {
      message: `这一批总共 ${(len / 1024 / 1024).toFixed(1)}MB, 超过 ${(MAX_UPLOAD_BYTES / 1024 / 1024).toFixed(0)}MB 上限, 请分批上传`,
    };
  }
  return null;
}

export function getBatchJob(id: string): BatchJob | undefined {
  gcJobs();
  return jobs.get(id);
}

/** 从文件名/内容判断源类型 (与 /api/resume/extract 一致) */
function detectSource(fileName: string): "pdf" | "docx" | "html" | "manual" {
  const ext = (fileName.toLowerCase().split(".").pop() || "").replace(/[^a-z0-9]/g, "");
  if (ext === "pdf") return "pdf";
  if (ext === "docx") return "docx";
  if (ext === "html" || ext === "htm") return "html";
  return "manual";
}

/**
 * 老式 Word (.doc, Word 97-2003) 是 OLE 二进制, mammoth 读不了。
 *
 * ⚠️ 2026-12-14 实测 (生产批量导入): .doc 之前落到 detectSource → "manual",
 *   被当 utf8 文本直传 ⇒ 抽出来 4102 个乱码字符, 还**通过了** 40 字下限,
 *   于是白白调了一次 LLM, 结果姓名/公司/职位全空, 界面上却显示"待入库"。
 *   —— 用户看到的是"解析出来了但是什么都没有", 完全不知道是格式问题。
 *
 * 单份录入 (/api/resume/extract) 早就有明确报错, 这里补上同样的提示。
 */
export function isLegacyDoc(fileName: string): boolean {
  const ext = (fileName.toLowerCase().split(".").pop() || "").replace(/[^a-z0-9]/g, "");
  return ext === "doc";
}

async function processOne(item: BatchItem, base64: string, workspaceId: string): Promise<void> {
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error("解析超时 (3 分钟), 可稍后重试")), PER_FILE_TIMEOUT_MS),
  );
  try {
    item.status = "extracting";
    if (isLegacyDoc(item.fileName)) {
      item.status = "error";
      item.error =
        "Word 97-2003 (.doc) 是二进制格式, 读不了。请在 Word 里「另存为 .docx」再拖进来 (或直接复制正文粘贴)。";
      return;
    }
    const source = detectSource(item.fileName);
    const text = await Promise.race([
      preprocessToText(
        source === "manual"
          ? { source: "manual", content: Buffer.from(base64, "base64").toString("utf8") }
          : { source, content: "", contentBase64: base64 },
      ),
      timeout,
    ]);
    item.chars = text.length;
    if (text.replace(/\s+/g, "").length < 40) {
      item.status = "error";
      item.error =
        source === "pdf"
          ? "抽不出文字, 多半是扫描件/图片版 PDF, 请截图后用 OCR 录入"
          : "文件里没抽到文字";
      return;
    }

    item.status = "parsing";
    // ---- regex 优先, 置信度不够才调模型 ----
    //
    // 为什么必须这么做 (2026-12-11 修): 原来这里直接调 parseResumeFromInput,
    // 而那个函数**只走 LLM** (regex 优先只存在于 /api/resume/parse 路由里)。
    // 后果有三个:
    //   1) 界面文案承诺"regex 优先, 字段不够才用 AI 补", 实际是每份都烧一次模型
    //      —— 一批 20 份 = 20 次调用 ≈ 25 分钟 + 六十几万 token;
    //   2) 与单份录入 (默认 mode=auto, 也是 regex 优先) 口径不一致,
    //      同一个候选人单份录和批量录会得到两份不同的数据;
    //   3) 姓名只能靠模型猜 —— 模型偶尔把简历标题当姓名, 或者干脆抽不出来。
    // 现在与 /api/resume/parse?mode=auto 走完全同一套判定, 两边口径一致。
    const regexResult = parseResumeByRegex(text);
    item.confidence = regexResult.confidence;

    let parsed: any;
    if (shouldFallbackToLLM(regexResult)) {
      parsed = (await Promise.race([
        parseResumeFromInput({ source: "manual", content: text, sourceFileName: item.fileName }),
        timeout,
      ])) as any;
      item.parsePath = "llm";
      // ⚠️ 2026-12-13: LLM 不可用时 (没配 Key / 额度耗尽 / 网络故障) 会返回空结果,
      //   而正则明明已经解出了 姓名/公司/职位/地区 —— 不回退的话, 整份简历就白传了。
      //   开源用户尤其容易踩 (刚 clone 下来还没配 LLM Key 就想试试)。
      const empty = !parsed || (!parsed.name && !parsed.phone && !parsed.email);
      if (empty) {
        const fallback = regexResultTo30Fields(regexResult, text);
        if (fallback.name || fallback.phone || fallback.email) {
          console.warn(`[resume-batch] LLM 不可用, 回退正则结果: ${item.fileName}`);
          parsed = fallback;
          item.parsePath = "regex-fallback";
        }
      }
    } else {
      parsed = regexResultTo30Fields(regexResult, text);
      item.parsePath = "regex";
    }

    // 姓名兜底 (两条路线统一在这里补):
    //   1) 文件名 (猎头场景下文件名几乎总带姓名);
    //   2) 都没有就留空 —— ingest 会拒收空姓名, 顾问在批量表格里手补。
    if (!parsed?.name) {
      const guessed = nameFromFileName(item.fileName);
      if (guessed) {
        parsed.name = guessed;
        console.warn(`[resume-batch] 姓名由文件名兜底: ${JSON.stringify(guessed)} (${item.fileName})`);
      }
    }
    // 城市兜底 (与 /api/resume/parse 同一口径: 只认「期望城市/所在地」这类标签)
    if (!parsed?.location) {
      const city = locationFromResumeText(text);
      if (city) parsed.location = city;
    }
    item.parsed = parsed;

    // 查重 (与扩展通道同一口径: 没联系方式时只采信 name+company 精确相等)
    try {
      const dup = await quickCheckDuplicate(
        {
          name: parsed.name || "",
          phone: parsed.phone || undefined,
          email: parsed.email || undefined,
          currentCompany: parsed.currentCompany || undefined,
          currentPosition: parsed.currentPosition || undefined,
        },
        { workspaceId },
      );
      item.dup = {
        isDuplicate: !!dup.isDuplicate,
        candidate: dup.candidate
          ? {
              id: dup.candidate.id,
              name: dup.candidate.name,
              currentCompany: dup.candidate.currentCompany || undefined,
            }
          : undefined,
      };
    } catch (e: any) {
      // 查重失败不阻断解析 (顾问仍可自行判断)
      item.dup = { isDuplicate: false };
      console.warn("[resume-batch] 查重失败:", e?.message || e);
    }
    item.status = "done";
  } catch (e: any) {
    item.status = "error";
    item.error = String(e?.message || e).slice(0, 200);
    console.error(`[resume-batch] ${item.fileName} 处理失败:`, item.error);
  }
}

/**
 * 建一个批量作业并**立即返回** (后台异步处理)。
 * files: [{ fileName, base64 }]
 */
export function startBatchJob(opts: {
  ownerId: string;
  files: { fileName: string; base64: string }[];
}): BatchJob {
  gcJobs();
  const id = `bj_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const job: BatchJob = {
    id,
    createdAt: Date.now(),
    ownerId: opts.ownerId,
    total: opts.files.length,
    status: "running",
    items: opts.files.map((f, i) => ({
      index: i,
      fileName: f.fileName,
      status: "pending" as BatchItemStatus,
      chars: 0,
    })),
  };
  jobs.set(id, job);

  // 后台跑 (不 await)
  (async () => {
    try {
      const workspaceId = await resolveDefaultWorkspaceId();
      let cursor = 0;
      const worker = async () => {
        while (cursor < job.items.length) {
          const idx = cursor++;
          const item = job.items[idx];
          const file = opts.files[idx];
          await processOne(item, file.base64, workspaceId);
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, job.items.length) }, worker));
      job.status = "done";
    } catch (e: any) {
      job.status = "done"; // 逐条错误已在 item 上
      console.error("[resume-batch] 作业异常:", e?.message || e);
    }
  })();

  return job;
}
