// AI Hunter · 人才画像 v3 · 四维画像引擎 (2026-11-27)
//
// 背景:
//   2026-11-27 维护者要求 "以大数据绘制人才画像", 覆盖 基础条件 / 专业能力 / 职业特质 / 成长潜力 四维,
//   适配科创企业(人工智能/新材料/半导体/新能源/生物医药/智能制造)精细化人才管理。
//   改造前: src/lib/candidate-match.ts 是 **纯 mock** (用候选人 id 做哈希 + 伪随机偏移出分数),
//   页面上的 5 维评分与真实简历无关。本文件是它的真数据替代实现。
//
// 设计:
//   1. **四维体系** — foundation(基础条件) / expertise(专业能力) / traits(职业特质) / growth(成长潜力)
//      每维 3-6 个子指标, 子指标标注数据来源: measured(结构化实测) / inferred(文本推断) / missing(缺失)
//   2. **不编造** — 无数据的子指标 score = null, 不参与加权; 维度按可用子指标重归一;
//      整体数据完整度 completeness < 0.35 时等级给 "NA · 数据不足", 不给虚假分数
//   3. **纯函数** — 不读 prisma / 不调 LLM / 无副作用, 可单测, 客户端导入安全
//   4. **失败降级** — 任何字段缺失/NaN/非法日期都不抛, 最差返回空画像
//   5. **动态性** — growth 维从 WorkExperience 时间序列算 晋升斜率/平均司龄/技能增长,
//      数据更新后重新计算即可得到新画像 (无需人工维护)
//
// 权威性: 本文件是 4 维口径的唯一实现, 5 维 Assessment 字段只作为子指标输入之一
//
// 关联:
//   - src/lib/tech-taxonomy.ts: 赛道 + 技能标签 (专业能力维度输入)
//   - src/lib/match.ts: 5 维 LLM 评分 (项目级匹配, 与本文件是 "岗"vs"人" 互补关系)
//   - src/app/advisor/candidates/[id]/TalentProfileCard.tsx: 渲染层
//   - tests/talent-profile.test.mjs: 单测

import {
  detectSkillTokens,
  detectTracks,
  flattenSkillTags,
  majorAffinity,
  primaryTrack,
  trackFromMajor,
  type SkillTier,
  type TrackId,
  type TrackHit,
} from "./tech-taxonomy";
import { schoolTierScore } from "./school-tier";
import { companyTierOf } from "./company-tier";
// 多值列解码 (JSON 数组串/逗号串/斜杠串/对象/自由文本) 统一用 ingest-fields.parseStringList。
// 这里原本有一份自己的 toList (2026-11-27 加的), 与搜索/匹配各处的解码器口径不同,
// 第十二轮起收敛到同一个函数, 避免"同一列在不同页面解出不同结果"。
import { parseStringList } from "./ingest-fields";
// 相对定位: 只加一个新输出, 不改任何绝对口径 (2026-11-30)。
// 四维绝对分里, "基础高/特质低" 是同一套指标松紧度造成的系统性偏移, 不是个体差异;
// 单看绝对分等于让 HR 读指标设计, 而不是读人。所以额外给一个「相对同批人」的视角。
// 之所以放在引擎外部的独立模块: 它需要的是人口基准常量, 与画像内部逻辑无关,
// 混进来会让本来纯粹的分数口径多一个外部依赖, 也让以后换基准时要动主引擎。
import { buildRelativeProfile, type RelativeProfile } from "./relative-profile";

// ============== 类型 ==============

export type TalentDimensionKey = "foundation" | "expertise" | "traits" | "growth";

/** 子指标数据来源: 结构化实测 / 文本推断 / 缺失 */
export type IndicatorSource = "measured" | "inferred" | "missing";

export interface SubIndicator {
  key: string;
  label: string;
  /** 最终分 0-100 (= raw, 第三十四轮起不再向中位收缩), null = 无数据 (不参与加权) */
  score: number | null;
  /**
   * 证据强度 0-1。
   *
   * 2026-11-27 引入。改造前所有子指标一视同仁, 结果「简历里数出 14 个技术栈关键词」
   * 和「985 硕士 + 11 年经验」能拿到同样的 94 分, 三个背景差异极大的候选人
   * 在技术深度/绩效/活跃度上几乎同分 (94/94/94), 画像完全没有区分度。
   *
   * 现在 (第三十四轮起): strength 只作为**维度聚合时的权重系数**, 不改写分数本身。
   *   - 结构化硬事实 (学历/年限/在职状态/职级序列): 0.9-1.0, 几乎不降权
   *   - 词表/密度/关键词推断: 0.45-0.7, 明显降权 —— 关键词多是"写得全", 不等于"能力强"
   * 分值仍然照旧计算, 强度只决定"它在维度分里说话有多大声"。
   */
  strength: number;
  /** 原始分 (打折前), 用于界面展示与排查 */
  raw: number | null;
  /** 维度内权重 */
  weight: number;
  /** 证据: 引用简历原文 / 说明缺失原因 */
  evidence: string;
  source: IndicatorSource;
  /**
   * 可选指标: 缺失是正常的 (如管理经验、专利成果、文化契合评分),
   * **不计入数据完整度分母**, 否则初级候选人会被永久判为"数据不足"
   */
  optional?: boolean;
}

/**
 * 证据强度 → 权重系数 (第三十四轮)。
 *
 * 历史: 曾经用它把子指标分往"中性 60"收缩 (score = 60 + (raw-60)*strength)。
 * 第三十四轮废弃该写法, 因为收缩作用于整维度时等价于把维度标准差乘上平均强度
 * (实测 0.71), 把真实差距压掉三成。现在 strength 只用来降权, 见 dimensionScore。
 */

/** 按来源给出的默认证据强度 (可被单个子指标覆盖) */
const STRENGTH_BY_SOURCE: Record<IndicatorSource, number> = {
  measured: 0.95,
  inferred: 0.55,
  missing: 0,
};

export interface TalentDimension {
  key: TalentDimensionKey;
  label: string;
  /** 四维权重 */
  weight: number;
  /** 维度分 (可用子指标重归一), null = 无可用子指标 */
  score: number | null;
  /** 该维度内"可靠证据"的权重占比 0-1 (strength >= 0.7 的子指标才算可靠) */
  reliableShare: number;
  /**
   * 可信度分级。
   *
   * 2026-11-27 引入。区分「量出来的」和「猜出来的」:
   *   high   ≥ 0.6  主要结论由结构化字段支撑 (学历/年限/技能命中/项目角色)
   *   medium ≥ 0.4  结构化与文本推断各占一半
   *   low    < 0.4  几乎全靠关键词计数
   * 职业特质维度在无面试评估数据时必然落到 low —— 简历里读不出软技能,
   * 这时它**不进入综合分**, 只作为"待面试验证"的参考项展示。
   */
  confidence: "high" | "medium" | "low";
  /** 参考基准分 (粗基准, 用于呈现"高于/低于基准") */
  benchmark: number;
  /** 相对基准差值 */
  vsBenchmark: number | null;
  /** 落在参考样本的哪一段 (high ≥ p75 / low ≤ p25 / mid 中间段) */
  band: "high" | "mid" | "low" | null;
  subs: SubIndicator[];
  /** 维度标签 */
  tags: string[];
  /** 一句话结论 */
  note: string;
}

export interface GrowthPoint {
  /** 期间标签, 如 "2020-03 ~ 2022-06" */
  period: string;
  /** 职级 rank 0-6 */
  rank: number;
  /** 职级文字 */
  rankLabel: string;
  company: string;
  position: string;
}

export interface GrowthSummary {
  points: GrowthPoint[];
  /** 职级年增速 (rank/年), 无序列时为 null */
  slope: number | null;
  /** 平均司龄 (年) */
  avgTenure: number | null;
  /** 累计在职年限 (年), 用于算"几年晋升一次" */
  totalYears: number | null;
  /** 晋升次数 (rank 上升次数) */
  promotions: number;
  /** 最近一段经历的距今月数 */
  freshnessMonths: number | null;
  /**
   * 履历空窗 (2026-11-29 第十一轮新增)。
   *
   * 从**工作经历时间线**算出来的, 不是信 LLM 给的 `careerGaps`:
   * 相邻两段的 (上一段结束 → 下一段开始) 间隔 ≥ 3 个月即计为一段空窗。
   * 为什么自己算: `careerGaps` 这一列解析器一直在产出, 但全链路**没有任何消费方**
   * (只有入职后的跟进 prompt 里当文本拼了一下), 画像里的"红线检查"完全没用它 ——
   * 而空窗期恰恰是猎头最想核实的项。自己算还有个好处: 老数据没有 careerGaps 也能算。
   */
  gapMonths: number | null;
  /** 空窗段数 (≥3 个月的段) */
  gapCount: number;
  /** 最长一段空窗的月数 */
  maxGapMonths: number;
  /** 每段空窗的可读描述, 如 "2021-03 → 2021-11 (8 个月)" */
  gapDetail: string[];
  /** 曲线文字结论 */
  label: string;
}

/** 维度草稿: 可信度字段由 finalizeDimension 统一计算, 四个构造函数不必各自维护 */
type DraftDimension = Omit<TalentDimension, "reliableShare" | "confidence">;

/** 可靠证据的强度门槛: 达到此强度的子指标才算"量出来的"而非"猜出来的" */
const RELIABLE_STRENGTH = 0.7;

/** 计算维度可信度, 并在低可信时补一句说明 */
function finalizeDimension(d: DraftDimension): TalentDimension {
  let tot = 0;
  let rel = 0;
  for (const s of d.subs) {
    if (s.score === null) continue;
    tot += s.weight;
    if (s.strength >= RELIABLE_STRENGTH) rel += s.weight;
  }
  const reliableShare = tot > 0 ? Number((rel / tot).toFixed(3)) : 0;
  const confidence: TalentDimension["confidence"] =
    reliableShare >= 0.6 ? "high" : reliableShare >= 0.4 ? "medium" : "low";

  let note = d.note;
  if (d.score !== null && confidence === "low") {
    note = note || `主要结论来自简历文本推断 (可靠证据仅 ${Math.round(reliableShare * 100)}%), 建议面试验证`;
  }
  return { ...d, reliableShare, confidence, note };
}

/** 一条"补齐建议" */
export interface DataRequest {
  /** 需要补录的字段 (中文显示名) */
  field: string;
  /** 这一栏解锁的子指标 key */
  subKeys: string[];
  /** 这一栏解锁的子指标中文名 */
  missing: string[];
  /** 解锁项权重和 (越大越值得补) */
  weight: number;
  /** 一句话说明补了能怎样 */
  hint: string;
}

/**
 * 子指标 → 该补哪一栏。
 *
 * 这张表是"缺口"和"录入动作"之间唯一的桥梁。新增子指标时必须在这里登记,
 * 否则那个缺口会被归到"其他资料", HR 看了也不知道该动哪一栏 (测试会钉住这一点)。
 */
export const SUB_FIELD_MAP: Record<string, { field: string; hint: string }> = {
  degree: { field: "学历信息 (学校 / 学历 / 专业)", hint: "补学历可解锁学历层次, 并抬高基础条件维度" },
  school_tier: { field: "学历信息 (学校 / 学历 / 专业)", hint: "补学校全称可判院校层次" },
  major_fit: { field: "学历信息 (学校 / 学历 / 专业)", hint: "补专业可判专业对口" },
  hard_pass: { field: "岗位硬性条件", hint: "按目标岗位补齐硬性条件 (学历/年限/证书)" },
  tenure: { field: "工作经历 (公司 / 职位 / 起止时间)", hint: "补起止时间才能算从业年限与稳定性" },
  industry_continuity: { field: "工作经历 (公司 / 职位 / 起止时间)", hint: "补公司所属行业可判行业连续性" },
  // 2026-11-30 第二十七轮新增: 平台层级靠公司全称识别, 缩写/别称会判不准
  company_tier: { field: "工作经历 (公司全称)", hint: "补公司全称才能识别平台层级 (大厂/上市/中小)" },
  stability: { field: "工作经历 (公司 / 职位 / 起止时间)", hint: "补全起止时间才能判空窗与跳槽频率" },
  freshness: { field: "工作经历 (公司 / 职位 / 起止时间)", hint: "标明是否在职可判活跃度" },
  promotion: { field: "职级与晋升记录", hint: "补职级变动时间才能算晋升速度" },
  management: { field: "团队管理幅度", hint: "补下属人数可判管理幅度" },
  skill_coverage: { field: "技能清单", hint: "补技能栏可算技能覆盖" },
  tech_depth: { field: "项目经历 (名称 / 角色 / 时间)", hint: "补项目与角色可判技术深度" },
  project_practice: { field: "项目经历 (名称 / 角色 / 时间)", hint: "补项目条数可判项目实操" },
  contribution: { field: "项目经历 (名称 / 角色 / 时间)", hint: "补角色变化才能判贡献递进" },
  skill_growth: { field: "项目技术栈", hint: "补每个项目用的技术才能判技能增长" },
  outcome: { field: "成果描述 (专利 / 论文 / 上线)", hint: "补研发成果可验证产出" },
  performance: { field: "成果量化 (数据指标)", hint: "补带数字的成果描述可判绩效" },
  mobility: { field: "跨赛道经历", hint: "补行业/业务方向可判迁移能力" },
  collaboration: { field: "面试评估 (软技能)", hint: "协作/沟通类证据简历里最不可靠, 应由面试评分供数" },
  innovation: { field: "面试评估 (软技能)", hint: "创新潜力建议由面试与作品集判断" },
  // 2026-11-30 第二十七轮: key 保留 attitude (兼容已有数据与前端引用),
  // 显示名改为「履历详实度」—— 它算的是"工作描述里写了多少量化成果", 不是职业态度。
  // 叫「工作态度」会让 HR 把"简历写得简略"误读成"这人态度不好"。
  attitude: { field: "工作经历描述 (职责 / 量化成果)", hint: "补每段经历的职责与量化成果, 才能评估履历详实度" },
  resilience: { field: "面试评估 (软技能)", hint: "抗压能力需面试与背调确认" },
  red_flag: { field: "面试评估 (红线项)", hint: "红线项需面试确认, 简历文本只能提示" },
  culture_fit: { field: "面试评估 (文化契合)", hint: "文化契合来自客户/团队面试反馈" },
};

export interface TalentProfile {
  /** 综合分 0-100, null = 数据不足 */
  overall: number | null;
  level: "S" | "A" | "B" | "C" | "D" | "NA";
  levelLabel: string;
  dimensions: TalentDimension[];
  /** 赛道判定结果 (按倾向降序) */
  tracks: TrackHit[];
  /** 主导赛道 */
  primaryTrack: TrackId | null;
  primaryTrackLabel: string | null;
  /** 细分赛道差异化技能标签 */
  skillTags: { name: string; tier: SkillTier; track: string }[];
  strengths: string[];
  risks: string[];
  /** 数据缺口 (影响画像可信度) */
  gaps: string[];
  /**
   * 补齐建议: 按"要补哪一栏"聚合的缺口清单 (2026-11-30 第十六轮)。
   *
   * gaps 是"哪个子指标缺什么理由" —— 对写代码的人有用, 对 HR 没用:
   * 一个候选人可能同时缺 学历层次 / 从业年限 / 行业连续性, 而这三项其实只需要补一栏。
   * 这里把它们聚合成"补这一栏 → 解锁哪几项", 并按权重和排序, 方便照着录。
   */
  dataRequests: DataRequest[];
  /** 数据完整度 0-1 */
  completeness: number;
  /**
   * 综合分可信度。
   * 只有在"参与综合分计算的维度"里可靠证据占比够高时才是 high;
   * 若只能靠低可信维度硬凑 (如只有职业特质有分), 标 low 并提示以面试为准。
   */
  overallConfidence: "high" | "medium" | "low";
  growth: GrowthSummary;
  summary: string;
  nextActions: string[];
  generatedAt: string;
  /**
   * 相对定位 (2026-11-30)。可选: 老调用方读不到这个字段也能照常工作。
   *
   * 回答的是「这人相对同批人强在哪」, 与 overall/level 的绝对口径**互不影响** ——
   * 绝对分回答「够不够格」, 相对分回答「在这一批人里, 他的长板是哪一块」。
   * 有效维度不足 2 个时为 null (一维无形状可言)。
   */
  relative?: RelativeProfile | null;
}

// ============== 入参 ==============

export interface ProfileEducationInput {
  school?: string | null;
  degree?: string | null;
  major?: string | null;
  schoolTier?: string | null;
  gpa?: string | null;
  honors?: string | null;
  startDate?: string | null;
  endDate?: string | null;
}

export interface ProfileWorkInput {
  company?: string | null;
  position?: string | null;
  department?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  isCurrent?: boolean | null;
  description?: string | null;
  achievements?: string | null;
}

export interface ProfileProjectInput {
  name?: string | null;
  role?: string | null;
  startDate?: string | null;
  endDate?: string | null;
  description?: string | null;
  achievements?: string | null;
  techStack?: string | null;
  teamSize?: number | null;
}

export interface ProfileAssessmentInput {
  id?: string | null;
  skillMatchScore?: number | null;
  experienceMatchScore?: number | null;
  techDepthScore?: number | null;
  educationScore?: number | null;
  potentialScore?: number | null;
  overallScore?: number | null;
  hardPassRate?: number | null;
  weightedOverall?: number | null;
  traitScore?: number | null;
  keySignalHits?: string | null;
  redFlagHits?: string | null;
  strengths?: string | null;
  weaknesses?: string | null;
  summary?: string | null;
}

