// AI Hunter · 偏好与组织画像的纯函数规则层 (2026-12-10)
//
// ============== 为什么要有这个文件 ==============
//
// 「组织适配」这件事要落地, 第一步是**把数据采上来**。但"采"这件事有两个坑:
//
// 1. **合规坑**: 候选人偏好很容易滑向"年龄/性别/婚育/籍贯/院校出身"。
//    这些既是法律红线, 也是"文化契合"的常见代理变量 —— 一旦存进库,
//    后面做匹配加权时就会变成隐性的歧视筛子。
//    ⇒ 这里用**硬白名单**: 维度不在白名单里, 一律拒绝, 不给"绕过"的余地。
//
// 2. **脏数据坑**: LLM 建议会反复提取同一个维度, 如果每次都插一行,
//    同一个维度会出现五条互相矛盾的值 (这正是顾问提醒的"重复提取产生垃圾行")。
//    ⇒ 统一按 (candidateId, dimension) 折叠, 取置信度最高的那条。
//
// ============== 分层 ==============
//
//   本文件 = 纯函数 (无 IO、无 DB、无副作用) ⇒ 可被性质测试直接覆盖。
//   org-profile.ts / candidate-preference-suggest.ts = 调 LLM + 读写库。
//
// 白名单是**岗位相关**的: 只回答"这个人要什么", 不回答"这个人是什么"。

/** 允许的偏好维度 (岗位相关, 与"这个人是什么"无关) */
export const PREFERENCE_DIMENSIONS = [
  /** 工作方式偏好: 独立执行 vs 深度协作 vs 带团队 */
  "workStyle",
  /** 期望的汇报关系: 直属创始人 / 部门总监 / 期望有直接汇报对象等 */
  "expectReporting",
  /** 激励偏好: 现金 / 期权 / 混合 / 稳定性优先 */
  "incentive",
  /** 职业动机: 钱 / 权 / 技术 / 稳定 / 平台 / 团队等 */
  "motivation",
  /** 成长偏好: 带团队 / 深度专精 / 快速换赛道 */
  "growthPreference",
  /** 对稳定性的敏感度 (客户常问"稳不稳", 候选人常答"想稳") */
  "stabilityPriority",
] as const;

export type PreferenceDimension = (typeof PREFERENCE_DIMENSIONS)[number];

/** 维度中文名 (UI 用) */
export const PREFERENCE_DIMENSION_LABELS: Record<PreferenceDimension, string> = {
  workStyle: "工作方式偏好",
  expectReporting: "期望汇报关系",
  incentive: "激励偏好",
  motivation: "职业动机",
  growthPreference: "成长偏好",
  stabilityPriority: "稳定性敏感度",
};

/**
 * 明确禁止的维度 (即使 LLM 抽到了也直接丢掉)。
 *
 * 为什么单独列一张表而不是"不在白名单就丢": 因为这些词**特别容易被抽出来**
 * (从简历的出生年份、毕业院校、称谓都能推出来), 值得单独留痕,
 * 方便以后审计"到底有没有被拒过"。
 */
export const FORBIDDEN_DIMENSIONS = [
  "age",
  "gender",
  "sex",
  "maritalStatus",
  "marriage",
  "birthplace",
  "hometown",
  "nationality",
  "ethnicity",
  "school",
  "university",
  "education",
  "religion",
  "health",
  "pregnancy",
  "political",
] as const;

/** 置信度门槛: 低于此值不落库 (照搬 stage-advisor 的 0.6 口径) */
export const PREFERENCE_MIN_CONFIDENCE = 0.6;

/** 单条 value 的最大长度 (防 LLM 写一整段散文) */
export const PREFERENCE_VALUE_MAX_LEN = 200;

/** 单条 evidence 的最大长度 */
export const PREFERENCE_EVIDENCE_MAX_LEN = 300;

export interface RawPreferenceItem {
  dimension?: unknown;
  value?: unknown;
  confidence?: unknown;
  evidence?: unknown;
  sourceCommunicationId?: unknown;
}

export interface NormalizedPreference {
  dimension: PreferenceDimension;
  value: string;
  confidence: number;
  evidence: string | null;
  sourceCommunicationId: string | null;
  source: "ai" | "manual";
}

/** 判断是否白名单维度 */
export function isAllowedDimension(d: unknown): d is PreferenceDimension {
  return typeof d === "string" && (PREFERENCE_DIMENSIONS as readonly string[]).includes(d);
}

