// AI Hunter · T3.5 面试模拟 (D1 #7 智能面试升级)
// 规格: 7-ai-tools-spec/7-interview-scheduler.md §"面试模拟" (升级于 2026-07-17)
//
// 设计要点 (维护者敲定):
//   1) LLM 扮演资深技术面试官,根据 JD + 候选人简历生成定制化面试题
//   2) 5-8 道题,覆盖 技术深度 40% / 经验 30% / 场景 20% / 软技能 10%
//   3) 每道题给 2-3 个追问链 (followUpChain),模拟真实面试的深度挖掘
//   4) 期望答案 / 候选人准备建议 / JD 红线,全部一并提取
//   5) **不联动 D1 #7 安排逻辑** — 这只做"模拟练习",与"安排面试"解耦
//   6) **不持久化** — 每次模拟独立,不写 DB
//
// 复用:
//   - llm.ts:  llmChat + safeJsonParse (不修改)
//   - M3 是 reasoning model, 走 jsonMode=true 触发 json_object
//   - M3 输出可能含 <think>...</think> 标签 → llmChat 内部已 strip
//
// 约束:
//   - maxTokens 至少 2500 (M3 reasoning + 长面试题, 给足)
//   - temperature 0.7 (让题目更自然多样, 不至于千篇一律)
//   - API 字段用 `ok: true` (跟项目一致)

import { llmChat, safeJsonParse } from "./llm.ts";

// ============== 类型定义 ==============

export type InterviewCategory =
  | "tech"
  | "experience"
  | "scenario"
  | "soft"
  | "system_design";

export type InterviewDifficulty = "easy" | "medium" | "hard";

export interface InterviewQuestion {
  question: string;
  category: InterviewCategory;
  difficulty: InterviewDifficulty;
  expectedAnswer: string; // 参考答案 / 考察点 (50-100 字)
  followUpChain: string[]; // 追问链 (2-3 个)
}

export interface InterviewSimulation {
  questions: InterviewQuestion[]; // 5-8 道题
  duration: number; // 建议时长(分钟), 30-90
  tips: string[]; // 候选人准备建议 (3-5 条)
  redFlags: string[]; // JD 红线 (1-3 条)
}

export interface GenerateInterviewInput {
  jd: string;
  resume: string;
}

// ============== 常量 ==============

const VALID_CATEGORIES: InterviewCategory[] = [
  "tech",
  "experience",
  "scenario",
  "soft",
  "system_design",
];

const VALID_DIFFICULTIES: InterviewDifficulty[] = ["easy", "medium", "hard"];

const MAX_JD_LENGTH = 10000;
const MAX_RESUME_LENGTH = 10000;
const TRUNCATE_LENGTH = 3000; // prompt 实际截断长度, 跟 MAX 区分 (留 buffer 给 prompt 模板)

// ============== LLM Prompt ==============

const SYSTEM_PROMPT = `你是资深技术面试官,擅长根据 JD + 候选人简历定制化设计面试题。
你设计过 500+ 场大厂技术面试 (P6/P7/P8),熟悉各技术栈的考察重点。
题目要: 真实场景化、有深度梯度、追问链有逻辑推进。
请严格按 JSON Schema 输出,不要输出 JSON 之外的任何文字。`;

