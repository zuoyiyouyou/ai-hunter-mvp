// AI Hunter · 岗位摘要四段文本 ↔ 猎头 SOP 职位分析 (2026-12-17)
//
// 背景: 顾问反馈项目编辑页要填 30 个 SOP 字段太多。主界面改为只填 4 段自然语言摘要
//   (岗位职责 / 岗位要求 / 人才画像 / 备注), 由 AI 再拆成结构化 jobBrief 供评分链路使用;
//   详细字段折叠成「详细字段（评分用）」核对修改。
//
// 本文件是纯函数 (不调 LLM、不碰数据库), 单测可直接跑。
// 原文持久化: JobBrief.blocks 保存四段原文, 用于再次打开编辑页时回显;
//   它不参与 jobBriefFilledCount / isJobBriefEmpty / profile 合成, 不影响既有评分链路。
//      字段映射见 briefToBlocks 上方的注释。

import { JOB_BRIEF_LABELS, type JobBrief, type JobBriefTextKey } from "@/lib/job-brief";

export interface JobBriefBlocks {
  /** 岗位职责 */
  responsibilities: string;
  /** 岗位要求 (学历/年限/技能/硬性条件/红线/加分项...) */
  requirements: string;
  /** 人才画像 (目标公司/寻访关键词/期望人选/面试必问) */
  profile: string;
  /** 备注 (人数/汇报/地点/薪酬/行业分析...) */
  notes: string;
}

export type JobBriefBlockKey = keyof JobBriefBlocks;

export const JOB_BRIEF_BLOCK_KEYS: JobBriefBlockKey[] = [
  "responsibilities",
  "requirements",
  "profile",
  "notes",
];

export const JOB_BRIEF_BLOCK_LABELS: Record<JobBriefBlockKey, string> = {
  responsibilities: "岗位职责",
  requirements: "岗位要求",
  profile: "人才画像",
  notes: "备注",
};

/** 每段原文最大长度 (字符) */
export const MAX_BLOCK_LEN = 8000;
/** 送进 LLM prompt 时每段截断长度 (字符) */
export const MAX_BLOCK_PROMPT_LEN = 4000;

const blockStr = (v: unknown): string =>
  v === null || v === undefined ? "" : String(v).replace(/\r\n/g, "\n").trim();

export function emptyJobBriefBlocks(): JobBriefBlocks {
  return { responsibilities: "", requirements: "", profile: "", notes: "" };
}

/** 清洗任意来源 (DB JSON / 请求体对象) 的四段文本, 永远返回完整结构 */
export function sanitizeJobBriefBlocks(input: any): JobBriefBlocks {
  const obj = input && typeof input === "object" ? input : {};
  return {
    responsibilities: blockStr((obj as any).responsibilities).slice(0, MAX_BLOCK_LEN),
    requirements: blockStr((obj as any).requirements).slice(0, MAX_BLOCK_LEN),
    profile: blockStr((obj as any).profile).slice(0, MAX_BLOCK_LEN),
    notes: blockStr((obj as any).notes).slice(0, MAX_BLOCK_LEN),
  };
}

/** 有几段非空 */
export function blocksFilledCount(blocks: JobBriefBlocks | null | undefined): number {
  if (!blocks) return 0;
  let n = 0;
  for (const k of JOB_BRIEF_BLOCK_KEYS) {
    if (blockStr(blocks[k]).length > 0) n++;
  }
  return n;
}

export function isBlocksEmpty(blocks: JobBriefBlocks | null | undefined): boolean {
  return blocksFilledCount(blocks) === 0;
}

/** 项目 jobBrief 里是否存了非空的四段原文 */
export function hasJobBriefBlocks(brief: JobBrief | null | undefined): boolean {
  if (!brief) return false;
  return !isBlocksEmpty((brief as any).blocks);
}

/** 两套四段文本是否等价 (忽略首尾空白与换行差异) */
export function isSameBlocks(a: JobBriefBlocks | null | undefined, b: JobBriefBlocks | null | undefined): boolean {
  const sa = sanitizeJobBriefBlocks(a);
  const sb = sanitizeJobBriefBlocks(b);
  return JOB_BRIEF_BLOCK_KEYS.every((k) => sa[k] === sb[k]);
}

