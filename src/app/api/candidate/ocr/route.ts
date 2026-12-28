// AI Hunter · 候选人简历 OCR 端点 (B5 真实简历端到端, v0.8.5)
// POST /api/candidate/ocr
//   body: { imageUrl: "data:image/png;base64,..." }
//   resp: { ok, data: { name, phone, email, ... } }
//
// 设计 (维护者 2026-07-29 拍板 B5):
//   1. 鉴权: cookie session (跟其他 API 一致)
//   2. 限速: 20 req/min/user (OCR 走 LLM, 比 chat 贵)
//   3. 调 minimax M3 vision API (复用 lib/llm.ts 的 client)
//   4. 严格 JSON 输出 (strip <think> + markdown)
//   5. 错误聚合 (B1 配 ErrorLog 表)
//
// v0.8.4 XiaoyouChat 上传图片后, 小有会调这个端点解析简历, 然后返结构化

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/admin-auth";
import OpenAI from "openai";
import { stripThinkTags, stripMarkdownCodeBlock, safeJsonParse } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ============== 限速 (跟 chat 类似的简单实现) ==============
const RATE_LIMIT_WINDOW = 60_000;
const RATE_LIMIT_MAX = 20;
const userBuckets = new Map<string, number[]>();

function checkRate(userId: string): boolean {
  const now = Date.now();
  const arr = userBuckets.get(userId) || [];
  const fresh = arr.filter((t) => now - t < RATE_LIMIT_WINDOW);
  if (fresh.length >= RATE_LIMIT_MAX) {
    userBuckets.set(userId, fresh);
    return false;
  }
  fresh.push(now);
  userBuckets.set(userId, fresh);
  return true;
}

// ============== LLM client (复用 minimax M3) ==============
function getClient(): OpenAI {
  return new OpenAI({
    apiKey: process.env.MINIMAX_API_KEY_PRIMARY || "",
    baseURL: process.env.MINIMAX_BASE_URL || "https://api.minimax.chat/v1",
  });
}

const RESUME_PROMPT = `你是一个中文简历 OCR 引擎。**关键**: 图中的中文 (姓名/学校/公司名/职位) 必须按原样识别并返回中文字符, 不要返回空方块或乱码。

请从简历图片中提取结构化信息, 严格按 JSON 格式输出, 不要 markdown 代码块包裹。

字段 (中英对照):
- name (string): 中文姓名, 必须正确识别中文字符
- title (string): 中文职位/头衔
- phone (string): 电话
- email (string): 邮箱
- location (string): 中文城市
- expectedSalary (string): 期望薪资
- totalYears (number): 工作年限
- educations (array): [{ school, major, degree, startYear, endYear }] — 中文
- experiences (array): [{ company, position, startYear, endYear, highlights: [string] }] — 公司名/职位中文
- skills (array): [string] — 中英文混合

输出 example:
{"name":"张三","title":"前端工程师","phone":"138****0000","email":"candidate@corp.local","location":"北京","expectedSalary":"30-50K","totalYears":5,"educations":[{"school":"清华大学","major":"计算机","degree":"本科","startYear":2014,"endYear":2018}],"experiences":[{"company":"字节跳动","position":"前端工程师","startYear":2018,"endYear":2023,"highlights":["负责 X","主导 Y"]}],"skills":["React","TypeScript"]}

**再次强调**: 中文必须正确返回, 不要用 □ 或乱码代替。如果看不清就 best-effort 猜最可能的中文, 不要空着。`;

