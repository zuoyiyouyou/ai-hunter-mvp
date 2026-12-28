// AI Hunter · 推荐质量复盘 (2026-12-17)
//
// 为什么做这一层:
//   系统已有推荐(Recommendation)、客户反馈(RecommendationFeedback)、面试纪要评估
//   (InterviewEvaluation)、面试分项评分(InterviewScore)、面试(Interview)、Offer、
//   项目候选人阶段(ProjectCandidate.stage) 与职位分析(Project.jobBrief),
//   之前的 /api/recommendations/stats 只做了「按 status 计数 + 拒绝原因 Top1」。
//   这里按「关键岗位招聘助手」的方法论出一版可解释的复盘:
//     - 不输出黑盒总分, 只给事实分布、漏斗、归因与规则化线索
//     - 样本不足必须标注 (!= 置信度 / caveats), 不足 3 条不打率
//     - 评估与客户结论不一致只列事实, 不做因果断言
//
// 本文件全部是纯函数 (不碰 DB、不调 LLM), 便于单测;
// 数据查询在 src/app/api/recommendations/retro/route.ts。
//
// 核心口径 (每个数字来自哪张表哪个字段):
//   - 推荐总数: Recommendation 行数 (按 workspace / projectId / sentAt 范围过滤)
//   - 最新反馈: RecommendationFeedback 按 recommendationId 分组, createdAt 最新的一条
//     ⇒ 同一条推荐多条 feedback 必须去重取最新, 不能直接按 feedback 行数计数
//   - 漏斗阶段:
//       已推荐 = Recommendation 总数
//       客户已读 = 有任意 feedback 或 status ∈ read/interview/rejected
//       约面 = 反馈历史出现 interview / 状态 interview / ProjectCandidate.stage ∈
//              interview+ / 有 Interview 记录 (排除 cancelled/no-show) / 有 Offer
//       已面试数 = 满足「约面」口径的推荐数
//       可评估数 = 有反馈 且 进入约面及以后的推荐数 (sample.evaluable)
//       Offer = Offer 表存在 (candidateId+projectId) 或 ProjectCandidate.stage ∈ offered
//       入职 = ProjectCandidate.stage ∈ hired/placed/onJob/onboarded
//   - 拒绝归因: 最新反馈 result === "rejected" 的推荐, 按 feedback.rejectReason 分组
//     (空值 → 「未填」; 五类以外的非空值 → 「其他」), 占比 = count / 拒绝总数 取整
//   - 面试评估: InterviewEvaluation.recommendation (五档, 取值见 RECOMMENDATION_VALUES),
//     overallScore 只在有值时统计; 软技能四项均值来自 result.softScores (非空项),
//     评估全部没有软技能分时回退到 InterviewScore 四列 (只统计非空)
//   - 硬性条件: InterviewEvaluation.result JSON 内的 hardChecks
//     [{ requirement, status: pass|fail|unknown, evidence }], 归一化后按 requirement 聚合
//   - 不一致线索:
//       ① 正面评估(strong-yes/yes) + 最新反馈 rejected
//       ② 负面评估(no/strong-no) + 客户推进到约面/Offer
//     每组 < 3 条 sampleSufficient=false 且 rate=null (只列事实不打率)
//   - 招对率 (hireQuality, 结果口径代理指标):
//       系统没有试用期/绩效评估数据, 不编造。
//       口径: 结果口径代理指标：以入职结果替代试用期绩效；非「关键岗位招聘助手」原文的试用期+绩效口径。
//       当前只能读取 ProjectCandidate.stage 当前值, 无法证明 stage=left 发生在入职之后 ⇒
//       降级为「结果达成率」: 可评估 = [已入职且未离开] + [未入职且最新反馈明确拒绝]
//       (stage=left 单列 leftCount, 不计入分子分母), 招对口径下的「招错」记为 null 不硬编。
//       复用漏斗的 pairHired / stage 判定, 保证漏斗「入职」数与 hiredCount 一致。
//       可评估 < 5 只列事实不下结论 (写入 caveats; conclusion=null)。
//   - 画像优化建议 (profileOptimization, 对应 profile-optimization.md 阈值):
//       基于 latest InterviewEvaluation 的 hardChecks requirement 分组,
//       比较 pass 组 vs fail+unknown 组的「正向结果率」差异。
//       正向结果 = 客户推进至约面及以后 (约面反馈 / 项目阶段 interview+ / Interview 记录 / Offer / 入职)。
//       任一组样本 < 10 不评估 (标样本不足, 注明两组样本数);
//       差异 ≥ +15pp → 有效项; 差异 ≤ -10pp → 负向项; 其余 (含 +10~+15pp 未达有效阈值) → 无效项。
//       样本全不足时 items=[] + caveat, 不输出伪精确结论。
//   - 建议: 纯规则触发, 每条附 basis (触发所依据的计数/占比); 样本不足时只给 caveat

import {
  RECOMMENDATION_LABELS,
  RECOMMENDATION_VALUES,
  normalizeInterviewEvaluation,
  type EvaluationRecommendation,
  type InterviewEvaluationResult,
} from "./interview-evaluation";
import { SCORE_FIELDS, SCORE_FIELD_LABELS, type ScoreField } from "./interview-score";
import { jobBriefHardRequirements } from "./job-brief";

// ============== 输入类型 (字段对齐 prisma schema) ==============

export type RetroDate = Date | string | number | null | undefined;

export interface RetroRecommendationRow {
  id: string;
  projectId: string;
  candidateId: string;
  sentAt?: RetroDate;
  status?: string | null;
  candidate?: { id?: string; name?: string | null } | null;
  project?: { id?: string; title?: string | null } | null;
}

export interface RetroFeedbackRow {
  id?: string;
  recommendationId: string;
  result: string; // read / interview / rejected
  rejectReason?: string | null; // salary / experience / stability / culture / other
  rejectNote?: string | null;
  createdAt?: RetroDate;
}

export interface RetroEvaluationRow {
  id?: string;
  candidateId: string;
  projectId?: string | null;
  projectCandidateId?: string | null;
  interviewId?: string | null;
  round?: number | null;
  /** InterviewEvaluation.result: JSON 字符串（或已解析对象） */
  result?: unknown;
  overallScore?: number | null;
  recommendation?: string | null;
  createdAt?: RetroDate;
}

export interface RetroInterviewScoreRow {
  id?: string;
  candidateId: string;
  projectId?: string | null;
  collaboration?: number | null;
  resilience?: number | null;
  innovation?: number | null;
  cultureFit?: number | null;
  interviewedAt?: RetroDate;
}

export interface RetroInterviewRow {
  id?: string;
  projectCandidateId: string;
  status?: string | null;
  scheduledAt?: RetroDate;
  /** 可选: 没有 projectCandidates 输入时用嵌套关系解析 candidateId/projectId */
  projectCandidate?: { candidateId?: string | null; projectId?: string | null } | null;
}