/**
 * 面试评分输入 (2026-11-30 第二十七轮)
 *
 * 四个软技能指标 —— 协作 / 抗压 / 创新 / 文化契合 —— 此前全部靠简历关键词推断,
 * 证据强度只有 0.42~0.75, 覆盖率 57%~78%。这是画像区分度上不去的主因:
 * 简历这种文体本来就不记录"我擅长协作", 再怎么调词表都是捞沉在底下的东西。
 *
 * 面试评分把它们的 source 从 inferred 变成 measured (强度 0.95),
 * 这是唯一能让职业特质维度真正有区分力的办法。分数统一 0-100,
 * 与画像其他子指标同一量纲, 避免换算再引入一层误差。
 */
export interface ProfileInterviewScoreInput {
  collaboration?: number | null;
  resilience?: number | null;
  innovation?: number | null;
  cultureFit?: number | null;
  round?: number | null;
  interviewedAt?: string | Date | null;
  interviewer?: string | null;
  note?: string | null;
}

export interface ProfileCandidateInput {
  name?: string | null;
  currentCompany?: string | null;
  currentPosition?: string | null;
  currentLevel?: string | null;
  location?: string | null;
  age?: number | null;
  totalWorkYears?: number | null;
  skills?: string | null;
  techStack?: string | null;
  industryExp?: string | null;
  companyTierHistory?: string | null;
  businessFocus?: string | null;
  softSkillsSignals?: string | null;
  potentialSignals?: string | null;
  redFlagSignals?: string | null;
  careerTimeline?: string | null;
  careerGaps?: string | null;
  certifications?: string | null;
  managementExp?: string | null;
  expectedSalary?: number | null;
  currentSalary?: number | null;
  rawResumeText?: string | null;
}

export interface BuildProfileInput {
  candidate: ProfileCandidateInput;
  educations?: ProfileEducationInput[];
  workExperiences?: ProfileWorkInput[];
  projectExperiences?: ProfileProjectInput[];
  assessment?: ProfileAssessmentInput | null;
  /**
   * 面试评分历史 (2026-11-30 第二十七轮)。
   * 可传多轮, 内部取"轮次最高 / 时间最新"且四项中至少一项有值的那一轮。
   * 不传则完全走简历关键词推断 —— 与旧行为一致, 不改变已有调用方的结果。
   */
  interviewScores?: ProfileInterviewScoreInput[] | null;
  /**
   * 打分基准时间 (2026-11-30 第十九轮)。
   *
   * 画像里有一部分指标天生依赖"今天": 活跃度(距今几个月)、晋升斜率要在时间轴上补一个"现在"的终点。
   * 这本身没错, 但意味着**同一份简历隔几个月算, 分数会变** —— 这件事必须可复现、可测:
   *   - 测试可以冻结时间, 断言"同输入同输出"
   *   - 也能用不同时间点跑同一个, 验证"变的只有活跃度, 别的没被日历影响"
   * 不传则取当前时间, 与旧行为一致。
   */
  now?: number | Date | null;
}

// ============== 常量 ==============

/** 四维权重 (科创企业: 专业能力最重, 成长潜力次之) */
export const DIMENSION_WEIGHTS: Record<TalentDimensionKey, number> = {
  foundation: 0.2,
  expertise: 0.35,
  traits: 0.2,
  growth: 0.25,
};

export const DIMENSION_LABELS: Record<TalentDimensionKey, string> = {
  foundation: "基础条件",
  expertise: "专业能力",
  traits: "职业特质",
  growth: "成长潜力",
};

/** 各维参考基准。
 *
 *  口径: **"人才库内中位水平"**, 不是行业基准, 只用于给界面一个"高于/低于中线"的锚点。
 *
 *  2026-12-01 第五十九轮重算。原值 (80/70/68/70) 取自 2026-11-27 的 n=7 样本,
 *  样本太小且集中在技术岗, 结果报告通篇偏负面: 跨行业 60 人里有 14 人被标"基础条件低于中线",
 *  而风险条数均值 1.6 条/人、优势只有 0.3 条/人 —— 同一批人换一套基准, 结论会完全反过来。
 *
 *  新值 = 两批合并 109 份 (技术岗 49 + 跨行业 60) 的维度中位数:
 *    基础 77 / 专业 72 / 特质 71 / 成长 66
 *  按定义, 中位数基准下应有一半人在中线以上。接入行业人才报告后应整体替换这组数。 */
const BENCHMARKS: Record<TalentDimensionKey, number> = {
  foundation: 77,
  expertise: 72,
  traits: 71,
  growth: 66,
};

/**
 * 优势线 / 风险线 —— 第六十轮引入, 取代原先的「基准 ± 10 分」等距阈值。
 *
 * 为什么要换: 四个维度的离散度差得太多, 同样的 10 分在不同维度上是不同的难度。
 * 109 份实测 (2026-12-01):
 *   foundation  70~87 分, p25=73 p50=77 p75=81  → 基准+10=87 正好是全样本最高分, 无人可达
 *   expertise   62~86 分, p25=66 p50=72 p75=76  → 基准+10=82 约在 p90
 *   traits      55~85 分, p25=61 p50=71 p75=77  → 基准+10=81 约在 p90
 *   growth      58~76 分, p25=62 p50=66 p75=68  → 基准+10=76 正好是全样本最高分, 无人可达
 * 等距阈值放在这种右截断分布上, 结果是优势 5%、风险 15% —— 报告结构性偏负面,
 * 而这不是候选人差, 是尺子的单位在不同维度上不等长。
 *
 * 改用参考样本自身的 p25 / p75 作线: 每个维度上各约 1/4 的人进优势、1/4 进风险,
 * 条数天然对称, 且「高于同批 75% 的人」比「高于基准 10 分」更好解释。
 * lo = p25 (风险线), hi = p75 (优势线)。接入行业人才报告后应整体替换。 */
export const BAND_LINES: Record<TalentDimensionKey, { lo: number; hi: number }> = {
  foundation: { lo: 73, hi: 81 },
  expertise: { lo: 66, hi: 76 },
  traits: { lo: 61, hi: 77 },
  growth: { lo: 62, hi: 68 },
};

/** 分数落在参考样本的哪一段 —— high(前25%) / mid / low(后25%) */
export function bandOf(key: TalentDimensionKey, score: number | null): "high" | "mid" | "low" | null {
  if (score === null) return null;
  const line = BAND_LINES[key];
  if (score >= line.hi) return "high";
  if (score <= line.lo) return "low";
  return "mid";
}

/** 数据完整度低于此值不给等级 */
const MIN_COMPLETENESS = 0.35;

/** 职级关键词 → rank (0 最低) */
const RANK_RULES: { rank: number; label: string; kws: string[] }[] = [
  { rank: 0, label: "实习/助理", kws: ["实习", "助理", "intern", "学徒"] },
  { rank: 1, label: "工程师/专员", kws: ["工程师", "专员", "开发", "技术员", "engineer", "specialist"] },
  { rank: 2, label: "高级/资深", kws: ["高级", "资深", "senior", "sr.", "sr "] },
  { rank: 3, label: "主管/组长", kws: ["主管", "组长", "leader", "supervisor"] },
  { rank: 4, label: "专家/架构师", kws: ["专家", "架构师", "principal", "expert", "首席科学家"] },
  { rank: 5, label: "经理/负责人", kws: ["经理", "manager", "负责人", "head", "总监", "director"] },
  { rank: 6, label: "高管/合伙人", kws: ["vp", "副总裁", "cto", "ceo", "coo", "总经理", "合伙人", "president"] },
];

// ============== 工具函数 ==============

/**
 * 把任意入参转成字符串。
 *
 * 2026-11-27 修: 原先只认 string, **数组和对象一律返回空串** ——
 * 调用方若直接把 `skills: ["预算管理","成本管控"]` 传进来, 整个字段会被静默当成
 * "未录入", 画像直接判数据不足, 而且不报错。
 * (实测: 手工构造非技术岗用例时, 技能覆盖一直走"未录入技能清单"分支, 排查才发现)
 *
 * 现在: 数组按 "; " 连接, 纯对象转 JSON —— 与生产解析器写入数据库的格式一致。
 */
