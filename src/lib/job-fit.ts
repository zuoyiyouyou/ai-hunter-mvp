/**
 * 岗位适配引擎 (2026-11-28)
 *
 * 为什么单独做一个引擎, 而不是直接把四维综合分当适配度用:
 *
 *   批次 3(49 份研发架构师-AI 简历)实测发现, 综合分最高的两位恰恰**不匹配这个岗位** ——
 *   余炜 75 分是安全 Java 架构, 孙源 74 分是图形算法。他们的四维画像本身没有错:
 *   经历扎实、成长稳、技术深, 所以通用分高。岗位要的是大模型应用/Agent 落地经验,
 *   这件事四维分里没有、也不该有 —— 四维画像回答的是"这个人有多强",
 *   岗位适配回答的是"这个人跟这个岗位有多合"。两者混在一起会系统性地推荐错人。
 *
 * 四条设计约束:
 *   1. **确定性**: 纯函数, 不调模型。跑两次结果必须一致(综合分的抽取波动已经在
 *      ±1 分内, 适配分不该再引入新的不确定性)。
 *   2. **可解释**: 每个扣分项都要说清"缺哪一条", 招聘方要能据此打电话。
 *   3. **必备项一票否决**: 必备技能覆盖率 <50% 时封顶 55 分, 不论其它项多好。
 *      否则"经历很漂亮但完全没做过这个方向"的人会被算成高分。
 *   4. **不重复四维分**: 适配分不掺综合分。综合分作为独立字段一并返回, 让人同时看到
 *      "人有多强"和"有多合" —— 这两个数的差异本身就是信息。
 */

import { type TrackId, detectTracks, expandSkillTerm, matchToken, normalize, getTrack, TRACKS } from "@/lib/tech-taxonomy";
import {
  parseJobBrief,
  splitList,
  splitLines,
  firstNumber,
  normalizeEducation,
  jobBriefHardRequirements,
} from "@/lib/job-brief";
import type { ProfileProjectInput, ProfileEducationInput, ProfileWorkInput } from "@/lib/talent-profile";

export type EducationLevel = "大专" | "本科" | "硕士" | "博士";
const EDU_RANK: Record<EducationLevel, number> = { 大专: 1, 本科: 2, 硕士: 3, 博士: 4 };

export interface JobRequirement {
  /** 岗位名, 仅用于展示 */
  title: string;
  /** 必备技能/能力关键词。这是硬约束, 决定封顶 */
  mustSkills: string[];
  /** 加分技能, 只加分不封顶 */
  niceSkills?: string[];
  /** 最低年限 (年) */
  minYears?: number;
  /** 期望赛道 (来自 tech-taxonomy), 命中任一即可 */
  tracks?: TrackId[];
  /** 管理要求: 带过至少多少人 */
  minTeamSize?: number;
  /** 最低学历 */
  educationMin?: EducationLevel;
  /** 可接受城市 (不填则不校验) */
  locations?: string[];
  /** 岗位薪资上限 (万/月), 候选人期望超过时轻扣 */
  salaryMaxWan?: number;
  /**
   * 业务领域 (DOMAINS 的 id)。只在 JD 里明确写了业务域时才填 —— 技术栈可迁移,
   * 业务域不可凭空拥有。留空表示"这个岗位不校验领域"。
   */
  domains?: string[];
  /**
   * 硬性条件 (v0.8.50.5, 来自猎头 SOP 职位分析)。
   * 只作展示与人工核对 —— 需要语义判断的硬门槛 (资源/经历) 交给 5 维评分逐条判定,
   * 能确定性判断的学历/年限已分别进 educationMin / minYears。
   */
  hardRequirements?: string[];
  /**
   * 派生说明 (仅自动派生时填写)。
   * 自动派生出的要求强度不如手写口径, 必须把"哪来的、靠不靠得住"一并交给前台展示,
   * 否则 HR 会把它当成硬结论。
   */
  notes?: string[];
}

export interface JobFitCandidate {
  name?: string | null;
  currentCompany?: string | null;
  currentPosition?: string | null;
  totalWorkYears?: number | null;
  skills?: string | null;
  certifications?: string | null;
  managementExp?: string | null;
  location?: string | null;
  expectedSalary?: number | null;
  educations?: ProfileEducationInput[];
  workExperiences?: ProfileWorkInput[];
  projectExperiences?: ProfileProjectInput[];
  /**
   * 简历原文 (2026-12-14 新增)。
   *
   * 为什么需要: 适配只能读结构化字段, 而实测生产库 22 行工作经历里 3 行(14%)
   * 的 description/achievements 是空的。典型例子「武威项目副总兼集团商务经理」:
   * 简历原文 2350 字里明明写着「长期承担经营计划督办、制度流程落地与政府商务接待」,
   * 但三条工作经历的描述全空 ⇒ 适配与画像都读不到这句话,
   * 结果主赛道判「无」、综合管理标签一个都出不来、适配分被压到 0/6。
   *
   * 只作为**兜底证据**参与匹配 (结构化字段为空时才用), 不覆盖已有结构化内容。
   */
  rawResumeText?: string | null;
}

export interface FitCheck {
  key: string;
  label: string;
  /** 该项权重 (0-1) */
  weight: number;
  /** 0-100, null = 无数据不计入 */
  score: number | null;
  /** 一句话说明, 必须能解释扣分原因 */
  detail: string;
}

export type FitVerdict = "高度匹配" | "基本匹配" | "勉强可行" | "不匹配" | "数据不足";

export interface JobFitResult {
  /** 0-100, null = 数据不足 */
  fit: number | null;
  verdict: FitVerdict;
  checks: FitCheck[];
  mustHit: string[];
  mustMiss: string[];
  niceHit: string[];
  /** 需要打电话确认的缺口, 按严重度排序 */
  gaps: string[];
  summary: string;
  /** 是否触发硬门槛封顶 (必备项覆盖率 <50%, 或经验达成率 <60%) */
  capped: boolean;
  /** 封顶原因; 未封顶时为 null。必须可读 —— 封顶而不说原因等于黑箱 */
  capReason: string | null;
  /** 岗位要求信息量是否偏少 (<3 条必备项)。true 时 verdict 已保守处理, 前台应提示人工确认 */
  thinBasis: boolean;
}