export interface RetroOfferRow {
  id?: string;
  candidateId: string;
  projectId: string;
  status?: string | null;
  createdAt?: RetroDate;
}

export interface RetroProjectCandidateRow {
  id?: string;
  candidateId: string;
  projectId: string;
  stage: string;
}

export interface RecommendationRetroInput {
  recommendations?: RetroRecommendationRow[];
  feedbacks?: RetroFeedbackRow[];
  evaluations?: RetroEvaluationRow[];
  interviewScores?: RetroInterviewScoreRow[];
  interviews?: RetroInterviewRow[];
  offers?: RetroOfferRow[];
  projectCandidates?: RetroProjectCandidateRow[];
  /** projectId → Project.jobBrief (原始 JSON 字符串) */
  jobBriefByProject?: Record<string, string | null | undefined>;
}

// ============== 输出类型 ==============

export type RetroConfidence = "high" | "medium" | "low";

export interface RetroSample {
  /** 推荐总数 (Recommendation 行数) */
  total: number;
  /** 已有客户反馈的推荐数 (≥1 条 feedback) */
  withFeedback: number;
  /** 已面试数 (进入约面及以后的推荐数) */
  interviewed: number;
  /** 可评估数 (= 有反馈 且 进入约面及以后的推荐数) */
  evaluable: number;
  /** 面试评估条数 (InterviewEvaluation 行数) */
  evaluations: number;
  confidence: RetroConfidence;
  /** 置信度口径说明 */
  confidenceBasis: string;
  caveats: string[];
}

export interface RetroFunnelStage {
  key: "recommended" | "read" | "interview" | "offer" | "hired";
  label: string;
  count: number;
  /** 计算占比的分母 (推荐总数) */
  basedOn: number;
  /** 整数百分比 (count / basedOn) */
  percent: number;
  note: string;
}

export interface RetroFunnel {
  total: number;
  withFeedback: number;
  noFeedback: number;
  stages: RetroFunnelStage[];
}

export interface RetroRejectReasonItem {
  reason: string; // salary / experience / stability / culture / other / unknown
  label: string;
  count: number;
  percent: number;
  basedOn: number;
}

export interface RetroRejectNoteItem {
  recommendationId: string;
  candidateId: string;
  candidateName: string;
  projectId: string;
  projectTitle: string;
  rejectedAt: string | null;
  reason: string;
  reasonLabel: string;
  note: string;
}

export interface RetroRejectReasons {
  totalRejects: number;
  basedOn: number;
  items: RetroRejectReasonItem[];
  recentNotes: RetroRejectNoteItem[];
  recentLimit: number;
}

export interface RetroEvaluationDistributionItem {
  value: EvaluationRecommendation;
  label: string;
  count: number;
  percent: number;
  basedOn: number;
}

export interface RetroSoftSkillMean {
  field: ScoreField;
  label: string;
  mean: number | null;
  count: number;
  basedOn: number;
}

export interface RetroEvaluations {
  hasData: boolean;
  total: number;
  withRecommendation: number;
  distribution: RetroEvaluationDistributionItem[];
  overall: {
    count: number;
    mean: number | null;
    median: number | null;
    min: number | null;
    max: number | null;
  };
  softSkills: RetroSoftSkillMean[];
  softSkillSource: "evaluation" | "interviewScore" | "none";
  softSkillBasedOn: number;
}

export interface RetroMismatchItem {
  recommendationId?: string;
  candidateId: string;
  candidateName: string;
  projectId: string;
  projectTitle: string;
  overallScore: number | null;
  recommendation: EvaluationRecommendation | null;
  recommendationLabel: string;
  evaluationAt: string | null;
  feedbackAt: string | null;
  rejectReason: string | null;
  rejectReasonLabel: string;
  rejectNote: string | null;
  /** group2 用: 客户推进到的阶段 */
  clientStage?: "interview" | "offer";
}

export interface RetroMismatchGroup {
  items: RetroMismatchItem[];
  count: number;
  basedOn: number;
  sampleSufficient: boolean;
  /** < 3 条时不打率 (null) */
  rate: number | null;
  note: string;
}

export interface RetroMismatches {
  positiveButRejected: RetroMismatchGroup;
  negativeButAdvanced: RetroMismatchGroup;
}

export interface RetroHardRequirementItem {
  requirement: string;
  pass: number;
  fail: number;
  unknown: number;
  total: number;
  sampleSufficient: boolean;
  /** 该条件文本是否能在 jobBrief.hardRequirements 里找到 */
  inJobBrief: boolean;
  note: string;
}

export interface RetroHardRequirementChecks {
  hasData: boolean;
  totalChecks: number;
  items: RetroHardRequirementItem[];
  mostFailed: RetroHardRequirementItem | null;
  mostUnknown: RetroHardRequirementItem | null;
  configuredCount: number;
}

export interface RetroSuggestion {
  severity: "info" | "warn";
  text: string;
  basis: string;
}

/** 招对率口径: 当前数据无法确认 left 是否发生在入职后, 固定降级为结果达成率 */
export type HireQualityMode = "outcome_achievement";

export interface RetroHireQuality {
  mode: HireQualityMode;
  label: string;
  isProxy: true;
  /** 代理口径说明 (原样展示) */
  note: string;
  /** 降级原因说明 */
  modeNote: string;
  /** 结果达成率整数百分比 (hireRightRate = hiredCount / evaluatedCount); 可评估为 0 时 null */
  hireRightRate: number | null;
  /** 可评估 = hiredCount + rejectedCount */
  evaluatedCount: number;
  /** 已入职且当前未离开 (ProjectCandidate.stage ∈ hired/placed/onJob/onboarded) */
  hiredCount: number;
  /** 未入职且最新反馈明确拒绝 (RecommendationFeedback.result === "rejected") */
  rejectedCount: number;
  /** 当前阶段为 left 的条数: 无法确认是否入职后离开, 不计入分子分母 */
  leftCount: number;
  /** 降级口径下不统计「招错」(无法确认 left 是否入职后离开), 固定为 null */
  wrongCount: null;
  basedOn: number;
  sampleSufficient: boolean;
  confidence: RetroConfidence;
  /** 可评估 < 5 时为 null (只列事实不下结论) */
  conclusion: string | null;
  basis: string;
  caveats: string[];
}

export type ProfileOptimizationStatus = "effective" | "ineffective" | "negative" | "insufficient";

export interface RetroProfileOptimizationItem {
  requirement: string;
  status: ProfileOptimizationStatus;
  statusLabel: string;
  /** pass 组样本数 (按 requirement 分组, 基于每个 candidate+project 最新一条评估) */
  passCount: number;
  passPositive: number;
  /** pass 组正向结果率 (0-100, 1 位小数); 组内 0 条时 null */
  passRate: number | null;
  /** fail + unknown 组样本数 */
  notPassCount: number;
  notPassPositive: number;
  notPassRate: number | null;
  /** passRate - notPassRate, 单位 pp (百分点, 1 位小数); 任一组为空时 null */
  diffPp: number | null;
  minGroupSample: number;
  sampleSufficient: boolean;
  /** pass 组 n/率、未通过组 n/率、差 pp、结果口径 */
  basis: string;
  note: string;
}

