// AI Hunter · T3.3 API: 1 键启用模板 (立即跑)
// POST /api/cron-templates/[key]/run
// 权限: admin only
//
// Body (可选):
//   { prompt?: string }   // 用户编辑后的 prompt, 不传则用模板默认
//   { schedule?: string } // 留个扩展口, 当前不实际调度
//
// Response (成功):
//   { ok: true, key, name, emoji, category, schedule,
//     content, model, tookMs, ts }
// Response (失败):
//   { ok: false, error, message }
//
// 关键: maxTokens 至少 1500 (M3 是 reasoning model)
//      API 字段用 ok: true (与项目一致)

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import {
  getTemplateByKey,
  renderPrompt,
  type CronTemplate,
} from "@/lib/cron-templates";
import { llmChat, stripThinkTags } from "@/lib/llm";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// 60s timeout - 模板跑批 LLM 推理, M3 慢
export const maxDuration = 60;

const SYSTEM_PROMPT_RUN = `你是一位贴心的个人助理。根据用户给的任务,直接产出内容。
要求:
1. 用中文输出
2. 格式清晰,可用 ## / - / 数字 等排版
3. 不要解释任务本身,直接给内容
4. 保持简洁,信息密度高`;

export async function POST(req: NextRequest, props: { params: Promise<{ key: string }> }) {
  const params = await props.params;
  const start = Date.now();

  // 1. 鉴权
  try {
    requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 2. 找模板
  const template = getTemplateByKey(params.key);
  if (!template) {
    return NextResponse.json(
      {
        ok: false,
        error: "template_not_found",
        message: `模板 ${params.key} 不存在`,
      },
      { status: 404 }
    );
  }

  // 3. 解析 body (可选覆盖)
  let body: { prompt?: string } = {};
  try {
    const raw = await req.text();
    if (raw) body = JSON.parse(raw);
  } catch {
    // body 解析失败, 走模板默认
  }
  const finalPromptRaw = body.prompt?.trim() || template.prompt;
  const finalPrompt = renderPrompt(
    { ...template, prompt: finalPromptRaw } as CronTemplate
  );

  // 4. 调 LLM
  try {
    const content = await llmChat(SYSTEM_PROMPT_RUN, finalPrompt, {
      temperature: 0.7,
      jsonMode: false,
      maxTokens: 2000, // 至少 1500, M3 reasoning 留余量
    });

    const cleaned = stripThinkTags(content);
    const tookMs = Date.now() - start;

    return NextResponse.json({
      ok: true,
      key: template.key,
      name: template.name,
      emoji: template.emoji,
      category: template.category,
      schedule: template.schedule,
      content: cleaned,
      promptUsed: finalPrompt,
      model: MINIMAX_MODEL,
      tookMs,
      ts: new Date().toISOString(),
    });
  } catch (e: any) {
    return NextResponse.json(
      {
        ok: false,
        error: "llm_failed",
        message: e?.message?.slice(0, 300) || String(e),
        key: template.key,
        tookMs: Date.now() - start,
      },
      { status: 500 }
    );
  }
}
