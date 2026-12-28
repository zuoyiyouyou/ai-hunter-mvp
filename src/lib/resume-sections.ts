/**
 * 简历解析结果 → 三张子表 (WorkExperience / ProjectExperience / Education)
 *
 * 为什么要有这个模块 (2026-11-28):
 *
 *   查生产代码发现一个致命断链 —— 自动导入只写 Candidate 主表的 JSON 字段
 *   (workExperiences / projectExperiences / education 三个字符串), **从不写三张子表**;
 *   唯一会写子表的地方是手工编辑弹窗的 POST /api/admin/candidates/[id]/resume-sections。
 *
 *   而四维人才画像是从**子表**读数据的 (见 advisor/candidates/[id]/page.tsx 的 getTalentProfile:
 *   prisma.education.findMany / workExperience.findMany / projectExperience.findMany)。
 *
 *   也就是说: 简历解析得再好, 教育/工作/项目三个维度的输入在自动导入链路里永远是空数组 ——
 *   基础维度的学位/院校、专业维度的项目实操、成长维度的晋升斜率全部算不出来。
 *   生产库实测三张子表 0 行, 与这个结论一致。
 *
 *   所以这里补上这一跳: 解析完 → 一次性把三段结构写进子表。
 *   写入语义与手工编辑一致 (删旧行 + 按数组顺序重建), 保证不会重复累积。
 */

/** 与 Prisma 模型对齐的行结构 (只放本模块会写的字段) */
export interface WorkRow {
  order: number;
  company: string;
  position: string | null;
  startDate: string | null;
  endDate: string | null;
  isCurrent: boolean;
  description: string | null;
  achievements: string | null;
  source: string;
  aiExtracted: boolean;
}

export interface ProjectRow {
  order: number;
  name: string;
  role: string | null;
  startDate: string | null;
  endDate: string | null;
  isCurrent: boolean;
  description: string | null;
  achievements: string | null;
  techStack: string | null;
  /**
   * 项目团队规模 (2026-11-29 第八轮补)。
   *
   * ProjectExperience.teamSize 这一列一直存在, 但映射从没写过 —— 于是
   * 人才画像的"团队管理""技术深度"里那两个读 teamSize 的分支永远是 0,
   * 全库项目经历 teamSize 填充率 0%。
   * 模型其实有能力给 (work 那侧 prompt 早就要求了 team_size_managed), 只是没人接。
   */
  teamSize: number | null;
  source: string;
  aiExtracted: boolean;
}

export interface EducationRow {
  order: number;
  school: string;
  degree: string | null;
  major: string | null;
  schoolTier: string | null;
  endDate: string | null;
  source: string;
  aiExtracted: boolean;
}

export interface SectionRows {
  works: WorkRow[];
  projects: ProjectRow[];
  educations: EducationRow[];
}

const str = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
};

/** 数组字段统一拍平成文本 (审计侧用 txt() 读, 存 JSON 串会把括号引号也读进去) */
const joinText = (v: unknown, sep = "\n"): string | null => {
  if (Array.isArray(v)) {
    const parts = v.map((x) => str(x)).filter(Boolean) as string[];
    return parts.length ? parts.join(sep) : null;
  }
  return str(v);
};

/**
 * 按候选键名取值, 返回第一个非空字符串 (2026-11-30 第二十一轮)。
 *
 * 为什么需要: 解析 prompt 里明确写的是 `position` / `start_date` / `end_date`
 * (见 resume-parser.ts:186、llm.ts:346), 但实测模型经常自作主张返回
 * `title` / `start` / `end` —— 这是「职位」的常见英文叫法, 模型按自己的先验走了。
 *
 * 后果不是"解析失败", 而是**静默半失败**: 公司名抽到了, 所以子表里有行、
 * 看着像成功; 职位和起止时间却是 null。而画像的「从业年限」「平均司龄」
 * 「晋升斜率」「晋升速度」四个子指标全靠 startDate/endDate, 于是集体判为缺失,
 * 「行业连续性」拿 w.position 去匹配赛道也匹配不到 —— 数据在库里, 却用不上。
 *
 * 解法不是去求模型守 schema (求不动), 而是在唯一的映射出口做容错:
 * 不管上游写成哪种叫法, 这里都收敛到同一套列。
 */
const pickStr = (obj: any, ...keys: string[]): string | null => {
  for (const k of keys) {
    const v = str(obj?.[k]);
    if (v) return v;
  }
  return null;
};