function txt(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    return v
      .filter((x) => x !== null && x !== undefined && x !== "")
      .map((x) => String(x))
      .join("; ");
  }
  if (v !== null && typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * 判断字段是否"真有内容"。
 *
 * 2026-11-27 修: 生产解析器在 LLM 失败时会写 `"[]"` / `"{}"` / `"null"` 这类空容器占位,
 * 原先只做 `txt(x).trim()` 判空, 会把 `"[]"` 当成有数据 ⇒ 实测出现
 * 「三份简历基础条件都恰好 72 分」「协作能力都 60 分」「管理经验标成实测 68」。
 * 空容器必须一律视为缺失。
 */
function hasText(v: unknown): boolean {
  const s = txt(v).trim();
  if (!s) return false;
  if (s === "{}" || s === "[]" || s === "null" || s === "undefined" || s === "\"\"" || s === "''") return false;
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.some((x) => x !== null && x !== undefined && x !== "");
      if (parsed && typeof parsed === "object") {
        return Object.values(parsed).some((x) => x !== null && x !== undefined && x !== "" && !(Array.isArray(x) && x.length === 0));
      }
      return false;
    } catch {
      // 不是合法 JSON 但确实是文本 (如 "互联网 8 年") ⇒ 有内容
      return true;
    }
  }
  return true;
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function clampScore(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * 项目角色等级: 3 = 主导 / 2 = 负责 / 1 = 参与。
 *
 * 2026-11-30 第十四轮抽出成公共函数。原来技术深度和项目贡献度各写了一份正则,
 * 且都用 `/主导|负责|owner|负责人|架构|牵头/` 一刀切 —— 「模块负责人」与「项目负责人」
 * 落进同一个桶, 实测"模块负责人×3"与"项目负责人×3"的技术深度同为 73 分。
 *
 * 先判主导级再加负责级, 顺序不能反:
 *   「项目负责人」里有"负责", 但它属于主导; 「模块负责人」只是模块级, 属于负责。
 *
 * 分工: 技术深度用 role + description (定位), 项目贡献度用 role + achievements (看递进)。
 */
function projectRoleLevel(roleText: unknown, extraText: unknown = ""): number {
  const text = `${txt(roleText)} ${txt(extraText)}`;
  if (/主导|牵头|项目负责人|技术负责人|总负责人|架构师|技术带头人|owner|\blead\b|principal|\bhead\b/i.test(text)) return 3;
  if (/负责|主管|组长|manager|模块负责人/i.test(text)) return 2;
  return 1;
}

/** 按分段阈值给分: [[阈值, 分数], ...] 降序匹配 */
function band(value: number, bands: [number, number][], fallback: number): number {
  for (const [min, score] of bands) {
    if (value >= min) return score;
  }
  return fallback;
}

/**
 * 关于「档位连续化」(softBand) 的实验结论 —— 2026-11-30 第二十七轮做、当轮回滚
 *
 * 体检发现输入信息量差异很大 (49 份简历字数 1506~12699, 变异系数 0.54),
 * 综合分却只在 63~73 之间 (变异系数 0.037), 差异被压缩掉 93%。
 * 压缩来自三层: 证据强度收缩、分档、维度平均。当时判断"分档这层可以无损去掉",
 * 于是写了 softBand (档位之间线性插值), 一口气替换 11 处。
 *
 * 实测结果反向: 维度相关 0.45 → 0.54, 总分 72.4 → 71.2。
 * 原因是插值把"命中 1 类 vs 2 类"这种质变也抹成了连续量, 而这类信号的
 * 分数差本来就该是台阶 —— 抹平之后各维度都向中间靠, 反而更像彼此。
 * 只保留 expertise 侧 (71.3) 或只保留 foundation 侧 (72.3) 都没赚, 全部回滚。
 *
 * 所以现在没有 softBand。真正的压缩大头是第一层 (强度收缩),
 * 已在第三十四轮改成"降权不收缩", 见 dimensionScore 的长注释。
 * 分档这层要动, 只能一个个指标单独论证, 不能批量替换。
 */

// ============== 软技能词表 (2026-11-30 第四十四轮: 技术岗 → 通用职场) ==============
//
// 起因: 第四十四轮拿 63 份**跨行业**简历 (水利设计院/风控审计/财务/销售/猎头/工艺)
// 只喂原文跑了一遍, 与技术岗那批 49 份对比:
//   抗压 召回 59.2% → 28.6%   创新 85.7% → 55.6%   协作 46.9% → 30.2%
// 词表基本是"技术岗指纹": 救火/大促/双十一/高并发 这些词在水环境设计院的简历里
// 一次都不会出现, 于是那批人的职业特质维度近乎全缺失。
//
// 处理原则 (吸取第三十一轮的教训 —— 当时给技术岗那批硬加 15 个词, 召回 0 增、
// 分数还被压成 3 档, 整轮回滚):
//   ① 只加**跨行业真实出现**的词 (先在这 63 份里数过频次, 见下表);
//   ② 强/一般两级不动, 新增词绝大多数进"一般"档 —— 保住分布形状, 不把分数压平;
//   ③ 加完必须回测技术岗那批 (基线护栏会报漂移)。

/** 抗压 · 强信号 (weight 2): 明确的高压交付 / 事故处置场景 */
const RESILIENCE_STRONG_WORDS = [
  // 技术岗
  "救火", "通宵", "7x24", "7*24", "大促", "双十一", "双11", "618", "秒杀",
  "生产事故", "重大故障", "灾备", "容量规划", "全链路压测",
  // 通用 (工期/交付类, 在设计院/工程/审计岗里出现)
  "抢工期", "工期紧", "保交付", "迎检", "连夜",
];

/** 抗压 · 一般信号 (weight 1) */
const RESILIENCE_MEDIUM_WORDS = [
  // 技术岗
  "高并发", "攻坚", "攻坚期", "紧急", "赶工", "量产爬坡", "故障处理", "值班",
  "交付节点", "上线保障", "冲刺", "灰度", "限流", "降级", "扩容", "压测",
  // 通用 (63 份跨行业语料实测: 应急 6 份 / 节点 11 份 / 压力 6 份 / 并行 6 份)
  "应急", "里程碑", "工期节点", "多任务", "并行推进", "高强度", "加班",
  // 2026-12-01 第五十七轮: 试过加 8 个非研发岗高压词 (旺季/紧急订单/赶交期/倒班/驻场…),
  // 跨行业只多召回 1 人 (25→26), 技术岗反而掉 0.3 分, 回退。抗压的覆盖率不是词表问题:
  // 简历里没写高压场景就是没写, 加同义词只是让同一批人分数移动。正解是面试评分。
];

/** 创新潜力 · 命中类别数 (每千字做归一, 见 innovation 子指标) */
const INNOVATION_WORDS = [
  // 技术岗
  "从 0 到 1", "从0到1", "0-1", "自研", "首创", "首家", "主导搭建", "架构设计", "技术选型",
  "创新", "专利申请", "新工艺", "降本", "国产替代", "预研",
  // 通用 (实测: 降本 11 份 / 自动化 17 份 / 标准化 16 份 / 课题 6 份 / 试点 6 份)
  "优化流程", "降本增效", "提效", "自动化改造", "工艺改进", "标准化建设", "课题", "试点",
];

/** 协作 · 原文弱表述 (无软技能字段时的回退路径, 强度封顶 0.55) */
const WEAK_COLLAB_WORDS = [
  // 技术岗
  "跨部门", "跨团队", "跨职能", "协同推进", "推动落地", "推动上线", "带队", "带团队",
  "带领团队", "导师制", "人才培养", "绩效面谈", "敏捷教练",
  // 通用 (实测: 对接 29 份 / 协同 17 份 / 配合 19 份 / 牵头 5 份 / 沟通协调 5 份)
  "对接", "协同", "配合", "牵头", "沟通协调", "联动",
];

/**
 * 证据累积增益: strength 随独立证据条数递增 (2026-11-30 第二十七轮)
 *
 * 原先所有"数简历里命中几个关键词"的指标统一 strength=0.45, 等于宣称
 * "这类信号一半以上是噪声", 不管命中 1 条还是 5 条。
 *
 * 但证据条数不同, 可信度本来就不同:
 *   只提到一次"团队" vs 同时出现"跨部门推动 + mentor 带人 + 导师制"
 * 后者是三个相互独立的线索, 全都撞上"他确实在带人协作"的概率远高于一个。
 *
 * 递增曲线刻意保守: 1 条仍为 0.42 (与原先 0.45 基本持平, 不无依据地放宽),
 * 之后每条 +0.11, 封顶 0.75 —— 再高就接近 measured(0.95), 那是简历给不了的置信度。
 *
 * 附带效果(而且是想要的): 证据越足的人, 分数偏离中性值 60 越远,
 * 区分度自然被拉开。这不是人为放大方差, 是"证据充分就该敢下判断"的直接结果。
 */
function strengthByHits(hits: number, cap = 0.75): number {
  return Math.max(0, Math.min(cap, 0.42 + Math.max(0, hits - 1) * 0.11));
}

/**
 * 小样本比例收缩 (Laplace / add-one 平滑)。
 *
 * 2026-11-27 引入。原先直接拿 `命中数 / 样本数` 打分, n=1 时必然得到 100%:
 *   - 「1/1 段经历同赛道」→ 行业连续性 94 分
 *   - 「1 个项目中 1 个担任主导」→ 项目贡献度 90 分
 * 这不是"强证据", 是"没有反例可对照"。收缩后:
 *   1/1 → 2/3 = 0.67, 2/2 → 3/4 = 0.75, 8/8 → 9/10 = 0.9
 * 样本越少越向 0.5 回归, 样本越多越接近真实比例。
 */
function shrinkRatio(hits: number, n: number): number {
  if (n <= 0) return 0.5;
  return (hits + 1) / (n + 2);
}

/** 归一化以便做"是否出现在原文里"的判断: 只留汉字与字母数字 */
function normalizeForTrace(s: unknown): string {
  return txt(s)
    .replace(/[^\u4e00-\u9fff\w]/g, "")
    .toLowerCase();
}

/**
 * 可溯源项目数 (2026-11-28)。
 *
 * 为什么不再直接用 projectExperiences.length 打分:
 *   1. **切分粒度不稳定。** 同一份简历(批次 3 的 44_王磊刚), 一次抽出 0 个项目,
 *      另一次抽出 8 个 —— 同一输入、同一模式。而项目实操是分段阈值打分
 *      (2→64, 4→72, 6→78), 0 和 8 之间差 24 分。同一个候选人两次入库会得到
 *      两个不同的项目分, 这在绩效/对比场景里是致命的。
 *   2. **模型会归纳出不存在的项目名。** 同一份简历里抽出的"图形填充与绘图手势识别"
 *      在原文中完全没有出现, 是模型把一段工作描述概括出来的。以它计数等于给编造加分。
 *
 * 做法: 只数"项目名能在简历原文里找到"的那些。找不到的按"未经证实"处理, 不计分。
 *
 * 两个必须的兜底 (不做会变成灾难性回归):
 *   - 原文为空: 生产库里有大量历史记录 rawResumeText 为空, 若此时判定"全部不可溯源",
 *     所有老候选人会集体掉到地板分。没有原文可核对时, **保持原行为**。
 *   - 原文过短 (<200 字): 同上, 不够核对的样本不构成筛除依据。
 */
export function countTraceableProjects(
  projects: ProfileProjectInput[] | null | undefined,
  rawResumeText: string | null | undefined
): number {
  const list = projects || [];
  if (list.length === 0) return 0;
  const text = normalizeForTrace(rawResumeText);
  if (text.length < 200) return list.length; // 没有可核对的原文, 不筛

  let n = 0;
  for (const p of list) {
    const name = normalizeForTrace(p?.name);
    if (!name) continue; // 没名字: 既无法核对, 也不该计入
    if (name.length < 3) {
      n++; // 一两个字的项目名(如"快压""桥博")在长文里必然命中, 检索不到也不能算编造
      continue;
    }
    if (text.includes(name)) {
      n++;
      continue;
    }
    // "XX项目" / "项目XX" 这种前后缀差异放过
    const stripped = name.replace(/^项目/, "").replace(/项目$/, "");
    if (stripped.length >= 2 && text.includes(stripped)) n++;
  }
  return n;
}

/** 解析灵活日期: "2020-01" / "2020.01" / "2020/1" / "2020年1月" / "2020" / "至今" */
/**
 * 解析各种写法的日期。
 *
 * `ref` 是"现在"的基准时间, 只影响 "至今 / present" 这类相对表达。
 *
 * 2026-12-01 第四十五轮修: 原来一律用 `new Date()` (墙钟)。
 * 画像支持传 `now` 指定基准时间 (回测、批量体检都靠它把时间钉住),
 * 但 "至今" 走的是墙钟 —— 只要体检的基准时间早于真实时钟,
 * 在职的那一段就被算成"结束时间在未来", 月差为负 → 判 null →
 * 活跃度/司龄集体失效。第 3 批 49 份在 11-30 体检时全部有分,
 * 第二天 (基准时间固定在 11-30) 再跑只剩 16 份有分, 就是这个原因。
 * 现在默认参数保持向后兼容 (不传 ref 仍用墙钟)。
 */
export function parseFlexDate(input: string | null | undefined, ref?: Date): Date | null {
  const s = txt(input).trim();
  if (!s) return null;
  if (/^(至今|现在|present|now|current)$/i.test(s)) return ref ?? new Date();

  const m = s.match(/(\d{4})\s*[-./年]?\s*(\d{1,2})?/);
  if (!m) return null;
  const year = Number(m[1]);
  if (!Number.isFinite(year) || year < 1950 || year > 2100) return null;
  let month = m[2] ? Number(m[2]) : 1;
  if (!Number.isFinite(month) || month < 1 || month > 12) month = 1;
  return new Date(year, month - 1, 1);
}

/**
 * 读取一段经历 (工作/项目) 的起止时间。
 *
 * 2026-12-01 第四十五轮 —— 这是**真 bug**, 不是调参:
 *   `parseResumeFromInput` 的 prompt 明确要求 LLM 输出 `start_date` / `end_date` (snake_case),
 *   而画像这边一直只读 `startDate` / `endDate` (camelCase)。两边对不上,
 *   于是**所有经 AI 解析进来的简历, 在画像里都没有起止时间**。
 *   后果是三个子指标直接判缺失: 职业稳定性 / 活跃度 / 晋升速度 ——
 *   第 4 批 60 份跨行业简历里这三个都是 0% 命中。
 *   (技术岗第 3 批没暴露, 是因为那批数据是早先按 camelCase 落库的。)
 *
 * 三种写法都认: camelCase (历史数据) / snake_case (当前解析器) / start·end (外部导入)。
 */
function periodOf(w: any, ref?: Date): { start: Date | null; end: Date | null } {
  const start = parseFlexDate(w?.startDate ?? w?.start_date ?? w?.start ?? w?.from, ref);
  let end = parseFlexDate(w?.endDate ?? w?.end_date ?? w?.end ?? w?.to, ref);
  // "至今" 由 parseFlexDate 解析成基准时间; 只有完全没写结束时间时才看在职标记
  if (!end && (w?.isCurrent || w?.current)) end = ref ?? new Date();
  return { start, end };
}

/**
 * 工作段的三个"同义不同名"字段。
 *
 * 2026-12-01 第四十五轮: 生产库里三种形态都真实存在 ——
 *   · 解析器 (LLM) 输出: `position` / `start_date` / `end_date`
 *   · 早期落库:          `startDate` / `endDate`
 *   · 外部系统导入:          `title` / `start` / `end` (只读查过生产库, 18 人里 3 人非空全是这种)
 * 只认一种, 另外两种就会静默变成"职位未标注 / 无起止时间", 而且不报错。
 */
const workPosition = (w: any): string => txt(w?.position ?? w?.title ?? w?.jobTitle ?? w?.role);
const workCompany = (w: any): string => txt(w?.company ?? w?.companyName ?? w?.org);
const workDesc = (w: any): string => txt(w?.description ?? w?.desc ?? w?.duties);

/** 月差 (b - a), 非法返回 null */
function monthsBetween(a: Date | null, b: Date | null): number | null {
  if (!a || !b) return null;
  const diff = (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth());
  return diff >= 0 ? diff : null;
}

/** 职级解析: 取命中规则的最高 rank */
export function rankOf(position: string | null | undefined): { rank: number; label: string } {
  const p = txt(position).toLowerCase();
  if (!p) return { rank: 1, label: "未标注" };
  // 用 null 哨兵: 否则 rank 0 (实习/助理) 永远小于初始 best 而漏判
  let best: { rank: number; label: string } | null = null;
  for (const rule of RANK_RULES) {
    if (rule.kws.some((k) => p.includes(k.toLowerCase())) && (!best || rule.rank >= best.rank)) {
      best = { rank: rule.rank, label: rule.label };
    }
  }
  // 未命中任何职级关键词 → 按"工程师/专员"中性处理
  return best ?? { rank: 1, label: "工程师/专员" };
}

/** 量化成果密度: 每 100 字里出现多少个量化表达 */
const QUANT_PATTERNS = [
  /\d+(\.\d+)?\s*%/g,
  /\d+(\.\d+)?\s*(万|亿|kw|w|qps|tps|ms|s|人|项|个|台|条|倍|分|吨|平米|亩)/g,
  /(提升|降低|增长|减少|节省|缩短|优化)\s*\d+/g,
];

export function quantificationDensity(text: string | null | undefined): number {
  const raw = txt(text);
  if (!raw) return 0;
  // 2026-11-27 修: 先剔除手机号 / 邮箱 / 日期 / 年份
  // 否则「13900000005」「2019-07」会被当成量化成果, 实测密度虚高到 11.29/百字
  const s = raw
    .replace(/\b1[3-9]\d{9}\b/g, " ")
    .replace(/[\w.+-]+@[\w.-]+/g, " ")
    .replace(/\d{4}\s*[-./年]\s*\d{1,2}\s*月?/g, " ")
    .replace(/(19|20)\d{2}\s*年/g, " ")
    .replace(/(19|20)\d{2}\s*[-./]\s*(19|20)\d{2}/g, " ");
  let hits = 0;
  for (const re of QUANT_PATTERNS) {
    const m = s.match(re);
    if (m) hits += m.length;
  }
  const per100 = s.length > 0 ? (hits / s.length) * 100 : 0;
  return Number(per100.toFixed(3));
}

/** JSON 数组安全解析 */
function safeJsonArray(raw: string | null | undefined): any[] {
  const s = txt(raw).trim();
  if (!s.startsWith("[")) return [];
  try {
    const v = JSON.parse(s);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** 关键词命中计数 */
function countKeywords(text: string, kws: string[]): number {
  const hay = text.toLowerCase();
  let n = 0;
  for (const k of kws) if (hay.includes(k.toLowerCase())) n++;
  return n;
}

/** 把列表字段统一成字符串数组
 *
 *  生产解析器把 skills / softSkillsSignals / redFlagSignals 等存成 **JSON 数组字符串**
 *  (如 '["跨部门协作","技术布道"]'), 而人工录入多为逗号分隔。
 *  2026-11-27 修: 原先只按逗号切, 会把字段渲染成 '["跨部门协作"' 这样的脏标签。
 */
function toList(v: unknown): string[] {
  return parseStringList(v);
}

/**
 * 读 `careerGaps`。这一列**不是**稳定的 JSON 数组:
 *   - 解析器 (resume-parser) 写的是 `JSON.stringify([{start,end,duration_months,reason}])`
 *   - 但批次抽取产物里出现过自由文本:
 *     "2022.11-2023.02 无在职记录（约3个月）；2025.08 之后无在职记录"
 * 直接 toList() 会把自由文本按分号拆成"2 段空窗", 于是跟时间线算出来的 1 段打架,
 * 报出一条假的"两边不一致"。所以先判是不是结构化数组, 段数只在结构化时才可信。
 */
function readCareerGaps(raw: unknown): { count: number; structured: boolean; mentioned: boolean } {
  const s = txt(raw).trim();
  if (!s || s === "[]") return { count: 0, structured: false, mentioned: false };
  if (s.startsWith("[")) {
    try {
      const v = JSON.parse(s);
      if (Array.isArray(v)) {
        return { count: v.length, structured: true, mentioned: v.length > 0 };
      }
    } catch {
      /* 落到自由文本处理 */
    }
  }
  // 自由文本: 能确认"提到了空窗", 但段数不可靠
  return { count: 0, structured: false, mentioned: true };
}

// ============== 子指标构造 ==============

function sub(
  key: string,
  label: string,
  score: number | null,
  weight: number,
  evidence: string,
  source: IndicatorSource,
  optional = false,
  strength?: number
): SubIndicator {
  const st = strength ?? STRENGTH_BY_SOURCE[source];
  const raw = score === null ? null : clampScore(score);
  return {
    key,
    label,
    // 2026-11-30 第三十四轮: score 不再向 60 收缩, 直接等于 raw。
    // 折价改由 dimensionScore 按权重折算 (见那里的长注释)。
    score: raw,
    strength: Math.max(0, Math.min(1, st)),
    raw,
    weight,
    evidence,
    source,
    optional,
  };
}

function missing(key: string, label: string, weight: number, why: string, optional = false): SubIndicator {
  return {
    key,
    label,
    score: null,
    strength: 0,
    raw: null,
    weight,
    evidence: why,
    source: "missing",
    optional,
  };
}

/**
 * 取"最可信的一轮"面试评分 (2026-11-30 第二十七轮)
 *
 * 排序: 轮次高优先, 轮次相同按面试时间新优先。
 * 只要该轮四项里有一项非空就采用 —— 不必四项齐全。
 * 因为"这一轮只评了协作"也是有效信息, 不该因为没评抗压就把整轮丢掉;
 * 缺的那几项继续走简历关键词推断, 两套来源在同一维度里并存, 各自标注 source。
 */
function pickInterviewScore(list?: ProfileInterviewScoreInput[] | null): ProfileInterviewScoreInput | null {
  if (!list || !list.length) return null;
  const hasAny = (x: ProfileInterviewScoreInput) =>
    [x.collaboration, x.resilience, x.innovation, x.cultureFit].some((v) => typeof v === "number" && !Number.isNaN(v));
  const valid = list.filter(hasAny);
  if (!valid.length) return null;
  const ts = (x: ProfileInterviewScoreInput) => {
    const t = x.interviewedAt ? new Date(x.interviewedAt).getTime() : 0;
    return Number.isNaN(t) ? 0 : t;
  };
  return [...valid].sort((a, b) => (b.round ?? 0) - (a.round ?? 0) || ts(b) - ts(a))[0];
}

/** 面试评分的证据描述, 统一格式便于前端识别"这条是面试来的" */
function interviewEvidence(iv: ProfileInterviewScoreInput, label: string): string {
  const who = iv.interviewer ? ` · ${iv.interviewer}` : "";
  const note = iv.note ? ` · ${iv.note.slice(0, 30)}` : "";
  return `${label} 面试评分 (第 ${iv.round ?? 1} 轮)${who}${note}`;
}

/** 维度分: 可用子指标按权重重归一
 *
 *  额外守卫 (2026-11-27): **必需子指标填充不足 50% 时不出维度分**。
 *  否则"赛道迁移"这种可选子指标会单独撑起整个成长潜力维度,
 *  实测出现过成长潜力 90 分只由一个可选指标支撑的荒谬结果。
 *
 *  证据强度不再折进 score (第三十四轮改动), 而是在这里折成权重 —— 见下方长注释。 */
function dimensionScore(subs: SubIndicator[]): number | null {
  let sum = 0;
  let w = 0;
  let requiredW = 0;
  let filledRequiredW = 0;
  for (const s of subs) {
    const filled = s.raw !== null;
    if (!s.optional) {
      requiredW += s.weight;
      if (filled) filledRequiredW += s.weight;
    }
    if (!filled) continue;
    // 第三十四轮: 证据强度改为「降权」而非「向 60 收缩」。
    //
    // 旧写法 score = 60 + (raw-60)*s 有两个毛病, 后者是致命的:
    //   ① 收缩目标是常量 60, 而四维实际均值在 64~76 —— 相当于给每个人
    //      无条件扣掉 (1-s) × (维度均值-60) 分, 强证据(学历/年限)也跟着被扣;
    //   ② 它作用于**整个维度**: 维度分 = 60 + (加权原始均值 - 60) × 平均强度,
    //      于是维度标准差被整体乘上约 0.71。实测这批 49 份:
    //      expertise 原始 sd 6.27 → 收缩后 4.42, traits 7.63 → 5.28。
    //      等于把"人跟人的真实差距"扔掉三成, 这才是「千人一面」的真正来源
    //      (不是指标不区分, 是最后一步把差距压掉了)。
    // 改成按 w×s 加权后: 弱证据仍然算得少 (权重由 0.2 变 0.11), 但不再
    // 把所有人的分数往同一个虚构中点拉, 强证据的差异得以完整保留。
    const eff = s.weight * Math.max(0.05, s.strength);
    sum += s.raw! * eff;
    w += eff;
  }
  if (w <= 0) return null;
  if (requiredW > 0 && filledRequiredW / requiredW < 0.5) return null;
  return clampScore(sum / w);
}

// ============== 维度 A: 基础条件 ==============

function buildFoundation(input: BuildProfileInput, tracks: TrackHit[]): DraftDimension {
  const c = input.candidate;
  const edus = input.educations || [];
  const edu = edus[0] || null; // order 0 = 最高/最近学历
  const subs: SubIndicator[] = [];

  // 1. 学历层次
  const degreeText = [
    txt(edu?.degree),
    ...edus.map((e) => txt(e.degree)),
    txt(edu?.school),
  ].join(" ");
  const d = degreeText.toLowerCase();
  if (d.trim()) {
    let s: number;
    if (/博士|phd|doctor/.test(d)) s = 95;
    else if (/硕士|研究生|master|mba/.test(d)) s = 85;
    else if (/本科|学士|bachelor/.test(d)) s = 70;
    else if (/大专|专科|associate/.test(d)) s = 52;
    else s = 60;
    subs.push(
      sub("degree", "学历层次", s, 0.25, `最高学历: ${txt(edu?.degree) || "未明确"}`, "measured", false, 1)
    );
  } else {
    subs.push(missing("degree", "学历层次", 0.25, "教育经历未录入, 无法判定学历"));
  }

  // 2. 院校层次
  // 2026-11-27 修: 原先用 /中南...|南大|北大/ 之类**中文简称子串**匹配, 「中南大学」含「南大」、
  // 「东北大学」含「北大」都会被判成 C9 给 96 分。改用完整校名白名单, 见 school-tier.ts。
  const schoolName = txt(edu?.school) || edus.map((e) => txt(e.school)).find(Boolean) || "";
  const schoolHint = edus.map((e) => txt(e.schoolTier)).find(Boolean) || "";
  const tierInfo = schoolTierScore(schoolName, schoolHint);
  if (tierInfo) {
    subs.push(
      sub(
        "school_tier",
        "院校层次",
        tierInfo.score,
        0.15,
        `院校: ${schoolName || schoolHint} (${tierInfo.tier})`,
        "measured",
        false,
        1
      )
    );
  } else {
    subs.push(missing("school_tier", "院校层次", 0.15, "未录入学院校信息"));
  }

  // 3. 专业对口
  const major = txt(edu?.major) || edus.map((e) => txt(e.major)).find(Boolean) || "";
  const primary = primaryTrack(tracks);
  const trackId = primary?.trackId || trackFromMajor(major);
  const aff = majorAffinity(major, trackId || null);
  if (major.trim()) {
    if (aff === null) {
      subs.push(sub("major_fit", "专业对口", 65, 0.15, `专业: ${major} (未判定赛道, 按中性计)`, "inferred", false, 0.5));
    } else {
      subs.push(
        sub(
          "major_fit",
          "专业对口",
          aff === 1 ? 88 : 55,
          0.15,
          aff === 1 ? `专业 ${major} 与目标赛道对口` : `专业 ${major} 与目标赛道不直接对口`,
          "measured",
          false,
          0.9
        )
      );
    }
  } else {
    subs.push(missing("major_fit", "专业对口", 0.15, "未录入专业"));
  }

  // 4. 从业年限
  const years = num(c.totalWorkYears);
  if (years !== null && years >= 0) {
    // 资历厚度曲线: 3-12 年为厚, 过短偏薄, 过长轻微衰减
    const s = band(years, [[12, 88], [8, 94], [5, 90], [3, 80], [1, 65]], 48);
    subs.push(sub("tenure", "从业年限", s, 0.25, `累计 ${years} 年工作经验`, "measured", false, 1));
  } else {
    subs.push(missing("tenure", "从业年限", 0.25, "未录入总工作年限"));
  }

  // 5. 行业连续性 (同赛道经历占比)
  const works = input.workExperiences || [];
  const indText = `${txt(c.industryExp)} ${txt(c.businessFocus)} ${works.map((w) => `${workCompany(w)} ${workDesc(w)}`).join(" ")}`;
  if (indText.trim() && works.length > 0 && trackId) {
    // 2026-11-27 修: 原先要求 coreHits>0 或 affinity>=0.3, 导致「推荐系统召回与排序」这类
    // 只命中赛道关键词的经历被判为"不同赛道" (实测把 3/3 同赛道算成 2/3、1/3)
    const perWork = works.slice(0, 6).map((w) => {
      const text = `${workCompany(w)} ${workPosition(w)} ${workDesc(w)} ${txt(w.achievements)}`;
      return detectTracks([text]).some(
        (h) => h.trackId === trackId && (h.coreHits.length > 0 || h.bonusHits.length > 0 || h.affinity > 0)
      );
    });
    const hitN = perWork.filter(Boolean).length;
    // 2026-11-27: 小样本收缩。原先 1/1 直接判 100% 给 94 分, n=1 其实没有反例可对照
    const ratio = shrinkRatio(hitN, perWork.length);
    const s = band(ratio, [[0.8, 92], [0.65, 84], [0.5, 74], [0.35, 62]], 48);
    subs.push(
      sub(
        "industry_continuity",
        "行业连续性",
        s,
        0.2,
        `${hitN}/${perWork.length} 段经历同赛道${perWork.length < 3 ? " (样本偏少, 已收缩)" : ""}`,
        "inferred",
        false,
        0.7
      )
    );
  } else if (hasText(c.industryExp)) {
    subs.push(sub("industry_continuity", "行业连续性", 72, 0.2, `行业经验: ${txt(c.industryExp).slice(0, 40)}`, "inferred", false, 0.5));
  } else {
    subs.push(missing("industry_continuity", "行业连续性", 0.2, "缺少行业经历描述"));
  }

  // Assessment 硬性通过率作为校准 (有则加权进入)
  const hardPass = num(input.assessment?.hardPassRate);
  if (hardPass !== null) {
    subs.push(
      sub("hard_pass", "岗位硬性通过率", hardPass, 0.1, `画像硬性条件通过率 ${Math.round(hardPass)}%`, "measured", true, 0.8)
    );
  }

  // 6. 平台层级 (公司层级)
  //
  // 2026-11-30 第二十七轮新增。放在「基础条件」而不是「专业能力」, 是实测决定的:
  //   基础条件与专业能力/成长潜力几乎正交 (相关 0.06 / -0.18),
  //   而专业能力与成长潜力已经高度相关 (0.711), 再往里塞信号只会加固那个相关。
  //   实测把本项放进专业能力时, expertise|growth 反而从 0.66 升到 0.71 —— 已回退。
  //
  // 信号价值: 公司名是简历里唯一与技术描述无关的强证据。同样 10 年经验,
  // 在字节做到技术专家 与 在 20 人公司叫"架构师", 市场价差 2-3 倍, 而画像此前算成同一个人。
  //
  // strength 0.6 / 权重 0.15: 公司强不等于个人强 (大厂也有长期不动的人), 不主导判断。
  // 第六十一轮: 认不出的雇主不给分。
  // 原来一律按 T3=58 记, 等于把"名单里没有这家公司"当成"这家公司很一般" —— 用无知冒充判断。
  const companyTier = companyTierOf(works.map((w) => workCompany(w)));
  if (companyTier) {
    if (companyTier.score === null) {
      subs.push(missing("company_tier", "平台层级", 0.15, companyTier.evidence));
    } else {
      subs.push(sub("company_tier", "平台层级", companyTier.score, 0.15, companyTier.evidence, "measured", false, 0.6));
    }
  }

  const score = dimensionScore(subs);
  const tags: string[] = [];
  if (years !== null) tags.push(`${years} 年经验`);
  const deg = txt(edu?.degree);
  if (deg) tags.push(deg);
  const tier = txt(edu?.schoolTier);
  if (tier) tags.push(tier);
  if (major) tags.push(major);

  return {
    key: "foundation",
    label: DIMENSION_LABELS.foundation,
    weight: DIMENSION_WEIGHTS.foundation,
    score,
    benchmark: BENCHMARKS.foundation,
    vsBenchmark: score === null ? null : score - BENCHMARKS.foundation,
    band: bandOf("foundation", score),
    subs,
    tags: tags.filter(Boolean).slice(0, 6),
    note: score === null ? "基础条件数据缺失, 建议补录教育与工作经历" : "",
  };
}

// ============== 维度 B: 专业能力 ==============

function buildExpertise(input: BuildProfileInput, tracks: TrackHit[]): DraftDimension {
  const c = input.candidate;
  const projects = input.projectExperiences || [];
  const works = input.workExperiences || [];
  const a = input.assessment || null;
  const subs: SubIndicator[] = [];

  const primary = primaryTrack(tracks);
  const coreHits = primary?.coreHits.length || 0;
  const bonusHits = primary?.bonusHits.length || 0;
  // 可溯源项目数在「技术深度」和「项目实操」两处都要用, 只算一次
  const traceableN = projects.length > 0 ? countTraceableProjects(projects, c.rawResumeText) : 0;

  // 1. 技能覆盖 (赛道核心技能命中)
  //
  // 2026-11-27 改: ①按"最佳技能方向"算覆盖率 (前端候选人不再被后端清单打压)
  //              ②不再把 coreRate 直接映射成 96 分 —— 命中词表只说明"写得全",
  //                所以同时参看**绝对命中数**, 并整体按 0.7 的证据强度打折
  const skillText = [txt(c.skills), txt(c.techStack)].join(" ");
  void skillText; // 保留字段引用, 便于后续按"自述技能 vs 词表命中"做差异分析
  if (coreHits > 0) {
    const laneRate = primary!.lane?.rate ?? primary!.coreRate;
    const rateScore = band(laneRate, [[0.9, 90], [0.75, 82], [0.55, 72], [0.35, 62]], 46);
    const absScore = band(coreHits, [[6, 88], [4, 78], [2, 66]], 50);
    const s = rateScore * 0.6 + absScore * 0.4;
    const laneNote = primary!.lane
      ? ` · ${primary!.lane.label}方向 ${primary!.lane.hits.length}/${primary!.lane.total}`
      : "";
    subs.push(
      sub(
        "skill_coverage",
        "技能覆盖",
        s,
        0.3,
        `${primary!.label}核心技能命中 ${coreHits} 项 (${Math.round(laneRate * 100)}%)${laneNote}, 加分项 ${bonusHits} 项`,
        "inferred",
        false,
        0.85
      )
    );
  } else if (hasText(c.skills) || hasText(c.techStack)) {
    // 2026-11-27 修: 原先按"录了几项技能"给 42-68 分, 实测把海外销售的 10 项销售能力
    // 算成 68 分"技能覆盖"—— 词表没覆盖这个职业, 不该倒过来扣人的分。
    // 改为不计分: 维度会在其余子指标上重归一, 并标注原因。
    //
    // 2026-12-01 第六十二轮: 原来无论什么原因都写"未匹配到细分赛道词表 (非技术岗或赛道未覆盖)",
    // 把两种完全不同的情况混成一句 —— 第 4 批里 sales-marketing 的两个人明明命中了赛道
    // (lane 0.2 / 0.25), 却被告知"词表未覆盖", 等于让招聘的人以为是我们词库缺词。
    // 真实原因是 primaryTrack 的判定门槛: 自述技能栏要命中 ≥1 项, 且核心命中 ≥2 项。
    const lead = tracks[0];
    const why =
      lead && lead.coreHits.length > 0
        ? `简历里命中 ${lead.label} 技能 ${lead.coreHits.length} 项, 但自述技能栏未出现其中任何一项` +
          ` (定赛道要求自述命中 ≥1 且核心命中 ≥2, 防止关键词堆叠误判), 本项不适用`
        : `已录技能 ${toList(c.skills).length} 项, 均未命中任何赛道词表, 本项不适用`;
    subs.push(
      missing("skill_coverage", "技能覆盖", 0.3, why, true)
      // optional: "不适用"不等于"缺失", 不能计入完整度分母, 否则非技术岗完整度被砍
    );
  } else {
    subs.push(missing("skill_coverage", "技能覆盖", 0.3, "未录入技能清单"));
  }

  // 2. 技术深度 (LLM 评分优先, 否则由"项目里的角色"推断)
  //
  // 2026-11-29 第七轮重做。质量体检发现 48 份真实简历里 37 个有效值中有 35 个是 71 分
  // (标准差 0.73) —— 这一项等于没在算。追下去看三个输入各自的真实处境:
  //   - techStack:  生产库 34 人只有 3 人非空 (9%); 批量解析路径干脆不产出这个字段 → 恒为 0
  //   - teamSize:   生产库 1 条项目经历, teamSize 非空 0 条 → 恒为 0
  //   - skills 条数: 批量解析均值 43 项、最高 99 项 (严重过抽取), 且 48 人全部 ≥10,
  //                 落进 band 的同一个桶 [[10,74]], 一人不差
  //
  // 中途版本把"主导比例 + 项目体量 + 技能广度"三样加权, 分数是拉开了,
  // 但体检的【4】暴露新问题: 专业能力维度的实际标准差 4.4 是"子指标独立时应有的 3.0"的 1.46 倍,
  // 原因是项目体量同时进了技术深度和项目实操、技能广度同时进了技术深度和技能覆盖 ——
  // 同一件事被算了两次, 维度分看着有区分力, 其实只是在放大噪音。
  //
  // 最终定版: **技术深度只回答"你在项目里是主导者还是参与者"**。
  //   会多少技能 → 技能覆盖 (权重 0.3) 管
  //   做过多少项目、有没有成果 → 项目实操 (权重 0.2) 管
  //   带过多大团队 → 团队管理 (权重 0.1) 管
  // 三条线各管一件事, 重叠最小。主导率用 shrinkRatio 做小样本收缩,
  // 1 个项目里主导 1 个不等于 100% 主导。
  const techDepth = num(a?.techDepthScore) ?? num(a?.skillMatchScore);
  if (techDepth !== null) {
    subs.push(sub("tech_depth", "技术深度", techDepth, 0.25, "来自项目画像匹配评分", "measured", false, 0.85));
  } else {
    const splitCount = (v: unknown) => (hasText(v) ? toList(v).length : 0);
    const stackCount = primary ? Math.max(splitCount(c.techStack), splitCount(c.skills)) : 0;
    // 2026-11-30 第十四轮: 主导与负责不再同档计分。
    //
    // 原来 `coreRoleN` 用一条正则同时匹配「主导」和「负责」, 两者都算 1 个项目,
    // 于是"模块负责人×3"与"项目负责人×3"技术深度同为 73 分 —— 这一项在位置上没有分辨率。
    // 第十三轮把"位置"从项目贡献度整体让回给技术深度后, 这个缺陷就变成唯一的表达能力瓶颈。
    //
    // 改为按等级加权: 主导 1.0 / 负责 0.55 / 参与 0。
    // 0.55 是折中: 负责一个模块确实比参与要深, 但与"主导"不该同距。
    const roleLevels = projects.map((p) => projectRoleLevel(p.role, p.description));
    const coreRoleN = roleLevels.filter((l) => l >= 2).length;
    const leadN = roleLevels.filter((l) => l === 3).length;
    const ownerN = roleLevels.filter((l) => l === 2).length;
    const depthUnits = roleLevels.reduce((s, l) => s + (l === 3 ? 1 : l === 2 ? 0.55 : 0), 0);
    const maxTeam = projects.length ? Math.max(0, ...projects.map((p) => num(p.teamSize) || 0)) : 0;

    if (traceableN > 0) {
      const leadRatio = shrinkRatio(depthUnits, traceableN);
      const leadScore = band(leadRatio, [[0.85, 88], [0.7, 82], [0.55, 74], [0.4, 66], [0.25, 58]], 50);
      // 团队规模只在真的录了时才加分, 不录不扣 (全库 teamSize 填充率 0%)
      const teamBonus = Math.min(6, Math.floor(maxTeam / 5));
      const ev = [
        `主导 ${leadN} / 负责 ${ownerN} / 共 ${traceableN} 个可溯源项目`,
        `加权角色强度 ${Math.round(leadRatio * 100)}% (主导 1.0 / 负责 0.55)`,
      ];
      if (maxTeam > 0) ev.push(`最大团队 ${maxTeam} 人`);
      subs.push(sub("tech_depth", "技术深度", leadScore + teamBonus, 0.25, ev.join(", "), "inferred", false, 0.6));
    } else if (primary && stackCount > 0) {
      // 没有可溯源项目, 只有技能清单 —— 自述"会"不等于"做过", 封 62。
      // 这一条不能省: 生产库里绝大多数历史候选人只有技能栏, 全判缺失会让维度分整块消失。
      subs.push(
        sub(
          "tech_depth",
          "技术深度",
          Math.min(62, 48 + Math.min(14, Math.floor(stackCount / 3))),
          0.25,
          `无可溯源项目, 仅按自述 ${stackCount} 项技能折算 (自述不等于做过)`,
          "inferred",
          false,
          0.45
        )
      );
    } else if (!primary) {
      subs.push(
        missing("tech_depth", "技术深度", 0.25, "未匹配到技术类赛道, 技术深度不适用 (非技术岗)", true)
      );
    } else {
      subs.push(missing("tech_depth", "技术深度", 0.25, "无项目/技术栈数据, 建议完成一次项目画像匹配"));
    }
  }

  // 3. 项目实操 (可溯源项目数 + 项目体量)
  //
  // 2026-11-28 改口径: 原来直接拿 projects.length 打分。问题是模型对"项目"的切分
  // 粒度不稳定 —— 同一份简历一次 0 个、一次 8 个, 落到分段阈值(2/4/6)上就是 64 与 78
  // 的差别; 而且它会把一段工作描述归纳成原文里并不存在的项目名。
  // 改为只数能在原文里找到的项目, 细节见 countTraceableProjects 的注释。
  //
  // 2026-11-30 第二十二轮: 去掉"成果量化密度"这一项, 换成"项目体量(平均周期)"。
  //
  // 起因是体检: 专业能力 × 成长潜力的相关性 0.60, 往下拆子指标发现
  // 项目实操 × 绩效表现 r=0.51 是最大的一对重叠。查代码发现两者读的是**同一段文本**:
  //   项目实操 = band(项目数) + 有成果描述占比×8 + 量化密度×6
  //   绩效表现 = 量化密度(项目成果 + 工作业绩)
  // 同一件事被算了两遍 —— 与第十四轮技术深度里"项目体量同时进技术深度和项目实操"
  // 是同一类错误, 只是这次藏在跨维度。
  //
  // 拆分原则: 一个指标只回答一个问题。
  //   项目实操 → 做过多少、做得多大 (广度 + 体量), 属于"专业能力"
  //   绩效表现 → 做出来的结果好不好 (量化成果密度), 属于"成长潜力"
  // 体量用平均项目周期而不是 teamSize: 49 份真实简历里 project.teamSize 填充率只有 4%
  // (11/262), 拿它当主证据等于没有; 而起止时间填充率 85% (222/262, 其中 202 条可算时长),
  // 中位周期 12 个月 —— 长周期项目意味着真的跟过完整交付, 与"数字写得多"是不同证据。
  if (projects.length > 0) {
    const traceable = traceableN; // 已在维度入口算好
    const withAch = projects.filter((p) => txt(p.achievements).trim().length >= 8).length;
    const ratio = shrinkRatio(withAch, projects.length);

    // 平均项目周期 (月)。在用项目按"至今"折算到基准时间, 否则长期在做的项目会被当成 0。
    const nowDate = new Date(resolveNow(input));
    const durs: number[] = [];
    for (const p of projects) {
      const start = periodOf(p, nowDate).start;
      if (!start) continue;
      let end = periodOf(p, nowDate).end;
      if (!end) end = nowDate; // 无结束时间 = 在做, 按至今折
      const m = monthsBetween(start, end);
      if (m !== null && m > 0 && m <= 240) durs.push(m);
    }
    const avgMonths = durs.length ? durs.reduce((s, x) => s + x, 0) / durs.length : null;
    const scale = avgMonths === null ? 0 : Math.min(1, Math.max(0, (avgMonths - 3) / 15));
    const scaleNote = avgMonths === null ? "" : `, 平均项目周期 ${avgMonths.toFixed(0)} 个月`;

    const s = band(traceable, [[6, 78], [4, 72], [2, 64]], 54) + ratio * 8 + scale * 6;
    const countNote =
      traceable === projects.length
        ? `${traceable} 个项目`
        : `${traceable} 个可溯源项目 (共抽出 ${projects.length} 个)`;
    subs.push(
      sub(
        "project_practice",
        "项目实操",
        s,
        0.2,
        `${countNote}, 其中 ${withAch} 个有成果描述${scaleNote}`,
        "measured",
        false,
        0.8
      )
    );
  } else if (works.length > 0) {
    const withAch = works.filter((w) => txt(w.achievements).trim().length >= 8).length;
    subs.push(
      sub(
        "project_practice",
        "项目实操",
        withAch > 0 ? 62 : 54,
        0.2,
        `无独立项目经历, 以 ${works.length} 段工作经历折算`,
        "inferred",
        false,
        0.55
      )
    );
  } else {
    subs.push(missing("project_practice", "项目实操", 0.2, "未录入项目经历"));
  }

  // 4. 成果产出
  //
  // 2026-12-01 第四十九轮: 原来这项叫「研发成果」, 只数 专利/论文/顶会/开源/奖项。
  // 第 4 批 60 份跨行业简历上它成了最大的口径错误: 销售/财务/HR/设计根本不产出专利,
  // 一律落到 42 + 认证 3 + 密度 3 ≈ 45-52 分 —— 实测均值 52, 是四个维度里最低的一项,
  // 等于用"有没有发论文"给一个销售总监判专业能力。
  //
  // 改法: 按赛道分两套成果口径。
  //   技术赛道 —— 专利/论文/顶会/开源/奖项, 加上工程口常见的 降本 / 提效 (这两项对研发同样成立)
  //   职能赛道 —— 业绩 / 降本 / 提效 / 规模 / 荣誉, 这些才是非研发岗的"成果"
  // 未判定赛道时仍走技术口径 (不改旧行为, 避免无赛道的人凭空换算法)。
  // 2026-12-01 第五十六轮: 试过把证据面收窄到"成果段" (只扫认证+项目成果+工作成果),
  // 结果 outcome|resilience 的 0.52 换成了 outcome|performance 的 0.56 (n=60) ——
  // 成果和绩效本来就都是"成果段里的数字", 收窄反而更撞。已回退, 保留原文口径。
  const outcomeText = [
    txt(c.certifications),
    txt(c.rawResumeText),
    ...projects.map((p) => txt(p.achievements)),
  ].join(" ");
  const TECH_TRACK_IDS = new Set([
    "ai", "software", "new-material", "semiconductor",
    "new-energy", "bio-med", "smart-manufacturing", "industrial-software",
  ]);
  const isTechTrack = primary ? TECH_TRACK_IDS.has(primary.trackId) : true;
  const RND_CATS: { label: string; re: RegExp }[] = [
    { label: "专利", re: /专利|发明人/ },
    { label: "论文", re: /论文|paper|期刊|\bsci\b|\bei\b/i },
    { label: "顶会", re: /顶会|cvpr|\bacl\b|neurips|icml|iccv|aaai/i },
    { label: "开源", re: /开源|github|gitee/i },
    { label: "奖项", re: /获奖|技术创新奖|优秀员工|一等奖|二等奖|专利奖|科技进步/ },
  ];
  const BIZ_CATS: { label: string; re: RegExp }[] = [
    { label: "业绩", re: /业绩|销售额|营收|签单|回款|gmv|达成率|超额完成|销售冠军/i },
    { label: "降本", re: /降本|节约|节省|成本降低|成本下降|费用优化/ },
    { label: "提效", re: /提效|效率提升|缩短|周期缩短|产能提升|良率提升|周转率提升/ },
    { label: "规模", re: /团队 ?\d+ ?人|管理 ?\d+ ?人|服务 ?\d+|覆盖 ?\d+|客户 ?\d+ ?家|门店 ?\d+/ },
    { label: "荣誉", re: /优秀员工|优秀管理者|先进个人|最佳|标兵|获奖|一等奖|二等奖/i },
  ];
  // 技术: 研发五类 + 降本 + 提效; 职能: 业绩五类
  const outcomeCats = isTechTrack ? [...RND_CATS, ...BIZ_CATS.slice(1, 3)] : BIZ_CATS;
  const cats = outcomeCats.filter((x) => x.re.test(outcomeText)).map((x) => x.label);
  const certHit = toList(c.certifications).length;
  const outcomeLabel = isTechTrack ? "研发成果" : "成果产出";
  if (outcomeText.trim()) {
    const s = Math.min(92, 42 + cats.length * 8 + Math.min(10, certHit * 3) + Math.min(8, quantificationDensity(outcomeText) * 3));
    subs.push(
      sub(
        "outcome",
        outcomeLabel,
        s,
        0.15,
        cats.length > 0
          ? `命中 ${cats.length} 类成果 (${cats.join("/")}), 认证 ${certHit} 项`
          : `未见${isTechTrack ? "专利/论文/开源/奖项" : "业绩/降本/提效/规模/荣誉"}信号, 认证 ${certHit} 项`,
        "inferred",
        true,
        0.75
      )
    );
  } else {
    subs.push(missing("outcome", outcomeLabel, 0.15, "无成果相关文本", true));
  }

  // 5. 管理/带团队 (科创管理岗关键)
  const mgmt = txt(c.managementExp);
  if (hasText(c.managementExp)) {
    let teamSize: number | null = null;
    let teamYears: number | null = null;
    let declaredMgmt = false;
    try {
      const v = JSON.parse(mgmt);
      // 字段名兼容: LLM 抽取同一件事会写成 snake_case 或 camelCase,
      // 只认 max_team_size 会让 camelCase 的输出全被判「未给规模」。
      // 实测批次 3 的 49 份简历 management 子指标缺失率 100%, 就是这么来的。
      teamSize = num(
        v?.max_team_size ?? v?.maxTeamSize ?? v?.team_size ?? v?.teamSize ?? v?.size ?? v?.team_count
      );
      teamYears = num(v?.total_years ?? v?.totalYears ?? v?.years ?? v?.yearsOfManagement);
      declaredMgmt = v?.hasManagement === true || v?.has_management === true;
    } catch {
      /* 非 JSON 视为自由文本, 走文本判断 */
    }
    // 自由文本兜底: 「带 15 人团队」「管理 30 人」这类写法直接取人数
    if (teamSize === null) {
      const m = mgmt.match(/(\d{1,4})\s*(?:人|名)/);
      if (m) teamSize = Number(m[1]);
    }
    if (teamSize !== null) {
      const s = band(teamSize, [[20, 92], [10, 84], [5, 72]], 62);
      subs.push(sub("management", "团队管理", s, 0.1, `管理经验: 最大 ${teamSize} 人`, "measured", true));
    } else if (teamYears !== null) {
      const s = band(teamYears, [[5, 80], [2, 70]], 60);
      subs.push(sub("management", "团队管理", s, 0.1, `管理经验: ${teamYears} 年`, "measured", true));
    } else if (declaredMgmt) {
      // 明确写了带团队但没给人数: 这是真证据, 不该按缺失处理, 但只能算弱证据
      subs.push(sub("management", "团队管理", 64, 0.1, "简历写明带团队, 未给团队规模", "inferred", true));
    } else {
      subs.push(missing("management", "团队管理", 0.1, "管理经验未给出团队规模/年限", true));
    }
  } else if (projects.some((p) => (num(p.teamSize) || 0) > 0)) {
    const maxTeam = Math.max(...projects.map((p) => num(p.teamSize) || 0));
    subs.push(sub("management", "团队管理", band(maxTeam, [[10, 78], [5, 68]], 58), 0.1, `项目内最大团队 ${maxTeam} 人`, "inferred", true));
  } else {
    // 2026-11-30 第三十三轮: 补上"什么都没走到"这条通路。
    //
    // 原先两个分支都不满足时**什么都不 push**, 子指标直接消失。
    // 后果不是少一分, 而是这一项从 dataRequests 里消失 —— HR 永远看不到
    // "该问团队规模"这条提示, 也就永远补不上。
    //
    // 这批 49 份里正好 12 人落在这个空洞里。查过原文: 他们的"管理"几乎都是
    // "配置管理/项目管理/数据管理/代码管理", 或只有"团队协作"四个字,
    // 没有一个人给出真实带人证据。所以这里**不给分**, 只登记缺口。
    //
    // optional 保持 true (与上面几条管理通路一致): 技术岗本来就不带人,
    // 把它塞进 dataRequests 会让 HR 每天被问"补下属人数"。卡片上仍会显示
    // 这一栏"未评估 + 原因", 只是不进补齐建议 —— 看得见, 但不催。
    subs.push(missing("management", "团队管理", 0.1, "简历未给团队规模/下属人数, 需 HR 确认是否带过人", true));
  }

  // 7. 绩效表现 (2026-11-30 第二十七轮从「成长潜力」移入)
  //
  // 构念归属修正: "他现在做得怎么样"是横截面水平, 属于专业能力;
  // "他未来还能长多少"才是成长潜力。原先放在成长潜力里,
  // 导致专业能力 × 成长潜力 相关 0.711 (同一段成果文本被算了两次)。
  // 移入本维度后降到 0.571, 且两维各自含义变清晰。
  const potential = num(a?.potentialScore);
  if (potential !== null) {
    subs.push(sub("performance", "绩效表现", potential, 0.2, "来自画像潜力评分", "measured", false, 0.85));
  } else {
    const perfText = [
      ...projects.map((p) => txt(p.achievements)),
      ...works.map((w) => txt(w.achievements)),
    ].join(" ");
    if (perfText.trim()) {
      const density = quantificationDensity(perfText);
      // 2026-12-01 第五十八轮: 0 密度判缺失 + 连续化。
      //
      // 原实现 band(density, [[3.5,80],[2,72],[1,62]], 50):
      //   ① density < 1 一律 50 分。跨行业 60 人里 **35 人踩这个地板** ——
      //      「成果里没写数字」被判成「绩效差 50 分」, 而第 25 轮早就定过原则:
      //      0 证据判缺失, 不给地板分 (抗压/协作/创新都改过, 这一项漏了)。
      //   ② 全项只有 50/62/72/80 四个取值, 权重却是 0.2。
      // 现在: 完全没有量化表达 → 判缺失 (维度在其余子指标上重归一);
      //       有量化 → 54 + 9×密度 线性映射, 封顶 88。
      if (density <= 0) {
        subs.push(missing("performance", "绩效表现", 0.2, "成果描述里没有可核对的数据 (无量化表达), 需面试确认业绩"));
      } else {
        const s = Math.min(88, Math.round(54 + density * 9));
        subs.push(sub("performance", "绩效表现", s, 0.2, `成果量化密度 ${density.toFixed(2)}/百字`, "inferred", false, 0.45));
      }
    } else {
      subs.push(missing("performance", "绩效表现", 0.2, "无成果描述"));
    }
  }

  const score = dimensionScore(subs);
  const tags: string[] = [];
  if (primary) tags.push(primary.label);
  tags.push(...(primary ? primary.coreHits.slice(0, 4) : []));

  return {
    key: "expertise",
    label: DIMENSION_LABELS.expertise,
    weight: DIMENSION_WEIGHTS.expertise,
    score,
    benchmark: BENCHMARKS.expertise,
    vsBenchmark: score === null ? null : score - BENCHMARKS.expertise,
    band: bandOf("expertise", score),
    subs,
    tags: tags.filter(Boolean).slice(0, 6),
    note: score === null ? "专业能力缺乏可用数据" : "",
  };
}

// ============== 维度 C: 职业特质 ==============

function buildTraits(input: BuildProfileInput, growth: GrowthSummary): DraftDimension {
  const c = input.candidate;
  const works = input.workExperiences || [];
  const a = input.assessment || null;
  const subs: SubIndicator[] = [];

  // 面试评分优先 (2026-11-30 第二十七轮): 有面试分则软技能四项走 measured(0.95),
  // 没有则原样退回简历关键词推断 —— 不传 interviewScores 时行为与旧版完全一致。
  const iv = pickInterviewScore(input.interviewScores);

  const soft = txt(c.softSkillsSignals);
  const redFlags = txt(c.redFlagSignals);

  // 1. 职业稳定性 (平均司龄 + 短任期次数)
  if (growth.avgTenure !== null) {
    const shortStints = works.filter((w) => {
      const { start: s, end: e } = periodOf(w, new Date(resolveNow(input)));
      const m = monthsBetween(s, e);
      return m !== null && m < 18;
    }).length;
    let s = band(growth.avgTenure, [[4, 88], [3, 82], [2, 72], [1.3, 60]], 44);
    s -= Math.min(20, shortStints * 6);
    // 2026-11-27 修: 只有 1 段经历时"平均司龄"等于总年限, n=1 没有方差,
    // 不能当作稳定性强的证据 (实测给过 92 分)
    const single = works.length < 2;
    if (single) s = Math.min(74, s);

    // 2026-11-29 第十一轮: 空窗期进稳定性。
    //   平均司龄只能回答"每段干了多久", 回答不了"段与段之间断了多久"。
    //   一个每年跳一次但无缝衔接的人, 和一个干了 3 年然后空窗 2 年的人,
    //   平均司龄可能一样, 但对招聘方的含义完全不同。
    //   扣分口径故意保守: 每段空窗 -4, 最长一段超过 1 年再 -4, 合计封顶 -12。
    //   不扣重的原因: 空窗在生育/求学/健康/竞业等场景下完全合理, 该做的是"提示核实",
    //   不是"判定为差"。真正不可接受的情况由 LLM 的红线信号去标。
    let gapPenalty = 0;
    if (growth.gapCount > 0) {
      gapPenalty = Math.min(12, growth.gapCount * 4 + (growth.maxGapMonths >= 12 ? 4 : 0));
      s -= gapPenalty;
    }
    const gapText =
      growth.gapCount > 0
        ? `, 空窗 ${growth.gapCount} 段合计 ${growth.gapMonths} 个月 (最长 ${growth.maxGapMonths} 个月, 扣 ${gapPenalty} 分)`
        : growth.gapMonths !== null
        ? ", 无 ≥3 个月空窗"
        : "";
    subs.push(
      sub(
        "stability",
        "职业稳定性",
        s,
        0.3,
        `平均司龄 ${growth.avgTenure.toFixed(1)} 年, 短任期(<1.5 年) ${shortStints} 段${single ? " (仅 1 段经历, 稳定性证据不足)" : ""}${gapText}`,
        single ? "inferred" : "measured",
        false,
        single ? 0.5 : 0.9
      )
    );
  } else {
    subs.push(missing("stability", "职业稳定性", 0.3, "缺少工作经历起止时间"));
  }

  // 2. 协作能力
  // 2026-11-27: 这类"数简历里出现几个软技能词"的指标, 实际衡量的是 LLM 抽取的啰嗦程度,
  // 不是候选人的协作能力 —— 证据强度压到 0.45, 且封顶 86。
  //
  // 2026-11-30 第二十五轮: 0 命中判缺失, 不再给 50 分地板。
  //
  // 同一维度里的三个软技能指标 (协作/创新/抗压) 原先有三套口径:
  //   抗压 0 命中 → 缺失 (第二十二轮改的)
  //   创新 0 命中 → 48 分
  //   协作 0 命中 → 50 分
  // 同一件事三种处理, 而后两种等于"没找到证据"却给出了一个具体的、看着像测量结果的分数。
  // 实测 49 份里各有 11 人踩到这两条地板 —— 22% 的样本在拿虚构分数。
  //
  // 统一原则: 证据为空 → 判缺失且 optional (不计入完整度分母), 理由与抗压一致:
  // 简历这种文体本来就不记录"我擅长协作"。
  if (iv?.collaboration != null) {
    subs.push(
      sub("collaboration", "协作能力", iv.collaboration, 0.2, interviewEvidence(iv, "协作能力"), "measured", false, 0.95)
    );
  } else {
    // 2026-11-30 第三十二轮重构: 把"有字段但命中 0"和"根本没有字段"合成一条路径。
    //
    // 原先分两支处理, 结果 49 份里 11 份 (22%) 明明简历写着"跨部门推动上线""带 5 人小组交付",
    // 却因为导入时没抽出 softSkillsSignals 那个专门字段而拿不到分 —— 缺的是字段, 不是证据。
    //
    // 两级证据: 专门字段(强) → 原文强协作表述(弱, 强度封顶 0.55)。
    // 原文回退只认"跨部门/带队/导师制"这类具体表述, 不认"团队/沟通"这种到处都是的泛词:
    // 泛词会让所有人命中, 换来的覆盖率是用虚高分买的, 不如不要。
    const collabHit = hasText(c.softSkillsSignals)
      ? countKeywords(soft, ["协作", "跨部门", "沟通", "团队", "协调", "推动", "mentor", "带人", "导师", "协同"])
      : 0;
    if (collabHit > 0) {
      subs.push(
        sub(
          "collaboration",
          "协作能力",
          band(collabHit, [[4, 86], [2, 76], [1, 66]], 50),
          0.2,
          `软技能信号命中 ${collabHit} 类`,
          "inferred",
          false,
          strengthByHits(collabHit)
        )
      );
    } else if (countKeywords(txt(c.rawResumeText), WEAK_COLLAB_WORDS) > 0) {
      const weakCollab = countKeywords(txt(c.rawResumeText), WEAK_COLLAB_WORDS);
      subs.push(
        sub(
          "collaboration",
          "协作能力",
          band(weakCollab, [[3, 78], [2, 70], [1, 62]], 48),
          0.2,
          `无软技能字段, 从简历原文识别到 ${weakCollab} 类强协作表述`,
          "inferred",
          false,
          Math.min(0.55, strengthByHits(weakCollab))
        )
      );
    } else {
      subs.push(missing("collaboration", "协作能力", 0.2, "简历未体现协作场景, 需面试验证"));
    }
  }



  // 3. 履历详实度 (原「工作态度」) —— 2026-12-01 第五十五轮: 从"职业特质"里移出
  //
  // 2026-11-30 第二十七轮曾把它从"工作态度"改名为"履历详实度", 因为原名的字面承诺
  // 是"职业态度", 实际算法是「描述里有多少量化数字 + 多少段写了成果」——
  // 一个纯写作习惯的度量, 候选人写得简略就被读成"态度不端正"。
  //
  // 这一项量的从来不是人, 是简历: 每段写多长、有没有成果段、公司/职位齐全不齐全。
  // 前几轮把它改名成"履历详实度"想让它诚实, 但只要它还在 traits 里, 就等于
  // 「简历写得细 = 人态度好」—— 体检也证实了: 它与技术深度 r=0.52 (n=58),
  // 与绩效表现 r=0.70 (曾经), 是所有子指标里跟"篇幅"绑定最紧的一项。
  // 现在改成**数据质量提示**: 只有明显过简 (平均 < 60 字/段) 时进风险清单提醒补料,
  // 不参与维度分。写作质量不该影响一个人的职业特质判断。
  // 4. 创新潜力
  //
  // 2026-11-30 第二十二轮: 从"绝对命中类型数"改为"每千字命中率"。
  //
  // 体检发现这一项与简历原文长度的相关性 r=0.65 —— 全部子指标里最高。
  // 也就是说它量的其实是篇幅: 简历写得越长, 撞上"架构设计""技术选型""降本"的概率越大。
  // 而它还是职业特质里方差最大的一项 (sd 13.1), 等于用一个"写得长不长"的指标
  // 去主导"这人有没有创新潜力"的判断。
  //
  // 归一化后含义变清晰: 在同等篇幅下, 提到了多少类创新信号。
  // 分母取 max(字数, 1000): 原文极短时 (库里有 100 多字的记录) 一个词就能把率顶到天上,
  // 用 1000 兜底等价于"样本不足时按 1000 字算", 宁可偏低也不要虚高。
  const innovText = [txt(c.potentialSignals), txt(c.rawResumeText)].join(" ");
  if (iv?.innovation != null) {
    subs.push(
      sub("innovation", "创新潜力", iv.innovation, 0.15, interviewEvidence(iv, "创新潜力"), "measured", false, 0.95)
    );
  } else if (innovText.trim()) {
    const hit = countKeywords(innovText, INNOVATION_WORDS);
    const rate = (hit * 1000) / Math.max(1000, innovText.length);
    if (hit === 0) {
      // 2026-11-30 第二十五轮: 与抗压/协作统一 —— 一个创新类词都没提到, 是"没证据"而不是"48 分"。
      subs.push(missing("innovation", "创新潜力", 0.15, "简历未见创新类信号, 需面试或作品集验证"));
    } else {
      subs.push(
        sub(
          "innovation",
          "创新潜力",
          band(rate, [[0.9, 86], [0.6, 78], [0.35, 70], [0.15, 60]], 48),
          0.15,
          `创新类信号 ${hit} 类, 每千字 ${rate.toFixed(2)} 类`,
          "inferred",
          false,
          strengthByHits(hit)
        )
      );
    }
  } else {
    subs.push(missing("innovation", "创新潜力", 0.15, "缺少潜力信号"));
  }

  // 5. 抗压能力
  //
  // 2026-11-29 修: 原来 0 命中时给地板分 46 (打折后 54), 结果 49 份简历里 49 个都是 54,
  // 标准差 0.00 —— 不是"大家抗压能力一样", 是这一项在每个人身上都没找到证据,
  // 却还是硬出了个分。简历里本来就很少写"我加班救过火";
  // 命中 0 项的正确表达是"看不出来, 需面试验证", 不是"54 分"。
  //
  // 2026-11-30 第二十三轮: 两级信号 + 按篇幅归一。
  //
  // 两个问题:
  //   1. 覆盖太低: 旧词表 14 个词, 49 份里 24 份命中 (49%), 一半人这一项是空的
  //   2. 又是篇幅问题: 与原文长度相关性 r=0.52 —— "大促""故障处理"这些词,
  //      简历越长越容易撞上, 和创新能力是同一个毛病 (第二十二轮已修那一项)
  //
  // 改法:
  //   - 信号分强弱: "救火/通宵/大促/生产事故" 是直接的高压交付证据, 权重 2;
  //     "高并发/攻坚/运维值班" 只是间接场景, 权重 1。混在一起数会把
  //     "写过高并发" 和 "真在大促救过火" 当一回事。
  //   - 仍然 0 信号就判缺失, 不给地板分 —— 那条原则不变。
  //
  // 为什么这一项**不**按篇幅归一 (与创新潜力不同):
  //   试过除以字数, 结果与长度的相关性从 +0.41 变成 **-0.51** —— 意思是简历越短分越高。
  //   原因是抗压命中本身稀疏 (中位数只有 1 类信号), 分子几乎不随篇幅增长, 分母却线性增长,
  //   归一化等于用"写得短"换分。**宁可保留轻微的正相关 (长简历确实见过更多高压场景),
  //   也不能制造一个越短越高的反向指标。**
  //   创新潜力之所以能归一, 是因为它的命中跨度大 (0-6 类), 归一后残余相关接近 0。
  if (iv?.resilience != null) {
    subs.push(
      sub("resilience", "抗压能力", iv.resilience, 0.1, interviewEvidence(iv, "抗压能力"), "measured", false, 0.95)
    );
  } else if (innovText.trim()) {
    // 2026-11-30 第三十一轮: 试过扩词表修覆盖率 (57%), 已回退。
    //
    // 加了"抢修/故障演练/应急预案"和"加班/高强度/快速响应"共 15 个词, 结果:
    //   - 召回 28/49 一个没增加 (那 21 人确实一次都没写任何高压场景)
    //   - 但命中的 28 人里, 分数从 4 档压成 3 档, 62 分档 7 人→5 人, 70 分档 15 人→17 人
    //   - 测试直接抓到: 两段不同密度的文本都封顶到 80, "信号多应更高"不再成立
    // 结论: 这批简历里抗压信号本身就稀疏, 扩词只能加水不能加油。
    // 覆盖率要提升只能靠面试评分 (已接入 InterviewScore), 不能靠词表。
    const strongHit = countKeywords(innovText, RESILIENCE_STRONG_WORDS);
    const medHit = countKeywords(innovText, RESILIENCE_MEDIUM_WORDS);
    const weight = strongHit * 2 + medHit;
    if (weight === 0) {
      subs.push(
        missing("resilience", "抗压能力", 0.1, "简历未体现高压交付/故障处理场景, 需面试验证")
      );
    } else {
      // 2026-12-01 第四十八轮: 4 档改连续。
      // 体检 (第 4 批 60 份) 发现这一项 sd 只有 4.5, 被判成"死指标":
      // 跨行业简历的强信号普遍只有 1-2 类, 全落在 62/70 两档上,
      // 等于用两个数字回答"这人抗不抗压"。改成 56 + 7×权重 后保留原有量级
      // (1→63, 2→70, 4→84), 但不再把人压成两堆; 上限仍是 86, 不奖励堆词。
      const rs = Math.min(86, 56 + weight * 7);
      subs.push(
        sub(
          "resilience",
          "抗压能力",
          rs,
          0.1,
          `高压场景: 强信号 ${strongHit} 类 / 一般信号 ${medHit} 类`,
          "inferred",
          false,
          strengthByHits(weight)
        )
      );
    }
  }

  // 6. 红线 (反向扣分, 有红线时明确标出)
  //
  // 第十一轮: 证据里补上"履历空窗"的交叉校验。
  //   `careerGaps` 这一列解析器一直在产出, 但此前全链路没有消费方 (画像里完全没读)。
  //   现在拿它跟工作经历时间线算出来的空窗数对一下:
  //     - 时间线能算 → 以时间线为准 (可信), LLM 版本只用来发现"两边不一致"
  //     - 时间线算不出 (起止时间缺失) → 退回采信 LLM 标注
  //   分数不因空窗变化 —— 空窗已经在"职业稳定性"里扣过分了, 这里再扣就是同一件事扣两次。
  const llmGaps = readCareerGaps(c.careerGaps);
  const timelineKnown = growth.gapMonths !== null;
  let gapEvidence = "";
  if (growth.gapCount > 0) {
    gapEvidence = `, 履历空窗 ${growth.gapCount} 段合计 ${growth.gapMonths} 个月 (最长 ${growth.maxGapMonths})`;
    // 只在解析结果**结构化**时才比对段数; 自由文本的段数不可靠, 比了会误报
    // 只在解析结果**结构化**且段数对不上时才提示;
    // 自由文本 (如"2022.11-2023.02 无在职记录；2025.08 之后无在职记录")
    // 的段数不可信, 拿它跟时间线比会报假警 —— 两边都说"有空窗"就已经一致了。
    if (llmGaps.structured && llmGaps.count !== growth.gapCount) {
      gapEvidence += `, 解析标注 ${llmGaps.count} 段与时间线不一致`;
    }
  } else if (timelineKnown && llmGaps.mentioned) {
    gapEvidence = `, 解析提到空窗但时间线连续, 需核对起止时间`;
  } else if (!timelineKnown && llmGaps.mentioned) {
    gapEvidence = `, 解析提到空窗 (起止时间不全, 无法用时间线验证)`;
  }

  // 6. 红线检查 —— 2026-12-01 第五十轮: 不再作为能力分参与维度计算
  //
  // 原来它是职业特质里的一个子指标: 分 = 100 - 22×风险项数 (最低 20), 权重 0.1。
  // 两个问题:
  //   ① 语义错。简历上写着"平均任期 <1 年 + 空窗 8 个月"的人, 拿到的是"红线检查 44 分"——
  //      读起来像"这人 44 分", 而它其实是审核结论, 不是能力刻度。
  //   ② 统计上是假的。第 4 批评测里 红线 | 创新 相关 r=0.68: 短线简历既更容易被标风险,
  //      又因为创新项按篇幅归一而分数偏高 —— 两个不同归一化方式碰出来的相关,
  //      不是"重复计分"但同样污染了维度。
  // 现在红线只进 `risks` 与标签, 不进维度分。风险项该扣的分由职业稳定性 (空窗/短任期) 承担。
  // 没有风险信号时也**不补分**。
  // 第一版我在这里给了一个 88 分 ("无红线但有空窗"), 是错的:
  //   「没发现风险」不等于「风险项得分 88」, 给它一个分等于凭"证据缺失"发正分,
  //   而且会让所有有轻微空窗的人的职业特质分数整体上浮 —— 空窗该扣的分
  //   已经在"职业稳定性"里扣了, 这里再赏 88 分就是把方向搞反。
  // 空窗的事通过下面的 risks 明示, 不参与打分。

  // 7. 文化契合 (LLM 评分, 有则用)
  const traitScore = num(a?.traitScore);
  if (iv?.cultureFit != null) {
    subs.push(sub("culture_fit", "文化契合", iv.cultureFit, 0.15, interviewEvidence(iv, "文化契合"), "measured", true, 0.95));
  } else if (traitScore !== null) {
    subs.push(sub("culture_fit", "文化契合", traitScore, 0.15, "来自项目画像匹配评分", "measured", true, 0.85));
  }

  const score = dimensionScore(subs);
  const tags: string[] = [];
  if (growth.avgTenure !== null) tags.push(growth.avgTenure >= 3 ? "稳定性强" : growth.avgTenure >= 2 ? "稳定性中" : "跳槽偏频");
  if (hasText(c.softSkillsSignals)) tags.push(...toList(c.softSkillsSignals).slice(0, 3));
  if (hasText(c.redFlagSignals)) tags.push("存在风险信号");

  return {
    key: "traits",
    label: DIMENSION_LABELS.traits,
    weight: DIMENSION_WEIGHTS.traits,
    score,
    benchmark: BENCHMARKS.traits,
    vsBenchmark: score === null ? null : score - BENCHMARKS.traits,
    band: bandOf("traits", score),
    subs,
    tags: tags.filter(Boolean).slice(0, 6),
    note: score === null ? "职业特质数据缺失" : "",
  };
}

// ============== 维度 D: 成长潜力 ==============

/** 打分基准时间: 入参优先, 否则当前时钟 */
function resolveNow(input: BuildProfileInput): number {
  const n = input.now;
  if (n instanceof Date) return n.getTime();
  if (typeof n === "number" && Number.isFinite(n)) return n;
  return Date.now();
}

function buildGrowthSeries(input: BuildProfileInput): GrowthSummary {
  // 基准时间只算一次: "至今" 必须落到画像的 now 上, 不能落到墙钟上
  const refDate = new Date(resolveNow(input));
  const works = (input.workExperiences || [])
    .map((w) => {
      const { start, end } = periodOf(w, refDate);
      return { w, start, end };
    })
    .filter((x) => x.start !== null)
    .sort((a, b) => (a.start!.getTime() - b.start!.getTime()));

  const points: GrowthPoint[] = works.map(({ w, start, end }) => {
    const r = rankOf(workPosition(w));
    const period = `${start!.getFullYear()}-${String(start!.getMonth() + 1).padStart(2, "0")} ~ ${
      end ? `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}` : "至今"
    }`;
    return {
      period,
      rank: r.rank,
      rankLabel: r.label,
      company: workCompany(w) || "未标注",
      position: workPosition(w) || "未标注",
    };
  });

  // 平均司龄
  let avgTenure: number | null = null;
  const tenures: number[] = [];
  for (const { start, end } of works) {
    const m = monthsBetween(start, end);
    if (m !== null && m > 0) tenures.push(m / 12);
  }
  if (tenures.length > 0) {
    avgTenure = Number((tenures.reduce((s, x) => s + x, 0) / tenures.length).toFixed(1));
  }

  // 晋升次数
  let promotions = 0;
  for (let i = 1; i < points.length; i++) {
    if (points[i].rank > points[i - 1].rank) promotions++;
  }

  // 职级年增速 (线性回归 rank ~ 年份偏移)
  let slope: number | null = null;
  if (points.length >= 2) {
    const base = works[0].start!.getTime();
    const toYears = (t: number) => (t - base) / (365.25 * 24 * 3600 * 1000);
    const xs = works.map(({ start }) => toYears(start!.getTime()));
    const ys = points.map((p) => p.rank);

    // 补一个「现在」的终点。
    // 原实现只拿每段经历的**入职时间**做回归: 只有两段经历的人(如 2009 工程师 →
    // 2011 技术经理 → 至今 14 年没动), 回归区间只有 1.7 年, 一次跳升被当成终身
    // 年增速, 算出 2.403 这种不可能的斜率, 还把「职级年增速」标签写得像火箭。
    // 在职的最后一段补 (now, 同一职级), 斜率就回到整个职业生涯的平均速度。
    // 注意 ongoing 的判定: "至今" 会被解析成 new Date() 当结束时间, 此时
    // `end > now` 恒为假, 用严格比较会把在职的人漏掉(第一次改就是这么翻车的)。
    // 改成按时间窗: 结束时间在 2 个月内即视为仍未结束。
    const lastJob = works[works.length - 1];
    const nowMs = resolveNow(input);
    const ongoing = !lastJob.end || nowMs - lastJob.end.getTime() < 62 * 24 * 3600 * 1000;
    if (ongoing) {
      const nowX = toYears(nowMs);
      if (nowX > xs[xs.length - 1] + 0.5) {
        xs.push(nowX);
        ys.push(ys[ys.length - 1]);
      }
    }

    const n = xs.length;
    const mx = xs.reduce((a, b) => a + b, 0) / n;
    const my = ys.reduce((a, b) => a + b, 0) / n;
    let vt = 0;
    let vb = 0;
    for (let i = 0; i < n; i++) {
      vt += (xs[i] - mx) * (ys[i] - my);
      vb += (xs[i] - mx) ** 2;
    }
    // 上下限兜底: 职级刻度上一年涨 0.6 级已经是极快, 超过必是数据噪声
    if (vb > 0) slope = Number(Math.max(-0.6, Math.min(0.6, vt / vb)).toFixed(3));
  }

  // 新鲜度
  // 2026-11-27 修: 只看**最近一段**经历的结束时间。
  // 原先取所有经历中最大的 end, 结果「在职但没写"至今"」的人 (最近一段 endDate 为空)
  // 会拿上一段的结束时间算, 被判成"已离职 5 年" —— 实测 freshness 只有 44 分。
  // 结束时间未知就是未知, 保持 null (该项标为缺失), 不能拿旧数据代替。
  let freshnessMonths: number | null = null;
  const lastJob = works.length > 0 ? works[works.length - 1] : null;
  if (lastJob && lastJob.end) {
    freshnessMonths = monthsBetween(lastJob.end, new Date(resolveNow(input)));
  }

  let label = "经历时间序列不足, 无法绘制成长曲线";
  if (points.length >= 2 && slope !== null) {
    if (slope >= 0.25) label = `职级年增速 ${slope.toFixed(2)}, 晋升通道顺畅`;
    else if (slope >= 0.12) label = `职级年增速 ${slope.toFixed(2)}, 稳步上升`;
    else if (slope >= 0.03) label = `职级年增速 ${slope.toFixed(2)}, 增长平缓`;
    else if (slope >= -0.03) label = "职级基本持平, 未见明显跃迁";
    else label = `职级年增速 ${slope.toFixed(2)}, 存在下沉`;
  } else if (points.length === 1) {
    label = "仅一段完整经历, 成长轨迹样本不足";
  }

  // 累计在职年限 (各段月数之和)
  const totalMonths = tenures.reduce((a, b) => a + Math.round(b * 12), 0);
  const totalYears = totalMonths > 0 ? Number((totalMonths / 12).toFixed(1)) : null;

  // 履历空窗 (第十一轮新增)
  //   相邻两段: 上一段结束 → 下一段开始。缺任一端的结束时间就跳过这一段比较
  //   (不知道就是不知道, 不能拿 0 当空窗 —— 否则"在职中没写至今"的人会被判成大空窗)。
  //   只统计 ≥ GAP_MIN_MONTHS 的间隔: 2 个月内通常是入职离职的时间差, 不是空窗。
  const GAP_MIN_MONTHS = 3;
  let gapMonths: number | null = null;
  let gapCount = 0;
  let maxGapMonths = 0;
  const gapDetail: string[] = [];
  if (works.length >= 2) {
    gapMonths = 0;
    for (let i = 1; i < works.length; i++) {
      const prevEnd = works[i - 1].end;
      const nextStart = works[i].start;
      if (!prevEnd || !nextStart) continue;
      const m = monthsBetween(prevEnd, nextStart);
      if (m === null || m < GAP_MIN_MONTHS) continue;
      gapMonths += m;
      gapCount++;
      maxGapMonths = Math.max(maxGapMonths, m);
      gapDetail.push(`${fmtYm(prevEnd)} → ${fmtYm(nextStart)} (${m} 个月)`);
    }
  }

  return {
    points,
    slope,
    avgTenure,
    totalYears,
    promotions,
    freshnessMonths,
    gapMonths,
    gapCount,
    maxGapMonths,
    gapDetail,
    label,
  };
}

/** 年份-月份, 空窗描述用 */
function fmtYm(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function buildGrowth(
  input: BuildProfileInput,
  growth: GrowthSummary,
  tracks: TrackHit[]
): DraftDimension {
  const c = input.candidate;
  const projects = input.projectExperiences || [];
  const a = input.assessment || null;
  const subs: SubIndicator[] = [];

  // 1. 晋升速度
  // 2026-11-27 修: 只看职级斜率会奖励"一次跳两级"的人, 实测把"11 年 2 次晋升"给到 95 分。
  // 改为斜率 + "平均几年晋升一次" 双口径加权。
  if (growth.slope !== null) {
    const slopeScore = band(growth.slope, [[0.25, 92], [0.15, 84], [0.08, 72], [0.02, 62]], 50);
    const yearsPerPromo =
      growth.promotions > 0 && growth.totalYears ? growth.totalYears / growth.promotions : null;
    const promoScore =
      yearsPerPromo === null
        ? 48
        : band(-yearsPerPromo, [[-3, 88], [-5, 78], [-8, 66], [-12, 56]], 44);
    const s = Math.round(slopeScore * 0.4 + promoScore * 0.6);
    subs.push(
      sub(
        "promotion",
        "晋升速度",
        s,
        0.25,
        `晋升 ${growth.promotions} 次, ${yearsPerPromo === null ? "无晋升" : `${yearsPerPromo.toFixed(1)} 年/次`}, 职级年增速 ${growth.slope.toFixed(2)}`,
        "measured",
        false,
        0.85
      )
    );
  } else if (growth.points.length === 1) {
    const r = growth.points[0].rank;
    subs.push(
      sub("promotion", "晋升速度", band(r, [[4, 74], [2, 64]], 54), 0.25, `仅一段经历, 当前职级 ${growth.points[0].rankLabel}`, "inferred", false, 0.55)
    );
  } else {
    subs.push(missing("promotion", "晋升速度", 0.25, "缺少多段工作经历, 无法测晋升斜率"));
  }

  // 2. 技能增长 (近期项目里新出现的技术)
  //
  // 2026-11-27 修: 原先 `band(条数, [[14,92]])`, 三个候选人全部 92 分 —— 数的是简历长度。
  // 改为封顶 82, 并按 0.5 的证据强度打折。
  //
  // 2026-11-29 再修, 两个原因:
  //   1. **输入永远是空的。** 这一项原来只读 techStack (候选人和项目的), 而生产解析链路
  //      (api/resume/parse) 完全不产这个字段 —— 全仓库对 techStack 零引用, 落库率 9%。
  //      也就是说线上绝大多数人这一项直接判缺失。
  //   2. **即使有值也量不出"增长"。** 数技术栈条数量的是"写得全不全", 一个做了十年 Java
  //      的人写了 30 个词, 分比一个去年转 Rust 写了 12 个词的人高 —— 与"增长"相反。
  //
  // 改为真正的增长口径: 把项目按时间排, 早期项目没出现、最近 2 个项目里出现的技术,
  // 才是"这两年学会的东西"。技术词元从项目描述 + 技术栈里用词表反查得到,
  // 不依赖那个没人填的字段。
  const projTokens = projects.map((p) => {
    const raw = `${txt(p.name)} ${txt(p.description)} ${txt(p.techStack)} ${txt(p.achievements)}`;
    const tokens = new Set(detectSkillTokens(raw));
    // 项目自带的 techStack 字段 (有就一并算上, 没有不影响)
    for (const t of toList(p.techStack)) {
      const name = String(t || "").trim();
      if (name && name.length <= 20) tokens.add(name);
    }
    const start = periodOf(p).start;
    return { tokens, start, idx: projects.indexOf(p) };
  });

  // 排序: 有时间按时间升序, 没时间的按录入顺序 (解析器一般按倒序输出, 所以反过来)
  const hasDates = projTokens.filter((x) => x.start).length >= 2;
  const ordered = hasDates
    ? [...projTokens].sort((a, b) => (a.start?.getTime() ?? 0) - (b.start?.getTime() ?? 0))
    : [...projTokens].reverse();

  if (ordered.length >= 2) {
    const recentN = Math.min(2, Math.max(1, Math.floor(ordered.length / 2)));
    const early = ordered.slice(0, ordered.length - recentN);
    const recent = ordered.slice(ordered.length - recentN);
    const earlySet = new Set(early.flatMap((x) => [...x.tokens]));
    const newTech = [...new Set(recent.flatMap((x) => [...x.tokens]))].filter((t) => !earlySet.has(t));
    // 早期项目里一个技术都没识别出来时, 差集没有意义 (会把"全都新"当增长), 判缺失
    if (earlySet.size === 0) {
      subs.push(
        missing("skill_growth", "技能增长", 0.15, "早期项目无法识别技术栈, 无法比较新增", true)
      );
    } else {
      // 2026-11-29 第十三轮: 从"新技能绝对条数"改为"新技能占比 (带平滑)"。
      //
      // 绝对条数的问题: 项目越多、简历写得越细, 词元总量越大, 新词自然越多 ——
      // 于是它与「项目实操」(按项目数打分) 跨维度相关 0.62, 量到的其实是"材料丰富程度"。
      // 占比把规模因素除掉: 最近项目里 40% 的技术是早期没碰过的, 才是真正的"这几年在学新东西"。
      //
      // 平滑用 Laplace (与 shrinkRatio 同思路): 只有 1 个技术词且恰好是新的, 不该算 100%。
      const recentAll = new Set(recent.flatMap((x) => [...x.tokens]));
      const newRate = (newTech.length + 1) / (recentAll.size + 2); // 0~1, 0.5 附近为中性
      const s = band(newRate, [[0.6, 82], [0.45, 76], [0.3, 70], [0.18, 64]], 54);
      subs.push(
        sub(
          "skill_growth",
          "技能增长",
          s,
          0.15,
          `最近 ${recentN} 个项目用到 ${recentAll.size} 项技术, 其中 ${newTech.length} 项早期没用过 (占 ${Math.round(newRate * 100)}%)${newTech.length ? `: ${newTech.slice(0, 4).join("、")}` : ""}`,
          "inferred",
          false,
          strengthByHits(newTech.length)
        )
      );
    }
  } else {
    // 只有 0-1 个项目, 拿"自述技能"和"项目里出现的技术"的差集兜底:
    // 差集大说明会的东西多于做过的, 可能是自学/转岗, 但证据很弱, 封 66
    const declared = new Set(detectSkillTokens(txt(c.skills) + " " + txt(c.techStack)));
    const usedInProj = new Set(ordered.flatMap((x) => [...x.tokens]));
    const extra = [...declared].filter((t) => !usedInProj.has(t));
    if (declared.size > 0 && usedInProj.size > 0) {
      subs.push(
        sub(
          "skill_growth",
          "技能增长",
          Math.min(66, 54 + Math.min(12, extra.length * 3)),
          0.15,
          `项目经历不足 2 段, 仅按自述技能中未在项目里出现的 ${extra.length} 项折算`,
          "inferred",
          false,
          0.4
        )
      );
    } else {
      subs.push(missing("skill_growth", "技能增长", 0.15, "项目经历不足, 无法比较技术演进"));
    }
  }

  // 3. 绩效表现 (LLM potential 评分优先)
  //
  // 2026-11-27 修: 原曲线 `min(92, 55 + 密度*10)`, 密度 >3.7 就永久封在 92 ——
  // 实测三个候选人密度 6.92/11.29/10.73 全部 92 分, 曲线完全失效。
  // 且"简历里数字多"只是写作习惯, 不等于绩效好 ⇒ 证据强度 0.45 + 封顶 80。
  // 3. 【已移出】绩效表现
  //
  // 2026-11-30 第二十七轮: 本项从「成长潜力」移到「专业能力」。
  //
  // 移出理由不是"分数不好看", 而是构念归属错了:
  //   成长潜力要回答的是"他未来还能长多少", 这是**时间序列**问题
  //   (晋升快不快、学新技术快不快、角色有没有递进);
  //   而绩效表现回答的是"他现在做得怎么样", 是**横截面水平**, 属于专业能力。
  //
  // 实测代价: 它留在成长潜力里时, 专业能力 × 成长潜力 相关 0.711;
  // 移出后（同一批 49 份）降到 0.571。原因是它和「项目实操」「研发成果」
  // 读的是同一段成果文本, 等于把同一份材料在两个维度各算了一次。
  //
  // 移出后成长潜力只剩纯时间序列指标: 晋升速度 / 技能增长 / 项目贡献度 / 活跃度 / 赛道迁移。

  // 4. 项目贡献度 (角色递进: 参与 → 负责 → 主导)
  //
  // 2026-11-29 第十三轮重做。这一项原来算的是"多少个项目里担任主导/负责人",
  // 而「技术深度」算的是"可溯源项目里核心角色占比" —— 两处用的是**同一个正则**、
  // **同一个概念**(是不是主导者), 只是分母不同 (项目总数 vs 可溯源项目数)。
  // 实测两者跨维度相关 0.59, 是"专业能力 × 成长潜力 0.71"的主要来源之一。
  //
  // 重新分工:
  //   技术深度   = 水平 (主导比例有多高)
  //   项目贡献度 = 递进 (角色随时间是否逐步加重)
  // 证据仍然来自 role, 但统计量从"比例"换成"前后半段的等级差", 量的是两件不同的事。
  if (projects.length > 0) {
    // 角色等级由 projectRoleLevel 统一提供 (第十四轮抽出)。
    // 这里传的是 role + achievements: 成果里写"主导了 XX"也算主导;
    // 但**不传 description** —— 描述正文是技术深度的证据, 两边共用会造成重复计分。
    const roleLevelOf = (p: any): number => projectRoleLevel(p.role, p.achievements);

    const withStart = projects.map((p) => ({
      p,
      start: periodOf(p).start,
    }));
    const dateKnown = withStart.filter((x) => x.start).length >= 2;
    const seq = dateKnown
      ? [...withStart].sort((a, b) => (a.start?.getTime() ?? 0) - (b.start?.getTime() ?? 0))
      : [...withStart].reverse(); // 解析器一般按时间倒序输出, 反过来当时间序

    const levels = seq.map((x) => roleLevelOf(x.p));
    const meanLevel = levels.reduce((a, b) => a + b, 0) / levels.length;

    // 递进只看"前后半段"的等级差 —— 至少 3 个项目才有意义
    let trend: number | null = null;
    let trendK = 0;
    if (levels.length >= 3) {
      const k = Math.floor(levels.length / 2);
      const earlyAvg = levels.slice(0, k).reduce((a, b) => a + b, 0) / k;
      const lateAvg = levels.slice(levels.length - k).reduce((a, b) => a + b, 0) / k;
      trend = Number((lateAvg - earlyAvg).toFixed(2));
      trendK = k;
    } else if (levels.length === 2) {
      // 2026-11-30 第三十三轮: 2 段项目也给分, 但只当弱证据。
      //
      // 原先 2 段一律判缺失, 理由是"算不出前后半段"。实测这批 49 份里有 2 人
      // 正好 2 段 (余华峰 / 孙源), 判缺失等于把"从参与变主导"这种真信号丢掉。
      // 折中: 只比第 1 段 vs 第 2 段 (k=1), 强度从 0.8 降到 0.55 ——
      // 两点定趋势本来就脆, 一次误判就能把斜率翻号, 所以让它影响维度但影响得小。
      trend = Number((levels[1] - levels[0]).toFixed(2));
      trendK = 1;
    }

    // 只量「递进」, 不量「水位」。
    //
    // 这一项改了三版, 前两版都栽在同一件事上:
    //   v1 `主导项目数 / 项目总数` —— 与技术深度**同一个正则、同一个概念**, 只是分母不同, 跨维度相关 0.59
    //   v2 `0.4×角色水平 + 0.6×递进` —— 换成"水位+趋势"加权, 水位仍然来自 p.role, 相关反而升到 0.62
    //   v3 `水位定档 + 递进修正(±14)` —— 同上, 水位权重更大, 相关还是 0.62
    // 只要公式里含"角色等级均值", 它必然与「技术深度」(主导率) 撞车: 两者读的是同一串 role 文本。
    //
    // 定版: 位置由技术深度回答 ("他处在什么位置"), 成长潜力只回答"他在不在往上走"。
    // 于是这里把水位项彻底删掉, 只留前后半段的等级差 —— 一直主导但十年不动的人递进为 0,
    // 拿中性分; 一直参与的也一样。他们"位置"的差异已经由技术深度体现, 不该在这里重复计一次。
    //
    // 小于 3 段项目干脆判缺失: 两段项目算不出"前后半段", 硬给一个数就是在编。
    if (trend === null) {
      subs.push(
        missing("contribution", "项目贡献度", 0.2, `仅 ${levels.length} 个项目, 不足以判断角色是否递进`)
      );
    } else {
      const k = trendK;
      const earlyAvg = levels.slice(0, k).reduce((a, b) => a + b, 0) / k;
      const lateAvg = levels.slice(levels.length - k).reduce((a, b) => a + b, 0) / k;
      const s = clampScore(Math.round(60 + Math.max(-2.2, Math.min(2.2, trend)) * 9));
      subs.push(
        sub(
          "contribution",
          "项目贡献度",
          s,
          0.2,
          `${levels.length} 个项目, 角色等级 前段 ${earlyAvg.toFixed(1)} → 后段 ${lateAvg.toFixed(1)} (${trend >= 0 ? "+" : ""}${trend.toFixed(1)} 级, 3=主导 2=负责 1=参与)${levels.length === 2 ? " · 仅 2 段, 弱证据" : ""}`,
          "measured",
          false,
          levels.length === 2 ? 0.55 : 0.8
        )
      );
    }
  } else {
    subs.push(missing("contribution", "项目贡献度", 0.2, "未录入项目经历"));
  }

  // 5. 活跃新鲜度
  //
  // 2026-11-27 修: 原实现 `band(-m, [[-6, 95]])` —— 只要是"当前在职"就 95 分,
  // 且权重 0.2, 等于给所有在职者白送 19 分。在职只是"不是退出状态"的二元事实,
  // 不该成为高分项 ⇒ 封顶 82, 权重降到 0.05。
  if (growth.freshnessMonths !== null) {
    const m = growth.freshnessMonths;
    const s = band(-m, [[-6, 82], [-12, 76], [-24, 66], [-36, 56]], 44);
    subs.push(
      sub("freshness", "活跃度", s, 0.05, m <= 0 ? "当前在职" : `最近一段经历距今 ${Math.round(m)} 个月`, "measured", false, 1)
    );
  } else {
    subs.push(missing("freshness", "活跃度", 0.05, "无法判定最近在职时间"));
  }

  // 6. 赛道迁移能力 (跨赛道经验 → 学习迁移)
  //
  // 2026-11-27 修: 原实现 `min(90, 60 + 赛道数*8)` —— 赛道越多分越高,
  // 结果「新材料工程师涉及 4 个赛道」拿到 90 分, 但跨 4 个赛道对一个材料工程师
  // 更可能是方向发散而非迁移能力。改为: 只统计有实质技能命中的赛道(≥2 项核心技能),
  // 且 2 个相关赛道得分最高, 越多越回落。
  //
  // 2026-11-29 再修: 上式只产出 74/66/58 三个固定值, 48 人里 31 个有效的标准差是 1.8,
  // 等于把连续能力压成三档标签。改为由「第二赛道有多扎实」决定分数 ——
  // 迁到 2 项核心技能是浅尝, 迁到 6 项以上才是真能换方向。赛道数过多仍扣分。
  const strongTracks = tracks
    .filter((h) => h.coreHits.length >= 2)
    .sort((a, b) => b.coreHits.length - a.coreHits.length);
  if (strongTracks.length >= 2) {
    const n = strongTracks.length;
    const secondDepth = strongTracks[1].coreHits.length;
    // 2026-12-01 第五十四轮: 换成「第二赛道的覆盖率」为主信号。
    //
    // 第四十八轮把它改成按"命中项数"连续, 结果仍然是死指标 (sd 4.28):
    // 第 4 批 36 个有第二赛道的人里, 18 人的第二赛道就是刚过门槛的 2 项,
    // 命中项数这个量本身就没什么梯度 (sd 1.05) —— 分母不一样才是真差异。
    // 例如同为"命中 2 项": 赛道 A 有 10 项核心技能 (20%), 赛道 B 只有 5 项 (40%),
    // 后者显然更接近能真的换方向。改用 coreRate (已含 lanes 最佳方向) 后
    // 实测覆盖率分布 0.20-1.00, sd 0.167, 能撑起区分度。
    const depth = Math.min(92, 40 + Math.round(strongTracks[1].coreRate * 52) + Math.min(8, Math.max(0, secondDepth - 2) * 3));
    // 方向发散的惩罚 (第五十四轮随主信号一起加重): 覆盖率给分后, 广撒网的人
    // 会因为"每个赛道都沾一点"而虚高, 必须用更重的惩罚把它压回去 ——
    // 4 个赛道的迁移分要低于 2 个赛道的深扎, 这是这一项的设计前提。
    const scatterPenalty = n <= 2 ? 0 : n === 3 ? 8 : 16;
    subs.push(
      sub(
        "mobility",
        "赛道迁移",
        depth - scatterPenalty,
        0.1,
        `具备 ${n} 个赛道的实质技能经验, 第二赛道核心命中 ${secondDepth} 项 (覆盖 ${Math.round(strongTracks[1].coreRate * 100)}%)`,
        "inferred",
        true,
        strengthByHits(secondDepth)
      )
    );
  }

  const score = dimensionScore(subs);
  const tags: string[] = [];
  if (growth.slope !== null && growth.slope >= 0.15) tags.push("上升通道清晰");
  if (growth.freshnessMonths !== null && growth.freshnessMonths <= 6) tags.push("当前活跃");
  if (growth.promotions > 0) tags.push(`晋升 ${growth.promotions} 次`);

  return {
    key: "growth",
    label: DIMENSION_LABELS.growth,
    weight: DIMENSION_WEIGHTS.growth,
    score,
    benchmark: BENCHMARKS.growth,
    vsBenchmark: score === null ? null : score - BENCHMARKS.growth,
    band: bandOf("growth", score),
    subs,
    tags: tags.filter(Boolean).slice(0, 6),
    note: score === null ? "成长数据不足, 建议补录工作经历起止时间" : "",
  };
}

// ============== 综合 ==============

function levelOf(
  overall: number | null,
  completeness: number,
  confidence: TalentProfile["overallConfidence"] = "high"
): { level: TalentProfile["level"]; label: string } {
  if (overall === null || completeness < MIN_COMPLETENESS) {
    return { level: "NA", label: "数据不足" };
  }
  // 2026-11-30 第三十八轮重设阈值。
  //
  // 上一版 (82/72/62/50) 是按"已向中位 60 收缩"的旧刻度定的。第三十四轮去掉收缩后
  // 综合分均值从 69.0 抬到 71.5、标准差从 2.64 涨到 3.74, 旧阈值的结果是:
  // 49 份里 25 个 A、24 个 B、**S 和 C 一个都没有** —— 等级变成二分类, 失去筛选意义。
  //
  // 新阈值锚在这批 49 份的分位数上 (p99≈78 / p75≈74 / p50≈72 / p25≈69),
  // 目标是让漏斗真的分层:
  //   S ≤5% (这批 1 人)   A ≈30%   B ≈50%   C ≈10%   剩下的才是 D
  // 同时给 S 加一道可信度闸: 全部结论都靠关键词推断的人不该叫"强匹配",
  // 那是"简历写得全", 不是"人强"。
  if (overall >= 78 && confidence !== "low") return { level: "S", label: "强匹配" };
  if (overall >= 74) return { level: "A", label: "匹配" };
  if (overall >= 67) return { level: "B", label: "基本匹配" };
  if (overall >= 58) return { level: "C", label: "偏弱" };
  return { level: "D", label: "不建议" };
}

/** 主导出: 构建四维人才画像 */
export function buildTalentProfile(input: BuildProfileInput): TalentProfile {
  const c = input.candidate || {};
  const works = input.workExperiences || [];
  const projects = input.projectExperiences || [];
  const edus = input.educations || [];
  const a = input.assessment || null;

  // 赛道判定: 只用结构化字段, **不看简历全文**。
  //
  // 2026-11-27 修: 原先把 rawResumeText 也算进去, 等于把整份简历当证据。
  // 实测踩坑: HRBP 简历里有一句"按教程复现微调、API调用", 就被判成人工智能赛道;
  // 财务总监简历里"主导 ERP 系统搭建"被判成智能制造。
  // 结构化字段(岗位/技能/经历职责/项目)才是本人确实做过的事, 全文里大量是噪音。
  //
  // 2026-12-14 补一个**只在极端情况下**的兜底 (不推翻上面的决策):
  //   生产实测「武威项目副总兼集团商务经理」三条工作经历的 description/achievements
  //   全是空的, 结构化文本只剩一个岗位名和一个技能「英语」⇒ 赛道判「无」、标签全空,
  //   而他简历原文 2350 字里明确写着「长期承担经营计划督办、制度流程落地与政府商务接待」。
  //   这种「结构化字段全空」属于解析没落地, 不是「简历有噪音」, 两件事要分开处理。
  //   判据严格到: 既有经历行数 = 0, 或所有经历行的职责描述都为空 —— 才补原文。
  const worksHaveDetail = works.some((w) => txt(workDesc(w)) || txt(w.achievements));
  const projectsHaveDetail = projects.some((p) => txt(p.description) || txt(p.techStack) || txt(p.achievements));
  const structEmpty = works.length === 0 && projects.length === 0;
  const useRawFallback =
    !!txt(c.rawResumeText) && (structEmpty || (!worksHaveDetail && !projectsHaveDetail));

  const detectTexts = [
    txt(c.currentPosition),
    txt(c.currentCompany),
    txt(c.skills),
    txt(c.techStack),
    txt(c.industryExp),
    txt(c.businessFocus),
    ...works.map((w) => `${workCompany(w)} ${workPosition(w)} ${txt(w.department)} ${workDesc(w)} ${txt(w.achievements)}`),
    ...projects.map((p) => `${txt(p.name)} ${txt(p.role)} ${txt(p.description)} ${txt(p.techStack)}`),
    ...edus.map((e) => `${txt(e.major)} ${txt(e.school)}`),
    // 仅在结构化字段全空时, 用原文兜底 (见上面注释)
    ...(useRawFallback ? [txt(c.rawResumeText)] : []),
  ].filter(Boolean);

  // 自述技能单独传: 用于区分"简历里提过"和"本人确实会"(赛道判定门槛依赖它)
  const declaredSkills = [txt(c.skills), txt(c.techStack)].filter(Boolean).join(" ");
  const tracks = detectTracks(detectTexts, declaredSkills);
  const primary = primaryTrack(tracks);
  const skillTags = flattenSkillTags(tracks, 12);

  const growthSummary = buildGrowthSeries(input);

  const dimensions: TalentDimension[] = [
    buildFoundation(input, tracks),
    buildExpertise(input, tracks),
    buildTraits(input, growthSummary),
    buildGrowth(input, growthSummary, tracks),
  ].map(finalizeDimension);

  // 综合分: 只纳入**可信度达标**的维度, 按权重重归一。
  //
  // 2026-11-27 改。原先四维一律加权, 但「职业特质」在简历里根本读不出来 ——
  // 它由"软技能关键词命中几类""有没有高压场景词""量化密度"拼成, 本质是写作风格。
  // 给它 0.2 权重, 等于让一个测不准的东西把所有候选人一起拖到 70 分上下,
  // 三个背景差异极大的候选人综合分只差 10 分, 画像失去决策价值。
  //
  // 现在: 把「量得出来的」和「猜出来的」分开 —— 低可信维度照常展示 (并标注需面试验证),
  // 但不进综合分。若达标维度不足 2 个, 才退回全维度加权并把 overallConfidence 标 low。
  // 低可信维度**降权**而不是剔除。
  // 剔除会带来一个隐蔽的反向偏差: 数据越少的候选人 (比如只有 1 段工作经历、
  // 算不出成长维度) 剩下参与平均的都是他的强维度, 总分反而更高 ——
  // 实测 02-新材料研发 因成长维度被剔除, 从 72 被抬到 75, 与 03 并列。
  // 降权则让它留在分母里, 但只按 LOW_CONFIDENCE_FACTOR 的效力拉分。
  const LOW_CONFIDENCE_FACTOR = 0.35;
  let sum = 0;
  let w = 0; // 固定用原始权重做分母, 不做重归一
  let confSum = 0;
  for (const d of dimensions) {
    if (d.score === null) continue;
    const k = d.confidence === "low" ? LOW_CONFIDENCE_FACTOR : 1;
    sum += d.score * d.weight * k;
    confSum += d.weight * k * d.reliableShare;
    // 分母必须用**有效权重**, 否则降权会变成扣分 (实测把 02 从 73 打到 52)
    w += d.weight * k;
  }
  let overall: number | null = w > 0 ? clampScore(sum / w) : null;

  const overallShare = w > 0 ? confSum / w : 0;
  const overallConfidence: TalentProfile["overallConfidence"] =
    overallShare < 0.4 ? "low" : overallShare < 0.6 ? "medium" : "high";

  // 完整度: 只看**必需**子指标 (optional 缺失属正常, 不扣完整度)
  let requiredW = 0;
  let filledW = 0;
  for (const d of dimensions) {
    for (const s of d.subs) {
      if (s.score !== null) filledW += s.weight;
      if (!s.optional) requiredW += s.weight;
    }
  }
  const completeness = requiredW > 0 ? Number(Math.min(1, filledW / requiredW).toFixed(3)) : 0;

  // 2026-11-27: 完整度不足时不出综合分
  // (否则会出现 "综合 72 分 (NA 级)" 这种自相矛盾的展示, 等于用半张表报总分)
  // 另: 只有 1 个维度有分时也不出 —— 单维度加权等于把该维度分当总分, 会误导
  const availableDims = dimensions.filter((d) => d.score !== null).length;
  if (completeness < MIN_COMPLETENESS || availableDims < 2) overall = null;

  const { level, label: levelLabel } = levelOf(overall, completeness, overallConfidence);

  // 优势 / 风险 / 缺口
  const strengths: string[] = [];
  const risks: string[] = [];
  const gaps: string[] = [];

  for (const d of dimensions) {
    if (d.score === null) {
      gaps.push(`${d.label}无可用数据`);
      continue;
    }
    // 低可信维度不写进"优势"/"风险" —— 靠关键词计数得出的"高于基准"不能当结论用
    if (d.confidence === "low") {
      risks.push(`${d.label} ${d.score} 分, 但可靠证据仅 ${Math.round(d.reliableShare * 100)}%, 需面试验证`);
    } else if (d.band === "high") {
      strengths.push(`${d.label} ${d.score} 分, 处于参考样本前 25% (该维度中位 ${d.benchmark} 分)`);
    } else if (d.band === "low") {
      risks.push(`${d.label} ${d.score} 分, 处于参考样本后 25% (该维度中位 ${d.benchmark} 分)`);
    }
    for (const s of d.subs) {
      if (s.score === null && !s.optional) gaps.push(`${d.label}·${s.label}: ${s.evidence}`);
    }
  }

  // 岗位名称含管理职责但没有带团队证据 ⇒ 明确列为风险 (面试验证点)
  const mgmtSub = dimensions.find((d) => d.key === "expertise")?.subs.find((s) => s.key === "management");
  const titleImpliesMgmt = /负责人|经理|总监|主管|\blead\b|\bhead\b|\bvp\b|总经理|合伙人/i.test(txt(c.currentPosition));
  if (titleImpliesMgmt && (!mgmtSub || mgmtSub.score === null)) {
    risks.push("岗位名称含管理职责, 但简历无带团队证据, 需面试验证管理幅度");
  }

  // 履历过简 → 数据质量提示 (第五十五轮从 traits 打分移出后改放这里)
  const lensForRisk = (input.workExperiences || []).map((w) => workDesc(w).length + txt(w.achievements).length);
  const avgWl = lensForRisk.length ? lensForRisk.reduce((a, b) => a + b, 0) / lensForRisk.length : 0;
  if (avgWl > 0 && avgWl < 60) {
    risks.push(`履历描述偏简略 (平均 ${Math.round(avgWl)} 字/段), 建议补充职责与成果后再评估`);
  }

  // 红线信号 (第五十轮起不进维度分, 直接进风险清单 —— 它本来就该出现在这里)
  const redItems = toList(c.redFlagSignals).filter((x) => String(x || "").trim());
  if (redItems.length > 0) {
    risks.push(`风险信号 ${redItems.length} 项: ${redItems.slice(0, 3).join("; ")} —— 需面试核实`);
  }
  // 履历空窗单独成一条风险 (第十一轮): 它不该埋在"职业稳定性"的证据串里
  if (growthSummary.gapCount > 0 && (growthSummary.gapMonths || 0) >= 6) {
    risks.push(
      `履历空窗 ${growthSummary.gapCount} 段合计 ${growthSummary.gapMonths} 个月 (最长 ${growthSummary.maxGapMonths} 个月): ` +
        `${growthSummary.gapDetail.join("; ")} —— 需核实原因 (生育/求学/竞业/健康都可能合理)`
    );
  }
  // 时间线算不出空窗 (起止时间缺失) 时, 退回采信解析器标注的 careerGaps ——
  // 否则这一列在有 LLM 结果但履历时间不全的候选人身上仍然没人读
  const llmGapsForRisk = readCareerGaps(c.careerGaps);
  const gapLabel = llmGapsForRisk.structured ? `${llmGapsForRisk.count} 段` : "若干段";
  if (growthSummary.gapMonths === null && llmGapsForRisk.mentioned) {
    risks.push(
      `解析标注 ${gapLabel}职业空窗, 但工作经历起止时间不全, 无法用时间线复核 —— 需人工核对`
    );
  } else if (growthSummary.gapCount === 0 && llmGapsForRisk.mentioned) {
    // 两边打架: 时间线看是连续的, 解析却标了空窗。
    // 这种不一致本身就是需要人看的东西 (可能是起止时间被抽错, 也可能是简历写法有歧义),
    // 不能静默取一边。
    risks.push(
      `解析标注 ${gapLabel}职业空窗, 但工作经历时间线连续 —— 起止时间可能抽取有误, 建议人工核对`
    );
  }
  if (!txt(c.rawResumeText).trim()) gaps.push("无简历原文, 画像以结构化字段为准, 可信度下降");

  // 补齐建议 (2026-11-30 第十六轮): 把"缺哪个子指标"聚合成"该补哪一栏"。
  // gaps 那条清单是一个子指标一行, HR 看不到该动哪个字段; 这里按录入项聚合, 按可解锁权重排序。
  const reqMap = new Map<string, DataRequest>();
  for (const d of dimensions) {
    for (const sub of d.subs) {
      if (sub.score !== null || sub.optional) continue;
      const m = SUB_FIELD_MAP[sub.key];
      const field = m?.field ?? "其他资料";
      const rec = reqMap.get(field) || { field, subKeys: [], missing: [], weight: 0, hint: m?.hint || "" };
      rec.subKeys.push(sub.key);
      rec.missing.push(sub.label);
      rec.weight += sub.weight;
      if (!rec.hint && m?.hint) rec.hint = m.hint;
      reqMap.set(field, rec);
    }
  }
  const dataRequests: DataRequest[] = [...reqMap.values()]
    .map((r) => ({ ...r, weight: Math.round(r.weight * 100) / 100 }))
    .sort((x, y) => y.weight - x.weight || y.subKeys.length - x.subKeys.length);

  // 评语
  const name = txt(c.name) || "该候选人";
  const dimText = dimensions
    .filter((d) => d.score !== null)
    .map((d) => `${d.label} ${d.score}`)
    .join(" / ");
  const summary =
    overall === null
      ? `${name} 的画像数据不足 (完整度 ${Math.round(completeness * 100)}%), 暂不出具综合评分。建议先补齐简历解析与工作经历。`
      : `${name} 四维画像: ${dimText}, 综合 ${overall} 分 (${level} 级 · ${levelLabel}), 数据完整度 ${Math.round(
          completeness * 100
        )}%${overallConfidence === "low" ? " (可信度偏低, 以面试结论为准)" : ""}。${
          primary ? `主导赛道判定为${primary.label}, 核心技能命中 ${primary.coreHits.length} 项。` : "赛道特征不明显。"
        }${strengths.length ? `优势: ${strengths.slice(0, 2).join("; ")}。` : ""}${
          risks.length ? `需关注: ${risks.slice(0, 2).join("; ")}。` : ""
        }`;

  // 行动建议
  const nextActions: string[] = [];
  if (dataRequests.length > 0) {
    const top = dataRequests[0];
    nextActions.push(`先补「${top.field}」: 可解锁 ${top.missing.join(" / ")}`);
  }
  if (level === "S" || level === "A") nextActions.push("优先安排客户面试, 准备薪资方案");
  else if (level === "B") nextActions.push("电话深访验证弱项维度后再推荐");
  else if (level === "C") nextActions.push("放入观察池, 针对弱项维度补验证");
  else if (level === "D") nextActions.push("暂不主推, 留作人才池储备");
  else nextActions.push("先完成简历解析, 再生成画像");
  const weakest = dimensions
    .filter((d) => d.score !== null)
    .sort((x, y) => (x.score! - y.score!))[0];
  if (weakest) nextActions.push(`面试重点验证${weakest.label} (${weakest.score} 分)`);

  return {
    overall,
    level,
    levelLabel,
    dimensions,
    tracks,
    primaryTrack: primary?.trackId ?? null,
    primaryTrackLabel: primary?.label ?? null,
    skillTags,
    strengths,
    risks,
    gaps,
    dataRequests,
    completeness,
    overallConfidence,
    growth: growthSummary,
    summary,
    nextActions,
    generatedAt: new Date(resolveNow(input)).toISOString(),
    // 用最终确定的 dimensions 换算 (含 low 可信维), 因为相对定位回答的是"哪一维高",
    // 与"这一维的可信度够不够进综合分"是两件事: 把低可信维剔掉会让形状失真。
    relative: buildRelativeProfile(dimensions),
  };
}

/** 空画像 (数据完全缺失时的兜底, 不抛错) */
export function emptyProfile(): TalentProfile {
  return buildTalentProfile({ candidate: {}, educations: [], workExperiences: [], projectExperiences: [], assessment: null });
}
