// AI Hunter · 面试纪要评估 (2026-12-17)
//
// 为什么做这一层:
//   系统已有两段: 面试前(interview-ai 排期/agenda, interview-simulator 出题) 与
//   面试后手工打分(InterviewScore 四项软技能)。中间缺「面试纪要 → 结构化判断」:
//   顾问面完把纪要打进来, 系统按职位的猎头 SOP 职位分析 (jobBrief) 逐条对:
//   硬性条件 pass/fail/unknown、红线是否命中、岗位维度分 + 证据原话、下轮必问。
//
// 本文件全部是纯函数 (不调 LLM、不碰数据库), 便于单测;
// LLM 调用在 src/lib/interview-evaluation-llm.ts。
//
// 核心口径 (照搬 job-brief 的"不许编造"原则):
//   - 面试纪要是唯一事实来源; 纪要没提的就是 unknown / null, 不许拿简历推测
//   - 每条判定必须带 evidence (纪要原话片段), 没证据的分数一律无效
//   - 四项软技能分只作为"模型建议", 顾问确认后才写 InterviewScore 进画像

import { SCORE_FIELDS, SCORE_FIELD_LABELS, type ScoreField } from "./interview-score";
import { parseJobBrief, isJobBriefEmpty, type JobBrief } from "./job-brief";

// ============== 类型 ==============

export type HardCheckStatus = "pass" | "fail" | "unknown";

export type EvaluationRecommendation = "strong-yes" | "yes" | "maybe" | "no" | "strong-no";

export interface EvaluationHardCheck {
  requirement: string;
  status: HardCheckStatus;
  evidence: string;
}

export interface EvaluationRedLine {
  line: string;
  hit: boolean;
  evidence: string;
}

export interface EvaluationDimension {
  key: string;
  label: string;
  score: number | null;
  evidence: string;
  concern: string;
}

export type EvaluationSoftScores = Record<ScoreField, number | null>;

export interface InterviewEvaluationResult {
  overallScore: number | null;
  recommendation: EvaluationRecommendation | null;
  summary: string;
  hardChecks: EvaluationHardCheck[];
  redLines: EvaluationRedLine[];
  dimensions: EvaluationDimension[];
  softScores: EvaluationSoftScores;
  strengths: string[];
  concerns: string[];
  nextRoundQuestions: string[];
}

export const RECOMMENDATION_VALUES: EvaluationRecommendation[] = [
  "strong-yes",
  "yes",
  "maybe",
  "no",
  "strong-no",
];

export const RECOMMENDATION_LABELS: Record<EvaluationRecommendation, string> = {
  "strong-yes": "强烈推荐",
  yes: "推荐",
  maybe: "待定",
  no: "不推荐",
  "strong-no": "强烈不推荐",
};

// ============== 输入与 Prompt ==============

export interface EvaluationCandidateInput {
  name?: string | null;
  currentCompany?: string | null;
  currentPosition?: string | null;
  currentLevel?: string | null;
  totalWorkYears?: number | null;
  skills?: string[] | string | null;
  rawResumeText?: string | null;
}

export interface EvaluationProjectInput {
  title?: string | null;
  clientName?: string | null;
  jobBrief?: JobBrief | string | null;
  jdText?: string | null;
}

export interface BuildEvaluationPromptInput {
  candidate: EvaluationCandidateInput;
  project?: EvaluationProjectInput | null;
  round: number;
  notes: string;
}

const MAX_NOTES = 8000;
const MAX_RESUME = 2500;
const MAX_JB = 4000;

function clip(v: unknown, n: number): string {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  return s.length > n ? s.slice(0, n) + "…" : s;
}

function skillList(skills: EvaluationCandidateInput["skills"]): string {
  if (Array.isArray(skills)) return skills.filter(Boolean).join("、");
  if (typeof skills === "string") {
    try {
      const parsed = JSON.parse(skills);
      if (Array.isArray(parsed)) return parsed.filter(Boolean).join("、");
    } catch {
      // 不是 JSON 就当普通文本
    }
    return skills;
  }
  return "";
}

