// AI Hunter · 工具 #9 增强 (D1 #9 v1.1, 2026-07-17)
// POST /api/calendar/parse
// 从自然语言描述智能解析 → 结构化日历事件字段
// 权限: admin only
//
// 设计要点:
//   1) 走 M3 (llmChat + safeJsonParse), 失败返 {summary: null, ...}, 不抛错给 UI
//   2) 时区固定 +08:00 (中国), 不接受 hint.timezone
//   3) 字段缺失时填 null, 不胡编
//   4) confidence 给 UI 染色参考 (high=绿, medium=橙, low=红)
//
// Body: {
//   description: string (必填, 1-2000 字),
//   hint?: {
//     existingSummary?: string,
//     existingLocation?: string,
//     existingStartTime?: string (ISO 8601),
//     existingEndTime?: string (ISO 8601)
//   }
// }
//
// Response (200 成功): {
//   ok: true,
//   summary: string | null,
//   startTime: string | null,        // ISO 8601, 例如 "2026-07-21T16:00:00+08:00"
//   endTime: string | null,          // 默认 startTime + 1 小时
//   location: string | null,
//   confidence: "high" | "medium" | "low",
//   reasoning: string                // LLM 解释自己怎么解析的
// }
//
// Response (200 失败兜底): { ok: true, summary: null, ..., confidence: "low", reasoning: "LLM 失败" }
// Response (400 入参错):  { ok: false, error: "invalid_xxx", message }
// Response (401/403 鉴权): { ok: false, error: "unauthorized"|"forbidden", message }

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { llmChat, safeJsonParse } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// ============== 常量 (Prompt 模板) ==============

const SYSTEM_PROMPT_PARSE = `你是一个日历事件智能解析助手。
从用户的自然语言描述(中文为主,可能含英文人名/公司名)中,提取结构化日历事件字段。

## 时区规则
- 时区固定 **+08:00 (中国, Asia/Shanghai)**, 不要询问用户, 不要使用其他时区
- "明天" "下周二" "上午 10 点" 等相对时间, 相对于 **当前真实日期** (系统时间) 解析
- 周末/工作日: 周一=1 ... 周日=7 (中国习惯, 周一是周开始)

## 字段提取规则
- **summary**: 事件标题, 推荐格式 "类型 · 关键人 · 关键信息", 例如 "面试 · 高晶 · AI应用负责人-初试"
  - 若无法提取候选标题, 从 description 第一行取前 30 字
  - **必填字段**, 失败时填 null
- **startTime**: ISO 8601 完整时间戳 (含 +08:00 时区偏移)
  - 例: "7月21日 周二16:00" → "2026-07-21T16:00:00+08:00"
  - 例: "明天上午 10 点" → "2026-XX-XXT10:00:00+08:00" (XX 推算)
  - 例: "下周二上午 9 点半" → 推算下个周二日期, 时间 09:30:00
  - 若完全无时间信息, 填 null
- **endTime**: 同 startTime ISO 格式
  - **默认 endTime = startTime + 1 小时** (若 description 未明确说时长)
  - 若描述提到 "半小时" / "45 分钟" / "1.5 小时", 按此计算
- **location**: 地点
  - "视频会议" / "腾讯会议" / "Zoom" / "Meet" / "Google Meet" → "视频会议"
  - "现场" / "办公室" / "会议室" / "到司" → "现场面试" (若无更多信息)
  - 明确地址: "上海徐汇区漕溪北路 333 号" → 原样保留
  - 若无地点信息, 填 null
- **confidence**:
  - "high":   summary + startTime + location 全部明确, 时间地点无歧义
  - "medium": summary 明确, 但时间/地点之一有歧义 (如 "周一" 没说哪个周一)
  - "low":    只提取到 summary, 时间/地点都缺失, 或 description 太短 (< 10 字)
- **reasoning**: 一句话中文解释, 例如
  - "从 '高晶-AI应用负责人-初试' 提取候选人姓名/职位, 从 '7月21日 周二16:00' 解析开始时间, '视频会议' 标识为线上"
  - "description 仅有 5 字, 无法提取时间地点"

## 输入上下文
- description: 用户原始输入
- hint.existingSummary / hint.existingLocation / hint.existingStartTime / hint.existingEndTime:
  用户**已经手动填的字段**, 若 LLM 解析不到对应字段, 优先保留 hint 值, 不要覆盖
  (尊重用户主动输入, 避免 LLM 帮倒忙)

## 输出格式 (严格 JSON, 不要任何额外文字)
\`\`\`json
{
  "summary": "...",
  "startTime": "...",
  "endTime": "...",
  "location": "...",
  "confidence": "high|medium|low",
  "reasoning": "..."
}
\`\`\`

字段缺失时填 null, 绝不允许编造。`;

// 注入当前日期 (Asia/Shanghai +08:00) 解决 M3 训练数据截止日不知今天的问题
function nowShanghaiDate(): string {
  const now = new Date();
  // 转到 +08:00 字符串
  const sh = new Date(now.getTime() + (now.getTimezoneOffset() + 8 * 60) * 60_000);
  const y = sh.getFullYear();
  const m = String(sh.getMonth() + 1).padStart(2, "0");
  const d = String(sh.getDate()).padStart(2, "0");
  const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][sh.getDay()];
  return `${y}-${m}-${d} ${weekday}`;
}

