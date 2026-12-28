// AI Hunter · v0.7.5x 智能 stage 推进
// 基于候选人最近沟通 + 当前 stage, LLM 建议下一 stage + 理由 + 置信度
// HR 一键接受, 不自动推进 (避免误推)
//
// 设计决策 (维护者 2026-07-27 拍板):
//   1. AI 是建议不是自动, HR 一键接受
//   2. 只在 2 个节点建议: sourced→interview, interview→offered
//   3. confidence < 0.6 不显示建议 (UI 不渲染 banner)
//   4. 不做相邻 stage 跳级 (sourced→offered 视为跳级, 拒返)
//   5. 异步加载, 5-30s 后 UI 显示 banner
//
// 数据流:
//   ProjectProgressSection (client) → GET /api/project-candidate/[id]/stage-advice
//   → getStageAdvice() (本文件) → llmChat() → JSON { nextStage, reason, confidence, alert }
//   → 客户端展示 banner + 一键接受

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { llmChat } from "./llm";
import { prisma } from "./prisma";

// Stage 流转顺序 (硬规则, 写进 prompt)
// v0.7.5x: 跟 prisma schema ProjectCandidate.stage 枚举对齐
//   prisma 实际值: sourced / recommended / screened / interview / offered / hired / onJob / left / paused / rejected / closed
//   v0.7.5x 只建议相邻 2 步: sourced → interview, interview → offered
const STAGE_ORDER = ["sourced", "interview", "offered"] as const;
type Stage = (typeof STAGE_ORDER)[number];

export interface StageAdviceInput {
  projectCandidateId: string;
  candidateId: string;
  candidateSnapshot: {
    name: string;
    currentLevel?: string | null;
    currentPosition?: string | null;
    totalWorkYears?: number | null;
    latestCompany?: string | null;
    city?: string | null;
  };
  projectSnapshot: {
    title: string;
    clientName?: string | null;
    industry?: string | null;
    jobFunction?: string | null;
    priority?: string | null;
  };
  currentStage: string;
  recentCommunications: Array<{
    occurredAt: string; // ISO
    type: string;
    summary?: string | null;
    direction?: "outbound" | "inbound" | null;
  }>;
  stageHistory: Array<{
    stage: string;
    at: string;
    note?: string | null;
  }>;
  lastStageChangeAt: string | null;
}

export interface StageAdvice {
  nextStage: Stage | null;
  reason: string;
  confidence: number;
  alert: string | null;
  // 训练数据埋点
  llmLatencyMs: number;
  llmModel: string;
  llmTokensInput: number;
  llmTokensOutput: number;
}

const SYSTEM_PROMPT = `你是一位资深猎头顾问, 负责给 HR 提建议: 这个候选人当前 stage 是不是该推进到下一步了。

**硬规则** (必须遵守):
1. stage 流转顺序: sourced → interview → offered (单向前进, 不允许跳级)
2. 只建议**相邻 stage** (sourced 当前只能建议 interview; interview 当前只能建议 offered)
3. 不在建议范围 (如 hired/onJob/left/paused/rejected/closed): nextStage = null
4. confidence < 0.6: nextStage = null (不显示建议, 让 HR 自己判断)
5. 候选人有流失风险 (如 7 天无沟通 + 明确拒绝) → alert 字段填流失预警 (≤30 字)
6. reason 字段 ≤ 30 字, 中文, 简明扼要, 给 HR 决策依据
7. 沟通数据 < 2 条时: confidence 强制 < 0.6, nextStage = null (数据不够, 不建议)

**输出 JSON Schema** (严格按, 不要任何 JSON 外的文字):
{
  "nextStage": "interview" | "offered" | null,
  "reason": "≤30 字中文",
  "confidence": 0.0 ~ 1.0,
  "alert": "≤30 字中文" | null
}`;

function buildUserPrompt(input: StageAdviceInput): string {
  const daysSinceLastChange = input.lastStageChangeAt
    ? Math.floor((Date.now() - new Date(input.lastStageChangeAt).getTime()) / 86400000)
    : -1;

  const commLines = input.recentCommunications.length
    ? input.recentCommunications
        .slice(0, 5)
        .map((c, i) => {
          const date = c.occurredAt.split("T")[0];
          const dir = c.direction === "inbound" ? "← 候选人" : c.direction === "outbound" ? "→ 顾问" : "·";
          return `  ${i + 1}. [${date}] ${dir} ${c.type}: ${c.summary || "(无内容)"}`;
        })
        .join("\n")
    : "  (无沟通记录)";

  const historyLines = input.stageHistory.length
    ? input.stageHistory.map((h) => `  - ${h.at.split("T")[0]}: ${h.stage}${h.note ? ` (${h.note})` : ""}`).join("\n")
    : "  (无)";

  return `# 候选人

- 姓名: ${input.candidateSnapshot.name}
- 职级: ${input.candidateSnapshot.currentLevel || "?"} ${input.candidateSnapshot.currentPosition || ""}
- 经验: ${input.candidateSnapshot.totalWorkYears ?? "?"} 年
- 最近公司: ${input.candidateSnapshot.latestCompany || "?"}
- 城市: ${input.candidateSnapshot.city || "?"}

# 项目

- 名称: ${input.projectSnapshot.title}
- 客户: ${input.projectSnapshot.clientName || "?"}
- 行业: ${input.projectSnapshot.industry || "?"} / 职能: ${input.projectSnapshot.jobFunction || "?"}
- 优先级: ${input.projectSnapshot.priority || "?"}

# 当前 stage

${input.currentStage} (已停留 ${daysSinceLastChange >= 0 ? daysSinceLastChange + " 天" : "未知"})

# 最近 ${Math.min(input.recentCommunications.length, 5)} 条沟通

${commLines}

# stageHistory

${historyLines}

请按 system prompt 的 JSON Schema 输出, 不要任何 JSON 外的文字。`;
}

