// AI Hunter · 工具 #8 加模块: 候选人跟进话术 (D1 P1, 2026-07-17)
// 用途: HR 一键生成 5 大场景的微信/钉钉/飞书跟进话术,直接发给候选人
//
// 5 大场景:
//   - care      关怀维系 (入职 1-2 周) 关心适应
//   - progress  进展推进 (入职 1 月)   了解工作进展
//   - close     临门促成 (入职 2 月)   转正 / 谈薪
//   - retain    离职挽回 (入职 3 月)   询问职业发展,留人
//   - referral  内部推荐 (入职周年)    推荐公司其他岗位 / 同事
//
// 设计原则:
//   - 不依赖 post-hire.ts 的 Communication 表 (发完即用,无需落库)
//   - 不依赖 Candidate.startDate (HR 手动指定 monthsEmployed,或从 listContext 推算)
//   - 复用 llm.ts 的 llmChat (minimax M3 + 2 KEY failover + think-tag strip)
//   - 温度 0.7,话术要"像人写的",不死板

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { llmChat, cleanLlmContent } from "./llm";

// 场景常量已拆到 follow-up-scenarios.ts(客户端安全), 这里 import 供本模块使用,
// 并 re-export 保持既有调用方(api/post-hire/script)的 import 不变
import {
  SCENARIO_LABELS,
  SCENARIO_DESCRIPTIONS,
  ALL_SCENARIOS,
  type FollowUpScenario,
} from "./follow-up-scenarios";

export {
  SCENARIO_LABELS,
  SCENARIO_DESCRIPTIONS,
  ALL_SCENARIOS,
  type FollowUpScenario,
};

// ============== Prompt ==============

const SYSTEM_PROMPT = `你是资深 HR,擅长写温柔但不失专业的跟进话术。`;

const USER_PROMPT_TEMPLATE = `为入职 {months} 个月的候选人生成 1 条跟进话术。
场景: {scenario_label} ({scenario_desc})
候选人姓名: {candidate_name}
岗位: {position}
入职状态: {status} (已入职/试用期中/已转正)

要求:
- 不超过 100 字
- 语气专业但亲切,像同事/朋友问候
- 不强推,给人空间
- 可直接发微信/钉钉/飞书 (不要邮件格式,不要 "Dear XX" 开头)
- 不要有 AI 痕迹 (不要"作为您的 HR..."、不要"希望对您有所帮助")
- 1-2 句开场问候 + 1 句切入话题 + 1 句收尾
- 用候选人姓名开头

只返回话术正文,不要任何其他内容、引号或解释:`;

// ============== 核心函数 ==============

export interface ScriptRequest {
  scenario: FollowUpScenario;
  candidateName: string;
  position: string;
  monthsEmployed: number;
  status?: string; // 默认 "已入职"
}

export interface ScriptResponse {
  scenario: FollowUpScenario;
  scenarioLabel: string;
  script: string;
  model: string;
}

/**
 * 生成单条跟进话术
 * - 调 llmChat (minimax M3, 2 KEY failover)
 * - 温度 0.7 (让话术更自然,不像模板)
 * - maxTokens 300 (100 字话术 150-200 token 足够)
 * - jsonMode=false (返回纯文本, llmChat 内部会 strip <think> 标签)
 */
export async function generateFollowUpScript(
  req: ScriptRequest
): Promise<ScriptResponse> {
  // 1. 入参校验
  if (!ALL_SCENARIOS.includes(req.scenario)) {
    throw new Error(`无效场景: ${req.scenario}`);
  }
  if (!req.candidateName || !req.position) {
    throw new Error("candidateName 和 position 必填");
  }
  if (typeof req.monthsEmployed !== "number" || req.monthsEmployed < 0) {
    throw new Error(`monthsEmployed 必须 >= 0 的数字,当前: ${req.monthsEmployed}`);
  }

  // 2. 拼装 prompt
  const userPrompt = USER_PROMPT_TEMPLATE
    .replace("{months}", String(req.monthsEmployed))
    .replace("{scenario_label}", SCENARIO_LABELS[req.scenario])
    .replace("{scenario_desc}", SCENARIO_DESCRIPTIONS[req.scenario])
    .replace("{candidate_name}", req.candidateName)
    .replace("{position}", req.position)
    .replace("{status}", req.status || "已入职");

  // 3. 调 LLM (jsonMode=false, 返纯文本)
  //    M3 reasoning model 把大部分 token 预算花在 <think> 标签上,
  //    实测需要 maxTokens=1500 才能保证正文 (≤100 字 ≈ 200 token) 完整生成
  let raw = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    raw = await llmChat(SYSTEM_PROMPT, userPrompt, {
      temperature: 0.7,
      jsonMode: false,
      maxTokens: 1500,
    });
    if (raw && raw.trim().length > 0) break;
    if (attempt === 0) {
      console.warn(`[follow-up-scripts] LLM 返回空,重试 1 次 (scenario=${req.scenario})`);
    }
  }
  if (!raw || raw.trim().length === 0) {
    throw new Error("LLM 连续 2 次返回空字符串,请稍后重试");
  }

  // 4. 清理 (llmChat 内部已 strip think + markdown,这里再兜底 trim)
  const script = cleanLlmContent(raw).trim();
  if (script.length === 0) {
    throw new Error("LLM 输出清理后为空");
  }

  return {
    scenario: req.scenario,
    scenarioLabel: SCENARIO_LABELS[req.scenario],
    script,
    model: MINIMAX_MODEL,
  };
}

/**
 * 批量生成 5 场景话术 (UI 一键"生成全套")
 * 串行调用,避免打爆 LLM quota
 */
export async function generateAllScenarios(
  candidateName: string,
  position: string,
  monthsEmployed: number,
  status?: string
): Promise<ScriptResponse[]> {
  const results: ScriptResponse[] = [];
  for (const scenario of ALL_SCENARIOS) {
    const r = await generateFollowUpScript({
      scenario,
      candidateName,
      position,
      monthsEmployed,
      status,
    });
    results.push(r);
  }
  return results;
}