const txt = (v: unknown): string => (v === null || v === undefined ? "" : String(v));

/** 把候选人所有可检索文本合成一份, 用于技能命中判断 */
function candidateHaystack(c: JobFitCandidate): string {
  const parts: string[] = [
    txt(c.skills),
    txt(c.certifications),
    txt(c.currentPosition),
    txt(c.currentCompany),
  ];
  for (const w of c.workExperiences || []) {
    // v0.8.50.5: 一并检索公司字段 —— 生产解析偶尔把职位名粘进 company 字段
    //   (实测候选人的「董事长助理」只出现在 workExperiences[].company 里),
    //   不查公司字段会把「6 年董事长助理」这条证据整条漏掉。
    parts.push(txt(w?.company), txt(w?.position), txt(w?.description), txt((w as any)?.achievements));
  }
  for (const p of c.projectExperiences || []) {
    parts.push(txt(p?.name), txt(p?.role), txt(p?.description), txt(p?.techStack), txt(p?.achievements));
  }

  // 2026-12-14: 结构化字段为空时, 用简历原文兜底。
  //
  // 只在「工作/项目经历全都没写出内容」时才加原文 —— 否则每份简历都把整段原文
  // 混进来, 会把「简历里提过」当成「本人做过」, 那是之前基线里已经踩过的坑
  // (HRBP 简历写"按教程复现微调"就被算成会大模型)。
  // 判断口径: 有经历行但描述全空, 或者干脆没有经历行。
  const hasDetail = (c.workExperiences || []).some(
    (w) => txt(w?.description) || txt((w as any)?.achievements)
  ) || (c.projectExperiences || []).some(
    (p) => txt(p?.description) || txt(p?.achievements) || txt(p?.techStack)
  );
  if (!hasDetail) {
    parts.push(txt(c.rawResumeText));
  }

  return normalize(parts.filter(Boolean).join(" \n "));
}

/** 教育程度: 取最高学历等级 */
function highestEduRank(edus?: ProfileEducationInput[]): number | null {
  let best: number | null = null;
  for (const e of edus || []) {
    const d = txt(e?.degree);
    for (const [k, v] of Object.entries(EDU_RANK)) {
      if (d.includes(k) && (best === null || v > best)) best = v;
    }
    // 常见同义写法
    if (/博士|phd|doctor/i.test(d) && (best === null || 4 > best)) best = 4;
    if (/硕士|研究生|master|mba/i.test(d) && (best === null || 3 > best)) best = 3;
    if (/本科|学士|bachelor/i.test(d) && (best === null || 2 > best)) best = 2;
    if (/大专|专科|高职|associate/i.test(d) && (best === null || 1 > best)) best = 1;
  }
  return best;
}

function teamSizeOf(c: JobFitCandidate): number {
  // 优先取 managementExp.max_team_size (引擎已有多种写法兼容)
  let max = 0;
  const raw = txt(c.managementExp).trim();
  if (raw) {
    try {
      const m = JSON.parse(raw);
      for (const k of ["max_team_size", "maxTeamSize", "team_size", "teamSize", "size", "team_count"]) {
        const v = Number((m as any)?.[k]);
        if (Number.isFinite(v) && v > max) max = v;
      }
    } catch {
      /* 非 JSON, 忽略 */
    }
  }
  // 项目里带过的人数也是证据
  for (const p of c.projectExperiences || []) {
    const v = Number(p?.teamSize);
    if (Number.isFinite(v) && v > max) max = v;
  }
  return max;
}

/**
 * 业务领域词表 (2026-11-29)。
 *
 * 为什么需要这一层: 技能词表只能证明"技术栈对得上"。实测 48 份 AI 架构师简历去投
 * 「字节跳动抖音电商后端架构师」, 有 19 人命中 Java/Go/微服务/分布式全部必备项,
 * 被判高度匹配 —— 但他们没做过电商。技术栈可迁移, 业务域不可凭空拥有。
 *
 * 这一层只认 JD 里**明确写出来的业务域**, 不猜: JD 写"抖音电商", 就要求电商经验;
 * JD 只写"高级后端工程师 P7", 就不做领域校验 (宁可不判, 也不许瞎判)。
 */
const DOMAINS: { id: string; label: string; words: string[] }[] = [
  { id: "ecommerce", label: "电商/交易", words: ["电商", "交易", "订单", "履约", "购物", "商城", "店铺"] },
  { id: "payment", label: "支付/金融", words: ["支付", "金融", "银行", "保险", "证券", "清算", "风控", "信贷"] },
  { id: "content", label: "内容/社交", words: ["内容社区", "社交", "短视频", "直播平台", "feed", "ugc"] },
  { id: "ad", label: "广告/推荐", words: ["广告", "投放", "推荐系统", "召回排序", "ctr"] },
  { id: "logistics", label: "物流/仓储", words: ["物流", "仓储", "配送", "运单", "wms", "tms"] },
  { id: "enterprise", label: "企业服务/SaaS", words: ["saas", "erp", "crm", "oa系统", "b端", "企业服务", "低代码平台"] },
  { id: "media", label: "音视频/通信", words: ["音视频", "rtc", "编解码", "流媒体", "webrtc", "视频会议"] },
  { id: "game", label: "游戏", words: ["游戏", "unity", "ue4", "ue5", "手游"] },
  { id: "medical", label: "医疗健康", words: ["医疗", "医院", "临床", "医药"] },
  { id: "manufacturing", label: "制造/工业", words: ["制造", "产线", "mes", "工业互联网", "设备管理"] },
  { id: "auto", label: "汽车/出行", words: ["汽车", "车载", "车联网", "智能驾驶"] },
  { id: "chip", label: "芯片/半导体", words: ["芯片", "半导体", "晶圆", "封装测试", "pcb", "光刻"] },
  // 2026-11-29 新增, 与赛道词表新增的「工业软件与图形算法」对齐。
  // 不加这一条, 发一个「几何内核工程师」的岗位时领域项永远是"未校验",
  // 引擎就没法区分"做过 CAD 内核"和"只做过互联网后端"。
  // 命中词刻意避开 unity/ue (那属于游戏域), 只保留工业软件本体的辨识词。
  {
    id: "industrial-software",
    label: "工业软件/CAD",
    // 注意: 这里用的是 plain substring 匹配 (hay.includes), 不是词边界匹配。
    // 所以不能写裸 "cad" —— "cadence"/"cascade" 都会被命中, 而领域不符会触发封顶 80,
    // 误判代价比漏判大得多。全部写成不会跨词误吃的形态。
    words: ["工业软件", "cad软件", "cad/cae", "cad二次开发", "cae仿真", "几何内核", "bim", "三维建模", "opencascade", "solidworks", "ug/nx", "catia", "creo"],
  },
];

