// AI Hunter · 猎头 SOP 职位分析 (v0.8.50.5 新增)
//
// 为什么要做这一层:
//   之前「项目编辑」只有项目名/阶段/预算/费率 + 一段 JD 正文, 评分(岗位适配 / 5 维评分 / 推荐报告)
//   拿到的输入太薄 —— 生产实测「总裁办主任」: jdText 234 字, jdParsed 为空, profile 只剩
//   years_min / level 两个硬约束, 学历/行业/目标公司/硬性条件/排除项全丢了。
//   猎头 SOP 的《客户委托职位说明书》《4+1 金字塔访谈表》《职位分析提示表》早就定义了这些字段,
//   这里把它们收进一个 JSON 字段 Project.jobBrief, 并确定性地合成 profile 与 jdParsed,
//   让下游 (岗位适配 / 5 维评分 / 推荐报告) 拿到同一份结构化岗位要求。
//
// 本文件全部是纯函数, 不调 LLM、不碰数据库 —— 单测可直接跑。
// LLM 从 JD 自动提取填充在 src/lib/job-brief-llm.ts。

import type { JobBriefBlocks } from "./job-brief-blocks";

// ============== 类型 ==============

export interface JobBrief {
  // ---- 一、职位说明 (《客户委托职位说明书》+ 4+1 金字塔「职位」) ----
  /** 招聘人数 */
  headcount: string;
  /** 所属部门 */
  department: string;
  /** 汇报对象 (直接汇报人) */
  reportTo: string;
  /** 下属人数 */
  subordinates: string;
  /** 预期到岗时间 / 离职周期 */
  onboardTime: string;
  /** 工作地点 */
  workLocation: string;
  /** 空缺原因 (新增 / 继任) */
  vacancyReason: string;
  /** 职业上升通道 */
  upwardPath: string;
  /** 主要工作内容 / 职责 / 权限 (每行一条) */
  responsibilities: string;

  // ---- 二、任职资历 (学历/专业/年龄/语言/经验/行业/资格/技能/素质/性格) ----
  /** 学历要求: 博士 / 硕士 / 统招本科 / 大专 / 不限 */
  educationMin: string;
  /** 专业要求 */
  major: string;
  /** 年龄要求: 例 35 岁以内 */
  ageLimit: string;
  /** 性别要求 (非必要项, 留空表示不限) */
  genderPref: string;
  /** 语言要求: 例 英语可作为工作语言 */
  languageReq: string;
  /** 工作经验年限: 例 5-10 年 */
  experienceYears: string;
  /** 行业背景及工作经验 */
  industryBg: string;
  /** 专业资格 / 证书 / 培训经历 */
  certifications: string;
  /** 专业技能 / 必备能力 (每行一条, 岗位适配引擎据此算必备项命中) */
  professionalSkills: string;
  /** 能力素质模型 (A-T: 成就导向 / 组织协调 / 影响力 ...) */
  competencies: string[];
  /** 性格特征 */
  personality: string;

  // ---- 三、硬性条件与红线 (《职位分析提示表》「硬性」「必问问题」) ----
  /** 三个硬性要求 (每行一条, 任一不满足即不通过) */
  hardRequirements: string;
  /** 不录用红线 (每行一条) */
  redLines: string;
  /** 排除行业 / 排除公司 */
  excludeCompanies: string;

  // ---- 四、加分项与软性 ----
  /** 加分项 / 高价值技能 (每行一条) */
  bonusPoints: string;
  /** 软性要求 (管理能力 / 沟通 / 颜值等, 每行一条) */
  softSkills: string;

  // ---- 五、目标公司与寻访 ----
  /** 目标公司 (3-5 家标杆/竞争企业, 每行一条) */
  targetCompanies: string;
  /** 寻访关键词 (搜索用, 逗号/顿号分隔) */
  searchKeywords: string;
  /** 面试必问问题 (写在推荐理由里的必问项) */
  interviewQuestions: string;
  /** 期望人选因素 / 候选人关注点 */
  candidateFocus: string;

  // ---- 六、薪酬福利 & 行业分析 ----
  /** 薪酬结构与福利 (月固定 / 奖金 / 补贴 / 五险一金 / 期权等) */
  salaryDetail: string;
  /** 行业与客户分析 (赛道 / 公司画像 / 文化环境) */
  industryAnalysis: string;