export function buildInterviewEvaluationPrompt(input: BuildEvaluationPromptInput): string {
  const { candidate, project, round, notes } = input;
  const brief = parseJobBrief(project?.jobBrief);
  const hasBrief = !isJobBriefEmpty(brief);

  const hardRequirements = hasBrief ? splitBriefLines(brief.hardRequirements) : [];
  const redLines = hasBrief ? splitBriefLines(brief.redLines) : [];
  const skillDims = hasBrief ? splitBriefLines(brief.professionalSkills).slice(0, 6) : [];
  const compDims = hasBrief
    ? [...brief.competencies, ...splitBriefLines(brief.softSkills)].slice(0, 6)
    : [];

  const lines: string[] = [];
  lines.push("请根据下面的【面试纪要】, 对照岗位要求, 输出一份结构化的面试评估。");
  lines.push("");
  lines.push("【候选人与岗位】");
  if (project?.title) lines.push(`岗位: ${project.title}`);
  if (project?.clientName) lines.push(`客户: ${project.clientName}`);
  const candBits = [
    candidate.name ? `姓名 ${candidate.name}` : "",
    candidate.currentCompany ? `现任 ${candidate.currentCompany}` : "",
    candidate.currentPosition ? `职位 ${candidate.currentPosition}` : "",
    candidate.totalWorkYears != null ? `${candidate.totalWorkYears} 年经验` : "",
    skillList(candidate.skills) ? `技能 ${clip(skillList(candidate.skills), 300)}` : "",
  ].filter(Boolean);
  if (candBits.length) lines.push(`候选人: ${candBits.join(" / ")}`);
  lines.push(`面试轮次: 第 ${round} 轮`);

  if (hasBrief) {
    lines.push("");
    lines.push("【岗位要求 (猎头 SOP 职位分析, 逐条对照用)】");
    lines.push(clip(JSON.stringify(collectUsedBriefFields(brief), null, 1), MAX_JB));
  } else if (project?.jdText) {
    lines.push("");
    lines.push("【岗位 JD (无结构化职位分析, 从 JD 提取要求)】");
    lines.push(clip(project.jdText, 2500));
  }

  if (candidate.rawResumeText) {
    lines.push("");
    lines.push("【候选人简历摘要 (仅作背景, 不作为面试表现证据)】");
    lines.push(clip(candidate.rawResumeText, MAX_RESUME));
  }

  lines.push("");
  lines.push("【面试纪要 (唯一事实来源)】");
  lines.push(clip(notes, MAX_NOTES));
  lines.push("");
  lines.push("【任务与规则】");
  lines.push("1. 只依据面试纪要判断; 纪要没提到或说清楚的内容, 对应 status 填 \"unknown\"、score 填 null, 严禁猜。");
  lines.push("2. 每一条判定 (硬性条件/红线/维度/软技能) 的 evidence 必须引用纪要原话片段 (最多 120 字), 没有原话就填 \"\"。");
  lines.push(`3. hardChecks 逐条对以下 ${hardRequirements.length || "0"} 条硬性条件判定:`);
  if (hardRequirements.length) {
    hardRequirements.forEach((h, i) => lines.push(`   H${i + 1}. ${h}`));
  } else {
    lines.push("   (无硬性条件 → 返回空数组)");
  }
  lines.push(`4. redLines 逐条对以下 ${redLines.length || "0"} 条不录用红线判定 hit=true/false:`);
  if (redLines.length) {
    redLines.forEach((r, i) => lines.push(`   R${i + 1}. ${r}`));
  } else {
    lines.push("   (无红线 → 返回空数组)");
  }
  lines.push("5. dimensions 输出 4-8 个岗位能力维度:");
  if (skillDims.length) {
    lines.push("   岗位专业技能维度 (优先采用): " + skillDims.join(" | "));
  }
  if (compDims.length) {
    lines.push("   岗位能力素质维度: " + compDims.join(" | "));
  }
  lines.push("   每个维度给 score (0-100 整数或 null)、evidence (纪要原话)、concern (风险/疑点, 没有留空)。");
  lines.push("6. softScores 固定四项 (0-100 整数或 null; 纪要没有证据支撑的项必须 null, 不许凑数):");
  lines.push(
    "   " + SCORE_FIELDS.map((f) => `${f} = ${SCORE_FIELD_LABELS[f]}`).join("; ")
  );
  lines.push("7. nextRoundQuestions 给出下一轮面试最该追问/验证的 2-5 个具体问题, 要针对本次纪要里的疑点。");
  lines.push("8. strengths / concerns 各 2-5 条, 每条一句话, 尽量带纪要依据。");
  lines.push("9. overallScore: 只有信息足够时给 0-100 的综合分, 否则 null。");
  lines.push(`10. recommendation 只能是 ${RECOMMENDATION_VALUES.join(" / ")} 之一。`);
  lines.push("");
  lines.push("【输出 JSON Schema (只输出这一个 JSON 对象, 不要 Markdown 代码块)】");
  lines.push(`{
  "overallScore": 0-100 或 null,
  "recommendation": "strong-yes|yes|maybe|no|strong-no",
  "summary": "两三句话的结论",
  "hardChecks": [{"requirement": "硬性条件原文", "status": "pass|fail|unknown", "evidence": "纪要原话"}],
  "redLines": [{"line": "红线原文", "hit": false, "evidence": ""}],
  "dimensions": [{"key": "skill-1", "label": "维度名", "score": 80, "evidence": "纪要原话", "concern": ""}],
  "softScores": {"collaboration": 80, "resilience": null, "innovation": null, "cultureFit": null},
  "strengths": ["..."],
  "concerns": ["..."],
  "nextRoundQuestions": ["..."]
}`);

  return lines.join("\n");
}

