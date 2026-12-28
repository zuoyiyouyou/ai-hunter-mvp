// AI Hunter · 候选人偏好提取 (2026-12-10)
//
// ============== 定位 ==============
//
// 「组织适配」数据采集的第二环: 把「这个人要什么」从顾问脑子里挪到库里。
//
// 原料有两条:
//   1. **沟通记录** (Communication.transcript / aiSummary / content) —— 候选人
//      自己说出来的诉求, 最可信。
//   2. **简历与画像** —— 候选人做过什么、在什么环境待过 (推断, 可信度低一档)。
//
// 路线是「录入时即时建议」: 有新的沟通记录写入, 或顾问点"提取偏好"时,
// 调一次 LLM 把诉求结构化成白名单维度, 顾问核对后落库。
//
// ============== 铁律 ==============
//
// 1. **只给建议, 不写库** (顾问确认后由 API 落库)。
// 2. **维度白名单**: 只能是岗位相关维度。年龄/性别/婚育/籍贯/院校出身
//    一律拒绝 —— 详见 src/lib/preference-schema.ts 的说明。
// 3. **低置信度不落库**: 低于 0.6 的建议直接丢, 不给顾问添噪音。
// 4. **带证据**: 每条建议要带一小段依据, 顾问才能核对。

import { llmChat, safeJsonParse } from "@/lib/llm";
import {
  normalizePreferenceList,
  PREFERENCE_DIMENSION_LABELS,
  PREFERENCE_DIMENSIONS,
  type NormalizedPreference,
} from "@/lib/preference-schema";

export interface PreferenceSuggestInput {
  candidateName: string;
  /** 候选人当前岗位/公司 */
  currentPosition?: string | null;
  currentCompany?: string | null;
  totalWorkYears?: number | null;
  /** 简历要点摘要 (可由调用方拼好) */
  resumeSummary?: string | null;
  /** 沟通记录 (内容 + 来源 id + 时间) */
  communications?: Array<{
    id: string;
    type?: string | null;
    occurredAt?: string | null;
    content?: string | null;
    transcript?: string | null;
    aiSummary?: string | null;
  }>;
  /** 顾问额外补充的上下文 (例: "这个岗位要带 10 人团队") */
  extraContext?: string | null;
}

export interface PreferenceSuggestion extends NormalizedPreference {
  label: string;
}

export interface PreferenceSuggestResult {
  ok: boolean;
  suggestions: PreferenceSuggestion[];
  rejected: { reason: string; dimension?: string }[];
  error?: string;
}

const SYSTEM_PROMPT = `你是一位资深猎头顾问的助手, 负责从沟通记录中提取**候选人的诉求偏好**。

偏好回答的是「这个人要什么」(用于判断他能不能在这个岗位上待得住), 不是「这个人是什么」。

你只需要输出 JSON, 不要任何解释文字, 不要 markdown 代码块。

输出格式:
{
  "preferences": [
    {
      "dimension": "workStyle | expectReporting | incentive | motivation | growthPreference | stabilityPriority",
      "value": "一句话人话描述",
      "confidence": 0.0-1.0,
      "evidence": "支撑这条判断的原文片段 (短句, 不超过 60 字)",
      "sourceCommunicationId": "该条依据来自哪条沟通记录的 id (没有就留空)"
    }
  ]
}

维度含义 (只能从中选):
- workStyle: 工作方式偏好 (独立执行 / 深度协作 / 带团队)
- expectReporting: 期望的汇报关系 (直属创始人 / 部门总监 / 期望有直接汇报对象 …)
- incentive: 激励偏好 (现金 / 期权 / 混合 / 稳定性优先)
- motivation: 职业动机 (钱 / 权 / 技术 / 稳定 / 平台 / 团队 …)
- growthPreference: 成长偏好 (带团队 / 深度专精 / 快速换赛道)
- stabilityPriority: 对稳定性的敏感度

硬性要求:
1. **严禁输出**年龄、性别、婚育、籍贯、民族、院校出身、健康状况、政治倾向 —— 这些不是偏好, 且是合规红线。出现即为错误。
2. 没有依据的维度**不要输出**。宁可少输出, 也不要编。
3. confidence 反映证据强度: 0.9+ = 候选人明确说过; 0.6-0.8 = 可以合理推断; < 0.6 = 弱信号 (系统会自动丢弃)。
4. 同一个维度最多输出一条, 取证据最强的那条。
5. value 不超过 40 字, evidence 不超过 60 字。`;

/** 选要喂给模型的沟通记录正文 (transcript 优先, 其次 aiSummary, 最后 content) */
function pickBody(c: PreferenceSuggestInput["communications"] extends undefined ? never : NonNullable<PreferenceSuggestInput["communications"]>[number]): string | null {
  const t = c.transcript?.trim();
  if (t) return t;
  const s = c.aiSummary?.trim();
  if (s) return s;
  const body = c.content?.trim();
  if (body) return body;
  return null;
}

function buildContext(input: PreferenceSuggestInput): string {
  const lines: string[] = [];
  lines.push(`候选人: ${input.candidateName}`);
  if (input.currentPosition) lines.push(`当前职位: ${input.currentPosition}`);
  if (input.currentCompany) lines.push(`当前公司: ${input.currentCompany}`);
  if (typeof input.totalWorkYears === "number") lines.push(`工作年限: ${input.totalWorkYears}`);
  if (input.resumeSummary) lines.push(`简历要点:\n${String(input.resumeSummary).slice(0, 3000)}`);

  const comms = (input.communications ?? [])
    .map((c) => ({ c, body: pickBody(c) }))
    .filter((x) => !!x.body)
    .slice(0, 10);
  if (comms.length) {
    lines.push("沟通记录:");
    for (const { c, body } of comms) {
      const at = c.occurredAt ? String(c.occurredAt).slice(0, 10) : "";
      lines.push(`- [id=${c.id}${at ? ` ${at}` : ""}${c.type ? ` ${c.type}` : ""}] ${String(body).slice(0, 800)}`);
    }
  }
  if (input.extraContext) lines.push(`顾问补充:\n${String(input.extraContext).slice(0, 1000)}`);
  return lines.join("\n");
}

/**
 * 提取候选人偏好建议。
 *
 * 失败不抛, 返回 ok:false (与仓库其它 LLM 封装口径一致)。
 */
export async function suggestCandidatePreferences(
  input: PreferenceSuggestInput,
  opts?: { minConfidence?: number },
): Promise<PreferenceSuggestResult> {
  if (!input?.candidateName || !String(input.candidateName).trim()) {
    return { ok: false, suggestions: [], rejected: [], error: "缺少 candidateName" };
  }
  try {
    const raw = await llmChat(SYSTEM_PROMPT, buildContext(input), {
      temperature: 0.2,
      jsonMode: true,
      maxTokens: 2000,
    });
    const parsed = safeJsonParse<{ preferences?: unknown }>(raw);
    const norm = normalizePreferenceList(parsed?.preferences, opts);

    const suggestions: PreferenceSuggestion[] = norm.kept.map((p) => ({
      ...p,
      label: PREFERENCE_DIMENSION_LABELS[p.dimension],
    }));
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

/** 导出维度列表 (给 UI 渲染已录维度) */
export { PREFERENCE_DIMENSIONS, PREFERENCE_DIMENSION_LABELS };
