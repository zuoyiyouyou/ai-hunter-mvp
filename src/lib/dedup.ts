// AI Hunter · D1 #3 工具: 智能查重
// 3 维查重算法: 精确匹配 → 公司匹配 → LLM 履历段模糊匹配
// 规格: ai-hunter-deliverables/7-ai-tools-spec/v1.0-spec.md (工具 #3)
//
// 设计要点
// - 置信度 < 0.7 走 manual_review (顾问人工判断)
// - 命中走 merge / create_new / manual_review 三选一
// - 用 prisma 真查 (不要 mock)
// - LLM 模糊匹配走 llmChat (M3, 不改 src/lib/llm.ts)

import { prisma } from "./prisma.ts";
import { llmChat } from "./llm.ts";

// ============== 类型 ==============

export interface DedupWorkExperience {
  company: string;
  title?: string;
  start?: string;
  end?: string;
  description?: string;
}

export interface DedupInput {
  name: string;
  phone?: string;
  email?: string;
  currentCompany?: string;
  currentPosition?: string;
  workExperiences?: DedupWorkExperience[];
}

export interface DedupMatch {
  candidateId: string;
  name: string;
  /** 命中的字段组合, 例如 ["name+phone", "name+company", "履历段 90% 相似"] */
  matchFields: string[];
  /** 字段级相似度 (精确/公司=1.0, 履历=LLM 给的 0-1) */
  similarity: number;
  /** 综合置信度 (取所有维度 max + LLM 校准) */
  confidence: number;
  /** 完整候选人数据 (供前端展示 + merge 决策) */
  candidate: any;
}

export interface DedupResult {
  isDuplicate: boolean;
  /** 整体置信度 (0-1) */
  confidence: number;
  /** 按 confidence 降序, 最多 5 个 */
  matches: DedupMatch[];
  /** merge / create_new / manual_review */
  recommendedAction: "merge" | "create_new" | "manual_review";
  reason?: string;
}

export interface DedupOptions {
  workspaceId?: string;
  /**
   * 排除某个候选人 id (2026-12-10)。
   * 为什么要: 查重最常见的用法是**顾问在人选详情页上查重** —— 拿这个人选自己去查。
   * 不排除自己的话, 精确匹配 (name+phone) 永远命中自己 ⇒ 页面永远显示"重复" ⇒ 功能不可用。
   */
  excludeCandidateId?: string;
  /** LLM 模糊匹配的候选数上限 (默认 5) */
  fuzzyCandidateLimit?: number;
  /** 置信度阈值, 低于此值走 manual_review (默认 0.7) */
  manualReviewThreshold?: number;
  /**
   * 跳过 LLM 履历模糊匹配 (2026-12-10)。
   * 什么时候用: **候选人都没有电话也没有邮箱**的时候。
   *   - 没有联系方式时, 姓名+履历像的人可能是同名不同人 ⇒ 模糊匹配误报率高;
   *   - 而且每个候选要一次 LLM 调用, 又慢又贵。
   *   这种场景只采信"姓名 + 现任公司"精确相等这一维 (置信度 0.85)。
   */
  skipFuzzy?: boolean;
}

// ============== LLM: 履历段相似度 ==============

const SYSTEM_PROMPT_DEDUP = `你是一位资深猎头系统的查重专家。
请基于两位候选人的工作履历(公司+职位+时间+职责),判断是否是同一个人或是否是高度关联的重复档案。
请严格按 JSON Schema 输出 0-1 之间的相似度,不要输出 JSON 外的任何文字。`;

async function llmWorkHistorySimilarity(
  nameA: string,
  expA: DedupWorkExperience[],
  nameB: string,
  expB: DedupWorkExperience[]
): Promise<number> {
  const userPrompt = `
请判断以下两位候选人的工作履历相似度 (0-1)。

## 候选人 A
姓名: ${nameA}
工作履历:
${JSON.stringify(expA, null, 2)}

## 候选人 B
姓名: ${nameB}
工作履历:
${JSON.stringify(expB, null, 2)}

## 输出 JSON Schema (严格)
{
  "similarity": 0.85,         // 0-1, 0=完全不同, 1=完全同一人
  "reasoning": "..."         // 一句话说明 (50字内)
}

## 判断标准
- 0.95+: 大概率同一人 (公司/时间/职位强吻合, 仅描述略有出入)
- 0.80-0.95: 高度疑似 (履历主线一致, 但缺 1-2 段或时间略有偏差)
- 0.60-0.80: 中度相关 (公司/行业有重叠, 需人工判断)
- <0.60: 完全不同 (返回 < 0.6)
`;

  try {
    const raw = await llmChat(SYSTEM_PROMPT_DEDUP, userPrompt, {
      temperature: 0.1,
      jsonMode: true,
      maxTokens: 800, // M3 reasoning 长, 留足空间
    });
    const parsed = JSON.parse(raw);
    const sim = Number(parsed.similarity);
    if (Number.isFinite(sim) && sim >= 0 && sim <= 1) {
      return sim;
    }
    console.warn(`[dedup] LLM 返回 similarity 非法: ${raw.slice(0, 200)}`);
    return 0;
  } catch (e) {
    console.error(`[dedup] LLM 模糊匹配失败:`, (e as Error).message, `raw=${(e as any)?.raw?.slice?.(0, 100) || "n/a"}`);
    return 0; // 失败保守按 0, 走 manual_review
  }
}

