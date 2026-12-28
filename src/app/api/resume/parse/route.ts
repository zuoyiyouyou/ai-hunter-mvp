import { requireUser, authErrorResponse } from "@/lib/admin-auth";
// 2026-12-10: 扩展令牌通道 (Bearer) + 人的会话通道并存
import { resolveExtensionCaller, requireScope } from "@/lib/extension-auth";
// AI Hunter 简历解析 API
// POST /api/resume/parse
// 入参: { source: "pdf"|"docx"|"html"|"platform"|"manual", content, contentBase64?, sourceUrl?, mode?: "regex"|"llm"|"auto" }
//   mode 默认 "llm" (兼容历史)
//   mode="regex": 纯 regex 解析 (< 1s, 0 LLM)
//   mode="llm": 纯 LLM 解析 (兼容历史)
//   mode="auto": 先 regex, 置信度 < 0.7 自动 fallback LLM
// 出参: { ok: true, candidate: 30字段, redFlagSignals, validate, parsePath: "regex"|"llm"|"auto->llm"|"regex-only", confidence?: number, durationMs }

import { NextRequest, NextResponse } from "next/server";
import {
  parseResumeFromInput,
  validate30Fields,
  type ResumeParseInput,
  type ResumeParseResult,
  type ResumeSource,
} from "@/lib/resume-parser";
import {
  parseResumeByRegex,
  regexResultTo30Fields,
  shouldFallbackToLLM,
  type RegexParseSubResult,
} from "@/lib/resume-regex";
import { nameFromFileName, locationFromResumeText } from "@/lib/resume-postprocess";

// ============== 配置 ==============

const VALID_SOURCES: ResumeSource[] = ["pdf", "docx", "html", "platform", "manual"];

// 内容长度上限: PDF/DOCX 二进制上限 5MB (base64 后 ~6.7MB), 文本上限 100k 字符
const MAX_BASE64_BYTES = 5 * 1024 * 1024;
const MAX_TEXT_CHARS = 100_000;

// ============== 入口 ==============