// ============== 四段 ↔ 结构化字段 映射 ==============

// 映射规则 (确定性渲染, 用于已有项目没有 blocks 原文时回显):
//   岗位职责 ← responsibilities
//   岗位要求 ← hardRequirements / professionalSkills / educationMin / major / ageLimit /
//              genderPref / languageReq / experienceYears / industryBg / certifications /
//              competencies / personality / softSkills / redLines / excludeCompanies / bonusPoints
//   人才画像 ← targetCompanies / searchKeywords / candidateFocus / interviewQuestions / upwardPath
//   备注     ← headcount / department / reportTo / subordinates / onboardTime / workLocation /
//              vacancyReason / salaryDetail / industryAnalysis
const REQUIREMENT_TEXT_KEYS: JobBriefTextKey[] = [
  "hardRequirements",
  "professionalSkills",
  "educationMin",
  "major",
  "ageLimit",
  "genderPref",
  "languageReq",
  "experienceYears",
  "industryBg",
  "certifications",
  // competencies 是数组, 在这之后单独渲染 (能力素质)
  "personality",
  "softSkills",
  "redLines",
  "excludeCompanies",
  "bonusPoints",
];

const PROFILE_TEXT_KEYS: JobBriefTextKey[] = [
  "targetCompanies",
  "searchKeywords",
  "candidateFocus",
  "interviewQuestions",
  "upwardPath",
];

const NOTES_TEXT_KEYS: JobBriefTextKey[] = [
  "headcount",
  "department",
  "reportTo",
  "subordinates",
  "onboardTime",
  "workLocation",
  "vacancyReason",
  "salaryDetail",
  "industryAnalysis",
];

/** 单字段渲染: 单行 `标签：值`; 多行 `标签：` + 逐条 `- 值` (空字段返回空串) */
function renderField(key: JobBriefTextKey, value: string): string {
  const label = JOB_BRIEF_LABELS[key];
  const raw = blockStr(value);
  if (!raw) return "";
  const lines = raw
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  if (lines.length <= 1) return `${label}：${lines[0] || raw}`;
  return `${label}：\n${lines.map((x) => `- ${x}`).join("\n")}`;
}

function renderCompetencies(brief: JobBrief): string {
  const list = Array.isArray(brief.competencies) ? brief.competencies.filter(Boolean) : [];
  if (!list.length) return "";
  return `能力素质：${list.join("、")}`;
}

function joinParts(parts: string[]): string {
  return parts.filter(Boolean).join("\n");
}

/** 把 jobBrief 确定性渲染成四段文本 (已有项目回显 / 无 blocks 原文时兜底) */
export function briefToBlocks(brief: JobBrief | null | undefined): JobBriefBlocks {
  if (!brief) return emptyJobBriefBlocks();
  const b = brief;
  const responsibilities = renderField("responsibilities", b.responsibilities);

  const reqParts: string[] = [];
  for (const k of REQUIREMENT_TEXT_KEYS) {
    reqParts.push(renderField(k, (b as any)[k]));
    // competencies 排在 certifications 之后、personality 之前 (与 SOP 表单分组一致)
    if (k === "certifications") reqParts.push(renderCompetencies(b));
  }

  const profile = joinParts(PROFILE_TEXT_KEYS.map((k) => renderField(k, (b as any)[k])));
  const notes = joinParts(NOTES_TEXT_KEYS.map((k) => renderField(k, (b as any)[k])));

  return {
    responsibilities,
    requirements: joinParts(reqParts),
    profile,
    notes,
  };
}

/** 给 LLM 的四段输入文本 (带四个小节标题, 每段截断 maxPerSection 字) */
export function blocksToPromptText(
  blocks: JobBriefBlocks | null | undefined,
  maxPerSection: number = MAX_BLOCK_PROMPT_LEN
): string {
  const b = sanitizeJobBriefBlocks(blocks);
  const sections = JOB_BRIEF_BLOCK_KEYS.map((k) => {
    const content = b[k].slice(0, maxPerSection);
    return `【${JOB_BRIEF_BLOCK_LABELS[k]}】\n${content || "（未填写）"}`;
  });
  return sections.join("\n\n");
}