const USER_PROMPT_TMPL = (description: string, hint?: Record<string, string | undefined>) => {
  const lines: string[] = [];
  lines.push("【当前真实日期 (Asia/Shanghai +08:00) - 用于相对时间解析, 严格以此为准】");
  lines.push(nowShanghaiDate());
  lines.push("");
  lines.push("【用户描述】");
  lines.push(description);
  lines.push("");

  if (hint && Object.keys(hint).length) {
    lines.push("【用户已手动填写的字段 (LLM 解析失败时优先保留)】");
    if (hint.existingSummary) lines.push(`- summary: ${hint.existingSummary}`);
    if (hint.existingLocation) lines.push(`- location: ${hint.existingLocation}`);
    if (hint.existingStartTime) lines.push(`- startTime: ${hint.existingStartTime}`);
    if (hint.existingEndTime) lines.push(`- endTime: ${hint.existingEndTime}`);
    lines.push("");
  }

  lines.push("【输出 JSON】");
  return lines.join("\n");
};

// ============== 类型 ==============

type ConfidenceLevel = "high" | "medium" | "low";

interface ParseSuccessBody {
  ok: true;
  summary: string | null;
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  confidence: ConfidenceLevel;
  reasoning: string;
}

interface ParseFailBody {
  ok: true;
  summary: null;
  startTime: null;
  endTime: null;
  location: null;
  confidence: "low";
  reasoning: string;
}

const EMPTY_FAIL: ParseFailBody = {
  ok: true,
  summary: null,
  startTime: null,
  endTime: null,
  location: null,
  confidence: "low",
  reasoning: "LLM 调用失败, 请手动填写",
};

// ============== 校验 ==============

function validateAndNormalize(raw: any, hint?: Record<string, string | undefined>): ParseSuccessBody {
  // raw 是 LLM 解析后的对象, 字段可能不规范
  const safeString = (v: any): string | null => {
    if (v === null || v === undefined) return null;
    if (typeof v === "string") {
      const t = v.trim();
      return t.length > 0 ? t : null;
    }
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    return null;
  };

  // ISO 时间戳校验
  const safeTime = (v: any): string | null => {
    const s = safeString(v);
    if (!s) return null;
    if (Number.isNaN(Date.parse(s))) return null;
    return new Date(s).toISOString();
  };

  // 优先使用 hint (用户已手动填)
  const summary = (() => {
    const llm = safeString(raw?.summary);
    if (llm) return llm.slice(0, 200);
    return hint?.existingSummary ? safeString(hint.existingSummary) : null;
  })();

  const startTime = (() => {
    const llm = safeTime(raw?.startTime);
    if (llm) return llm;
    return hint?.existingStartTime ? safeTime(hint.existingStartTime) : null;
  })();

  let endTime = (() => {
    const llm = safeTime(raw?.endTime);
    if (llm) return llm;
    return hint?.existingEndTime ? safeTime(hint.existingEndTime) : null;
  })();

  // endTime 兜底: startTime + 1 小时
  if (startTime && !endTime) {
    const d = new Date(startTime);
    d.setHours(d.getHours() + 1);
    endTime = d.toISOString();
  }

  const location = (() => {
    const llm = safeString(raw?.location);
    if (llm) return llm.slice(0, 200);
    return hint?.existingLocation ? safeString(hint.existingLocation) : null;
  })();

  // confidence
  const c = safeString(raw?.confidence)?.toLowerCase();
  const confidence: ConfidenceLevel = c === "high" || c === "medium" || c === "low" ? c : "medium";

  const reasoning = safeString(raw?.reasoning)?.slice(0, 500) || "LLM 解析完成, 字段已标准化";

  return {
    ok: true,
    summary,
    startTime,
    endTime,
    location,
    confidence,
    reasoning,
  };
}

// ============== 路由 ==============

export async function POST(req: NextRequest) {
  // 1) 鉴权
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2) 入参
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "invalid_json", message: "请求体格式错误 (需要 application/json)" },
      { status: 400 }
    );
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { ok: false, error: "invalid_body", message: "请求体必须为 JSON 对象" },
      { status: 400 }
    );
  }

  const description = String(body.description || "").trim();
  if (!description) {
    return NextResponse.json(
      { ok: false, error: "missing_description", message: "description 必填" },
      { status: 400 }
    );
  }
  if (description.length > 2000) {
    return NextResponse.json(
      { ok: false, error: "description_too_long", message: "description 不能超过 2000 字" },
      { status: 400 }
    );
  }

  const hint = body.hint && typeof body.hint === "object" ? {
    existingSummary: typeof body.hint.existingSummary === "string" ? body.hint.existingSummary : undefined,
    existingLocation: typeof body.hint.existingLocation === "string" ? body.hint.existingLocation : undefined,
    existingStartTime: typeof body.hint.existingStartTime === "string" ? body.hint.existingStartTime : undefined,
    existingEndTime: typeof body.hint.existingEndTime === "string" ? body.hint.existingEndTime : undefined,
  } : undefined;

  // 3) 调 LLM
  try {
    const userPrompt = USER_PROMPT_TMPL(description, hint);
    const llmRaw = await llmChat(SYSTEM_PROMPT_PARSE, userPrompt, {
      temperature: 0.2,
      jsonMode: true,
      maxTokens: 1500,
    });
    const parsed = safeJsonParse<any>(llmRaw);
    const normalized = validateAndNormalize(parsed, hint);
    return NextResponse.json(normalized);
  } catch (e: any) {
    // LLM 失败 / JSON 失败都兜底返 null, 不让 UI 报错
    console.error("[calendar/parse] LLM failed:", e?.message || String(e));
    return NextResponse.json({
      ...EMPTY_FAIL,
      reasoning: `LLM 调用失败: ${(e?.message || String(e)).slice(0, 200)}`,
    });
  }
}

// GET 不允许
export async function GET() {
  return NextResponse.json(
    { ok: false, error: "method_not_allowed", message: "请用 POST" },
    { status: 405 }
  );
}