// ============== 工具函数 ==============

function normalizeName(n: string): string {
  return (n || "").trim();
}

function normalizePhone(p?: string | null): string | null {
  if (!p) return null;
  const cleaned = p.replace(/[\s\-+]/g, "");
  return cleaned.length >= 7 ? cleaned : null;
}

function parseWorkExperiences(raw: string | null | undefined): DedupWorkExperience[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (Array.isArray(arr)) return arr;
  } catch {}
  return [];
}

function mapCandidateFields(c: any) {
  // 把 candidate 简化为 LLM 输入需要的关键字段
  return {
    name: c.name,
    currentCompany: c.currentCompany,
    currentPosition: c.currentPosition,
    workExperiences: parseWorkExperiences(c.workExperiences),
  };
}

// ============== 核心: 3 维查重 ==============

export async function dedupCandidate(
  input: DedupInput,
  opts: DedupOptions = {}
): Promise<DedupResult> {
  const {
    workspaceId,
    excludeCandidateId,
    fuzzyCandidateLimit = 5,
    manualReviewThreshold = 0.7,
    skipFuzzy = false,
  } = opts;

  const name = normalizeName(input.name);
  const phone = normalizePhone(input.phone);
  const email = input.email?.trim() || null;
  const currentCompany = input.currentCompany?.trim() || null;
  const workExperiences = input.workExperiences || [];

  if (!name) {
    return {
      isDuplicate: false,
      confidence: 0,
      matches: [],
      recommendedAction: "create_new",
      reason: "empty_name",
    };
  }

  // 候选筛选: 至少在 name / email / phone / company 之一上能匹配
  // 拉出 workspace 内的潜在重复, 再分维度打分
  const candidatePool = await prisma.candidate.findMany({
    where: {
      ...(workspaceId ? { workspaceId } : {}),
      // 2026-12-10: 查重时排除调用方自己 (顾问在人选页上查重的必需条件)
      ...(excludeCandidateId ? { id: { not: excludeCandidateId } } : {}),
      OR: [
        phone ? { phone: { contains: phone } } : undefined,
        email ? { email: { equals: email } } : undefined,
        { name: { contains: name } },
        currentCompany
          ? { currentCompany: { contains: currentCompany } }
          : undefined,
      ].filter(Boolean) as any,
    },
    take: 50, // 预筛, 避免全表扫
  });

  // === 维度 1: 精确匹配 (name + phone) ===
  const exactMatches: DedupMatch[] = [];
  if (phone) {
    for (const c of candidatePool) {
      if (
        c.name?.trim() === name &&
        normalizePhone(c.phone) === phone
      ) {
        exactMatches.push({
          candidateId: c.id,
          name: c.name,
          matchFields: ["name+phone"],
          similarity: 1.0,
          confidence: 1.0,
          candidate: c,
        });
      }
    }
  }

  // === 维度 2: 公司匹配 (name + currentCompany) ===
  const companyMatches: DedupMatch[] = [];
  if (currentCompany) {
    for (const c of candidatePool) {
      if (
        c.name?.trim() === name &&
        (c.currentCompany?.trim() || "") === currentCompany &&
        !exactMatches.find((m) => m.candidateId === c.id)
      ) {
        companyMatches.push({
          candidateId: c.id,
          name: c.name,
          matchFields: ["name+company"],
          similarity: 1.0,
          confidence: 0.85,
          candidate: c,
        });
      }
    }
  }

  // === 维度 3: LLM 履历段模糊匹配 ===
  // 排除已在精确/公司匹配里的, 取 top N
  const alreadyMatched = new Set([
    ...exactMatches.map((m) => m.candidateId),
    ...companyMatches.map((m) => m.candidateId),
  ]);
  const fuzzyCandidates = candidatePool
    .filter((c) => !alreadyMatched.has(c.id))
    .filter((c) => parseWorkExperiences(c.workExperiences).length > 0) // 履历非空才比
    .slice(0, fuzzyCandidateLimit);

  const fuzzyMatches: DedupMatch[] = [];
  // 2026-12-10: 无联系方式时跳过 LLM 模糊匹配 (误报高 + 慢)
  if (!skipFuzzy) {
    for (const c of fuzzyCandidates) {
      if (workExperiences.length === 0) continue;
      const sim = await llmWorkHistorySimilarity(
        name,
        workExperiences,
        c.name,
        parseWorkExperiences(c.workExperiences)
      );
      if (sim >= 0.6) {
        // 履历段相似度 0.6 起步, 95%+ 视为高度疑似
        fuzzyMatches.push({
          candidateId: c.id,
          name: c.name,
          matchFields: [`履历段 ${(sim * 100).toFixed(0)}% 相似`],
          similarity: sim,
          confidence: sim, // 履历段单独看, 置信度=相似度
          candidate: c,
        });
      }
    }
  }

  // === 合并 + 排序 ===
  // v0.7.7.7 修: 同 confidence 时优先选 updatedAt 最新的 (最近导入的)
  // 不然多次重复时总命中最早创建的 v1, 导致 v2/v3 的 history 永远空, 链不连续
  const allMatches = [...exactMatches, ...companyMatches, ...fuzzyMatches]
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      // 同 confidence, 优先 updatedAt 最新的
      return new Date(b.candidate.updatedAt).getTime() - new Date(a.candidate.updatedAt).getTime();
    })
    .slice(0, 5);

  // 整体置信度 = 最高 match 的 confidence
  const topConfidence = allMatches[0]?.confidence ?? 0;
  const isDuplicate = topConfidence >= manualReviewThreshold;

  let recommendedAction: DedupResult["recommendedAction"];
  if (!isDuplicate) {
    if (allMatches.length === 0) {
      recommendedAction = "create_new";
    } else {
      recommendedAction = "manual_review";
    }
  } else {
    // 命中: 履历段 90%+ 相似, 或 精确/公司 命中 → 建议 merge
    recommendedAction = "merge";
  }

  return {
    isDuplicate,
    confidence: topConfidence,
    matches: allMatches,
    recommendedAction,
    reason: isDuplicate
      ? `命中 ${allMatches[0]?.matchFields.join(", ")}`
      : allMatches.length > 0
        ? `有 ${allMatches.length} 个疑似但低于 ${manualReviewThreshold}`
        : "无重复",
  };
}

