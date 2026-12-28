// AI Hunter · 面试纪要评估 LLM 层 (2026-12-17)
//
// 纯 prompt 构建与归一化在 src/lib/interview-evaluation.ts; 本文件只负责调模型 + 重试。
// 重试策略与 recommend.ts 的 llmChatWithJsonRetry 对齐:
//   - 最多 2 次; 第 1 次 maxTokens 8000, 第 2 次 12000
//     (M3.1-Flash reasoning 可能吃光小预算 → 返回空对象, b4f0f5f 实测)
//   - 解析成功但内容全空 (没有综合分/硬性判定/维度/摘要) 也视为失败, 触发重试

import { llmChat, safeJsonParse } from "./llm";
import {
  buildInterviewEvaluationPrompt,
  normalizeInterviewEvaluation,
  hasUsableEvaluation,
  type BuildEvaluationPromptInput,
  type InterviewEvaluationResult,
} from "./interview-evaluation";

const SYSTEM_PROMPT = `你是中国头部猎头公司的资深面试评估官, 熟悉人才面试评估与猎头 SOP。
你的任务: 只依据面试官提供的【面试纪要】, 对照岗位要求, 输出结构化面试评估。
铁律:
- 纪要没提到的, 一律 unknown / null, 禁止用简历或常识推测补全
- 每条判定必须带纪要原话作证据
- 只输出一个 JSON 对象, 不要 Markdown 代码块, 不要解释文字`;

const RETRY_HINT = `\n\n【重试 - 严格 JSON】上一次输出不可用。请只输出一个合法 JSON 对象:
- 字符串内禁止裸英文双引号, 必须用中文「」或转义
- 字符串内换行用 \\n 转义
- 必须包含 summary / hardChecks / redLines / dimensions / softScores / strengths / concerns / nextRoundQuestions 字段
- 即使信息不足, summary 也要写一句结论, 并说明纪要缺少哪些关键信息`;

export interface EvaluateInterviewInput extends BuildEvaluationPromptInput {}

export async function evaluateInterview(input: EvaluateInterviewInput): Promise<InterviewEvaluationResult> {
  const basePrompt = buildInterviewEvaluationPrompt(input);
  let lastErr: any;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const raw = await llmChat(SYSTEM_PROMPT, basePrompt + (attempt === 1 ? "" : RETRY_HINT), {
        jsonMode: true,
        temperature: 0.2,
        maxTokens: attempt === 1 ? 8000 : 12000,
        timeout: 120000,
      });
      const parsed = safeJsonParse<any>(raw);
      if (!parsed || typeof parsed !== "object") throw new Error("模型返回不是 JSON 对象");
      const result = normalizeInterviewEvaluation(parsed);
      if (!hasUsableEvaluation(result)) {
        throw new Error(`解析成功但评估为空 (raw 长度=${raw.length}, 可能推理吃光 max_tokens)`);
      }
      return result;
    } catch (e: any) {
      lastErr = e;
      console.warn(
        `[interview-evaluation] 第 ${attempt} 次评估失败: ${String(e?.message || e).slice(0, 200)}`
      );
    }
  }
  throw new Error(`面试评估失败: ${String(lastErr?.message || lastErr).slice(0, 200)}`);
}