function splitBriefLines(v: string | undefined | null): string[] {
  if (!v) return [];
  return String(v)
    .split(/\r?\n|；|;/)
    .map((s) => s.trim().replace(/^\d+[.、)]\s*/, ""))
    .filter(Boolean);
}

function collectUsedBriefFields(b: JobBrief) {
  return {
    responsibilities: clip(b.responsibilities, 600),
    educationMin: b.educationMin,
    major: b.major,
    ageLimit: b.ageLimit,
    genderPref: b.genderPref,
    languageReq: b.languageReq,
    experienceYears: b.experienceYears,
    industryBg: b.industryBg,
    certifications: b.certifications,
    professionalSkills: b.professionalSkills,
    competencies: b.competencies,
    personality: b.personality,
    hardRequirements: b.hardRequirements,
    redLines: b.redLines,
    excludeCompanies: b.excludeCompanies,
    bonusPoints: b.bonusPoints,
    softSkills: b.softSkills,
    interviewQuestions: b.interviewQuestions,
  };
}

// ============== 归一化 (模型输出不可信, 全部重新收口) ==============

function clampScore(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function asText(v: unknown, cap = 500): string {
  return clip(typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim(), cap);
}

function asTextList(v: unknown, cap = 8, itemCap = 300): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((x) => asText(x, itemCap))
    .filter(Boolean)
    .slice(0, cap);
}

function normalizeStatus(v: unknown): HardCheckStatus {
  const s = String(v || "").toLowerCase();
  if (s === "pass" || s === "通过" || s === "满足") return "pass";
  if (s === "fail" || s === "不通过" || s === "不满足") return "fail";
  return "unknown";
}

function normalizeRecommendation(v: unknown, overall: number | null): EvaluationRecommendation | null {
  const s = String(v || "").trim().toLowerCase();
  if ((RECOMMENDATION_VALUES as string[]).includes(s)) return s as EvaluationRecommendation;
  // 模型漏给/给错时按综合分做一个展示用兜底 (不改变"模型没给"的事实: 仅当有综合分时)
  if (overall == null) return null;
  if (overall >= 85) return "strong-yes";
  if (overall >= 75) return "yes";
  if (overall >= 60) return "maybe";
  if (overall >= 45) return "no";
  return "strong-no";
}