  /**
   * 顾问填写的四段岗位摘要原文 (岗位职责/岗位要求/人才画像/备注, 2026-12-17 新增)。
   * 可选字段: 不参与 isJobBriefEmpty / jobBriefFilledCount / profile 合成, 只用于编辑页回显。
   * 类型定义在 src/lib/job-brief-blocks.ts (避免运行时循环依赖, 这里只做 type-only 引用)。
   */
  blocks?: JobBriefBlocks;
}

/** 四段原文单段最大长度 */
const MAX_BLOCKS_FIELD_LEN = 8000;

/** 清洗 blocks: 全空返回 undefined (不落库空壳), 否则返回四段完整结构 */
function sanitizeBlocksField(input: any): JobBriefBlocks | undefined {
  if (!input || typeof input !== "object") return undefined;
  const pick = (key: string) => str((input as any)[key]).slice(0, MAX_BLOCKS_FIELD_LEN);
  const out: JobBriefBlocks = {
    responsibilities: pick("responsibilities"),
    requirements: pick("requirements"),
    profile: pick("profile"),
    notes: pick("notes"),
  };
  if (!out.responsibilities && !out.requirements && !out.profile && !out.notes) return undefined;
  return out;
}

export const JOB_BRIEF_TEXT_KEYS = [
  "headcount",
  "department",
  "reportTo",
  "subordinates",
  "onboardTime",
  "workLocation",
  "vacancyReason",
  "upwardPath",
  "responsibilities",
  "educationMin",
  "major",
  "ageLimit",
  "genderPref",
  "languageReq",
  "experienceYears",
  "industryBg",
  "certifications",
  "professionalSkills",
  "personality",
  "hardRequirements",
  "redLines",
  "excludeCompanies",
  "bonusPoints",
  "softSkills",
  "targetCompanies",
  "searchKeywords",
  "interviewQuestions",
  "candidateFocus",
  "salaryDetail",
  "industryAnalysis",
] as const;

export type JobBriefTextKey = (typeof JOB_BRIEF_TEXT_KEYS)[number];

export const JOB_BRIEF_LABELS: Record<JobBriefTextKey, string> = {
  headcount: "招聘人数",
  department: "所属部门",
  reportTo: "汇报对象",
  subordinates: "下属人数",
  onboardTime: "到岗时间",
  workLocation: "工作地点",
  vacancyReason: "空缺原因",
  upwardPath: "职业上升通道",
  responsibilities: "主要职责",
  educationMin: "学历要求",
  major: "专业要求",
  ageLimit: "年龄要求",
  genderPref: "性别要求",
  languageReq: "语言要求",
  experienceYears: "经验年限",
  industryBg: "行业背景",
  certifications: "资格证书",
  professionalSkills: "专业技能/必备条件",
  personality: "性格特征",
  hardRequirements: "硬性要求",
  redLines: "不录用红线",
  excludeCompanies: "排除行业/公司",
  bonusPoints: "加分项",
  softSkills: "软性要求",
  targetCompanies: "目标公司",
  searchKeywords: "寻访关键词",
  interviewQuestions: "面试必问问题",
  candidateFocus: "期望人选因素",
  salaryDetail: "薪酬福利",
  industryAnalysis: "行业与客户分析",
};

/** 能力素质模型 (FCG《客户委托职位说明书》A-T 项) */
export const COMPETENCY_OPTIONS = [
  "成就导向",
  "次序品质",
  "信息敏感性",
  "主动性",
  "客户服务导向",
  "人际理解力",
  "影响力",
  "组织认知",
  "关系建立",
  "团队合作",
  "培养下属",
  "团队领导",
  "命令",
  "分析思考",
  "概念思考",
  "自信",
  "自我控制",
  "组织承诺",
  "弹性",
];

/** 多行 / 顿号分隔字段允许的最大长度, 防止整段简历被误粘进字段 */
const MAX_FIELD_LEN = 5000;

// ============== 基础工具 ==============

const str = (v: unknown): string =>
  v === null || v === undefined ? "" : String(v).replace(/\r\n/g, "\n").trim();

