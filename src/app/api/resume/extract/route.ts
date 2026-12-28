// AI Hunter · 简历文件 → 纯文本抽取 API (2026-12-11)
//
// 为什么需要 (维护者 12-11 反馈):
//   「人选简历很多都是 Word 和 PDF, 这不能录入很麻烦」
//   录入页原来把 PDF/Word 直接拦掉 (提示"请复制全文粘贴") —— 但**后端能力其实早就有**:
//   src/lib/resume-parser.ts 里 extractPdfText (pdf-parse) / extractDocxText (mammoth) 都是现成的,
//   /api/resume/parse 也支持 source=pdf|docx + contentBase64。
//   缺的是"上传文件 → 先抽出文本给顾问看/改"这一步。
//
// 本端点做的事: **只抽文本, 不跑 LLM** ——
//   1. 抽出来的文本直接回显到录入页文本框, 顾问可以先看一眼/改一改;
//   2. 确认后再走原来的"快速解析+查重" (那样 LLM 只跑一次, 不用每次拖文件都烧三轮)。
//
// POST /api/resume/extract   (multipart/form-data, 字段名 file)
//   → { ok, text, chars, source, fileName, warning? }
//   失败: 400 (格式不支持 / 太大) / 401 (未登录) / 422 (抽不出文字, 多半是扫描件)
//
// 支持: .pdf (文字版) / .docx / .html .htm / .txt .md
// 不支持: .doc (Word 97-2003 二进制格式, mammoth 不认) —— 明确提示另存为 .docx
//        扫描件/图片版 PDF (pdf-parse 抽不到文字) —— 明确提示改用截图 + OCR

import { NextRequest, NextResponse } from "next/server";
import { getSession, authErrorResponse } from "@/lib/admin-auth";
import { extractPdfText, extractDocxText, extractHtmlText } from "@/lib/resume-parser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_SIZE = 9 * 1024 * 1024; // 9MB
// ⚠️ 不是 10MB: Next.js 的 req.formData() 对**整个请求体**有 10MB 硬上限,
//   超过直接抛异常 —— 原来下面那句 f.size > MAX_SIZE 的检查根本走不到,
//   用户看到的是"请用 multipart/form-data 上传"(他确实是这么传的), 完全对不上号。
//   留 1MB 余量给 multipart 包装。实测: 9.5MB 能进, 10MB 就报 invalid_form。

/** 抽出来多少字算"有内容" (扫描件几乎为 0) */
const MIN_CHARS = 40;

export async function POST(req: NextRequest) {
  // 鉴权: 跟其它简历接口一致 (cookie session)
  try {
    getSession(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    // 超请求体上限时也要说清楚是哪超了什么 (见 MAX_SIZE 那条注释)
    const contentLength = Number(req.headers.get("content-length") || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_SIZE) {
      return NextResponse.json(
        {
          error: "file_too_large",
          message: `文件太大 (${(contentLength / 1024 / 1024).toFixed(1)}MB), 限制 ${(MAX_SIZE / 1024 / 1024).toFixed(0)}MB`,
        },
        { status: 413 },
      );
    }
    return NextResponse.json({ error: "invalid_form", message: "请用 multipart/form-data 上传文件" }, { status: 400 });
  }

  const file = form.get("file");
  if (!file || typeof file === "string") {
    return NextResponse.json({ error: "missing_file", message: "缺少文件" }, { status: 400 });
  }

  const f = file as File;
  const fileName = f.name || "简历";
  const ext = (fileName.toLowerCase().split(".").pop() || "").replace(/[^a-z0-9]/g, "");

  if (f.size <= 0) {
    return NextResponse.json({ error: "empty_file", message: "文件是空的" }, { status: 400 });
  }
  if (f.size > MAX_SIZE) {
    return NextResponse.json(
      { error: "file_too_large", message: `文件太大 (${(f.size / 1024 / 1024).toFixed(1)}MB), 限制 ${(MAX_SIZE / 1024 / 1024).toFixed(0)}MB` },
      { status: 400 },
    );
  }

  const buf = Buffer.from(await f.arrayBuffer());

  try {
    if (ext === "pdf" || f.type === "application/pdf") {
      const text = await extractPdfText(buf);
      if (text.replace(/\s+/g, "").length < MIN_CHARS) {
        return NextResponse.json(
          {
            error: "scanned_pdf",
            message:
              "这份 PDF 抽不出文字, 多半是扫描件/图片版。" +
              "请把简历页面截图后, 用「截图 + OCR」入口录入 (或让对方发文字版 PDF/Word)。",
            hint: "scanned_pdf",
          },
          { status: 422 },
        );
      }
      return NextResponse.json({ ok: true, text, chars: text.length, source: "pdf", fileName });
    }

    if (ext === "docx" || f.type.includes("officedocument.wordprocessingml")) {
      const text = await extractDocxText(buf);
      if (text.replace(/\s+/g, "").length < MIN_CHARS) {
        return NextResponse.json(
          { error: "empty_docx", message: "这份 Word 里没抽到文字, 确认文档里是正文而不是图片。" },
          { status: 422 },
        );
      }
      return NextResponse.json({ ok: true, text, chars: text.length, source: "docx", fileName });
    }

    if (ext === "doc") {
      return NextResponse.json(
        {
          error: "legacy_doc",
          message:
            "Word 97-2003 (.doc) 是二进制格式, 系统读不了。请在 Word 里「另存为 .docx」再上传 (或直接复制正文粘贴)。",
          hint: "save_as_docx",
        },
        { status: 400 },
      );
    }

    if (ext === "html" || ext === "htm") {
      const text = extractHtmlText(buf.toString("utf8"));
      return NextResponse.json({ ok: true, text, chars: text.length, source: "html", fileName });
    }

    if (ext === "txt" || ext === "md" || ext === "text") {
      const text = buf.toString("utf8");
      return NextResponse.json({ ok: true, text, chars: text.length, source: "manual", fileName });
    }

    return NextResponse.json(
      {
        error: "unsupported_type",
        message: `不支持的文件格式 .${ext || "?"}。支持 PDF(文字版) / DOCX / HTML / TXT。`,
      },
      { status: 400 },
    );
  } catch (e: any) {
    const msg = String(e?.message || e);
    console.error("[resume/extract] 抽取失败:", msg);
    return NextResponse.json(
      {
        error: "extract_failed",
        message:
          /password|encrypted/i.test(msg)
            ? "这份 PDF 有密码保护, 请让对方去掉密码后重新导出。"
            : `抽取失败: ${msg.slice(0, 120)}`,
      },
      { status: 422 },
    );
  }
}