/** 判断是否被禁维度 (用于审计留痕) */
export function isForbiddenDimension(d: unknown): boolean {
  if (typeof d !== "string") return false;
  const s = d.toLowerCase();
  return (FORBIDDEN_DIMENSIONS as readonly string[]).some((f) => s.includes(f.toLowerCase()));
}

function clampConfidence(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function cleanText(v: unknown, maxLen: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

/**
 * 归一化单条建议。
 *
 * 规则:
 *   - 维度不在白名单 ⇒ 丢弃 (禁用维度单独计数, 供审计)
 *   - value 空 ⇒ 丢弃
 *   - confidence < 门槛 ⇒ 丢弃
 *   - evidence / sourceCommunicationId 可空
 */
export function normalizePreferenceItem(
  raw: RawPreferenceItem,
  opts?: { minConfidence?: number; source?: "ai" | "manual" },
): NormalizedPreference | null {
  const min = opts?.minConfidence ?? PREFERENCE_MIN_CONFIDENCE;
  if (!isAllowedDimension(raw.dimension)) return null;
  const value = cleanText(raw.value, PREFERENCE_VALUE_MAX_LEN);
  if (!value) return null;
  const confidence = clampConfidence(raw.confidence);
  if (confidence < min) return null;
  const evidence = cleanText(raw.evidence, PREFERENCE_EVIDENCE_MAX_LEN);
  const sourceCommunicationId = cleanText(raw.sourceCommunicationId, 64);
  return {
    dimension: raw.dimension,
    value,
    confidence,
    evidence,
    sourceCommunicationId,
    source: opts?.source ?? "ai",
  };
}

/**
 * 归一化一批建议 + 按 (candidateId, dimension) 折叠。
 *
 * 折叠规则: 同一维度取**置信度最高**的那条; 同置信度时取**后出现**的
 * (LLM 后面的推断通常更具体, 且与"后来的沟通更接近现状"一致)。
 */
export function normalizePreferenceList(
  rawList: unknown,
  opts?: { minConfidence?: number; source?: "ai" | "manual" },
): { kept: NormalizedPreference[]; rejected: { reason: string; dimension?: string }[] } {
  const list = Array.isArray(rawList) ? rawList : [];
  const kept: NormalizedPreference[] = [];
  const rejected: { reason: string; dimension?: string }[] = [];

  for (const raw of list) {
    const item = raw as RawPreferenceItem;
    const dim = typeof item?.dimension === "string" ? item.dimension : undefined;
    if (dim && isForbiddenDimension(dim)) {
      rejected.push({ reason: "forbidden_dimension", dimension: dim });
      continue;
    }
    if (!isAllowedDimension(item?.dimension)) {
      rejected.push({ reason: "dimension_not_allowed", dimension: dim });
      continue;
    }
    const norm = normalizePreferenceItem(item, opts);
    if (!norm) {
      rejected.push({
        reason:
          typeof item?.value === "string" && item.value.trim()
            ? "low_confidence_or_empty"
            : "empty_value",
        dimension: dim,
      });
      continue;
    }
    kept.push(norm);
  }

  // 折叠: 同维度取置信度最高
  const byDim = new Map<PreferenceDimension, NormalizedPreference>();
  for (const p of kept) {
    const prev = byDim.get(p.dimension);
    if (!prev || p.confidence >= prev.confidence) byDim.set(p.dimension, p);
  }
  return { kept: [...byDim.values()], rejected };
}

/**
 * 组织画像字段定义 (客户侧)。
 *
 * 取值用自由文本存库, 但**建议值**走这里的枚举, 保证 AI 建议出来的
 * 东西是可聚合的 (不然没法统计"多少客户处在 0→1 阶段")。
 */
export const ORG_STAGES = ["0→1", "1→10", "守成期", "转型期", "不确定"] as const;
export const DECISION_STYLES = ["决策快", "决策中", "决策慢", "层级审批多", "不确定"] as const;
export const REPORTING_LINES = [
  "直属创始人",
  "部门总监/VP",
  "同级平级团队",
  "技术负责人",
  "不确定",
] as const;
export const INCENTIVE_STRUCTURES = ["现金为主", "期权为主", "混合", "不确定"] as const;

export interface OrgProfileFields {
  orgStage: string | null;
  decisionStyle: string | null;
  reportingLine: string | null;
  incentiveStructure: string | null;
  cultureKeywords: string | null;
}

/** 组织画像字段的键 (与 Client 表列名一致) */
export const ORG_PROFILE_FIELDS = [
  "orgStage",
  "decisionStyle",
  "reportingLine",
  "incentiveStructure",
  "cultureKeywords",
] as const;

export type OrgProfileField = (typeof ORG_PROFILE_FIELDS)[number];

/** 每个字段的枚举候选 (cultureKeywords 是自由文本, 无枚举) */
export const ORG_PROFILE_OPTIONS: Record<OrgProfileField, readonly string[] | null> = {
  orgStage: ORG_STAGES,
  decisionStyle: DECISION_STYLES,
  reportingLine: REPORTING_LINES,
  incentiveStructure: INCENTIVE_STRUCTURES,
  cultureKeywords: null,
};

/** 字段中文名 (UI 用) */
export const ORG_PROFILE_LABELS: Record<OrgProfileField, string> = {
  orgStage: "组织阶段",
  decisionStyle: "决策方式",
  reportingLine: "汇报层级",
  incentiveStructure: "激励结构",
  cultureKeywords: "文化关键词",
};

function matchEnum(value: string, options: readonly string[]): string | null {
  const s = value.trim();
  if (!s) return null;
  for (const o of options) {
    if (o === s) return o;
  }
  // 宽松匹配: 包含关系 (LLM 可能写 "处于 0 到 1 阶段")
  const hit = options.find((o) => s.includes(o) || o.includes(s));
  return hit ?? null;
}

/**
 * 归一化组织画像建议。
 *
 * 规则:
 *   - 枚举字段: 必须能落到枚举里, 否则丢弃 (落不进来的值没法聚合)
 *   - cultureKeywords: 逗号分隔, 去重, 最多 8 个, 每个 ≤ 20 字
 *   - "不确定" 视为有效答案 (顾问填"不确定"也是一种诚实的信息)
 */
export function normalizeOrgProfile(
  raw: Record<string, unknown> | null | undefined,
  opts?: { minConfidence?: number },
): { fields: OrgProfileFields; confidences: Partial<Record<OrgProfileField, number>>; rejected: string[] } {
  const min = opts?.minConfidence ?? PREFERENCE_MIN_CONFIDENCE;
  const fields: OrgProfileFields = {
    orgStage: null,
    decisionStyle: null,
    reportingLine: null,
    incentiveStructure: null,
    cultureKeywords: null,
  };
  const confidences: Partial<Record<OrgProfileField, number>> = {};
  const rejected: string[] = [];
  if (!raw || typeof raw !== "object") return { fields, confidences, rejected };

  for (const key of ORG_PROFILE_FIELDS) {
    const entry = (raw as any)[key];
    if (entry === undefined || entry === null) continue;
    const valueRaw = typeof entry === "object" ? entry.value : entry;
    const confRaw = typeof entry === "object" ? entry.confidence : (raw as any)[`${key}Confidence`];
    const confidence = clampConfidence(confRaw);
    if (confidence < min) {
      rejected.push(key);
      continue;
    }
    if (key === "cultureKeywords") {
      const text = cleanText(valueRaw, 400);
      if (!text) {
        rejected.push(key);
        continue;
      }
      const kws = Array.from(
        new Set(
          text
            .split(/[,，、;；\s]+/)
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      )
        .slice(0, 8)
        .map((s) => (s.length > 20 ? s.slice(0, 20) : s));
      if (!kws.length) {
        rejected.push(key);
        continue;
      }
      fields.cultureKeywords = kws.join(",");
      confidences.cultureKeywords = confidence;
      continue;
    }
    const options = ORG_PROFILE_OPTIONS[key]!;
    const matched = matchEnum(String(valueRaw ?? ""), options);
    if (!matched) {
      rejected.push(key);
      continue;
    }
    fields[key] = matched;
    confidences[key] = confidence;
  }

  return { fields, confidences, rejected };
}

/**
 * 判断某个组织画像字段是否已有值 (已填的字段不该被 AI 建议覆盖,
 * 除非顾问显式点了"覆盖")。
 */
export function filledOrgProfileFields(fields: OrgProfileFields): OrgProfileField[] {
  return ORG_PROFILE_FIELDS.filter((k) => {
    const v = fields[k];
    return typeof v === "string" && v.trim().length > 0;
  });
}