/** 从 JD 文本里认出业务域 (返回 id 列表) */
export function detectDomains(text: string): string[] {
  const hay = normalize(String(text || ""));
  if (!hay) return [];
  const ids: string[] = [];
  for (const d of DOMAINS) {
    if (d.words.some((w) => hay.includes(normalize(w)))) ids.push(d.id);
  }
  return ids;
}

export const domainLabel = (id: string): string => DOMAINS.find((d) => d.id === id)?.label || id;

/** 候选人履历是否覆盖其中任一领域 */
function domainsHit(c: JobFitCandidate, domainIds: string[]): string[] {
  const hay = candidateHaystack(c);
  const hit: string[] = [];
  for (const id of domainIds) {
    const d = DOMAINS.find((x) => x.id === id);
    if (!d) continue;
    if (d.words.some((w) => hay.includes(normalize(w)))) hit.push(id);
  }
  return hit;
}

/** 年限匹配: 达到要求满分; 缺 20% 以内给 70; 缺更多按比例衰减到 40 */
function yearsScore(years: number | null, min: number | undefined): { score: number | null; detail: string } {
  if (!min) return { score: null, detail: "" };
  if (years === null || !Number.isFinite(years)) {
    return { score: null, detail: `岗位要求 ${min} 年, 简历未提供年限` };
  }
  if (years >= min) return { score: 100, detail: `${years} 年 ≥ 要求 ${min} 年` };
  const ratio = years / min;
  if (ratio >= 0.8) return { score: 70, detail: `${years} 年, 略低于要求 ${min} 年` };
  const s = Math.max(40, Math.round(100 * ratio));
  return { score: s, detail: `${years} 年, 明显低于要求 ${min} 年` };
}

// ============== 技能命中 (词表精确命中 + SOP 描述型必备项的模糊命中, v0.8.50.5) ==============

const PHRASE_NOISE_RE = /(相关|以上|及以上|经验|经历|能力|背景|优先|资源|具备|具有|良好的?|较强的?|一定的?|工作|专业)/g;

/**
 * 通用职能类必备项的「证据关键词」规则 (v0.8.50.5)。
 *
 * 为什么需要: SOP 职位分析里的必备项是顾问话术 (「中大型企业总裁办管理经验」「政府外联与接待经验」),
 * 而简历里写的是「董事长助理」「政府机关对接」「商务接待」—— 字面不同但指同一件事。
 * 只靠整串或双字组匹配, 实测生产候选人（6 年董事长助理、主导经营计划/制度流程/政府接待）
 * 7 项只命中 1 项被判「不匹配 50」, 明显失真。
 * 做法: 按必备项短语命中的概念, 到候选人全文中找任一「证据关键词」; 命中即视为具备。
 * 只用于非词表术语, 不影响技术技能原有的精确匹配口径。
 */
const GENERAL_EVIDENCE_RULES: { re: RegExp; evidence: string[]; minHits?: number }[] = [
  {
    re: /总裁办|总经办|总经理办公室|总裁助理|董事长助理|董助|总经理助理|办公室主任/,
    evidence: ["总裁办", "总裁办公室", "总经办", "总经理办公室", "总裁助理", "董事长助理", "董事长办公室", "董助", "总经理助理", "办公室主任", "董事长秘书"],
  },
  {
    re: /政府|外联|协会|政务|公共事务|公关|政企/,
    evidence: ["政府", "协会", "外联", "政务", "公共事务", "政府事务", "政企", "工商", "事业单位", "机关"],
  },
  {
    re: /接待|商务招待|会务接待/,
    evidence: ["接待", "来访", "商务接待", "外事", "随行", "洽谈"],
  },
  {
    re: /经营计划|年度计划|战略|经营目标|目标管理|目标制定/,
    evidence: ["经营计划", "经营目标", "年度战略", "战略目标", "年度计划", "目标拆解", "目标督办", "督办", "计划编制", "战略规划"],
  },
  {
    re: /制度|流程|体系|规范|内控/,
    evidence: ["制度", "流程", "章程", "体系", "内控", "审批流程", "规范", "SOP", "议事规则"],
  },
  {
    re: /会议|会务|决议/,
    evidence: ["会议", "议题", "纪要", "决议", "会务"],
  },
  {
    re: /公文|文字|写作|撰写|材料|文书/,
    evidence: ["公文", "报告", "纪要", "撰写", "编写", "起草", "编撰", "材料汇编", "文字"],
  },
  {
    re: /档案|归档|合同|商标|知识产权|文件管理/,
    evidence: ["档案", "归档", "合同", "商标", "知识产权", "文件管理", "档案管理"],
  },
  {
    re: /项目申报|政府项目|政策申报|补贴|立项/,
    evidence: ["申报", "补贴", "政策", "立项", "政府项目", "项目申报"],
  },
  {
    re: /统筹|协调|组织能力|组织协调|沟通|协同/,
    evidence: ["统筹", "协调", "沟通", "协同", "跨部门", "组织"],
    minHits: 2,
  },
  {
    re: /人际|交往|人际关系|关系维护/,
    evidence: ["人际", "交往", "关系维护", "对外关系", "关系"],
    minHits: 1,
  },
  {
    re: /团队|领导|管理团队|带团队|培养下属/,
    evidence: ["团队", "带领", "管理", "下属", "培养", "负责人", "主管", "经理", "总监"],
    minHits: 2,
  },
  {
    re: /招聘|人力资源|薪酬|绩效|员工关系|培训|HR/i,
    evidence: ["招聘", "人力资源", "薪酬", "绩效", "员工关系", "培训", "HR", "人事"],
    minHits: 2,
  },
  {
    re: /财务|预算|成本|核算|报表|税务|资金/,
    evidence: ["财务", "预算", "成本", "核算", "报表", "税务", "资金", "审计"],
    minHits: 2,
  },
  {
    re: /采购|供应链|供应商|招标|库存|物流/,
    evidence: ["采购", "供应链", "供应商", "招标", "库存", "物流", "仓储"],
    minHits: 2,
  },
  {
    re: /销售|客户|商务拓展|渠道|大客户|BD/i,
    evidence: ["销售", "客户", "渠道", "大客户", "商务拓展", "BD", "签约"],
    minHits: 2,
  },
  {
    re: /生产|制造|质量|工艺|设备/,
    evidence: ["生产", "制造", "质量", "工艺", "设备", "产线", "品质"],
    minHits: 2,
  },
];