export async function POST(req: NextRequest) {
  // 2026-12-04 安全收口: 原实现无任何身份校验。
  //   src/middleware.ts:88-96 在生产只检查 ai-hunter-session cookie 是否存在、不验签,
  //   ⇒ 任意伪造 cookie 即可调用本端点。补路由级守卫 (requireUser)。
  //   GET 仍公开: 返回的是纯静态工具元数据, 无 DB 访问、无数据。
  // 2026-12-10: 扩展令牌 (Bearer aiext_xxx) 也可调用, scope = "resume:parse";
  //   人的会话仍然走老路, 权限等同本人。两条通道并存。
  const auth = await resolveExtensionCaller(req);
  if (!auth.ok) return auth.response!;
  const scopeErr = requireScope(auth.caller!, "resume:parse");
  if (scopeErr) return scopeErr;

  const t0 = Date.now();
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体不是合法 JSON" },
      { status: 400 }
    );
  }

  // ===== 入参校验 =====
  const source = body?.source as ResumeSource | undefined;
  if (!source) {
    return NextResponse.json(
      { ok: false, error: "missing_source", message: "缺少 source 字段" },
      { status: 400 }
    );
  }
  if (!VALID_SOURCES.includes(source)) {
    return NextResponse.json(
      {
        ok: false,
        error: "invalid_source",
        message: `source 必须是 ${VALID_SOURCES.join("|")} 之一`,
      },
      { status: 400 }
    );
  }
  const content = body?.content;
  // v0.7.17 修: PDF/DOCX 模式不要 content 字段, 用 contentBase64; 其他模式要 content
  if (source === "pdf" || source === "docx") {
    if (!body?.contentBase64) {
      return NextResponse.json(
        {
          ok: false,
          error: "missing_contentBase64",
          message: `${source} 模式需要 contentBase64 字段 (base64 编码的二进制)`,
        },
        { status: 400 }
      );
    }
  } else {
    if (typeof content !== "string" || content.length === 0) {
      return NextResponse.json(
        { ok: false, error: "missing_content", message: "缺少 content 字段或为空" },
        { status: 400 }
      );
    }
  }
  // 长度检查
  if (source === "pdf" || source === "docx") {
    const sz = (body.contentBase64 || "").length;
    if (sz > MAX_BASE64_BYTES * 1.4) {
      return NextResponse.json(
        {
          ok: false,
          error: "file_too_large",
          message: `PDF/DOCX base64 长度超限 (上限 ~${MAX_BASE64_BYTES} 字节, 当前 ${sz} 字符)`,
        },
        { status: 413 }
      );
    }
  } else if (content && content.length > MAX_TEXT_CHARS) {
    return NextResponse.json(
      {
        ok: false,
        error: "content_too_long",
        message: `文本内容超限 (上限 ${MAX_TEXT_CHARS} 字符, 当前 ${content.length} 字符)`,
      },
      { status: 413 }
    );
  }

  // sourceUrl 可选
  const sourceUrl = typeof body?.sourceUrl === "string" ? body?.sourceUrl : undefined;

  // 原始文件名 (可选, 前端一直有传, 但接口此前直接丢掉了)。
  // 2026-11-28: 用于姓名兜底 —— 双栏 PDF 的姓名常在页眉/图形区, pdf-parse 抽不到,
  // 而姓名空会导致 candidate-importer 直接 skip, 这个人就不入库了。
  const sourceFileName = typeof body?.filename === "string" ? body.filename : undefined;

  // mode 可选: regex / llm / auto (默认 llm, 兼容历史)
  const modeRaw = typeof body?.mode === "string" ? body.mode : "llm";
  const mode: "regex" | "llm" | "auto" = ["regex", "llm", "auto"].includes(modeRaw)
    ? (modeRaw as "regex" | "llm" | "auto")
    : "llm";

  const input: ResumeParseInput = {
    source,
    content: content || "",  // PDF/DOCX 时为空字符串
    contentBase64: body?.contentBase64,
    sourceUrl,
    sourceFileName,
    // 2026-12-10: 显式「重新解析」传 noCache=true 绕过 LLM 结果缓存
    noCache: body?.noCache === true,
  };

  // ===== 调用解析 =====
  try {
    let candidate: ResumeParseResult;
    let parsePath: "regex" | "llm" | "auto->regex" | "auto->llm" | "auto->regex(fallback)";
    let regexResult: RegexParseSubResult | null = null;
    let confidence: number | null = null;
    // 原文留一份到外层作用域: 城市兜底要在分支外做 (llm 路线由解析器自己补)
    let textForFallback = "";

    // ---- 三种模式分派 ----
    if (mode === "llm") {
      // 默认 LLM 路线
      candidate = await parseResumeFromInput(input);
      parsePath = "llm";
    } else {
      // regex 或 auto: 先用 regex 解出文本
      // 1. 准备 regex 输入 (PDF/DOCX 走文件解析拿到 rawText, 其他模式直接 content)
      let regexInputText = "";
      if (source === "pdf" || source === "docx") {
        // 复用 resume-parser.ts 的预处理 (PDF → pdf-parse, DOCX → mammoth)
        const { preprocessToText } = await import("@/lib/resume-parser");
        regexInputText = await preprocessToText(input);
      } else {
        regexInputText = content;
      }

      textForFallback = regexInputText;
      regexResult = parseResumeByRegex(regexInputText);
      confidence = regexResult.confidence;

      if (mode === "regex") {
        // 纯 regex 路线 (不调 LLM)
        candidate = regexResultTo30Fields(regexResult, regexInputText);
        parsePath = "regex";
      } else {
        // mode === "auto": 置信度 < 0.7 自动 fallback LLM
        if (shouldFallbackToLLM(regexResult)) {
          candidate = await parseResumeFromInput(input);
          parsePath = "auto->llm";
          // ⚠️ 2026-12-13: LLM 不可用时 (没配 Key / 额度耗尽 / 网络故障) 会返回空结果,
          //   而正则明明已经解出了字段 —— 不回退的话整份简历就白传了。
          const llmEmpty = !candidate || (!candidate.name && !candidate.phone && !candidate.email);
          if (llmEmpty) {
            const fallback = regexResultTo30Fields(regexResult, regexInputText);
            if (fallback.name || fallback.phone || fallback.email) {
              console.warn("[api/resume/parse] LLM 不可用, 回退正则结果");
              candidate = fallback;
              parsePath = "auto->regex(fallback)";
            }
          }
        } else {
          candidate = regexResultTo30Fields(regexResult, regexInputText);
          parsePath = "auto->regex";
        }
      }
    }

    // regex / auto 路线不经过 LLM 解析器, 拿不到那边的姓名兜底, 在接口层统一补一次。
    // 幂等: LLM 路线已经在解析器里补过, 这里 candidate.name 已有值就不会再动。
    if (!candidate.name && sourceFileName) {
      const guessed = nameFromFileName(sourceFileName);
      if (guessed) {
        candidate.name = guessed;
        console.warn(
          `[resume/parse] 姓名由文件名兜底: ${JSON.stringify(guessed)} (文件 ${JSON.stringify(sourceFileName)}, 路径 ${parsePath})`
        );
      }
    }

    // 城市兜底: 与 LLM 解析器保持同一口径 (只认「期望城市/所在地」这类标签)。
    // regex 路线本来就不抽城市, 这里补上, 否则同一个人走两条路线会得到不同结果。
    if (!candidate.location) {
      const city = locationFromResumeText(textForFallback);
      if (city) {
        candidate.location = city;
        console.warn(`[resume/parse] 城市由原文标签兜底: ${JSON.stringify(city)} (路径 ${parsePath})`);
      }
    }

    const validate = validate30Fields(candidate);

    // 解析 redFlagSignals 单独返回 (UI 友好)
    let redFlagSignals: any[] = [];
    try {
      redFlagSignals = JSON.parse(candidate.redFlagSignals);
    } catch {
      /* ignore */
    }

    return NextResponse.json({
      ok: true,
      candidate,
      redFlagSignals,
      validate,
      parsePath,
      confidence,
      regexMs: regexResult?.durationMs ?? null,
      durationMs: Date.now() - t0,
    });
  } catch (err: any) {
    console.error("[api/resume/parse] error:", err);
    return NextResponse.json(
      {
        ok: false,
        error: "parse_failed",
        message: err?.message || "简历解析失败",
        durationMs: Date.now() - t0,
      },
      { status: 500 }
    );
  }
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    name: "AI Hunter 简历解析",
    version: "0.7.20",
    inputSchema: {
      source: VALID_SOURCES,
      content: "string (text 模式) | HTML 字符串 | 已提取文本",
      contentBase64: "string (PDF/DOCX 二进制的 base64, pdf/docx 必填)",
      sourceUrl: "string? (简历来源 URL, 可选)",
      mode: '"regex" | "llm" | "auto", 默认 "llm" (兼容历史)',
    },
    outputSchema: "30 字段 (见 src/lib/resume-parser.ts ResumeParseResult)",
    modes: {
      regex: "纯 regex 解析 (< 1s, 0 LLM), 适合基础字段够用场景",
      llm: "纯 LLM 解析 (兼容历史, 30s, 30 字段全填)",
      auto: "先 regex; 置信度 < 0.7 自动 fallback LLM",
    },
  });
}
