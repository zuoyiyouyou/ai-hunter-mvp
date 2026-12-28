// AI Hunter 简历风险分析 (D1 工具 #22)
// 用途: 猎头公司给客户发简历前,先跑风险分析,过滤高风险简历
// 输入: 简历纯文本 (≤ 15000 字符)
// 输出: 5 大风险维度的疑点列表 + 整体风险评估
//
// 5 大风险维度:
//   1. time_gap          - 时间断层 (> 6 个月空白)
//   2. level_conflict    - 职级矛盾 (经验年限 vs 职级)
//   3. company_suspicious- 公司存疑 (搜不到/已注销/刚成立)
//   4. education_fake    - 学历造假 (学校不正规/起止时间矛盾)
//   5. skill_overstated  - 技能过度 (2 年经验精通 Kubernetes 等高难度技能)
//
// 关键约束:
//   - 复用 src/lib/llm.ts 的 llmChat (2 key failover + think tag strip + markdown code block strip)
//   - maxTokens 至少 2000 (M3 是 reasoning model, <think> 标签消耗 token)
//   - JSON 解析走 safeJsonParse 多轮 fallback
//   - 兜底: JSON 解析失败时返 low + 空 risks (不阻塞上层业务)
//   - 实时调用, 无持久化

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { llmChat } from "./llm.ts";

// ============== 常量 ==============

/** 输入上限 (chars) */
export const MAX_INPUT_CHARS = 15_000;

/** LLM 输出 token 上限 (M3 是 reasoning model, 至少 2000) */
const LLM_MAX_TOKENS = 2500;

// ============== 类型定义 ==============

export type RiskSeverity = "low" | "medium" | "high";

export type RiskCategory =
  | "time_gap"
  | "level_conflict"
  | "company_suspicious"
  | "education_fake"
  | "skill_overstated";

export interface RiskItem {
  /** 风险类别 (5 选 1) */
  category: RiskCategory;
  /** 风险描述 (具体说明疑点) */
  description: string;
  /** 证据 (原文片段, 方便猎头核实) */
  evidence: string;
  /** 严重度 */
  severity: RiskSeverity;
  /** 建议处理 (如"建议面试时询问 X" / "建议背景调查 Y") */
  suggestedAction: string;
}

export interface RiskAnalysis {
  /** 整体风险 = 最高单项 severity */
  overallRisk: RiskSeverity;
  /** 风险列表 (按 severity 倒序: high > medium > low) */
  risks: RiskItem[];
  /** 高风险警示 (severity=high 的简短描述列表, 供 UI 红条展示) */
  redFlags: string[];
  /** 置信度 0-1 (LLM 自评: 简历信息量 / 判断把握度) */
  confidence: number;
}

export interface RiskAnalysisResult {
  analysis: RiskAnalysis;
  /** 原文长度 */
  originalLength: number;
  /** LLM 调用耗时 (ms) */
  durationMs: number;
  /** 使用的 LLM 模型 */
  model: string;
}

// ============== Prompt ==============

const SYSTEM_PROMPT = `你是资深猎头顾问,擅长识别简历中的疑点和风险。

你的任务: 基于简历文本,识别 5 大风险维度的疑点,给出严重度评估和处理建议。

判断原则:
- 时间断层: 简历相邻工作/教育经历间隔 > 6 个月未说明
- 职级矛盾: 经验年限 vs 职级 不匹配 (如 3 年经验 P7 太低 / 2 年经验 P9 太高)
- 公司存疑: 公司名无法在主流渠道搜到 / 已注销 / 刚成立但担任高管 / 公司名过于宽泛
- 学历造假: 学校非正规高校 / 起止时间矛盾 / 学历与职位不匹配
- 技能过度: 2 年内精通 Kubernetes/Flink/区块链等高难度技能, 几乎不可能

要求:
1. 严格按 JSON Schema 输出, 不要输出 JSON 之外的任何文字
2. 没有疑点的维度可以输出空数组, 不要生造风险
3. severity 严格用 low / medium / high
4. evidence 必须引用原文片段, 方便核实
5. confidence 是 LLM 自评 (0-1): 简历信息量越充足, 置信度越高
6. redFlags 只列 severity=high 的简短描述 (一句话)`;