/** 是否技术赛道词表里的规范技能 (精确/别名命中即可, 不做模糊匹配) */
function isTaxonomyTerm(term: string): boolean {
  const lower = term.trim().toLowerCase();
  if (!lower) return false;
  for (const track of TRACKS) {
    for (const sk of track.skills) {
      if (sk.name.toLowerCase() === lower) return true;
      if (sk.aliases.some((a) => a.toLowerCase() === lower)) return true;
    }
  }
  return false;
}

/**
 * SOP 职位分析里的必备项是描述型短语 (如「政府、协会外联接待经验」),
 * 简历里通常写「政府外联接待」「政府协会对接」—— 整串 token 匹配永远命不中。
 * 做法: 去掉「经验/能力/优先」等噪声词, 按双字组覆盖率 ≥60% 判定命中。
 * 仅用于非词表术语 (词表技能仍走精确匹配, 避免技术技能误命中)。
 */
function fuzzyPhraseHit(term: string, declared: string, hay: string): boolean {
  const core = term
    .replace(PHRASE_NOISE_RE, "")
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, "");
  if (core.length < 3) return false;
  const grams: string[] = [];
  if (/[\u4e00-\u9fa5]/.test(core)) {
    for (let i = 0; i < core.length - 1; i++) grams.push(core.slice(i, i + 2));
  } else {
    grams.push(core.toLowerCase());
  }
  if (!grams.length) return false;
  const hayText = hay + " " + declared;
  const hit = grams.filter((g) => hayText.includes(normalize(g))).length;
  return hit / grams.length >= 0.6;
}

/** 通用职能证据命中: 必备项短语匹配到某条规则时, 看候选人文本里有没有足够证据关键词 */
function generalEvidenceHit(term: string, declared: string, hay: string): boolean {
  const hayText = hay + " " + declared;
  for (const rule of GENERAL_EVIDENCE_RULES) {
    if (!rule.re.test(term)) continue;
    const hits = rule.evidence.filter((e) => matchToken(hayText, e));
    if (hits.length >= (rule.minHits ?? 1)) return true;
  }
  return false;
}

function skillRequirementHit(term: string, declared: string, hay: string): boolean {
  const terms = expandSkillTerm(term);
  if (terms.some((t) => matchToken(declared, t) || matchToken(hay, t))) return true;
  if (isTaxonomyTerm(term)) return false;
  if (generalEvidenceHit(term, declared, hay)) return true;
  return fuzzyPhraseHit(term, declared, hay);
}

/**
 * 计算岗位适配。
 *
 * @param c   候选人 (主表字段 + 三段结构)
 * @param req 岗位要求
 */