export async function getStageAdvice(input: StageAdviceInput): Promise<StageAdvice> {
  // 1. 硬规则预校验: 不在建议范围
  if (input.currentStage !== "sourced" && input.currentStage !== "interview") {
    return {
      nextStage: null,
      reason: "当前 stage 不在建议范围",
      confidence: 0,
      alert: null,
      llmLatencyMs: 0,
      llmModel: "rule-skip",
      llmTokensInput: 0,
      llmTokensOutput: 0,
    };
  }

  // 2. 硬规则预校验: 沟通 < 2 条, 强制 confidence 0
  if (input.recentCommunications.length < 2) {
    return {
      nextStage: null,
      reason: "沟通数据不足 (需 ≥ 2 条)",
      confidence: 0,
      alert: null,
      llmLatencyMs: 0,
      llmModel: "rule-skip",
      llmTokensInput: 0,
      llmTokensOutput: 0,
    };
  }

  // 3. 调 LLM
  const start = Date.now();
  const userPrompt = buildUserPrompt(input);

  let raw: string;
  try {
    raw = await llmChat(SYSTEM_PROMPT, userPrompt, {
      temperature: 0.3,
      jsonMode: true,
      maxTokens: 1000,
    });
  } catch (e: any) {
    console.error("[stage-advisor] LLM 调用失败:", e?.message);
    return {
      nextStage: null,
      reason: "AI 暂不可用",
      confidence: 0,
      alert: null,
      llmLatencyMs: Date.now() - start,
      llmModel: "unknown",
      llmTokensInput: 0,
      llmTokensOutput: 0,
    };
  }

  // 4. 解析 JSON
  let parsed: any;
  try {
    parsed = JSON.parse(raw);
  } catch (e: any) {
    console.error("[stage-advisor] JSON 解析失败:", e?.message, "raw:", raw.substring(0, 200));
    return {
      nextStage: null,
      reason: "AI 返回格式错误",
      confidence: 0,
      alert: null,
      llmLatencyMs: Date.now() - start,
      llmModel: "unknown",
      llmTokensInput: 0,
      llmTokensOutput: 0,
    };
  }

  // 5. 校验 LLM 输出
  let nextStage: Stage | null = null;
  const ns = parsed.nextStage;
  if (ns === "interview" && input.currentStage === "sourced") {
    nextStage = "interview";
  } else if (ns === "offered" && input.currentStage === "interview") {
    nextStage = "offered";
  } else {
    // 跳级 / 错位 / 别的 stage → 拒返
    nextStage = null;
  }

  let confidence = Math.max(0, Math.min(1, Number(parsed.confidence) || 0));
  if (confidence < 0.6) nextStage = null; // 硬阈值

  return {
    nextStage,
    reason: String(parsed.reason || "").substring(0, 30),
    confidence: Number(confidence.toFixed(2)),
    alert: parsed.alert ? String(parsed.alert).substring(0, 30) : null,
    llmLatencyMs: Date.now() - start,
    llmModel: MINIMAX_MODEL,
    llmTokensInput: userPrompt.length,
    llmTokensOutput: raw.length,
  };
}

// 写训练日志 (StageAdviceLog 表)
export async function logStageAdvice(
  advice: StageAdvice,
  input: StageAdviceInput,
  hrDecision: "accepted" | "rejected" | "expired" | null,
  finalStage?: string
): Promise<void> {
  try {
    await prisma.stageAdviceLog.create({
      data: {
        projectCandidateId: input.projectCandidateId,
        candidateId: input.candidateId,
        currentStage: input.currentStage,
        suggestedStage: advice.nextStage || "null",
        reason: advice.reason,
        confidence: advice.confidence,
        alert: advice.alert,
        hrDecision: hrDecision,
        hrDecisionAt: hrDecision ? new Date() : null,
        finalStage: finalStage || null,
        llmModel: advice.llmModel,
        llmLatencyMs: advice.llmLatencyMs,
        llmTokensInput: advice.llmTokensInput,
        llmTokensOutput: advice.llmTokensOutput,
      },
    });
  } catch (e: any) {
    console.error("[stage-advisor] 写 StageAdviceLog 失败:", e?.message);
  }
}