/** 起止时间的候选键 (snake_case 是 prompt 口径, 其余是实测模型的口径) */
const START_KEYS = ["start_date", "startDate", "start", "from", "begin", "beginDate"];
const END_KEYS = ["end_date", "endDate", "end", "to", "finish", "finishDate"];

/** 结束时间缺失 / "至今" / "present" 视为在职 */
export function isOngoingEnd(end: unknown): boolean {
  const s = str(end);
  if (!s) return true;
  return /至今|今|present|now|current/i.test(s);
}

/**
 * 正整数收口 (团队规模用)。"10人" / "10 人" / "10" 都收成 10; 0 或非法返回 null。
 * 为什么不用 Number(): 模型常返回 "5-10人" 这种区间 —— Number 得 NaN, 也算不了平均数,
 * 取区间下限比丢成 null 更有用。
 */
function toPositiveInt(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? Math.round(v) : null;
  const s = String(v).trim();
  const m = s.match(/\d+/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseJsonArray(raw: unknown): any[] {
  if (Array.isArray(raw)) return raw;
  try {
    const v = JSON.parse(String(raw ?? "[]"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * 自由文本形态的教育经历兜底 (2026-11-29 第十二轮)。
 *
 * 格式普查发现库里存在 `education = "清华大学 本科"` 这种早期手工录入形态。
 * `parseJsonArray` 解不出数组 → 教育子表一条都没有 → 画像的「学历层次」「院校层次」
 * 两个子指标对这个候选人恒为"数据不足", 而其实学历信息就在那一列里。
 *
 * 自由文本不做过度解析: 学校名抽不到就整段当学校名, 学位/毕业年份抽不到就留空 ——
 * 宁可少填, 不要瞎猜 (子表的 school 是必填, 其它都可空)。
 */
function educationFromFreeText(text: string, source: string): EducationRow[] {
  const out: EducationRow[] = [];
  for (const seg of text.split(/[;；\n]/)) {
    const t = seg.trim();
    if (!t) continue;
    const schoolMatch = t.match(/^([^\s,，;；]{2,40}?(?:大学|学院|学校|University|College|Institute))/i);
    const school = (schoolMatch ? schoolMatch[1] : t.split(/\s+/)[0]).slice(0, 60);
    if (!school) continue;
    const degreeMatch = t.match(/博士|硕士|研究生|本科|学士|大专|专科|MBA|EMBA|高中|中专/);
    const yearMatch = t.match(/(19|20)\d{2}/);
    out.push({
      order: out.length,
      school,
      degree: degreeMatch ? degreeMatch[0] : null,
      major: null,
      schoolTier: null,
      endDate: yearMatch ? yearMatch[0] : null,
      source,
      // 不是 AI 结构化抽出来的, 标记为 false, 便于后续区分证据强度
      aiExtracted: false,
    });
  }
  return out;
}

export interface ParsedSectionsInput {
  workExperiences?: unknown;      // JSON 字符串或数组
  projectExperiences?: unknown;
  education?: unknown;
  source?: string;                // 来源标记, 默认 "resume-parse"
}

/**
 * 把解析结果映射成三张子表的行。
 *
 * 缺必填字段 (公司名 / 项目名 / 学校名) 的行直接丢弃 —— 子表这三列是必填,
 * 塞空串进库既过不了约束, 也会让后面的审计把"空行"当成真实经历。
 */
export function toSectionRows(parsed: ParsedSectionsInput): SectionRows {
  const source = parsed.source || "resume-parse";

  const works: WorkRow[] = [];
  for (const w of parseJsonArray(parsed.workExperiences)) {
    const company = pickStr(w, "company", "company_name", "companyName", "employer");
    if (!company) continue;
    const endDate = pickStr(w, ...END_KEYS);
    works.push({
      order: works.length,
      company,
      // 模型实测最常返回 title —— 仅次于 position 的第二个高频叫法
      position: pickStr(w, "position", "title", "job_title", "jobTitle", "rank"),
      startDate: pickStr(w, ...START_KEYS),
      endDate,
      isCurrent: isOngoingEnd(endDate),
      description: pickStr(w, "description", "duty", "responsibilities", "summary"),
      achievements: joinText(w?.achievements ?? w?.achievement),
      source,
      aiExtracted: true,
    });
  }

  const projects: ProjectRow[] = [];
  for (const p of parseJsonArray(parsed.projectExperiences)) {
    const name = pickStr(p, "name", "project_name", "projectName", "title");
    if (!name) continue;
    const endDate = pickStr(p, ...END_KEYS);
    projects.push({
      order: projects.length,
      name,
      role: pickStr(p, "role", "position", "duty"),
      startDate: pickStr(p, ...START_KEYS),
      endDate,
      isCurrent: isOngoingEnd(endDate),
      description: pickStr(p, "description", "summary"),
      achievements: joinText(p?.achievements ?? p?.achievement),
      techStack: joinText(p?.tech_stack ?? p?.techStack ?? p?.technology ?? p?.technologies, ","),
      // 三个可能的写法都接: 新 schema 的 team_size / 驼峰 / work 那侧的 team_size_managed
      teamSize: toPositiveInt(p?.team_size ?? p?.teamSize ?? p?.team_size_managed ?? p?.teamSizeManaged),
      source,
      aiExtracted: true,
    });
  }

  const educations: EducationRow[] = [];
  for (const e of parseJsonArray(parsed.education)) {
    const school = pickStr(e, "school", "school_name", "schoolName", "university", "college");
    if (!school) continue;
    const gradYear = e?.graduation_year ?? e?.graduationYear ?? e?.graduate_year ?? e?.end_year;
    educations.push({
      order: educations.length,
      school,
      degree: pickStr(e, "degree", "education_degree", "qualification"),
      major: pickStr(e, "major", "field", "discipline", "subject"),
      schoolTier: pickStr(e, "school_tier", "schoolTier", "tier"),
      // 解析只给毕业年份, 子表用 endDate 承载
      endDate: pickStr(e, ...END_KEYS) || (gradYear ? String(gradYear) : null),
      source,
      aiExtracted: true,
    });
  }

  // 自由文本兜底: 结构化解析一条都没解出来时, 才尝试按文本抽
  if (educations.length === 0 && typeof parsed.education === "string") {
    const raw = parsed.education.trim();
    if (raw && !raw.startsWith("[") && !raw.startsWith("{")) {
      educations.push(...educationFromFreeText(raw, source));
    }
  }

  return { works, projects, educations };
}

/**
 * 输入里是否真的有内容 (2026-11-30 第二十一轮)。
 *
 * 用来区分两种"子表 0 行":
 *   - 本来就没有 (简历里没写工作经历) → 正常, 不该告警
 *   - 有内容但映射后 0 行 (字段名不认 / 必填全丢) → **断链**, 必须告警
 *
 * 第二十轮的别名 bug 就属于后者, 而且它是静默的: 公司名抽到了就有一行,
 * 看着像成功; 全抽不到时才有 0 行, 而那时连日志都不打。
 */
export function hasSectionInput(parsed: ParsedSectionsInput): boolean {
  const nonEmpty = (v: unknown): boolean => {
    if (v === null || v === undefined) return false;
    if (Array.isArray(v)) return v.length > 0;
    const s = String(v).trim();
    if (!s || s === "[]" || s === "{}" || s === "null") return false;
    return true; // 自由文本形态 (如 education="清华大学 本科") 也算有内容
  };
  return nonEmpty(parsed.workExperiences) || nonEmpty(parsed.projectExperiences) || nonEmpty(parsed.education);
}

/**
 * 写入三张子表 (删除旧行 + 按顺序重建, 与手工编辑接口同语义)。
 *
 * 放在事务里: 中途失败时不能留下"工作经历删了但项目没写"的半截状态。
 * 用 any 接 prisma 是为了不把生成的 client 类型拖进单测 (本模块的核心逻辑
 * toSectionRows 是不依赖 prisma 的纯函数, 可以单独测)。
 */
export async function syncResumeSections(
  prisma: any,
  candidateId: string,
  parsed: ParsedSectionsInput
): Promise<{ works: number; projects: number; educations: number }> {
  const rows = toSectionRows(parsed);

  await prisma.$transaction(async (tx: any) => {
    if (rows.works.length > 0) {
      await tx.workExperience.deleteMany({ where: { candidateId } });
      for (const r of rows.works) {
        await tx.workExperience.create({ data: { ...r, candidateId } });
      }
    }
    if (rows.projects.length > 0) {
      await tx.projectExperience.deleteMany({ where: { candidateId } });
      for (const r of rows.projects) {
        await tx.projectExperience.create({ data: { ...r, candidateId } });
      }
    }
    if (rows.educations.length > 0) {
      await tx.education.deleteMany({ where: { candidateId } });
      for (const r of rows.educations) {
        await tx.education.create({ data: { ...r, candidateId } });
      }
    }
  });

  return {
    works: rows.works.length,
    projects: rows.projects.length,
    educations: rows.educations.length,
  };
}