const USER_PROMPT = (jd: string, resume: string) => `
根据以下 JD + 候选人简历,设计一套定制化面试题。

## 设计要求
1. **5-8 道题**,覆盖:
   - 技术深度 (40%) — JD 核心技术栈
   - 项目经验 (30%) — 简历亮点项目
   - 场景题 (20%) — 真实业务问题
   - 软技能 (10%) — 沟通/团队/抗压
2. **难度梯度**: 从 easy → medium → hard (不要随机分布)
3. **每题 2-3 个追问链** (followUpChain),模拟真实面试深度:
   - 追问 1: 候选人答对后,深挖原理
   - 追问 2: 候选人答错后,降低难度确认基础
   - 追问 3 (可选): 候选人答得太浅,举一反三
4. **期望答案** (expectedAnswer): 简短 50-100 字, 给"考察点"或"理想回答要点"
5. **建议时长** (duration): 30-90 分钟, 5-8 道题平均 8-12 分钟/题
6. **候选人准备建议** (tips): 3-5 条, 具体可执行 (不要空话)
7. **JD 红线** (redFlags): 1-3 条, 从 JD 里 "不能 / 不接受 / 减分" 关键词提取
   - 例: "频繁跳槽者勿投 (平均 < 2 年)" → 提取为 redFlag

## 输出 JSON Schema
{
  "questions": [
    {
      "question": "具体面试题 (10-50 字)",
      "category": "tech | experience | scenario | soft | system_design",
      "difficulty": "easy | medium | hard",
      "expectedAnswer": "考察 XX 能力 / 理想回答应包含 XX 点",
      "followUpChain": ["追问 1", "追问 2", "追问 3 (可选)"]
    }
  ],
  "duration": 60,
  "tips": ["具体准备建议 1", "建议 2"],
  "redFlags": ["JD 红线 1", "红线 2"]
}

## JD
${jd}

## 候选人简历
${resume}
`;

// ============== 输入校验 ==============

export function validateInput(input: any): { jd: string; resume: string } {
  if (!input || typeof input !== "object") {
    throw new Error("请求体必须为 JSON 对象");
  }
  const jd = String(input.jd || "").trim();
  const resume = String(input.resume || "").trim();
  if (!jd) {
    throw new Error("jd 必填 (岗位描述)");
  }
  if (!resume) {
    throw new Error("resume 必填 (候选人简历)");
  }
  if (jd.length > MAX_JD_LENGTH) {
    throw new Error(`jd 不能超过 ${MAX_JD_LENGTH} 字符, 实际 ${jd.length}`);
  }
  if (resume.length > MAX_RESUME_LENGTH) {
    throw new Error(`resume 不能超过 ${MAX_RESUME_LENGTH} 字符, 实际 ${resume.length}`);
  }
  return { jd, resume };
}

// ============== LLM 调用 ==============

/**
 * 主入口: 根据 JD + 简历生成定制化面试模拟
 *
 * 流程:
 *   1) 校验入参 (由 validateInput 抛错, 调用方 catch)
 *   2) LLM 调用 (jsonMode=true, maxTokens=3000, temperature=0.7)
 *   3) JSON 解析 (safeJsonParse 多轮 fallback)
 *   4) 标准化输出 (字段兜底 + 类型校验)
 *   5) 返 InterviewSimulation
 */