export function fitJob(c: JobFitCandidate, req: JobRequirement): JobFitResult {
  const hay = candidateHaystack(c);
  const declared = normalize(txt(c.skills));

  // ---- 1. 必备技能 ----
  const must = req.mustSkills.filter(Boolean);
  const mustHit: string[] = [];
  const mustMiss: string[] = [];
  for (const s of must) {
    // 必须带别名展开: 要求写的是规范名「Agent 编排」, 而候选人写的是 LangChain/Dify。
    // 先看自述技能, 再看全部经历文本 —— 自述命中更可信, 但两者都算命中。
    // SOP 描述型短语 (非词表术语) 走双字组模糊命中, 见 fuzzyPhraseHit。
    const hit = skillRequirementHit(s, declared, hay);
    if (hit) mustHit.push(s);
    else mustMiss.push(s);
  }
  const mustCoverage = must.length ? mustHit.length / must.length : null;

  // ---- 2. 加分技能 ----
  const nice = (req.niceSkills || []).filter(Boolean);
  const niceHit = nice.filter((s) => skillRequirementHit(s, declared, hay));

  // ---- 3. 赛道 ----
  let trackScore: number | null = null;
  let trackDetail = "";
  if (req.tracks && req.tracks.length) {
    const hits = detectTracks([hay], declared);
    const matched = hits.filter((h) => req.tracks!.includes(h.trackId));
    if (matched.length > 0) {
      const top = matched.sort((a, b) => b.affinity - a.affinity)[0];
      trackScore = Math.round(60 + 40 * Math.min(1, top.affinity));
      trackDetail = `命中赛道 ${top.label}(亲和度 ${top.affinity.toFixed(2)})`;
    } else if (hits.length === 0) {
      trackScore = null;
      trackDetail = "经历文本不足以判定赛道";
    } else {
      trackScore = 30;
      trackDetail = `主赛道为 ${hits[0].label}, 与岗位期望不符`;
    }
  }

  // ---- 3.5 业务领域 ----
  const dHit = req.domains && req.domains.length ? domainsHit(c, req.domains) : [];
  let domainScore: number | null = null;
  let domainDetail = "";
  if (req.domains && req.domains.length) {
    const wanted = req.domains.map(domainLabel).join("/");
    if (dHit.length > 0) {
      domainScore = 100;
      domainDetail = `履历覆盖 ${dHit.map(domainLabel).join("、")} 领域`;
    } else {
      domainScore = 40;
      domainDetail = `岗位在 ${wanted} 领域, 履历未见相关业务经验`;
    }
  }

  // ---- 4. 年限 ----
  const ys = yearsScore(c.totalWorkYears ?? null, req.minYears);

  // ---- 5. 管理 ----
  let mgmtScore: number | null = null;
  let mgmtDetail = "";
  if (req.minTeamSize) {
    const team = teamSizeOf(c);
    if (team <= 0) {
      mgmtScore = 35;
      mgmtDetail = `岗位要求带过 ${req.minTeamSize} 人以上, 简历未见团队规模`;
    } else if (team >= req.minTeamSize) {
      mgmtScore = 100;
      mgmtDetail = `带过 ${team} 人 ≥ 要求 ${req.minTeamSize} 人`;
    } else {
      mgmtScore = Math.max(45, Math.round((100 * team) / req.minTeamSize));
      mgmtDetail = `带过 ${team} 人, 少于要求 ${req.minTeamSize} 人`;
    }
  }

  // ---- 6. 学历 ----
  let eduScore: number | null = null;
  let eduDetail = "";
  if (req.educationMin) {
    const rank = highestEduRank(c.educations);
    const need = EDU_RANK[req.educationMin];
    if (rank === null) {
      eduScore = null;
      eduDetail = `要求 ${req.educationMin}, 简历未见学历`;
    } else if (rank >= need) {
      eduScore = 100;
      eduDetail = `最高学历满足 ${req.educationMin}`;
    } else {
      eduScore = 55;
      eduDetail = `最高学历低于要求 ${req.educationMin}`;
    }
  }

  // ---- 7. 城市 / 薪资 (轻扣分项, 不封顶) ----
  let locScore: number | null = null;
  let locDetail = "";
  if (req.locations && req.locations.length) {
    const loc = txt(c.location);
    if (!loc) {
      locScore = null;
      locDetail = "简历未提供城市";
    } else if (req.locations.some((x) => loc.includes(x) || x.includes(loc))) {
      locScore = 100;
      locDetail = `城市 ${loc} 符合`;
    } else {
      locScore = 50;
      locDetail = `城市 ${loc} 不在期望范围 (${req.locations.join("/")})`;
    }
  }

  let salaryScore: number | null = null;
  let salaryDetail = "";
  if (req.salaryMaxWan && c.expectedSalary) {
    if (c.expectedSalary <= req.salaryMaxWan) {
      salaryScore = 100;
      salaryDetail = `期望 ${c.expectedSalary}W 在预算内`;
    } else {
      salaryScore = 55;
      salaryDetail = `期望 ${c.expectedSalary}W 超出上限 ${req.salaryMaxWan}W`;
    }
  }

  // ---- 组装: 权重按"实际有数据的项"归一, 避免缺数据把总分压低 ----
  const checks: FitCheck[] = [];
  if (mustCoverage !== null) {
    checks.push({
      key: "must_skills",
      label: "必备项",
      weight: 0.4,
      score: Math.round(mustCoverage * 100),
      detail: `命中 ${mustHit.length}/${must.length}${mustMiss.length ? `, 缺: ${mustMiss.join("、")}` : ""}`,
    });
  }
  if (trackScore !== null || (req.tracks && req.tracks.length)) {
    checks.push({ key: "track", label: "赛道", weight: 0.2, score: trackScore, detail: trackDetail });
  }
  if (req.domains && req.domains.length) {
    checks.push({ key: "domain", label: "业务领域", weight: 0.12, score: domainScore, detail: domainDetail });
  }
  if (ys.score !== null || req.minYears) {
    checks.push({ key: "years", label: "年限", weight: 0.15, score: ys.score, detail: ys.detail });
  }
  if (req.minTeamSize) {
    checks.push({ key: "management", label: "管理", weight: 0.15, score: mgmtScore, detail: mgmtDetail });
  }
  if (req.educationMin) {
    checks.push({ key: "education", label: "学历", weight: 0.1, score: eduScore, detail: eduDetail });
  }
  if (req.locations && req.locations.length) {
    checks.push({ key: "location", label: "城市", weight: 0.05, score: locScore, detail: locDetail });
  }
  if (req.salaryMaxWan) {
    checks.push({ key: "salary", label: "薪资", weight: 0.05, score: salaryScore, detail: salaryDetail });
  }

  const effective = checks.filter((x) => x.score !== null);
  const weightSum = effective.reduce((n, x) => n + x.weight, 0);

  let fit: number | null = null;
  if (effective.length === 0 || weightSum === 0) {
    fit = null;
  } else {
    fit = Math.round(effective.reduce((n, x) => n + x.score! * x.weight, 0) / weightSum);
    // 加分技能: 每命中 1 个 +2, 最多 +8
    fit = Math.min(100, fit + Math.min(8, niceHit.length * 2));
  }

  // ---- 硬门槛封顶 ----
  //
  // 2026-11-29 修: 原来只对"必备项覆盖率"封顶, 年限不设上限 —— 实测一位 4 年经验的候选人
  // 去投 8 年门槛的架构岗, 年限项只掉 7.5 分(权重 0.15 × 50 分), 加分技能 +8 一冲,
  // 总分仍然是 100「高度匹配」。也就是说 8 年门槛对 4 年经验的人**完全不生效**。
  //
  // 招聘里"年限差一半"和"学历差一级"性质不同: 后者可以放宽, 前者是能力积累的硬缺口。
  // 所以按两个档封顶 —— 达成率 <60% 封到 65(勉强可行), 60%~80% 不封顶但如实扣分。
  let capped = false;
  let capReason: string | null = null;
  if (fit !== null && mustCoverage !== null && mustCoverage < 0.5) {
    fit = Math.min(fit, 55);
    capped = true;
    capReason = `必备项覆盖率 ${Math.round(mustCoverage * 100)}% 低于 50%`;
  }
  const yearsRatio =
    req.minYears && typeof c.totalWorkYears === "number" && Number.isFinite(c.totalWorkYears)
      ? c.totalWorkYears / req.minYears
      : null;
  if (fit !== null && yearsRatio !== null && yearsRatio < 0.6) {
    if (fit > 65) {
      fit = 65;
      capped = true;
      capReason = `经验 ${c.totalWorkYears} 年, 仅为要求 ${req.minYears} 年的 ${Math.round(yearsRatio * 100)}%`;
    }
  }

  // 领域封顶: 技术栈对得上但业务域完全没碰过, 最多给"基本匹配"。
  // 依据来自 JD 明确写出的业务域, 不是猜的 —— 所以可以硬一点。
  if (fit !== null && domainScore === 40) {
    if (fit > 80) {
      fit = 80;
      capped = true;
      capReason = capReason ?? domainDetail;
    }
  }

  // 必备项不达标 = 方向不对, 直接判不匹配; 年限不达标只是"能级不够", 归入勉强可行,
  // 由招聘方决定要不要给机会 (这两种情况的处理方式不一样, 不能混用一个 verdict)
  const mustCapped = mustCoverage !== null && mustCoverage < 0.5;
  let verdict: FitVerdict =
    fit === null
      ? "数据不足"
      : mustCapped
        ? "不匹配"
        : fit >= 82
          ? "高度匹配"
          : fit >= 70
            ? "基本匹配"
            : fit >= 58
              ? "勉强可行"
              : "不匹配";

  // 依据强度收敛: 岗位只给了 1-2 条必备项时, 候选人全中只能说明"没踩雷",
  // 不足以支撑"高度匹配"这个最高结论。分数保留(它反映已知要求下的匹配程度),
  // 但结论降一档 —— 宁可说"基本匹配, 建议人工确认", 也不要给出过度自信的推荐。
  const thinBasis = must.length > 0 && must.length < 3;
  if (thinBasis && verdict === "高度匹配") verdict = "基本匹配";

  // ---- 缺口清单: 按严重度排序 (必备项缺失排最前) ----
  const gaps: string[] = [];
  for (const s of mustMiss) gaps.push(`缺必备项: ${s}`);
  if (trackScore === 30) gaps.push(`赛道不符: ${trackDetail}`);
  if (domainScore === 40) gaps.push(`业务领域: ${domainDetail}`);
  if (ys.score !== null && ys.score < 100 && req.minYears) gaps.push(`年限: ${ys.detail}`);
  if (mgmtScore !== null && mgmtScore < 100 && req.minTeamSize) gaps.push(`管理规模: ${mgmtDetail}`);
  if (eduScore !== null && eduScore < 100 && req.educationMin) gaps.push(`学历: ${eduDetail}`);
  if (locScore === 50) gaps.push(`城市: ${locDetail}`);
  if (salaryScore === 55) gaps.push(`薪资: ${salaryDetail}`);

  const summary =
    fit === null
      ? `数据不足, 无法给出适配结论 (${req.title})`
      : `${verdict} ${fit} 分 · 必备项 ${mustHit.length}/${must.length}` +
        (niceHit.length ? ` · 加分项命中 ${niceHit.length} 个` : "") +
        (capReason ? ` · 已封顶: ${capReason}` : "") +
        (thinBasis && fit >= 82 ? " · 岗位要求信息量不足, 结论已降为基本匹配" : "");

  return { fit, verdict, checks, mustHit, mustMiss, niceHit, gaps, summary, capped, capReason, thinBasis };
}