export function emptyJobBrief(): JobBrief {
  const out: any = { competencies: [] };
  for (const k of JOB_BRIEF_TEXT_KEYS) out[k] = "";
  return out as JobBrief;
}

const ITEM_PREFIX_RE = /^\s*(?:[-*•·●▪]|\d{1,2}[.、)）])\s*/;

/**
 * 行式列表切分 (换行 / 分号 / 竖线)。
 * 保留每条内部的顿号与逗号 —— 「政府、协会外联接待经验」「制度、流程体系搭建」
 * 是一条能力而不是两条, 按顿号切会把必备项拆成单字碎片导致命中率归零。
 */
export function splitLines(value: unknown): string[] {
  const raw = str(value);
  if (!raw) return [];
  const items = raw
    .split(/[\n\r;；|]+/)
    .map((x) => x.replace(ITEM_PREFIX_RE, "").trim())
    .filter((x) => x.length > 0);
  return Array.from(new Set(items));
}

/** 并列列表切分: 换行 / 分号 / 顿号 / 逗号 / 竖线 都能切 (用于关键词、排除项、城市等) */
export function splitList(value: unknown): string[] {
  const raw = str(value);
  if (!raw) return [];
  const items = raw
    .split(/[\n\r;；、,，|]+/)
    .map((x) => x.replace(ITEM_PREFIX_RE, "").trim())
    .filter((x) => x.length > 0);
  return Array.from(new Set(items));
}