// ============== 单点快速查 (供 extension/check-duplicate 用) ==============

export interface QuickCheckResult {
  isDuplicate: boolean;
  candidate?: any;
  matchFields?: string[];
  confidence?: number;
  reason?: string;
}

/**
 * 快查命中集合的选择 (纯函数, 便于性质测试)。
 *
 * 有联系方式 (电话/邮箱) ⇒ 三个维度都采信。
 * **没有**联系方式 ⇒ 只采信 "name+company" 精确命中这一维。
 *   为什么: 猎聘/脉脉/51job 的简历页手机号是掩码的、邮箱要消耗沟通点数才拿得到,
 *   所以平台采集来的候选人**经常既没电话也没邮箱**。这时"姓名+履历像"很容易是同名不同人,
 *   误报率高; 而"姓名 + 现任公司 完全相等"基本就是同一个人。
 */
export function selectQuickMatches(matches: DedupMatch[], hasContact: boolean): DedupMatch[] {
  if (hasContact) return matches;
  return matches.filter((m) => m.matchFields.includes("name+company"));
}

/**
 * 早退 + 简化版: 给 extension API 用的, 命中即返 1 个, 模糊度 < 0.7 走 manual_review
 *
 * 2026-12-10 修: 原来这里 **"没有 phone 也没有 email 就直接返 isDuplicate=false"**。
 *   后果: 平台采集来的候选人几乎都没有联系方式 ⇒ 查重永远"无重复" ⇒
 *   (1) 扩展的"重复时给四个动作"永远不触发, 同一个人被反复录成新档案;
 *   (2) 顾问在人选页上查重, 对没有联系方式的候选人**也是永远查不出重复**。
 *   现在: 没有联系方式时**仍然查**, 但只采信 "name+company" 精确命中, 并跳过 LLM 模糊匹配。
 */
export async function quickCheckDuplicate(
  input: DedupInput,
  opts: DedupOptions = {}
): Promise<QuickCheckResult> {
  const phone = normalizePhone(input.phone);
  const email = input.email?.trim() || null;
  const name = normalizeName(input.name);
  const hasContact = !!(phone || email);
  const threshold = opts.manualReviewThreshold ?? 0.7;

  if (!name) {
    return { isDuplicate: false, reason: "empty_name" };
  }

  const result = await dedupCandidate(input, { ...opts, skipFuzzy: !hasContact });
  const matches = selectQuickMatches(result.matches, hasContact);
  const top = matches[0];

  if (!top) {
    return {
      isDuplicate: false,
      reason: result.matches.length > 0 ? "manual_review" : result.reason || "no_match",
    };
  }

  if (top.confidence < threshold) {
    // 有疑似但置信度低 → 返 1 个最像的, 让 UI 走人工 review 提示
    return {
      isDuplicate: false,
      reason: "manual_review",
      confidence: top.confidence,
      candidate: top.candidate,
      matchFields: top.matchFields,
    };
  }

  // 命中
  return {
    isDuplicate: true,
    confidence: top.confidence,
    candidate: top.candidate,
    matchFields: top.matchFields,
    reason: result.reason,
  };
}