export interface RetroProfileOptimization {
  hasData: boolean;
  items: RetroProfileOptimizationItem[];
  positiveOutcomeDefinition: string;
  minSamplePerGroup: number;
  caveats: string[];
}

export interface RecommendationRetro {
  sample: RetroSample;
  funnel: RetroFunnel;
  hireQuality: RetroHireQuality;
  rejectReasons: RetroRejectReasons;
  evaluations: RetroEvaluations;
  mismatches: RetroMismatches;
  hardRequirementChecks: RetroHardRequirementChecks;
  profileOptimization: RetroProfileOptimization;
  suggestions: RetroSuggestion[];
}

// ============== 常量与文案 ==============

export const REJECT_REASON_LABELS: Record<string, string> = {
  salary: "薪资不符",
  experience: "经验不足",
  stability: "稳定性差",
  culture: "文化匹配",
  other: "其他",
};

export const UNKNOWN_REJECT_REASON_LABEL = "未填";
export const UNKNOWN_REJECT_REASON_KEY = "unknown";

const KNOWN_REJECT_REASONS = ["salary", "experience", "stability", "culture", "other"] as const;

const RECENT_REJECT_NOTE_LIMIT = 10;
const MIN_SAMPLE_FOR_HIGH = 10;
const MIN_SAMPLE_FOR_MEDIUM = 5;
const MIN_SAMPLE_FOR_RATE = 3;
const MIN_REJECT_SAMPLE = 3;
const MIN_HARD_CHECK_SAMPLE = 3;
const MIN_MISMATCH_SAMPLE = 3;
const MIN_JOB_BRIEF_CHECK_SAMPLE = 3;

// 招对率 (结果口径代理指标)
const MIN_HIRE_EVAL_SAMPLE = MIN_SAMPLE_FOR_MEDIUM;
const HIRE_QUALITY_NOTE =
  "结果口径代理指标：以入职结果替代试用期绩效；非『关键岗位招聘助手』原文的试用期+绩效口径";
const HIRE_QUALITY_MODE_NOTE =
  "当前数据仅能读取当前阶段，无法确认「离职(left)」是否发生在入职后，已降级为只统计[已入职] vs [未入职·已拒绝] 的「结果达成率」";

// 画像优化建议 (profile-optimization.md 阈值)
const PROFILE_MIN_GROUP_SAMPLE = 10;
const PROFILE_EFFECTIVE_PP = 15;
const PROFILE_NEGATIVE_PP = -10;
const PP_EPS = 1e-9;
const POSITIVE_OUTCOME_DEFINITION =
  "正向结果 = 客户推进至约面及以后（有约面反馈 / 项目阶段 interview+ / 有 Interview 记录 / Offer / 入职）";
const PROFILE_STATUS_LABELS: Record<
  "effective" | "ineffective" | "negative" | "insufficient",
  string
> = {
  effective: "有效项",
  ineffective: "无效项",
  negative: "负向项",
  insufficient: "样本不足",
};

const INTERVIEW_PLUS_STAGES = new Set([
  "interview",
  "interviewing",
  "interviewed",
  "offered",
  "offer",
  "hired",
  "placed",
  "onjob",
  "onboarded",
]);
const OFFER_STAGES = new Set(["offered", "offer"]);
const HIRED_STAGES = new Set(["hired", "placed", "onjob", "onboarded"]);

const REJECT_ADVICE: Record<string, string> = {
  salary:
    "建议复核薪资带宽与职级定位，可参考客户实际反馈调整目标人选档次，或先与客户确认预算上限",
  experience:
    "建议复核经验年限等硬门槛，可考虑放宽年限或明确可迁移经验口径",
  stability:
    "建议复核稳定性权重，推荐前补充任职时长与跳槽原因核查",
  culture:
    "建议复核软素质与硬技能的权重分配，并在推荐报告中补充文化匹配证据",
  other:
    "建议人工回看拒绝备注，归纳共性后再决定是否调整画像或寻访方向",
  unknown:
    "建议补录拒绝原因（当前多条拒绝未填原因），再据此做归因分析",
};

// ============== 基础工具 ==============

function parseDate(v: RetroDate): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v as string | number);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toTime(v: RetroDate): number {
  const d = parseDate(v);
  return d ? d.getTime() : 0;
}

function toIso(v: RetroDate): string | null {
  const d = parseDate(v);
  return d ? d.toISOString() : null;
}

function pairKey(candidateId: string, projectId: string): string {
  return `${candidateId}\u0000${projectId}`;
}

function pct(count: number, basedOn: number): number {
  if (basedOn <= 0) return 0;
  return Math.round((count / basedOn) * 100);
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function meanOf(nums: number[]): number | null {
  if (!nums.length) return null;
  return round1(nums.reduce((a, b) => a + b, 0) / nums.length);
}

function medianOf(nums: number[]): number | null {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  if (s.length % 2 === 1) return s[mid];
  return round1((s[mid - 1] + s[mid]) / 2);
}

function normalizeFeedbackResult(v: unknown): string {
  return String(v ?? "").trim().toLowerCase();
}

function normalizeRejectReason(raw: unknown): { reason: string; label: string } {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s) return { reason: UNKNOWN_REJECT_REASON_KEY, label: UNKNOWN_REJECT_REASON_LABEL };
  if ((KNOWN_REJECT_REASONS as readonly string[]).includes(s)) {
    return { reason: s, label: REJECT_REASON_LABELS[s] };
  }
  return { reason: "other", label: REJECT_REASON_LABELS.other };
}

function pickLatestByTime<T extends { createdAt?: RetroDate }>(rows: T[]): T | null {
  let best: T | null = null;
  let bestT = -Infinity;
  for (const r of rows) {
    const t = toTime(r.createdAt);
    // 同时间戳时取数组里靠后的 (通常查询按时间倒序时后出现的是更早, 但纯函数不假设输入顺序;
    // 用 >= 保证确定性, 测试里会用明确不同时间)
    if (!best || t >= bestT) {
      best = r;
      bestT = t;
    }
  }
  return best;
}

function normalizeRecommendationValue(v: unknown): EvaluationRecommendation | null {
  const s = String(v ?? "").trim().toLowerCase();
  if ((RECOMMENDATION_VALUES as string[]).includes(s)) return s as EvaluationRecommendation;
  return null;
}