function buildUserPrompt(resumeText: string): string {
  return `请分析以下简历的风险疑点,严格按 JSON Schema 输出。

## 简历内容 (最多 8000 字)
\`\`\`
${resumeText.slice(0, 8000)}
\`\`\`

## 5 大风险维度
1. **time_gap (时间断层)**: 每段工作/教育的起止时间,相邻段之间 > 6 个月空白未说明
2. **level_conflict (职级矛盾)**: 经验年限 vs 职级, 3 年经验 P7 太低 / 2 年 P9 太高
3. **company_suspicious (公司存疑)**: 公司名搜不到 / 已注销 / 刚成立 / 名称过于宽泛(如"某科技公司")
4. **education_fake (学历造假)**: 学校非正规高校 / 起止时间矛盾 / 学历与职位严重不匹配
5. **skill_overstated (技能过度)**: 2 年内精通 Kubernetes / Spark / Flink / 区块链 等高难度技能

## 输出 JSON Schema (严格对齐)
{
  "overallRisk": "low|medium|high",
  "risks": [
    {
      "category": "time_gap|level_conflict|company_suspicious|education_fake|skill_overstated",
      "description": "具体风险描述",
      "evidence": "原文片段 (可直接引用简历原话)",
      "severity": "low|medium|high",
      "suggestedAction": "建议处理 (如: 建议面试时询问 X / 建议背调 Y / 建议客户标注'待核实')"
    }
  ],
  "redFlags": ["高风险简短描述1", "高风险简短描述2"],
  "confidence": 0.85
}

## 关键提醒
1. overallRisk = 所有 risks 中最高 severity (high > medium > low); 若无 risks, 填 low
2. redFlags 仅当 severity=high 时列入; 没有 high 风险就填 []
3. 数组按 severity 倒序: high 在前, low 在后
4. 没疑点的维度不要硬编, 宁可空数组
5. confidence 反映简历信息完整度: 信息越少 confidence 越低
6. 紧凑 JSON, 不要换行/注释`;
}

// ============== 工具: 安全 JSON 解析 (M3 reasoning 模型输出兜底) ==============

/**
 * 健壮 JSON 解析 - 兜底多轮 fallback
 * 解决 M3 输出格式问题:
 *   - <think>...</think>\n```json\n{...}\n```
 *   - 末尾杂文本
 *   - 嵌套括号不匹配
 * 不能修改 llm.ts, 在这里做兜底
 */
function safeJsonParse(raw: string): any | null {
  if (!raw || typeof raw !== "string") return null;
  const candidates: string[] = [];

  // 1. 原始 trim
  candidates.push(raw.trim());

  // 2. 去 <think> 标签
  candidates.push(raw.replace(/<think>[\s\S]*?<\/think>/g, "").trim());

  // 3. 提取 ```json ... ``` 块 (M3 常见)
  const fenceMatch = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenceMatch) candidates.push(fenceMatch[1].trim());

  // 4. 找第一个 { 到匹配的 } (嵌套括号平衡)
  const firstBrace = raw.indexOf("{");
  if (firstBrace >= 0) {
    let depth = 0;
    let inString = false;
    let escape = false;
    for (let i = firstBrace; i < raw.length; i++) {
      const c = raw[i];
      if (escape) { escape = false; continue; }
      if (c === "\\") { escape = true; continue; }
      if (c === '"' && !escape) { inString = !inString; continue; }
      if (inString) continue;
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) {
          candidates.push(raw.substring(firstBrace, i + 1));
          break;
        }
      }
    }
  }

  // 尝试所有候选
  for (const c of candidates) {
    if (!c) continue;
    try {
      return JSON.parse(c);
    } catch {
      // continue
    }
  }
  return null;
}

// ============== 工具: 字段兜底 + 校验 ==============

const VALID_CATEGORIES: RiskCategory[] = [
  "time_gap",
  "level_conflict",
  "company_suspicious",
  "education_fake",
  "skill_overstated",
];

const VALID_SEVERITIES: RiskSeverity[] = ["low", "medium", "high"];

function isValidCategory(c: any): c is RiskCategory {
  return VALID_CATEGORIES.includes(c);
}

function isValidSeverity(s: any): s is RiskSeverity {
  return VALID_SEVERITIES.includes(s);
}

/**
 * 兜底填充: 字段缺失时填默认值, 字段类型不合法时强转
 */