export async function generateInterview(
  jd: string,
  resume: string
): Promise<InterviewSimulation> {
  // 1) 校验
  const validated = validateInput({ jd, resume });

  // 2) LLM 调用 (v0.8.17 加 retry: M3 reasoning 偶发返空/questions=[], retry 1 次)
  // maxTokens 3000: M3 reasoning + 5-8 道题 + 追问链 + 期望答案
  //   实测: 5 题 + 2 追问 ≈ 1500-2000 tokens, 8 题 + 3 追问 ≈ 2500-3000 tokens
  // temperature 0.7: 让题目更自然多样, 避免每次都出同一道题
  let raw = "";
  let parsed: Partial<InterviewSimulation> | null = null;
  let lastError: any = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      raw = await llmChat(
        SYSTEM_PROMPT,
        USER_PROMPT(validated.jd.slice(0, TRUNCATE_LENGTH), validated.resume.slice(0, TRUNCATE_LENGTH)),
        { temperature: attempt === 1 ? 0.7 : 0.5, maxTokens: 3000, jsonMode: true }
      );
    } catch (e: any) {
      console.error(`[interview-simulator] LLM 调用失败 (attempt ${attempt}):`, e?.message);
      lastError = e;
      continue;
    }

    // v0.8.17: debug log — 看到 raw 长度, questions 长度, 让 lh 端能快速定位返空
    console.log(`[interview-simulator] attempt ${attempt}: raw length=${raw?.length || 0}, raw 前 200="${(raw || "").slice(0, 200).replace(/\n/g, "\\n")}"`);

    // 3) JSON 解析 (safeJsonParse 自带多轮 fallback + extractJsonObject)
    try {
      parsed = safeJsonParse<Partial<InterviewSimulation>>(raw);
    } catch (e) {
      console.error(`[interview-simulator] JSON parse 失败 (attempt ${attempt}):`, e);
      lastError = e;
      continue;
    }

    // 4) 验证 questions 不空 (M3 偶发返空数组)
    if (Array.isArray(parsed.questions) && parsed.questions.length > 0) {
      // 成功,跳出 retry loop
      break;
    }

    console.warn(`[interview-simulator] attempt ${attempt}: parsed.questions 为空, retry 一次`);
  }

  if (!parsed || !Array.isArray(parsed.questions) || parsed.questions.length === 0) {
    // 兜底: 2 次都失败, 返空 questions + 友好提示
    console.error(`[interview-simulator] 2 次都失败, 返兜底. lastError:`, lastError?.message);
    return {
      questions: [],
      duration: 60,
      tips: [
        "AI 暂未生成题目,请稍后重试",
        "或尝试简化 JD / 简历内容 (建议 JD ≤ 3000 字, 简历 ≤ 2000 字)",
      ],
      redFlags: [],
    };
  }

  // 5) 标准化输出
  return normalizeSimulation(parsed);
}

// ============== 输出标准化 ==============

function normalizeQuestion(q: any): InterviewQuestion | null {
  if (!q || typeof q !== "object") return null;

  const question = String(q.question || "").trim();
  if (!question) return null;

  // category: 兜底到 'tech'
  const category: InterviewCategory = VALID_CATEGORIES.includes(q.category)
    ? q.category
    : "tech";

  // difficulty: 兜底到 'medium'
  const difficulty: InterviewDifficulty = VALID_DIFFICULTIES.includes(q.difficulty)
    ? q.difficulty
    : "medium";

  const expectedAnswer = String(q.expectedAnswer || "").trim() || "考察综合能力";

  // followUpChain: 数组,至少 1 个追问 (过滤空字符串)
  let followUpChain: string[] = [];
  if (Array.isArray(q.followUpChain)) {
    followUpChain = q.followUpChain
      .map((s: any) => String(s || "").trim())
      .filter((s: string) => s.length > 0);
  }
  if (followUpChain.length === 0) {
    // 兜底: 给 1 个通用追问
    followUpChain = ["能进一步展开吗?"];
  }

  return {
    question,
    category,
    difficulty,
    expectedAnswer,
    followUpChain,
  };
}

function normalizeSimulation(parsed: Partial<InterviewSimulation>): InterviewSimulation {
  // questions: 数组,过滤无效题目
  const questions: InterviewQuestion[] = [];
  if (Array.isArray(parsed.questions)) {
    for (const q of parsed.questions) {
      const nq = normalizeQuestion(q);
      if (nq) questions.push(nq);
    }
  }

  // duration: 30-90 分钟, 兜底 60
  let duration = Number(parsed.duration) || 60;
  if (!Number.isFinite(duration) || duration < 30) duration = 30;
  if (duration > 90) duration = 90;

  // tips: 数组,过滤空字符串
  const tips: string[] = Array.isArray(parsed.tips)
    ? parsed.tips.map((s: any) => String(s || "").trim()).filter((s: string) => s.length > 0)
    : [];

  // redFlags: 数组,过滤空字符串
  const redFlags: string[] = Array.isArray(parsed.redFlags)
    ? parsed.redFlags.map((s: any) => String(s || "").trim()).filter((s: string) => s.length > 0)
    : [];

  return {
    questions,
    duration,
    tips,
    redFlags,
  };
}

// ============== LLM 用量暴露 (给 admin 面板) ==============

export { getUsageSnapshot } from "./llm.ts";