function parseEvaluationResult(raw: unknown): Record<string, any> | null {
  if (raw == null) return null;
  if (typeof raw === "string") {
    const s = raw.trim();
    if (!s) return null;
    try {
      const parsed = JSON.parse(s);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, any>) : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object") return raw as Record<string, any>;
  return null;
}

// ============== 主函数 ==============

export function buildRecommendationRetro(input: RecommendationRetroInput): RecommendationRetro {
  const recs = Array.isArray(input.recommendations) ? input.recommendations : [];
  const feedbacks = Array.isArray(input.feedbacks) ? input.feedbacks : [];
  const evaluations = Array.isArray(input.evaluations) ? input.evaluations : [];
  const interviewScores = Array.isArray(input.interviewScores) ? input.interviewScores : [];
  const interviews = Array.isArray(input.interviews) ? input.interviews : [];
  const offers = Array.isArray(input.offers) ? input.offers : [];
  const projectCandidates = Array.isArray(input.projectCandidates) ? input.projectCandidates : [];
  const jobBriefByProject = input.jobBriefByProject ?? {};

  // ---- 索引: 推荐 / 反馈 / 项目候选人 / 面试 / Offer ----
  const recById = new Map<string, RetroRecommendationRow>();
  const recByPair = new Map<string, RetroRecommendationRow>();
  for (const r of recs) {
    if (!r || !r.id) continue;
    recById.set(r.id, r);
    const key = pairKey(r.candidateId, r.projectId);
    const prev = recByPair.get(key);
    if (!prev || toTime(r.sentAt) >= toTime(prev.sentAt)) recByPair.set(key, r);
  }

  const fbByRec = new Map<string, RetroFeedbackRow[]>();
  for (const fb of feedbacks) {
    if (!fb || !fb.recommendationId) continue;
    if (!recById.has(fb.recommendationId)) continue; // 孤儿反馈不参与统计
    const arr = fbByRec.get(fb.recommendationId);
    if (arr) arr.push(fb);
    else fbByRec.set(fb.recommendationId, [fb]);
  }
  const latestFbByRec = new Map<string, RetroFeedbackRow>();
  for (const [recId, arr] of fbByRec) {
    const latest = pickLatestByTime(arr);
    if (latest) latestFbByRec.set(recId, latest);
  }

  const pcById = new Map<string, RetroProjectCandidateRow>();
  const pcByPair = new Map<string, RetroProjectCandidateRow>();
  for (const pc of projectCandidates) {
    if (!pc) continue;
    if (pc.id) pcById.set(pc.id, pc);
    if (pc.candidateId && pc.projectId) pcByPair.set(pairKey(pc.candidateId, pc.projectId), pc);
  }

  const interviewPairs = new Set<string>();
  for (const iv of interviews) {
    if (!iv) continue;
    const st = String(iv.status ?? "").trim().toLowerCase();
    if (st === "cancelled" || st === "no-show") continue;
    const pc = iv.projectCandidateId ? pcById.get(iv.projectCandidateId) : null;
    const candId = pc?.candidateId ?? iv.projectCandidate?.candidateId ?? null;
    const projId = pc?.projectId ?? iv.projectCandidate?.projectId ?? null;
    if (candId && projId) interviewPairs.add(pairKey(candId, projId));
  }

  const offerPairs = new Set<string>();
  for (const o of offers) {
    if (!o || !o.candidateId || !o.projectId) continue;
    offerPairs.add(pairKey(o.candidateId, o.projectId));
  }

  function stageOfPair(key: string): string {
    return String(pcByPair.get(key)?.stage ?? "").trim().toLowerCase();
  }
  function pairReachedInterview(key: string): boolean {
    if (INTERVIEW_PLUS_STAGES.has(stageOfPair(key))) return true;
    if (interviewPairs.has(key)) return true;
    if (offerPairs.has(key)) return true;
    return false;
  }
  function pairHasOffer(key: string): boolean {
    if (offerPairs.has(key)) return true;
    const st = stageOfPair(key);
    return OFFER_STAGES.has(st) || HIRED_STAGES.has(st);
  }
  function pairHired(key: string): boolean {
    return HIRED_STAGES.has(stageOfPair(key));
  }
  function recReachedInterview(rec: RetroRecommendationRow): boolean {
    const history = fbByRec.get(rec.id) ?? [];
    if (history.some((f) => normalizeFeedbackResult(f.result) === "interview")) return true;
    if (String(rec.status ?? "").trim().toLowerCase() === "interview") return true;
    return pairReachedInterview(pairKey(rec.candidateId, rec.projectId));
  }

  // ---- 评估归一化 ----
  interface EvalView {
    row: RetroEvaluationRow;
    norm: InterviewEvaluationResult;
    recommendation: EvaluationRecommendation | null;
    overallScore: number | null;
    candidateId: string;
    projectId: string | null;
    createdAt: number;
    createdAtIso: string | null;
  }
  const evalViews: EvalView[] = [];
  for (const row of evaluations) {
    if (!row) continue;
    const parsed = parseEvaluationResult(row.result);
    const norm = normalizeInterviewEvaluation(parsed ?? {});
    const recValue = normalizeRecommendationValue(row.recommendation) ?? norm.recommendation;
    const rowScore =
      row.overallScore !== null && row.overallScore !== undefined && Number.isFinite(Number(row.overallScore))
        ? Number(row.overallScore)
        : null;
    const overallScore = rowScore ?? norm.overallScore;
    let projectId: string | null = row.projectId ?? null;
    if (!projectId && row.projectCandidateId) {
      projectId = pcById.get(row.projectCandidateId)?.projectId ?? null;
    }
    const d = parseDate(row.createdAt);
    evalViews.push({
      row,
      norm,
      recommendation: recValue,
      overallScore,
      candidateId: row.candidateId,
      projectId,
      createdAt: d ? d.getTime() : 0,
      createdAtIso: d ? d.toISOString() : null,
    });
  }

  // ============== a. sample ==============
  const total = recs.length;
  const withFeedbackRecs = recs.filter((r) => (fbByRec.get(r.id)?.length ?? 0) > 0);
  const interviewedRecs = recs.filter((r) => recReachedInterview(r));
  const evaluableRecs = withFeedbackRecs.filter((r) => recReachedInterview(r));
  const withFeedback = withFeedbackRecs.length;
  const interviewed = interviewedRecs.length;
  const evaluable = evaluableRecs.length;

  const caveats: string[] = [];
  if (total === 0) {
    caveats.push("当前筛选范围内没有推荐记录，暂无可复盘样本");
  } else {
    if (evaluable < MIN_SAMPLE_FOR_MEDIUM) {
      caveats.push(`可评估不足 ${MIN_SAMPLE_FOR_MEDIUM} 条（当前 ${evaluable} 条），结论仅供参考`);
    }
    if (withFeedback < MIN_REJECT_SAMPLE) {
      caveats.push(`已有客户反馈不足 ${MIN_REJECT_SAMPLE} 条（当前 ${withFeedback} 条），漏斗与拒绝归因仅供参考`);
    }
    if (evalViews.length === 0) {
      caveats.push("暂无面试评估数据，评估分布与硬性条件统计为空");
    } else if (evalViews.length < MIN_HARD_CHECK_SAMPLE) {
      caveats.push(`面试评估不足 ${MIN_HARD_CHECK_SAMPLE} 条（当前 ${evalViews.length} 条），评估分布与硬性条件统计仅供参考`);
    }
  }
  const confidence: RetroConfidence =
    evaluable >= MIN_SAMPLE_FOR_HIGH ? "high" : evaluable >= MIN_SAMPLE_FOR_MEDIUM ? "medium" : "low";
  const confidenceBasis = `按可评估数判定：≥${MIN_SAMPLE_FOR_HIGH} 高 / ≥${MIN_SAMPLE_FOR_MEDIUM} 中 / <${MIN_SAMPLE_FOR_MEDIUM} 低（当前 ${evaluable} 条）`;

  const sample: RetroSample = {
    total,
    withFeedback,
    interviewed,
    evaluable,
    evaluations: evalViews.length,
    confidence,
    confidenceBasis,
    caveats,
  };

  // ============== b. funnel ==============
  let readCount = 0;
  let interviewCount = 0;
  let offerCount = 0;
  let hiredCount = 0;
  let noFeedback = 0;
  for (const rec of recs) {
    const key = pairKey(rec.candidateId, rec.projectId);
    const hasFb = (fbByRec.get(rec.id)?.length ?? 0) > 0;
    if (!hasFb) noFeedback++;
    const status = String(rec.status ?? "").trim().toLowerCase();
    if (hasFb || status === "read" || status === "interview" || status === "rejected") readCount++;
    if (recReachedInterview(rec)) interviewCount++;
    if (pairHasOffer(key)) offerCount++;
    if (pairHired(key)) hiredCount++;
  }
  const makeStage = (
    key: RetroFunnelStage["key"],
    label: string,
    count: number
  ): RetroFunnelStage => ({
    key,
    label,
    count,
    basedOn: total,
    percent: pct(count, total),
    note: `基于 ${total} 条推荐`,
  });
  const funnel: RetroFunnel = {
    total,
    withFeedback,
    noFeedback,
    stages: [
      makeStage("recommended", "已推荐", total),
      makeStage("read", "客户已读", readCount),
      makeStage("interview", "约面", interviewCount),
      makeStage("offer", "Offer", offerCount),
      makeStage("hired", "入职", hiredCount),
    ],
  };

  // ============== b2. hireQuality (招对率 · 结果口径代理指标) ==============
  // 复用漏斗的 pairHired / stageOfPair, 保证「入职」数与 funnel.stages[hired].count 一致。
  let hireHired = 0;
  let hireRejected = 0;
  let hireLeft = 0;
  for (const rec of recs) {
    const key = pairKey(rec.candidateId, rec.projectId);
    if (pairHired(key)) {
      hireHired++;
      continue;
    }
    // 当前阶段为 left: 无法确认是否入职后离开, 单列且不计入分子/分母 (不硬编「招错」)
    if (stageOfPair(key) === "left") {
      hireLeft++;
      continue;
    }
    const fb = latestFbByRec.get(rec.id);
    if (fb && normalizeFeedbackResult(fb.result) === "rejected") {
      hireRejected++;
    }
  }
  const hireEvaluated = hireHired + hireRejected;
  const hireRate = hireEvaluated > 0 ? pct(hireHired, hireEvaluated) : null;
  const hireSufficient = hireEvaluated >= MIN_HIRE_EVAL_SAMPLE;
  const hireConfidence: RetroConfidence =
    hireEvaluated >= MIN_SAMPLE_FOR_HIGH
      ? "high"
      : hireEvaluated >= MIN_SAMPLE_FOR_MEDIUM
        ? "medium"
        : "low";

  const hireCaveats: string[] = [];
  if (hireEvaluated === 0) {
    hireCaveats.push("暂无可评估的入职/明确拒绝结果，招对率不可计算");
  } else if (!hireSufficient) {
    hireCaveats.push(
      `招对率（结果达成率）可评估不足 ${MIN_HIRE_EVAL_SAMPLE} 条（当前 ${hireEvaluated} 条），仅列事实不下结论`
    );
  }
  if (hireLeft > 0) {
    hireCaveats.push(
      `${hireLeft} 条当前阶段为「离职」，但无法确认是否发生在入职后，未计入招对率分子/分母`
    );
  }
  for (const c of hireCaveats) caveats.push(c);

  const hireQuality: RetroHireQuality = {
    mode: "outcome_achievement",
    label: "结果达成率（招对率代理指标）",
    isProxy: true,
    note: HIRE_QUALITY_NOTE,
    modeNote: HIRE_QUALITY_MODE_NOTE,
    hireRightRate: hireRate,
    evaluatedCount: hireEvaluated,
    hiredCount: hireHired,
    rejectedCount: hireRejected,
    leftCount: hireLeft,
    wrongCount: null,
    basedOn: hireEvaluated,
    sampleSufficient: hireSufficient,
    confidence: hireConfidence,
    conclusion:
      hireSufficient && hireRate != null
        ? `结果达成率 ${hireRate}%（已入职 ${hireHired} / 可评估 ${hireEvaluated}）；代理口径，仅作结果参考`
        : null,
    basis: `已入职（当前阶段 hired/onJob/placed/onboarded）${hireHired} 条；未入职且最新反馈明确拒绝 ${hireRejected} 条；离职未归类 ${hireLeft} 条`,
    caveats: hireCaveats,
  };

  // ============== c. rejectReasons ==============
  interface RejectedRec {
    rec: RetroRecommendationRow;
    fb: RetroFeedbackRow;
    time: number;
  }
  const rejected: RejectedRec[] = [];
  for (const rec of recs) {
    const fb = latestFbByRec.get(rec.id);
    if (!fb) continue;
    if (normalizeFeedbackResult(fb.result) !== "rejected") continue;
    rejected.push({ rec, fb, time: toTime(fb.createdAt) });
  }
  const rejectCounts = new Map<string, { reason: string; label: string; count: number }>();
  for (const r of rejected) {
    const { reason, label } = normalizeRejectReason(r.fb.rejectReason);
    const cur = rejectCounts.get(reason);
    if (cur) cur.count++;
    else rejectCounts.set(reason, { reason, label, count: 1 });
  }
  const totalRejects = rejected.length;
  const rejectItems: RetroRejectReasonItem[] = Array.from(rejectCounts.values())
    .map((x) => ({
      reason: x.reason,
      label: x.label,
      count: x.count,
      percent: pct(x.count, totalRejects),
      basedOn: totalRejects,
    }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

  const recentNotes: RetroRejectNoteItem[] = rejected
    .filter((r) => typeof r.fb.rejectNote === "string" && r.fb.rejectNote.trim().length > 0)
    .sort((a, b) => b.time - a.time)
    .slice(0, RECENT_REJECT_NOTE_LIMIT)
    .map((r) => {
      const { reason, label } = normalizeRejectReason(r.fb.rejectReason);
      return {
        recommendationId: r.rec.id,
        candidateId: r.rec.candidateId,
        candidateName: r.rec.candidate?.name ?? r.rec.candidateId,
        projectId: r.rec.projectId,
        projectTitle: r.rec.project?.title ?? r.rec.projectId,
        rejectedAt: toIso(r.fb.createdAt),
        reason,
        reasonLabel: label,
        note: String(r.fb.rejectNote ?? "").trim(),
      };
    });

  const rejectReasons: RetroRejectReasons = {
    totalRejects,
    basedOn: totalRejects,
    items: rejectItems,
    recentNotes,
    recentLimit: RECENT_REJECT_NOTE_LIMIT,
  };

  // ============== d. evaluations ==============
  const distCounts = new Map<EvaluationRecommendation, number>();
  for (const v of RECOMMENDATION_VALUES) distCounts.set(v, 0);
  const overallScores: number[] = [];
  const softEvalValues: Record<ScoreField, number[]> = {
    collaboration: [],
    resilience: [],
    innovation: [],
    cultureFit: [],
  };
  let withRecommendation = 0;
  let evalsContributingSoft = 0;
  for (const ev of evalViews) {
    if (ev.recommendation) {
      distCounts.set(ev.recommendation, (distCounts.get(ev.recommendation) ?? 0) + 1);
      withRecommendation++;
    }
    if (ev.overallScore != null && Number.isFinite(ev.overallScore)) overallScores.push(ev.overallScore);
    let hasSoft = false;
    for (const f of SCORE_FIELDS) {
      const v = ev.norm.softScores?.[f];
      if (typeof v === "number" && Number.isFinite(v)) {
        softEvalValues[f].push(v);
        hasSoft = true;
      }
    }
    if (hasSoft) evalsContributingSoft++;
  }
  const distribution: RetroEvaluationDistributionItem[] = RECOMMENDATION_VALUES.map((value) => {
    const count = distCounts.get(value) ?? 0;
    return {
      value,
      label: RECOMMENDATION_LABELS[value],
      count,
      percent: pct(count, withRecommendation),
      basedOn: withRecommendation,
    };
  });

  // 软技能均值: 优先用评估结果里的 softScores; 评估全都没有软技能分时才回退到 InterviewScore 四列
  const softInterviewValues: Record<ScoreField, number[]> = {
    collaboration: [],
    resilience: [],
    innovation: [],
    cultureFit: [],
  };
  for (const s of interviewScores) {
    if (!s) continue;
    for (const f of SCORE_FIELDS) {
      const v = s[f];
      if (typeof v === "number" && Number.isFinite(v)) softInterviewValues[f].push(v);
    }
  }
  let softSkillSource: RetroEvaluations["softSkillSource"] = "none";
  let softSkillValuesByField: Record<ScoreField, number[]> = {
    collaboration: [],
    resilience: [],
    innovation: [],
    cultureFit: [],
  };
  let softSkillBasedOn = 0;
  if (evalsContributingSoft > 0) {
    softSkillSource = "evaluation";
    softSkillValuesByField = softEvalValues;
    softSkillBasedOn = evalsContributingSoft;
  } else if (SCORE_FIELDS.some((f) => softInterviewValues[f].length > 0)) {
    softSkillSource = "interviewScore";
    softSkillValuesByField = softInterviewValues;
    softSkillBasedOn = interviewScores.filter((s) =>
      s ? SCORE_FIELDS.some((f) => typeof s[f] === "number" && Number.isFinite(s[f])) : false
    ).length;
  }
  const softSkills: RetroSoftSkillMean[] = SCORE_FIELDS.map((field) => {
    const values = softSkillValuesByField[field];
    return {
      field,
      label: SCORE_FIELD_LABELS[field],
      mean: meanOf(values),
      count: values.length,
      basedOn: values.length,
    };
  });

  const evaluationsResult: RetroEvaluations = {
    hasData: evalViews.length > 0,
    total: evalViews.length,
    withRecommendation,
    distribution,
    overall: {
      count: overallScores.length,
      mean: meanOf(overallScores),
      median: medianOf(overallScores),
      min: overallScores.length ? Math.min(...overallScores) : null,
      max: overallScores.length ? Math.max(...overallScores) : null,
    },
    softSkills,
    softSkillSource,
    softSkillBasedOn,
  };

  // ============== e. mismatches ==============
  // 同一 candidateId+projectId 只取最新一条评估做一致性线索, 避免重复计数
  const latestEvalByPair = new Map<string, EvalView>();
  for (const ev of evalViews) {
    if (!ev.projectId) continue;
    const key = pairKey(ev.candidateId, ev.projectId);
    const prev = latestEvalByPair.get(key);
    if (!prev || ev.createdAt >= prev.createdAt) latestEvalByPair.set(key, ev);
  }

  const positiveButRejectedItems: RetroMismatchItem[] = [];
  const negativeButAdvancedItems: RetroMismatchItem[] = [];
  let positiveWithFeedbackCount = 0;
  let negativeWithOutcomeCount = 0;

  for (const [key, ev] of latestEvalByPair) {
    const rec = recByPair.get(key);
    const fb = rec ? latestFbByRec.get(rec.id) : undefined;
    const candidateName = rec?.candidate?.name ?? ev.candidateId;
    const projectTitle = rec?.project?.title ?? ev.projectId ?? "";
    const recommendation = ev.recommendation;
    const isPositive = recommendation === "strong-yes" || recommendation === "yes";
    const isNegative = recommendation === "no" || recommendation === "strong-no";

    if (isPositive) {
      if (rec && fb) {
        positiveWithFeedbackCount++;
        if (normalizeFeedbackResult(fb.result) === "rejected") {
          const { reason, label } = normalizeRejectReason(fb.rejectReason);
          positiveButRejectedItems.push({
            recommendationId: rec.id,
            candidateId: ev.candidateId,
            candidateName,
            projectId: ev.projectId as string,
            projectTitle,
            overallScore: ev.overallScore,
            recommendation,
            recommendationLabel: RECOMMENDATION_LABELS[recommendation],
            evaluationAt: ev.createdAtIso,
            feedbackAt: toIso(fb.createdAt),
            rejectReason: reason,
            rejectReasonLabel: label,
            rejectNote: fb.rejectNote?.trim() || null,
          });
        }
      }
    } else if (isNegative) {
      // 客户推进 = 反馈历史/状态进入约面, 或项目阶段 interview+, 或存在 Interview 记录 / Offer
      const advanced = Boolean(
        (rec && recReachedInterview(rec)) || pairReachedInterview(key) || pairHasOffer(key)
      );
      const hasOutcome = Boolean((rec && fb) || advanced);
      if (hasOutcome) {
        negativeWithOutcomeCount++;
        if (advanced) {
          negativeButAdvancedItems.push({
            recommendationId: rec?.id,
            candidateId: ev.candidateId,
            candidateName,
            projectId: ev.projectId as string,
            projectTitle,
            overallScore: ev.overallScore,
            recommendation,
            recommendationLabel: RECOMMENDATION_LABELS[recommendation],
            evaluationAt: ev.createdAtIso,
            feedbackAt: fb ? toIso(fb.createdAt) : null,
            rejectReason: null,
            rejectReasonLabel: "",
            rejectNote: null,
            clientStage: pairHasOffer(key) ? "offer" : "interview",
          });
        }
      }
    }
  }

  const buildGroup = (
    items: RetroMismatchItem[],
    basedOn: number
  ): RetroMismatchGroup => {
    const sufficient = items.length >= MIN_MISMATCH_SAMPLE;
    const rate = sufficient && basedOn >= MIN_MISMATCH_SAMPLE ? pct(items.length, basedOn) : null;
    const note = sufficient
      ? rate != null
        ? `基于 ${basedOn} 条可判定评估，占比 ${rate}%`
        : `共 ${items.length} 条（分母不足 ${MIN_MISMATCH_SAMPLE} 条，不打率）`
      : `样本不足（${items.length} 条），仅列事实`;
    return {
      items: items.sort((a, b) => (b.evaluationAt ?? "").localeCompare(a.evaluationAt ?? "")),
      count: items.length,
      basedOn,
      sampleSufficient: sufficient,
      rate,
      note,
    };
  };

  const mismatches: RetroMismatches = {
    positiveButRejected: buildGroup(positiveButRejectedItems, positiveWithFeedbackCount),
    negativeButAdvanced: buildGroup(negativeButAdvancedItems, negativeWithOutcomeCount),
  };

  // ============== f. hardRequirementChecks ==============
  const configuredAll = new Set<string>();
  for (const pid of Object.keys(jobBriefByProject)) {
    const raw = jobBriefByProject[pid];
    if (!raw) continue;
    for (const req of jobBriefHardRequirements(raw)) {
      const t = String(req).trim();
      if (t) configuredAll.add(t);
    }
  }

  interface HardAgg {
    requirement: string;
    pass: number;
    fail: number;
    unknown: number;
    inJobBrief: boolean;
  }
  const hardMap = new Map<string, HardAgg>();
  let totalChecks = 0;
  for (const ev of evalViews) {
    for (const hc of ev.norm.hardChecks ?? []) {
      const requirement = String(hc.requirement ?? "").trim();
      if (!requirement) continue;
      let agg = hardMap.get(requirement);
      if (!agg) {
        agg = { requirement, pass: 0, fail: 0, unknown: 0, inJobBrief: configuredAll.has(requirement) };
        hardMap.set(requirement, agg);
      }
      if (hc.status === "pass") agg.pass++;
      else if (hc.status === "fail") agg.fail++;
      else agg.unknown++;
      totalChecks++;
    }
  }
  const hardItems: RetroHardRequirementItem[] = Array.from(hardMap.values())
    .map((a) => {
      const t = a.pass + a.fail + a.unknown;
      const sufficient = t >= MIN_HARD_CHECK_SAMPLE;
      return {
        requirement: a.requirement,
        pass: a.pass,
        fail: a.fail,
        unknown: a.unknown,
        total: t,
        sampleSufficient: sufficient,
        inJobBrief: a.inJobBrief,
        note: sufficient ? "" : `样本不足（${t} 次），仅列次数，不下判断`,
      };
    })
    .sort(
      (a, b) =>
        b.fail - a.fail ||
        b.unknown - a.unknown ||
        b.total - a.total ||
        a.requirement.localeCompare(b.requirement)
    );
  const mostFailed = hardItems.find((i) => i.fail > 0) ?? null;
  const mostUnknown =
    hardItems.filter((i) => i.unknown > 0).sort((a, b) => b.unknown - a.unknown || b.total - a.total)[0] ?? null;

  const hardRequirementChecks: RetroHardRequirementChecks = {
    hasData: totalChecks > 0,
    totalChecks,
    items: hardItems,
    mostFailed,
    mostUnknown,
    configuredCount: configuredAll.size,
  };

  // ============== f2. profileOptimization (画像优化建议) ==============
  // 以「每个 candidate+project 最新一条评估」为候选人单位 (避免多条评估重复计样本),
  // 正向结果复用约面/Offer/入职判定。
  interface ProfileAgg {
    passN: number;
    passPositive: number;
    notPassN: number;
    notPassPositive: number;
  }
  const profileAgg = new Map<string, ProfileAgg>();
  for (const ev of latestEvalByPair.values()) {
    if (!ev.projectId) continue;
    const key = pairKey(ev.candidateId, ev.projectId);
    const rec = recByPair.get(key);
    const positive = Boolean(
      (rec && recReachedInterview(rec)) ||
        pairReachedInterview(key) ||
        pairHasOffer(key) ||
        pairHired(key)
    );
    const seenReq = new Set<string>();
    for (const hc of ev.norm.hardChecks ?? []) {
      const requirement = String(hc.requirement ?? "").trim();
      if (!requirement || seenReq.has(requirement)) continue;
      seenReq.add(requirement);
      let agg = profileAgg.get(requirement);
      if (!agg) {
        agg = { passN: 0, passPositive: 0, notPassN: 0, notPassPositive: 0 };
        profileAgg.set(requirement, agg);
      }
      if (hc.status === "pass") {
        agg.passN++;
        if (positive) agg.passPositive++;
      } else {
        // fail + unknown 合并为「未通过/未知」组
        agg.notPassN++;
        if (positive) agg.notPassPositive++;
      }
    }
  }

  function classifyProfileItem(
    passN: number,
    notPassN: number,
    diff: number | null
  ): ProfileOptimizationStatus {
    if (passN < PROFILE_MIN_GROUP_SAMPLE || notPassN < PROFILE_MIN_GROUP_SAMPLE || diff == null) {
      return "insufficient";
    }
    if (diff >= PROFILE_EFFECTIVE_PP - PP_EPS) return "effective";
    if (diff <= PROFILE_NEGATIVE_PP + PP_EPS) return "negative";
    return "ineffective"; // |差异| < 10pp, 以及 +10~+15pp 未达有效阈值
  }

  const allProfileItems: RetroProfileOptimizationItem[] = Array.from(profileAgg.entries()).map(
    ([requirement, a]) => {
      const passRate = a.passN > 0 ? round1((a.passPositive / a.passN) * 100) : null;
      const notPassRate = a.notPassN > 0 ? round1((a.notPassPositive / a.notPassN) * 100) : null;
      const rawDiff =
        a.passN > 0 && a.notPassN > 0
          ? (a.passPositive / a.passN - a.notPassPositive / a.notPassN) * 100
          : null;
      const diffPp = rawDiff == null ? null : round1(rawDiff);
      const status = classifyProfileItem(a.passN, a.notPassN, rawDiff);
      const sufficient = status !== "insufficient";
      const fmtRate = (v: number | null) => (v == null ? "—" : `${v}%`);
      const fmtDiff = (v: number | null) =>
        v == null ? "—" : `${v >= 0 ? "+" : ""}${v}pp`;
      const basis = sufficient
        ? `pass 组 ${a.passN} 条（正向 ${a.passPositive}，${fmtRate(passRate)}），未通过/未知组 ${a.notPassN} 条（正向 ${a.notPassPositive}，${fmtRate(notPassRate)}），差 ${fmtDiff(diffPp)}，判定：${PROFILE_STATUS_LABELS[status]}；结果口径：客户推进至约面及以后（含 Offer/入职）`
        : `样本不足：pass 组 ${a.passN} 条（正向率 ${fmtRate(passRate)}），未通过/未知组 ${a.notPassN} 条（正向率 ${fmtRate(notPassRate)}），要求两组各 ≥${PROFILE_MIN_GROUP_SAMPLE} 条，不评估；结果口径：客户推进至约面及以后（含 Offer/入职）`;
      return {
        requirement,
        status,
        statusLabel: PROFILE_STATUS_LABELS[status],
        passCount: a.passN,
        passPositive: a.passPositive,
        passRate,
        notPassCount: a.notPassN,
        notPassPositive: a.notPassPositive,
        notPassRate,
        diffPp,
        minGroupSample: PROFILE_MIN_GROUP_SAMPLE,
        sampleSufficient: sufficient,
        basis,
        note: sufficient
          ? ""
          : `样本不足（pass ${a.passN} 条 / 未通过+未知 ${a.notPassN} 条，要求各 ≥${PROFILE_MIN_GROUP_SAMPLE} 条），不评估`,
      };
    }
  );

  const profileStatusOrder: Record<ProfileOptimizationStatus, number> = {
    effective: 0,
    negative: 1,
    ineffective: 2,
    insufficient: 3,
  };
  allProfileItems.sort(
    (a, b) =>
      profileStatusOrder[a.status] - profileStatusOrder[b.status] ||
      Math.abs(b.diffPp ?? 0) - Math.abs(a.diffPp ?? 0) ||
      a.requirement.localeCompare(b.requirement)
  );

  const profileCaveats: string[] = [];
  let profileItems = allProfileItems;
  const anyProfileSufficient = allProfileItems.some((i) => i.sampleSufficient);
  if (allProfileItems.length === 0) {
    profileCaveats.push(
      hardRequirementChecks.hasData
        ? "暂无可归属到项目的硬性条件评估，无法评估画像条件有效性"
        : "暂无硬性条件判定数据，无法评估画像条件有效性"
    );
  } else if (!anyProfileSufficient) {
    const detail = allProfileItems
      .map((i) => `「${i.requirement}」pass ${i.passCount} / 未通过+未知 ${i.notPassCount}`)
      .join("；");
    profileCaveats.push(
      `所有硬性条件分组均未达到两组各 ≥${PROFILE_MIN_GROUP_SAMPLE} 条样本，暂不输出画像优化结论（${detail}）`
    );
    profileItems = [];
    caveats.push(
      `画像优化建议：硬性条件分组样本不足（每组需 ≥${PROFILE_MIN_GROUP_SAMPLE} 条），暂不输出结论`
    );
  } else {
    for (const it of allProfileItems) {
      if (!it.sampleSufficient) {
        profileCaveats.push(
          `「${it.requirement}」样本不足（pass ${it.passCount} 条 / 未通过+未知 ${it.notPassCount} 条，要求各 ≥${PROFILE_MIN_GROUP_SAMPLE} 条），不评估`
        );
      }
    }
  }

  const profileOptimization: RetroProfileOptimization = {
    hasData: allProfileItems.length > 0,
    items: profileItems,
    positiveOutcomeDefinition: POSITIVE_OUTCOME_DEFINITION,
    minSamplePerGroup: PROFILE_MIN_GROUP_SAMPLE,
    caveats: profileCaveats,
  };

  // ============== g. suggestions ==============
  const suggestions: RetroSuggestion[] = [];

  // 所有规则都自带样本阈值, 未达阈值时不会产出建议; 全空输入自然返回空数组
  // 1) 拒绝原因集中 (Top1 占比 ≥50% 且 ≥3 条)
  const topReject = rejectItems[0];
  if (topReject && totalRejects >= MIN_REJECT_SAMPLE && topReject.count >= MIN_REJECT_SAMPLE && topReject.percent >= 50) {
    suggestions.push({
      severity: "warn",
      text:
        REJECT_ADVICE[topReject.reason] ??
        `建议回看「${topReject.label}」相关的拒绝备注，确认是否存在共同原因`,
      basis: `拒绝原因「${topReject.label}」${topReject.count}/${totalRejects} 条（占 ${topReject.percent}%），满足 ≥3 条且占比 ≥50%`,
    });
  }

  // 2) 硬性条件 fail 多于 pass 且有人通过 (样本 ≥3)
  let hardAdviceCount = 0;
  for (const item of hardItems) {
    if (hardAdviceCount >= 3) break;
    if (item.total < MIN_JOB_BRIEF_CHECK_SAMPLE) continue;
    if (item.fail > item.pass && item.pass > 0) {
      suggestions.push({
        severity: "warn",
        text: `硬性条件「${item.requirement}」不通过次数多于通过，但仍有候选人通过；建议复核该条件是否应写成加分项，或明确例外口径`,
        basis: `硬性条件「${item.requirement}」在 ${item.total} 次评估中 fail ${item.fail} / pass ${item.pass} / unknown ${item.unknown}`,
      });
      hardAdviceCount++;
    }
  }

  // 3) 正面评估 + 客户拒绝 ≥3 条
  if (mismatches.positiveButRejected.count >= MIN_MISMATCH_SAMPLE) {
    suggestions.push({
      severity: "warn",
      text: "面试评估为强烈推荐/推荐但客户拒绝的线索已有一定数量，建议抽样回看推荐报告与候选人画像，核对评估标准与客户口径是否一致",
      basis: `正面评估且客户拒绝 ${mismatches.positiveButRejected.count} 条（≥${MIN_MISMATCH_SAMPLE} 条）`,
    });
  }

  // 4) 负面评估 + 客户推进 ≥3 条
  if (mismatches.negativeButAdvanced.count >= MIN_MISMATCH_SAMPLE) {
    suggestions.push({
      severity: "info",
      text: "评估为不推荐/强烈不推荐但客户仍推进到约面或 Offer 的线索已有一定数量，建议回看评估口径是否偏保守，并核对面试纪要证据是否充分",
      basis: `负面评估但客户推进 ${mismatches.negativeButAdvanced.count} 条（≥${MIN_MISMATCH_SAMPLE} 条）`,
    });
  }

  return {
    sample,
    funnel,
    hireQuality,
    rejectReasons,
    evaluations: evaluationsResult,
    mismatches,
    hardRequirementChecks,
    profileOptimization,
    suggestions,
  };
}