export interface JobFitWithProfile extends JobFitResult {
  /** 通用四维综合分, 与适配分并列展示 —— 两者的差异本身就是信息 */
  overallScore: number | null;
}

/**
 * 把"人有多强"和"有多合"并列返回。
 *
 * 这两个数经常不一致, 而不一致本身是最有用的信号:
 *   - 综合高 + 适配低 → 强, 但不是这个方向 (别浪费双方时间)
 *   - 综合低 + 适配高 → 方向对, 底子薄 (可培养, 或压价)
 *   - 都高 → 优先推进
 */
export function fitJobWithProfile(
  c: JobFitCandidate,
  req: JobRequirement,
  overallScore: number | null
): JobFitWithProfile {
  return { ...fitJob(c, req), overallScore };
}

/** 研发架构师(AI) · 深圳 30-45K —— 批次 3 用的岗位口径, 写死在这里供回归对比 */
export const JOB_AI_ARCHITECT_SHENZHEN: JobRequirement = {
  title: "研发架构师(AI)",
  mustSkills: ["大模型", "LLM", "RAG", "Agent", "微调", "架构"],
  niceSkills: ["LangChain", "向量数据库", "Milvus", "Prompt", "SFT", "LoRA", "多模态", "MCP"],
  minYears: 8,
  tracks: ["ai"],
  minTeamSize: 5,
  educationMin: "本科",
  locations: ["深圳"],
  salaryMaxWan: 4.5,
};

// ============== 从项目(岗位)记录自动派生要求 ==============

/** 系统里"岗位"就是 Project 记录, 这里只取用得到的字段 */
export interface ProjectLike {
  title: string;
  jdText?: string | null;
  jobFunction?: string | null;
  industry?: string | null;
  city?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  /**
   * 项目画像 (Project.profile 的 JSON 字符串, 2026-12-14 新增)。
   * 结构里 key_signals 是关键信号 (AI 从 JD 提炼的职责/要求), hard_constraints 含 years_min。
   * 传进来后赛道判定与必备项抽取都会参考它 —— 比原始 JD 文本信噪比高。
   */
  profile?: string | null;
  /**
   * 猎头 SOP 职位分析 (Project.jobBrief 的 JSON 字符串, v0.8.50.5 新增)。
   * 有它时: 必备项直接取 professionalSkills, 年限/学历/下属人数取职位分析字段 ——
   * 不再依赖技术赛道词表去猜 (非技术岗位如「总裁办主任」按词表猜必然猜偏)。
   */
  jobBrief?: string | null;
}

/** 从项目画像 JSON 里抽出本文件要用的部分 (解析失败一律当没有, 不让坏数据影响评分) */
export function parseProjectProfile(raw?: string | null): {
  keySignals: string[];
  yearsMin: number | null;
  level: string | null;
} | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  let obj: any;
  try {
    obj = JSON.parse(s);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object") return null;

  const keySignals = Array.isArray(obj.key_signals)
    ? obj.key_signals.map((x: any) => String(x ?? "").trim()).filter((x: string) => x.length > 0)
    : [];

  const yrs = obj?.hard_constraints?.years_min;
  const yearsMin = typeof yrs === "number" && Number.isFinite(yrs) && yrs >= 0 && yrs <= 40 ? yrs : null;
  const level = typeof obj?.hard_constraints?.level === "string" && obj.hard_constraints.level.trim()
    ? obj.hard_constraints.level.trim()
    : null;

  // 注意: 只要 JSON 结构像样就返回对象 (fields 各自可能为 null),
  // 不要因为单个字段越界就把整个画像判成无效 —— 那样会把 key_signals 一起丢掉。
  if (!Array.isArray(obj.key_signals) && !obj.hard_constraints) return null;
  return { keySignals, yearsMin, level };
}