// ============== 入口 ==============
export async function POST(req: NextRequest) {
  let session;
  try {
    session = getSession(req);
    if (!session) return NextResponse.json({ error: "unauthorized", message: "请先登录" }, { status: 401 });
  } catch (e: any) {
    return new Response(
      JSON.stringify({ ok: false, error: "unauthorized", message: e?.message || "未登录" }),
      { status: 401, headers: { "Content-Type": "application/json" } }
    );
  }

  const userId = session.id;
  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ ok: false, error: "invalid_json", message: "请求体不是合法 JSON" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const imageUrl: string = body?.imageUrl || "";
  if (!imageUrl || !imageUrl.startsWith("data:image/")) {
    return new Response(
      JSON.stringify({ ok: false, error: "missing_image", message: "缺少 imageUrl (data URI)" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }
  // 大小限制: 5MB base64 ~ 6.7MB 字符串
  if (imageUrl.length > 7 * 1024 * 1024) {
    return new Response(
      JSON.stringify({ ok: false, error: "image_too_large", message: "图片太大, 请限制在 5MB 以内" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // 限速
  if (!checkRate(userId)) {
    return new Response(
      JSON.stringify({ ok: false, error: "rate_limited", message: "OCR 请求过于频繁, 请稍后再试" }),
      { status: 429, headers: { "Content-Type": "application/json", "Retry-After": "60" } }
    );
  }

  // 调 LLM vision (v0.8.5.1 修: 用 safeJsonParse 替代裸 JSON.parse, 容错 M3 reasoning 输出)
  const start = Date.now();
  try {
    const c = getClient();
    if (!process.env.MINIMAX_API_KEY_PRIMARY) {
      return new Response(
        JSON.stringify({ ok: false, error: "no_api_key", message: "MINIMAX_API_KEY_PRIMARY 未配置" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    // v0.8.5.1: 调 LLM vision, max_tokens 2000; 失败时空 content retry 1 次 (max_tokens 翻倍)
    const callLLM = async (maxTokens: number) => {
      return c.chat.completions.create({
        model: MINIMAX_MODEL,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: RESUME_PROMPT },
              { type: "image_url", image_url: { url: imageUrl, detail: "high" } },
            ],
          },
        ],
        max_tokens: maxTokens,
        temperature: 0.2,
      });
    };

    let r;
    let retry = 0;
    let lastError: any = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        r = await callLLM(attempt === 0 ? 2000 : 4000);
        const raw = r.choices[0]?.message?.content;
        if (raw && String(raw).trim().length > 0) {
          break;  // 成功且非空
        }
        // 空 content, retry
        retry++;
        lastError = new Error("llm_empty_response (M3 vision 偶尔返空)");
        if (attempt === 0) {
          console.warn("[ocr] M3 vision 返空, retry 1 次 (max_tokens 4000)");
        }
      } catch (e: any) {
        lastError = e;
        if (attempt === 0) {
          console.warn(`[ocr] LLM call 失败, retry 1 次: ${e?.message?.slice(0, 200)}`);
        }
      }
    }
    if (!r) {
      throw lastError || new Error("llm_no_response");
    }

    const ms = Date.now() - start;
    const rawContent = r.choices[0]?.message?.content;
    const content = (rawContent && String(rawContent)) || "";

    // v0.8.5.1: 用 safeJsonParse 替代裸 JSON.parse (容错 M3 reasoning 输出<think>...JSON...``` 格式)
    let parsed: any;
    try {
      parsed = safeJsonParse(content);
    } catch (e: any) {
      return new Response(
        JSON.stringify({
          ok: false,
          error: "llm_json_parse_failed",
          message: "LLM 返回的不是合法 JSON (safeJsonParse 多轮 fallback 也失败)",
          raw: content.slice(0, 1500),
          rawLength: content.length,
          latencyMs: ms,
          retry,
        }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }

    return new Response(
      JSON.stringify({
        ok: true,
        data: parsed,
        meta: { latencyMs: ms, tokens: r.usage?.total_tokens || 0, model: r.model || "", retry },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } catch (e: any) {
    const ms = Date.now() - start;
    return new Response(
      JSON.stringify({
        ok: false,
        error: "ocr_failed",
        message: e?.message?.slice(0, 300) || "OCR 失败",
        latencyMs: ms,
      }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
}
