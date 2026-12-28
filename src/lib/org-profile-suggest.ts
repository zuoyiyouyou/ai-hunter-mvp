// AI Hunter · 客户组织画像建议 (2026-12-10)
//
// ============== 定位 ==============
//
// 「组织适配」数据采集的第一环: **录入客户时, 由 AI 给出组织画像的建议**,
// 顾问核对后落库。为什么要 AI 给建议而不是让顾问手填 5 个字段:
//
//   - 顾问填 5 个字段的成本很高 (尤其"文化关键词""决策方式"这类模糊项),
//     而这些信息**本来就散落在 JD、沟通记录和客户官网里** —— 让 AI 先读一遍
//     给出草稿, 顾问只需要改, 比从零填快得多。
//   - 这是「录入时即时建议」路线: 不依赖存量数据, 数据从**产生的那一刻**就有了。
//
// ============== 铁律 ==============
//
// 1. **只给建议, 不写库** —— 写入由顾问点确认后走正常编辑接口。
//    (照搬 stage-advisor 的既定设计: "AI 是建议不是自动")
// 2. **低置信度不显示** —— 低于门槛的建议当作没有, 免得顾问被垃圾建议干扰。
// 3. **枚举必须落得住** —— 落不进枚举的值直接丢弃 (落不进来的没法聚合统计)。
// 4. **只描述组织, 不描述人** —— 严禁在这里出现年龄/性别等候选人属性。

import { llmChat, safeJsonParse } from "@/lib/llm";
import {
  normalizeOrgProfile,
  ORG_PROFILE_LABELS,
  ORG_PROFILE_FIELDS,
  ORG_PROFILE_OPTIONS,
  type OrgProfileField,
  type OrgProfileFields,
} from "@/lib/preference-schema";

export interface OrgProfileSuggestInput {
  /** 客户名 (例: 某某科技) */
  clientName: string;
  industry?: string | null;
  /** 团队规模 (Client.size, 例 "500-2000") */
  size?: string | null;
  /** 融资阶段 (Client.funding) */
  funding?: string | null;
  website?: string | null;
  /** 该客户下在招岗位的 JD 文本 (可选, 有则建议更准) */
  jdText?: string | null;
  /** 与该客户的沟通记录摘要 (可选) */
  communicationSummary?: string | null;
  /** 该客户在招岗位标题 (可选) */
  jobTitles?: string[] | null;
}

export interface OrgProfileSuggestion {
  field: OrgProfileField;
  label: string;
  value: string | null;
  confidence: number;
  /** 该字段的候选枚举 (给 UI 做下拉) */
  options: readonly string[] | null;
  /** 为什么这么判断 (短句, 给顾问核对) */
  reason?: string | null;
}

export interface OrgProfileSuggestResult {
  ok: boolean;
  suggestions: OrgProfileSuggestion[];
  /** 被丢弃的字段 (置信度不足 / 落不进枚举) */
  rejected: string[];
  error?: string;
}

const SYSTEM_PROMPT = `你是一位资深猎头顾问的助手, 负责为招聘客户补全「组织画像」。

组织画像描述的是**这个组织本身**, 不是某个人。它回答: 这个人放到这个组织里, 会不会格格不入。

你只需要输出 JSON, 不要任何解释文字, 不要 markdown 代码块。

输出格式:
{
  "orgStage": { "value": "0→1 | 1→10 | 守成期 | 转型期 | 不确定", "confidence": 0.0-1.0, "reason": "一句话依据" },
  "decisionStyle": { "value": "决策快 | 决策中 | 决策慢 | 层级审批多 | 不确定", "confidence": 0.0-1.0, "reason": "一句话依据" },
  "reportingLine": { "value": "直属创始人 | 部门总监/VP | 同级平级团队 | 技术负责人 | 不确定", "confidence": 0.0-1.0, "reason": "一句话依据" },
  "incentiveStructure": { "value": "现金为主 | 期权为主 | 混合 | 不确定", "confidence": 0.0-1.0, "reason": "一句话依据" },
  "cultureKeywords": { "value": "逗号分隔的文化关键词, 最多 8 个", "confidence": 0.0-1.0, "reason": "一句话依据" }
}

硬性要求:
1. 信息不足时, 该字段的 value 填 "不确定", confidence 填低分 (低于 0.3)。**不要编造**。
2. confidence 反映你的把握: 0.9+ = 原文里明确写了; 0.6-0.8 = 可以合理推断; 0.3-0.6 = 弱信号; < 0.3 = 基本没有依据。
3. 严禁输出年龄、性别、婚育、籍贯、院校出身等**个人属性** —— 那些是候选人属性, 与组织无关, 出现即为错误。
4. cultureKeywords 最多 8 个, 每个不超过 20 字, 例: "结果导向, 高密度协作, 允许试错"。
5. 五个字段都要输出, 没有依据就给 "不确定" + 低分。`;

/** 构造提示词里的上下文 (只有非空项才进, 省 token 也少误导) */
function buildContext(input: OrgProfileSuggestInput): string {
  const lines: string[] = [];
  lines.push(`客户名称: ${input.clientName}`);
  if (input.industry) lines.push(`行业: ${input.industry}`);
  if (input.size) lines.push(`团队规模: ${input.size}`);
  if (input.funding) lines.push(`融资阶段: ${input.funding}`);
  if (input.website) lines.push(`官网: ${input.website}`);
  if (input.jobTitles?.length) lines.push(`在招岗位: ${input.jobTitles.slice(0, 5).join(" / ")}`);
  if (input.jdText) lines.push(`岗位 JD 原文:\n${String(input.jdText).slice(0, 4000)}`);
  if (input.communicationSummary) {
    lines.push(`与客户的沟通记录摘要:\n${String(input.communicationSummary).slice(0, 3000)}`);
  }
  return lines.join("\n");
}

/**
 * 生成组织画像建议。
 *
 * 失败不抛, 返回 ok:false —— 与仓库其它 LLM 封装口径一致 (graceful)。
 */
export async function suggestOrgProfile(
  input: OrgProfileSuggestInput,
  opts?: { minConfidence?: number },
): Promise<OrgProfileSuggestResult> {
  if (!input?.clientName || !String(input.clientName).trim()) {
    return { ok: false, suggestions: [], rejected: [], error: "缺少 clientName" };
  }
  try {
    const raw = await llmChat(SYSTEM_PROMPT, buildContext(input), {
      temperature: 0.2,
      jsonMode: true,
      maxTokens: 2000,
    });
    const parsed = safeJsonParse<Record<string, unknown>>(raw);
    const norm = normalizeOrgProfile(parsed, opts);

    const suggestions: OrgProfileSuggestion[] = [];
    for (const field of ORG_PROFILE_FIELDS) {
      const value = norm.fields[field];
      if (value === null) continue;
      const rawEntry = (parsed as any)?.[field];
      const reason =
        rawEntry && typeof rawEntry === "object" && typeof rawEntry.reason === "string"
          ? rawEntry.reason.slice(0, 120)
          : null;
      suggestions.push({
        field,
        label: ORG_PROFILE_LABELS[field],
        value,
        confidence: norm.confidences[field] ?? 0,
        options: ORG_PROFILE_OPTIONS[field],
        reason,
      });
    }
    return { ok: true, suggestions, rejected: norm.rejected };
  } catch (e: any) {
    return {
      ok: false,
      suggestions: [],
      rejected: [],
      error: String(e?.message ?? e).slice(0, 200),
    };
  }
}