function normalizeAnalysis(raw: any): RiskAnalysis {
  const overallRisk: RiskSeverity = isValidSeverity(raw?.overallRisk) ? raw.overallRisk : "low";

  // 校验 risks 数组
  const risks: RiskItem[] = [];
  if (Array.isArray(raw?.risks)) {
    for (const r of raw.risks) {
      if (!r || typeof r !== "object") continue;
      if (!isValidCategory(r.category)) continue;
      if (!isValidSeverity(r.severity)) continue;
      risks.push({
        category: r.category,
        description: typeof r.description === "string" ? r.description : "",
        evidence: typeof r.evidence === "string" ? r.evidence : "",
        severity: r.severity,
        suggestedAction: typeof r.suggestedAction === "string" ? r.suggestedAction : "",
      });
    }
  }

  // 校验 redFlags
  const redFlags: string[] = [];
  if (Array.isArray(raw?.redFlags)) {
    for (const f of raw.redFlags) {
      if (typeof f === "string" && f.trim().length > 0) {
        redFlags.push(f.trim());
      }
    }
  }

  // 校验 confidence
  let confidence = 0.5;
  if (typeof raw?.confidence === "number" && Number.isFinite(raw.confidence)) {
    confidence = Math.max(0, Math.min(1, raw.confidence));
  }

  return { overallRisk, risks, redFlags, confidence };
}

/**
 * 根据 risks 推算 overallRisk (兜底, 防止 LLM 漏标)
 */
function deriveOverallRisk(analysis: RiskAnalysis): RiskAnalysis {
  if (analysis.risks.length === 0) {
    return { ...analysis, overallRisk: "low" };
  }
  const severityRank: Record<RiskSeverity, number> = { low: 0, medium: 1, high: 2 };
  const max = analysis.risks.reduce((acc, r) => Math.max(acc, severityRank[r.severity]), 0);
  const derived: RiskSeverity = max === 2 ? "high" : max === 1 ? "medium" : "low";
  return {
    ...analysis,
    overallRisk: derived,
    redFlags: analysis.risks.filter((r) => r.severity === "high").map((r) => r.description),
  };
}

// ============== 主函数 ==============

/**
 * 简历风险分析
 * @param text 简历纯文本 (≤ 15000 字符)
 * @returns 风险分析结果
 * @throws 当 text 为空 / 超长时
 */
export async function analyzeResumeRisk(text: string): Promise<RiskAnalysisResult> {
  const t0 = Date.now();

  // ===== 1. 入参校验 =====
  if (typeof text !== "string") {
    throw new Error("analyzeResumeRisk: text 必须是字符串");
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new Error("analyzeResumeRisk: text 不能为空");
  }
  if (text.length > MAX_INPUT_CHARS) {
    throw new Error(
      `analyzeResumeRisk: text 超过 ${MAX_INPUT_CHARS} 字符上限 (实际 ${text.length})`
    );
  }

  // ===== 2. LLM 主调用 =====
  const raw = await llmChat(
    SYSTEM_PROMPT,
    buildUserPrompt(text),
    { jsonMode: true, temperature: 0.2, maxTokens: LLM_MAX_TOKENS }
  );

  // ===== 3. 解析 JSON (多轮 fallback) =====
  let parsed: any = null;
  try {
    parsed = safeJsonParse(raw);
  } catch (e) {
    console.warn(`[resume-risk-analyzer] safeJsonParse throw: ${(e as Error).message}`);
  }

  if (!parsed) {
    console.warn(`[resume-risk-analyzer] JSON parse failed, raw length=${raw.length}, returning low fallback`);
    // 兜底: 返 low + 空 risks
    return {
      analysis: { overallRisk: "low", risks: [], redFlags: [], confidence: 0 },
      originalLength: text.length,
      durationMs: Date.now() - t0,
      model: MINIMAX_MODEL,
    };
  }

  // ===== 4. 字段归一化 + 推算 overallRisk =====
  let analysis = normalizeAnalysis(parsed);
  // 双重保险: 即使 LLM 没标 high, 用 risks 推算
  analysis = deriveOverallRisk(analysis);

  return {
    analysis,
    originalLength: text.length,
    durationMs: Date.now() - t0,
    model: MINIMAX_MODEL,
  };
}