/**
 * 薪资单位归一。
 *
 * 系统口径是确定的: 项目表单标签写的是「薪资上限(万)」, 候选人详情页展示 `${salaryMax}W`,
 * 推荐语里写「薪资范围 X-Y 万」—— Project.salaryMin/Max 的单位就是**万/月**。
 *
 * 所以这里不做"智能检测", 只在数值离谱时兜底: >1000 只可能是有人按"元"写进来了
 * (1000 万/月 不存在), 此时除 1 万换算。保留这层兜底是因为 API 写入没有单位校验。
 */
const SALARY_WAN_SANITY = 1000;

function toWan(v: number | null | undefined): number | undefined {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return undefined;
  const n = Number(v);
  if (n <= 0) return undefined;
  return n > SALARY_WAN_SANITY ? Number((n / 10000).toFixed(1)) : n;
}

/**
 * 从岗位记录自动派生适配要求。
 *
 * 为什么不要求 HR 手工填必备项: 岗位记录里已经有 title / jdText / jobFunction / city / 薪资,
 * 手工再维护一份技能清单既费人又必然过期。
 *
 * **必备项的取法 (2026-11-29 改)**: 优先取「这份 JD 里真的提到过的技能」, 而不是整条赛道的
 * 核心技能清单。原因是实测出来的: 用赛道核心清单去当必备项, 库里的后端岗位
 * (Java/Go/后端框架/数据库/缓存/微服务) 拿 48 份 AI 架构师简历去投, 有 17~20 人命中
 * "高度匹配" —— 因为他们**真的会** Java/MySQL/K8s。用通用基本功当门槛, 等于没有门槛。
 * 只有在 JD 里一项技能都抽不出来时, 才退回赛道核心技能当兜底, 并明确标注。
 *
 * 局限(要如实告知): 派生质量的上限由 JD 质量决定。JD 一句话("Go + K8s, 北京"),
 * 派生出的要求必然单薄, 判别力也就有限。这不是引擎能补的, 只能靠 notes 把它标出来,
 * 让前台知道"这个结论的依据有多弱"。真正严格的评估应该传入手写的 JobRequirement。
 */