/** 取文本里第一个数字 (经验「5年以上」→ 5; 年龄「35岁以内」→ 35) */
export function firstNumber(value: unknown): number | null {
  const m = str(value).match(/(\d{1,3})/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : null;
}

/** 年龄上限: 「30-40岁」取 40, 「35岁以内」取 35 */
function ageMaxOf(value: string): number | null {
  const m = value.match(/(\d{1,2})\s*(?:岁)?\s*[-~至到]\s*(\d{1,2})\s*岁/);
  if (m) {
    const n = Number(m[2]);
    return Number.isFinite(n) && n >= 16 && n <= 70 ? n : null;
  }
  const n = firstNumber(value);
  return n !== null && n >= 16 && n <= 70 ? n : null;
}

/** 学历归一: 返回 ["博士"] / ["硕士"] / ["本科"] / ["大专"] 之一, 识别不了返回 null */
export function normalizeEducation(value: unknown): "博士" | "硕士" | "本科" | "大专" | null {
  const s = str(value);
  if (!s) return null;
  if (/博士|phd|doctor/i.test(s)) return "博士";
  if (/硕士|研究生|master|mba|emba/i.test(s)) return "硕士";
  if (/本科|学士|bachelor/i.test(s)) return "本科";
  if (/大专|专科|高职/i.test(s)) return "大专";
  return null;
}

/** 清洗任意来源 (DB JSON 串 / 请求体对象) 的职位分析, 永远返回完整结构 */
export function sanitizeJobBrief(input: any): JobBrief {
  let obj: any = input;
  if (typeof obj === "string") {
    const s = obj.trim();
    if (!s) return emptyJobBrief();
    try {
      obj = JSON.parse(s);
    } catch {
      return emptyJobBrief();
    }
  }
  const out: any = { competencies: [] };
  if (!obj || typeof obj !== "object") obj = {};
  for (const k of JOB_BRIEF_TEXT_KEYS) {
    out[k] = str(obj[k]).slice(0, MAX_FIELD_LEN);
  }
  const compRaw = obj.competencies;
  const compList = Array.isArray(compRaw) ? compRaw : splitList(compRaw);
  out.competencies = Array.from(
    new Set(compList.map((x) => str(x)).filter((x) => x.length > 0 && x.length <= 40))
  ).slice(0, 24);
  // 2026-12-17: 保留四段原文 blocks (全空则不写该 key, 保持旧数据结构干净)
  const blocks = sanitizeBlocksField((obj as any).blocks);
  if (blocks) out.blocks = blocks;
  return out as JobBrief;
}

/** 解析 DB 里的 jobBrief (字符串或对象都接受) */
export function parseJobBrief(raw: any): JobBrief {
  return sanitizeJobBrief(raw);
}

export function isJobBriefEmpty(b: JobBrief | null | undefined): boolean {
  if (!b) return true;
  for (const k of JOB_BRIEF_TEXT_KEYS) {
    if (str((b as any)[k]).length > 0) return false;
  }
  return !(b.competencies && b.competencies.length > 0);
}

/** 已填字段数 (编辑页/详情页展示「已填 N 项」) */
export function jobBriefFilledCount(b: JobBrief | null | undefined): number {
  if (!b) return 0;
  let n = 0;
  for (const k of JOB_BRIEF_TEXT_KEYS) if (str((b as any)[k]).length > 0) n++;
  if (b.competencies && b.competencies.length > 0) n++;
  return n;
}

/** 合并: 用提取结果只填「空字段」, 不覆盖顾问已经手填的内容 */
export function mergeJobBriefKeepFilled(current: JobBrief, incoming: JobBrief): { merged: JobBrief; filledKeys: string[] } {
  const merged: any = { ...current, competencies: [...(current.competencies || [])] };
  const filledKeys: string[] = [];
  for (const k of JOB_BRIEF_TEXT_KEYS) {
    if (!str(merged[k]) && str((incoming as any)[k])) {
      merged[k] = str((incoming as any)[k]);
      filledKeys.push(JOB_BRIEF_LABELS[k]);
    }
  }
  if ((!merged.competencies || merged.competencies.length === 0) && incoming.competencies?.length) {
    merged.competencies = [...incoming.competencies];
    filledKeys.push("能力素质");
  }
  // 四段原文: 当前没有而提取结果带了才补上 (不覆盖已有原文)
  if (!sanitizeBlocksField(merged.blocks)) {
    const incomingBlocks = sanitizeBlocksField((incoming as any).blocks);
    if (incomingBlocks) merged.blocks = incomingBlocks;
  }
  return { merged: merged as JobBrief, filledKeys };
}

// ============== 合成: profile / jdParsed / 自然语言 ==============

export interface JobBriefProjectMeta {
  title?: string | null;
  city?: string | null;
  industry?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  jdText?: string | null;
}

/**
 * 用 SOP 职位分析确定性地合成 Project.profile (9 个旧字段 + 扩展字段)。
 *
 * 为什么不用 LLM: 这些字段已经是顾问确认过的结构化输入, 确定性映射不会跑偏、不烧 token、
 * 也不会出现「这次解析漏了学历, 下次漏了年份」的漂移。
 * 下游 (5 维评分 / 岗位适配 / 推荐报告) 读到的 profile 口径完全一致。
 */
export function buildProfileFromJobBrief(meta: JobBriefProjectMeta, briefInput: JobBrief): Record<string, any> {
  const b = sanitizeJobBrief(briefInput);
  const skills = splitLines(b.professionalSkills);
  const resp = splitLines(b.responsibilities);
  const hardReqs = splitLines(b.hardRequirements);
  const reds = splitLines(b.redLines);
  const excludes = splitList(b.excludeCompanies);
  const bonus = splitLines(b.bonusPoints);
  const soft = splitLines(b.softSkills);
  const targets = splitLines(b.targetCompanies);
  const keywords = splitList(b.searchKeywords);
  const questions = splitLines(b.interviewQuestions);
  const lang = splitLines(b.languageReq);
  const certs = splitLines(b.certifications);
  const inds = splitLines(b.industryBg);
  if (meta.industry && !inds.includes(meta.industry)) inds.unshift(meta.industry);

  const edu = normalizeEducation(b.educationMin);
  const yearsMin = firstNumber(b.experienceYears);
  const ageMax = ageMaxOf(b.ageLimit);

  const hard_constraints: Record<string, any> = {};
  if (edu) hard_constraints.education = [edu];
  if (yearsMin) hard_constraints.years_min = yearsMin;
  if (ageMax) hard_constraints.age_max = ageMax;
  if (b.genderPref) hard_constraints.gender = b.genderPref;
  if (lang.length) hard_constraints.language = lang;
  if (certs.length) hard_constraints.certifications = certs;
  if (hardReqs.length) hard_constraints.hard_requirements = hardReqs;

  const key_signals = Array.from(
    new Set([...skills.slice(0, 6), ...resp.slice(0, 4), ...bonus.slice(0, 3)])
  ).slice(0, 16);

  const red_flags = Array.from(
    new Set([...reds, ...excludes.map((x) => `排除: ${x}`), ...(edu ? [] : [])])
  ).slice(0, 12);

  const salary =
    b.salaryDetail ||
    (meta.salaryMin || meta.salaryMax
      ? `${meta.salaryMin ?? "?"}-${meta.salaryMax ?? "?"}万/月`
      : "");

  const title = str(meta.title) || "该岗位";
  const summaryBits = [
    resp.length ? `职责 ${resp.length} 条` : "",
    skills.length ? `必备项 ${skills.length} 项` : "",
    hardReqs.length ? `硬性条件 ${hardReqs.length} 条` : "",
  ].filter(Boolean);

  return {
    source: "job_brief",
    summary: `${title} · 按猎头 SOP 职位分析生成${summaryBits.length ? `（${summaryBits.join(" / ")}）` : ""}`,
    hard_constraints,
    experience: {
      industries: inds.slice(0, 6),
      min_years: yearsMin ?? undefined,
      industry_bg: b.industryBg || undefined,
      level: undefined,
    },
    key_signals,
    red_flags,
    salary: salary || null,
    soft_skills: soft.length ? soft : [...b.competencies],
    industry_trend: b.industryAnalysis ? [b.industryAnalysis] : [],
    // 扩展字段 (供 prompt / 报告直接读取, 旧消费方忽略未知 key)
    hard_requirements: hardReqs,
    bonus_points: bonus,
    responsibilities: resp,
    competencies: b.competencies,
    target_companies: targets,
    search_keywords: keywords,
    interview_questions: questions,
    candidate_focus: b.candidateFocus || undefined,
    job_meta: {
      headcount: b.headcount || undefined,
      department: b.department || undefined,
      report_to: b.reportTo || undefined,
      subordinates: b.subordinates || undefined,
      onboard_time: b.onboardTime || undefined,
      work_location: b.workLocation || meta.city || undefined,
      vacancy_reason: b.vacancyReason || undefined,
      upward_path: b.upwardPath || undefined,
      personality: b.personality || undefined,
      major: b.major || undefined,
    },
  };
}

/** 用 SOP 职位分析确定性合成 jdParsed (下游读 skills_required / key_responsibilities / industry 等) */
export function buildJdParsedFromJobBrief(meta: JobBriefProjectMeta, briefInput: JobBrief): Record<string, any> {
  const b = sanitizeJobBrief(briefInput);
  const skills = splitLines(b.professionalSkills);
  const resp = splitLines(b.responsibilities);
  const hardReqs = splitLines(b.hardRequirements);
  const bonus = splitLines(b.bonusPoints);
  const soft = splitLines(b.softSkills);
  const inds = splitLines(b.industryBg);
  const edu = normalizeEducation(b.educationMin);
  const yearsMin = firstNumber(b.experienceYears);
  return {
    source: "job_brief",
    title: str(meta.title) || undefined,
    skills_required: skills,
    skills_preferred: bonus,
    skills_required_detail: Object.fromEntries(
      skills.map((s) => [s, { level: "required", category: "hard" }])
    ),
    key_responsibilities: resp,
    responsibilities: resp,
    requirements: [...hardReqs, ...skills],
    hard_requirements: hardReqs,
    education: edu || b.educationMin || "",
    experience_years: b.experienceYears || "",
    experience_years_min: yearsMin ?? undefined,
    industry: inds.length ? inds : meta.industry ? [meta.industry] : [],
    location: b.workLocation || meta.city || "",
    salary_range:
      b.salaryDetail ||
      (meta.salaryMin || meta.salaryMax ? `${meta.salaryMin ?? "?"}-${meta.salaryMax ?? "?"}万/月` : ""),
    soft_skills: soft,
    competencies: b.competencies,
    red_flags: splitLines(b.redLines),
    exclude_companies: splitList(b.excludeCompanies),
    target_companies: splitLines(b.targetCompanies),
    search_keywords: splitList(b.searchKeywords),
    interview_questions: splitLines(b.interviewQuestions),
  };
}

/** 把职位分析写成自然语言 (profileRaw / prompt 补充说明用) */
export function buildProfileRawFromJobBrief(meta: JobBriefProjectMeta, briefInput: JobBrief): string {
  const b = sanitizeJobBrief(briefInput);
  const lines: string[] = [];
  const push = (label: string, val: string) => {
    if (val) lines.push(`${label}：${val}`);
  };
  push("岗位", [str(meta.title), str(meta.industry), str(meta.city)].filter(Boolean).join(" · "));
  push("汇报对象", b.reportTo);
  push("下属人数", b.subordinates);
  push("工作地点", b.workLocation);
  push("主要职责", splitLines(b.responsibilities).join("；"));
  push("专业技能", splitLines(b.professionalSkills).join("；"));
  push("学历/经验", [b.educationMin, b.ageLimit, b.experienceYears, b.industryBg].filter(Boolean).join(" · "));
  push("硬性条件", splitLines(b.hardRequirements).join("；"));
  push("不录用红线", splitLines(b.redLines).join("；"));
  push("加分项", splitLines(b.bonusPoints).join("；"));
  push("目标公司", splitLines(b.targetCompanies).join("；"));
  push("薪酬福利", b.salaryDetail);
  push("期望人选因素", b.candidateFocus);
  return lines.join("\n").slice(0, 4000);
}

/**
 * 供 LLM prompt / 推荐报告使用的职位分析文本。
 * 只输出已填字段, 每段一个标题 —— 让模型明确知道哪一条是「硬性要求」。
 */
export function buildJobBriefContext(
  briefInput: JobBrief | null | undefined,
  meta?: JobBriefProjectMeta | null
): string {
  const b = sanitizeJobBrief(briefInput);
  if (isJobBriefEmpty(b)) return "";
  const sections: string[] = [];
  const line = (label: string, val: string) => (val ? `- ${label}：${val}` : "");

  const metaBits = [
    meta?.title ? `岗位：${str(meta.title)}` : "",
    meta?.city && !b.workLocation ? `城市：${str(meta.city)}` : "",
    meta?.industry && !b.industryBg ? `行业：${str(meta.industry)}` : "",
    meta?.salaryMin || meta?.salaryMax
      ? `薪资区间：${meta?.salaryMin ?? "?"}-${meta?.salaryMax ?? "?"}万/月`
      : "",
  ].filter(Boolean);
  if (metaBits.length) sections.push(`【岗位概况】\n${metaBits.join("\n")}`);

  const group = (title: string, items: (string | false | undefined)[]) => {
    const body = items.filter(Boolean).join("\n");
    if (body) sections.push(`【${title}】\n${body}`);
  };

  group("职位说明", [
    line("招聘人数", b.headcount),
    line("所属部门", b.department),
    line("汇报对象", b.reportTo),
    line("下属人数", b.subordinates),
    line("到岗时间", b.onboardTime),
    line("工作地点", b.workLocation),
    line("空缺原因", b.vacancyReason),
    line("职业上升通道", b.upwardPath),
  ]);

  if (splitLines(b.responsibilities).length) {
    sections.push(
      `【主要工作职责】\n${splitLines(b.responsibilities)
        .map((x, i) => `${i + 1}. ${x}`)
        .join("\n")}`
    );
  }

  group("任职资格", [
    line("学历要求", b.educationMin),
    line("专业要求", b.major),
    line("年龄要求", b.ageLimit),
    line("性别要求", b.genderPref),
    line("语言要求", b.languageReq),
    line("经验年限", b.experienceYears),
    line("行业背景", b.industryBg),
    line("资格证书/培训", b.certifications),
    line("性格特征", b.personality),
  ]);

  if (splitLines(b.professionalSkills).length) {
    sections.push(
      `【专业技能/必备能力】\n${splitLines(b.professionalSkills)
        .map((x) => `- ${x}`)
        .join("\n")}`
    );
  }
  if (b.competencies.length) {
    sections.push(`【能力素质】\n${b.competencies.join("、")}`);
  }
  if (splitLines(b.hardRequirements).length) {
    sections.push(
      `【硬性要求（任一不满足即不通过）】\n${splitLines(b.hardRequirements)
        .map((x, i) => `${i + 1}. ${x}`)
        .join("\n")}`
    );
  }
  if (splitLines(b.redLines).length) {
    sections.push(
      `【不录用红线】\n${splitLines(b.redLines)
        .map((x) => `- ${x}`)
        .join("\n")}`
    );
  }
  group("排除项", [line("排除行业/公司", b.excludeCompanies)]);
  group("加分项", [
    line("加分项", splitLines(b.bonusPoints).join("；")),
    line("软性要求", splitLines(b.softSkills).join("；")),
  ]);
  group("目标公司与寻访", [
    line("目标公司", splitLines(b.targetCompanies).join("；")),
    line("寻访关键词", splitList(b.searchKeywords).join("、")),
    line("面试必问", splitLines(b.interviewQuestions).join("；")),
    line("期望人选因素", b.candidateFocus),
  ]);
  group("薪酬福利", [line("薪酬结构与福利", b.salaryDetail)]);
  group("行业与客户分析", [line("分析", b.industryAnalysis)]);

  return sections.join("\n\n").slice(0, 5000);
}

/** 硬性条件清单 (配评分 prompt 逐条判定 / job-fit notes 展示) */
export function jobBriefHardRequirements(briefInput: JobBrief | string | null | undefined): string[] {
  return splitLines(sanitizeJobBrief(briefInput).hardRequirements);
}

/**
 * FCG 推荐报告自动带入的岗位上下文 (projectId 关联项目时, 不需要顾问手抄)。
 * 顺序: 岗位概况 → SOP 职位分析 → JD 原文 (截断) → 画像关键信号/红线 (没有职位分析时兜底)。
 */
export function buildFcgProjectContext(project: {
  title?: string | null;
  clientName?: string | null;
  jdText?: string | null;
  jobBrief?: string | null;
  profile?: string | null;
  profileRaw?: string | null;
  city?: string | null;
  industry?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  highlight?: string | null;
}): string {
  const brief = parseJobBrief(project.jobBrief);
  const parts: string[] = [];
  const head = [
    project.clientName ? `客户：${str(project.clientName)}` : "",
    project.title ? `岗位：${str(project.title)}` : "",
    project.city ? `工作城市：${str(project.city)}` : "",
    project.industry ? `行业：${str(project.industry)}` : "",
    project.salaryMin || project.salaryMax
      ? `薪资区间：${project.salaryMin ?? "?"}-${project.salaryMax ?? "?"}万/月`
      : "",
    project.highlight ? `岗位亮点：${str(project.highlight)}` : "",
  ].filter(Boolean);
  if (head.length) parts.push(`【岗位概况】\n${head.join("\n")}`);

  const briefCtx = buildJobBriefContext(brief, {
    title: project.title,
    city: project.city,
    industry: project.industry,
    salaryMin: project.salaryMin,
    salaryMax: project.salaryMax,
  });
  if (briefCtx) {
    // 岗位概况已在上方拼过, 去掉 brief 里的重复段
    parts.push(briefCtx.replace(/^【岗位概况】[^【]*\n*/m, ""));
  }

  const jd = str(project.jdText);
  if (jd && !isJobBriefEmpty(brief)) {
    parts.push(`【JD 原文（节选）】\n${jd.slice(0, 1500)}`);
  } else if (jd) {
    parts.push(`【JD 原文】\n${jd.slice(0, 2000)}`);
  }

  if (isJobBriefEmpty(brief)) {
    // 没有职位分析时, 退回旧画像里的关键信号/红线 (聊胜于无)
    try {
      const prof = project.profile ? JSON.parse(project.profile) : null;
      const signals: string[] = Array.isArray(prof?.key_signals) ? prof.key_signals : [];
      const reds: string[] = Array.isArray(prof?.red_flags) ? prof.red_flags : [];
      const lines = [
        signals.length ? `关键要求：${signals.join("；")}` : "",
        reds.length ? `不看/减分项：${reds.join("；")}` : "",
      ].filter(Boolean);
      if (lines.length) parts.push(`【岗位画像要点】\n${lines.join("\n")}`);
    } catch {
      /* 坏画像忽略 */
    }
  }

  if (str(project.profileRaw) && parts.length === 0) {
    parts.push(`【岗位说明】\n${str(project.profileRaw).slice(0, 1500)}`);
  }

  return parts.join("\n\n").slice(0, 6000);
}