export function normalizeInterviewEvaluation(raw: any): InterviewEvaluationResult {
  const src = raw && typeof raw === "object" ? raw : {};
  const overallScore = clampScore(src.overallScore);

  const hardChecks: EvaluationHardCheck[] = Array.isArray(src.hardChecks)
    ? src.hardChecks
        .map((h: any) => ({
          requirement: asText(h?.requirement, 300),
          status: normalizeStatus(h?.status),
          evidence: asText(h?.evidence, 500),
        }))
        .filter((h: EvaluationHardCheck) => h.requirement)
        .slice(0, 12)
    : [];

  const redLines: EvaluationRedLine[] = Array.isArray(src.redLines)
    ? src.redLines
        .map((r: any) => ({
          line: asText(r?.line, 300),
          hit: r?.hit === true || String(r?.hit).toLowerCase() === "true",
          evidence: asText(r?.evidence, 500),
        }))
        .filter((r: EvaluationRedLine) => r.line)
        .slice(0, 12)
    : [];

  const dimensions: EvaluationDimension[] = Array.isArray(src.dimensions)
    ? src.dimensions
        .map((d: any, i: number) => {
          const label = asText(d?.label, 120) || asText(d?.key, 120);
          return {
            key: asText(d?.key, 80) || `d-${i + 1}`,
            label,
            score: clampScore(d?.score),
            evidence: asText(d?.evidence, 500),
            concern: asText(d?.concern, 300),
          };
        })
        .filter((d: EvaluationDimension) => d.label)
        .slice(0, 10)
    : [];

  // 软技能四项: 优先取 softScores; 没给时从 dimensions 里按 key 兜底 (兼容模型把四项混进数组)
  const rawSoft = src.softScores && typeof src.softScores === "object" ? src.softScores : {};
  const softScores = {} as EvaluationSoftScores;
  for (const f of SCORE_FIELDS) {
    let v: unknown = (rawSoft as any)[f];
    if (v === undefined || v === null) {
      const dimHit = dimensions.find((d) => d.key === f || d.label === SCORE_FIELD_LABELS[f]);
      if (dimHit) v = dimHit.score;
    }
    softScores[f] = clampScore(v);
  }

  const summary = asText(src.summary, 1000);

  return {
    overallScore,
    recommendation: normalizeRecommendation(src.recommendation, overallScore),
    summary,
    hardChecks,
    redLines,
    dimensions,
    softScores,
    strengths: asTextList(src.strengths, 6, 300),
    concerns: asTextList(src.concerns, 6, 300),
    nextRoundQuestions: asTextList(src.nextRoundQuestions, 6, 300),
  };
}

/** 一段评估是否"像样": 至少有综合分、或硬性条件判定、或带分的维度、或非空摘要 */
export function hasUsableEvaluation(r: InterviewEvaluationResult): boolean {
  if (r.overallScore != null) return true;
  if (r.hardChecks.length > 0) return true;
  if (r.dimensions.some((d) => d.score != null)) return true;
  if (r.summary.length >= 10) return true;
  return false;
}

/** 归一化后的评估里是否有可写入 InterviewScore 的软技能分 */
export function evaluableSoftScoreCount(r: InterviewEvaluationResult): number {
  return SCORE_FIELDS.filter((f) => r.softScores[f] != null).length;
}

/** 生成 InterviewScore 四列 (未评项为 null, 不凑数) */
export function toInterviewScoreFields(r: InterviewEvaluationResult): EvaluationSoftScores {
  const out = {} as EvaluationSoftScores;
  for (const f of SCORE_FIELDS) out[f] = r.softScores[f] ?? null;
  return out;
}

/** 写入 InterviewScore 时附带的评分依据 (可追溯: 摘要 + 每项证据原话) */
export function buildInterviewScoreNote(r: InterviewEvaluationResult): string {
  const parts: string[] = [];
  if (r.summary) parts.push(`AI 面试评估: ${r.summary}`);
  if (r.strengths.length) parts.push(`优势: ${r.strengths.slice(0, 3).join("; ")}`);
  if (r.concerns.length) parts.push(`关注: ${r.concerns.slice(0, 3).join("; ")}`);
  const evLines: string[] = [];
  for (const f of SCORE_FIELDS) {
    const sc = r.softScores[f];
    if (sc == null) continue;
    const dim = r.dimensions.find((d) => d.key === f || d.label === SCORE_FIELD_LABELS[f]);
    const ev = dim?.evidence || "";
    evLines.push(`- ${SCORE_FIELD_LABELS[f]} ${sc}${ev ? `: ${ev}` : ""}`);
  }
  if (evLines.length) parts.push("软技能依据:\n" + evLines.join("\n"));
  if (!parts.length) parts.push("AI 面试评估 (无摘要)");
  return clip(parts.join("\n"), 1500);
}

export function normalizeRound(v: unknown): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(99, Math.round(n)));
}

export function validateNotes(v: unknown): { ok: true; value: string } | { ok: false; message: string } {
  if (typeof v !== "string") return { ok: false, message: "面试纪要必须是文本" };
  const s = v.trim();
  if (s.length < 10) return { ok: false, message: "面试纪要太短 (至少 10 字), 信息不足无法评估" };
  if (s.length > 20000) return { ok: false, message: "面试纪要过长 (最多 20000 字), 请精简后再提交" };
  return { ok: true, value: s };
}