export function jobRequirementFromProject(p: ProjectLike): JobRequirement {
  // 2026-12-14 (维护者 拍板「改用项目自己的岗位画像」):
  //
  // 原来只用 title + jdText + jobFunction + industry 派生要求, **完全没读项目画像**。
  // 实测「总裁办主任」: JD 里「经营计划」的「计划」二字撞上供应链关键词,
  // 于是判成供应链赛道 (一个技能都没命中, affinity 0.13), 必备项被派生成
  // 「供应商管理/采购执行/库存管理…」, 13 位候选人全判「不匹配」。
  // 而这个项目自己的画像 key_signals 是准确的:
  //   「企业年度战略目标与经营计划制订、执行督导」「规章制度及业务流程体系搭建与优化」
  //   「重要会议组织管理与重点事项跟进」「项目申报全流程管理」「政府、行业协会对接与外联接待」
  // —— AI 已经把岗位理解对了, 却被丢在一边。
  //
  // 现在把画像的 key_signals 一并作为证据参与「赛道判定」与「技能抽取」。
  // 这是最高信噪比的输入: key_signals 是结构化理解结果, 不是原始 JD 文本。
  const prof = parseProjectProfile(p.profile);
  const keySignals = prof?.keySignals ?? [];
  const profileText = keySignals.join(" \n ");

  // v0.8.50.5: 猎头 SOP 职位分析 (最高优先级输入)
  const brief = parseJobBrief(p.jobBrief);
  const briefSkills = splitLines(brief.professionalSkills);
  const briefBonus = splitLines(brief.bonusPoints);
  const briefHard = jobBriefHardRequirements(brief);
  const hasBriefSkills = briefSkills.length > 0;

  const text = [p.title, p.jdText, p.jobFunction, p.industry, profileText]
    .filter(Boolean)
    .join(" \n ");
  const hits = detectTracks([text]);
  const top = hits[0] ?? null;
  const notes: string[] = [];

  if (keySignals.length > 0) {
    notes.push(`赛道与技能参考了项目画像的 ${keySignals.length} 条关键信号`);
  }
  if (briefHard.length) {
    notes.push(`硬性条件（需人工核对）: ${briefHard.join("；")}`);
  }

  // ---- 必备项: 先看 JD 里真的写了什么 ----
  // key_signals 是 AI 从 JD 里提炼的职责, 质量高于原始 JD 文本 ⇒ 一起参与技能抽取
  const jdOnly = [p.jdText, p.jobFunction, profileText].filter(Boolean).join(" \n ");
  const jdSkills = skillsMentionedIn(jdOnly);
  let mustSkills: string[] = [];
  let niceSkills: string[] = briefBonus;

  if (hasBriefSkills) {
    // 职位分析里的专业技能就是必备项: 顾问确认过的口径优先于词表猜测
    mustSkills = [...briefSkills, ...jdSkills.filter((s) => !briefSkills.includes(s))].slice(0, 8);
    // 2026-12-18: 原来这里 fixed 写 briefSkills.length, 但上面还把 JD 补充技能并进了 mustSkills
    //   ⇒ 页面出现「必备项取自职位分析(7 项)」却「命中 8/8」的口径矛盾。按最终 mustSkills 报数。
    const fromBrief = Math.min(briefSkills.length, mustSkills.length);
    const fromJd = mustSkills.length - fromBrief;
    notes.push(
      fromJd > 0
        ? `必备项取自猎头 SOP 职位分析（${fromBrief} 项）+ JD 补充 ${fromJd} 项，共 ${mustSkills.length} 项`
        : `必备项取自猎头 SOP 职位分析（${fromBrief} 项）`
    );
  } else if (top) {
    const track = getTrack(top.trackId);
    const laneDef = top.lane ? track.lanes?.find((l) => l.id === top.lane!.id) : undefined;
    niceSkills = [...briefBonus, ...track.skills.filter((s) => s.tier === "bonus").map((s) => s.name)];

    if (jdSkills.length >= 2) {
      // JD 提到的技能优先, 只保留属于本赛道的 (JD 里出现"项目管理"这类词不该当技术必备项)
      const trackSkillNames = new Set(track.skills.map((s) => s.name));
      const own = jdSkills.filter((s) => trackSkillNames.has(s));
      mustSkills = own.length >= 2 ? own : jdSkills;
      notes.push(`必备项取自 JD 与岗位画像明确提到的 ${mustSkills.length} 项技能`);
    } else {
      mustSkills = laneDef ? [...laneDef.core] : track.skills.filter((s) => s.tier === "core").map((s) => s.name);
      notes.push(
        `JD 与岗位画像都未提具体技能, 必备项退回「${track.label}${laneDef ? "/" + laneDef.label : ""}」赛道通用核心技能, 判别力有限`
      );
    }
  } else {
    notes.push("岗位文本无法判定赛道, 岗位适配结果仅供参考");
  }
  mustSkills = mustSkills.slice(0, 8);
  niceSkills = Array.from(new Set(niceSkills)).filter((x) => !mustSkills.includes(x)).slice(0, 8);

  // 信息量提示: 少于 40 字的 JD 基本等于没写
  const jdLen = String(p.jdText || "").replace(/\s+/g, "").length;
  if (jdLen > 0 && jdLen < 40) {
    notes.push(`JD 仅 ${jdLen} 字, 要求派生偏粗略, 建议补充职责与必备项后再评估`);
  } else if (jdLen === 0) {
    notes.push("岗位未填 JD, 仅按岗位名推断要求");
  }

  // 年限: SOP 职位分析 > JD 里"3年以上/5-8年"的第一个数字 > 画像 hard_constraints
  let minYears: number | undefined;
  if (brief.experienceYears) {
    const n = firstNumber(brief.experienceYears);
    if (n !== null && n >= 1 && n <= 30) {
      minYears = n;
      notes.push(`年限门槛取自职位分析（${brief.experienceYears}）`);
    }
  }
  if (minYears === undefined) {
    const ym = text.match(/(\d{1,2})\s*年(?:以上|及以上)?/);
    if (ym) {
      const n = Number(ym[1]);
      if (n >= 1 && n <= 30) minYears = n;
    }
  }
  // 2026-12-14: JD 里没写年限时, 用画像的 hard_constraints.years_min 补
  // (画像就是从 JD 提炼的, 它写进 hard_constraints 通常比正则更可靠)
  if (minYears === undefined && prof?.yearsMin != null && prof.yearsMin >= 1) {
    minYears = Math.min(30, Math.round(prof.yearsMin));
    notes.push(`年限门槛取自项目画像 hard_constraints (${minYears} 年以上)`);
  }

  // 管理规模: 职位分析的「下属人数」> "带 10-20 人团队" / "5 人以上团队"
  let minTeamSize: number | undefined;
  if (brief.subordinates) {
    const n = firstNumber(brief.subordinates);
    if (n !== null && n >= 2 && n <= 200) {
      minTeamSize = n;
      notes.push(`管理规模门槛取自职位分析（${brief.subordinates}）`);
    }
  }
  if (minTeamSize === undefined) {
    const tm = text.match(/(?:带|管理|带领)\s*(\d{1,3})(?:\s*[-~至到]\s*\d{1,3})?\s*人/) || text.match(/(\d{1,3})\s*人(?:以上)?(?:技术)?团队/);
    if (tm) {
      const n = Number(tm[1]);
      if (n >= 2 && n <= 200) minTeamSize = n;
    }
  }

  // 学历门槛: 职位分析的 educationMin 优先, 再退回 JD 文本
  let educationMin: EducationLevel | undefined;
  const briefEdu = normalizeEducation(brief.educationMin);
  if (briefEdu) {
    educationMin = briefEdu;
    notes.push(`学历门槛取自职位分析（${brief.educationMin}）`);
  } else if (/博士/.test(text)) educationMin = "博士";
  else if (/硕士|研究生/.test(text)) educationMin = "硕士";
  else if (/本科/.test(text)) educationMin = "本科";
  else if (/大专|专科/.test(text)) educationMin = "大专";

  const domains = detectDomains(jdOnly);
  if (domains.length) notes.push(`JD 明确要求 ${domains.map(domainLabel).join("/")} 领域经验, 已纳入校验`);

  // 工作地点: 职位分析的 workLocation 优先 (可多个), 否则用项目城市
  const briefLocs = brief.workLocation
    ? splitList(brief.workLocation.replace(/\//g, "、")).map((x) => x.replace(/市$/, "")).filter(Boolean)
    : [];
  const locations = briefLocs.length ? briefLocs : p.city ? [p.city] : undefined;

  return {
    title: p.title,
    mustSkills,
    domains: domains.length ? domains : undefined,
    niceSkills: niceSkills.length ? niceSkills : undefined,
    minYears,
    minTeamSize,
    // 有 SOP 必备项时不再用技术赛道卡人 (非技术岗位按词表猜赛道必然猜偏)
    tracks: hasBriefSkills ? undefined : top ? [top.trackId] : undefined,
    educationMin,
    locations,
    salaryMaxWan: toWan(p.salaryMax),
    hardRequirements: briefHard.length ? briefHard : undefined,
    notes,
  };
}

/**
 * 从一段 JD 文本里找出"被提到过的技能", 返回规范名 (按首次出现位置排序)。
 *
 * 扫全部赛道的技能词表 (含别名), 因为一份 JD 可能横跨多赛道 (如"AI 芯片验证"同时涉及
 * 半导体与 AI)。走别名展开, 否则 JD 写 "K8s" 就匹配不上规范名「容器/编排」。
 */
function skillsMentionedIn(jdText: string): string[] {
  const raw = String(jdText || "");
  if (raw.trim().length === 0) return [];
  const hay = normalize(raw);
  const found: { name: string; at: number }[] = [];
  const seen = new Set<string>();
  for (const track of TRACKS) {
    for (const skill of track.skills) {
      if (seen.has(skill.name)) continue;
      const terms = expandSkillTerm(skill.name);
      let at = -1;
      for (const t of terms) {
        if (!matchToken(hay, t)) continue;
        const idx = hay.indexOf(normalize(t));
        if (idx >= 0 && (at < 0 || idx < at)) at = idx;
      }
      if (at >= 0) {
        seen.add(skill.name);
        found.push({ name: skill.name, at });
      }
    }
  }
  return found.sort((a, b) => a.at - b.at).map((x) => x.name);
}
