// 候选人入库字段归一 (2026-11-29 第八轮)
//
// 单独成模块的原因: 这里曾是**一个整批丢数据的坑**, 必须有单测钉住。
//
// 事故: `/api/extension/ingest` 的 createCandidate 把
//   techStack / projectExperiences / managementExp / industryExp / companyTierHistory /
//   businessFocus / softSkillsSignals / potentialSignals / careerTimeline / careerGaps
// 十来个字段**硬编码成 null 或 ""**。而"拖拽导入简历"走的正是
//   /api/resume/parse (抽 30 字段) → 用户确认 → /api/extension/ingest (create)
// 于是解析器抽出来的项目经历、技术栈、管理经验、行业经验在最后一步被整批丢弃。
//
// 直接后果 (此前都被错误归因成"模型抽不出来""候选人没写"):
//   - 全库只有 1 条项目经历
//   - Candidate.techStack 只有 9% 有值
//   - 四维画像大面积"数据不足" (学历/项目/管理经验三块根本没进库)
//
// 一半的坑在服务端, 另一半在前端: ImportResumeCard 提交时也是逐字段挑,
// 挑漏的一样传不到。两边都要"整体透传 + 统一归一"。

/** 多值字段: 数组 → 逗号串; 字符串原样 (可能已是逗号串或 JSON 串); 其它 → "" */
export function multiValue(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Array.isArray(v)) return v.filter(Boolean).map((x) => String(x)).join(",");
  if (typeof v === "string") return v;
  return "";
}

/** JSON 字段: 对象/数组 → JSON 串; 字符串原样; 其它 → "" */
export function jsonValue(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v);
  } catch {
    return "";
  }
}

/**
 * 落库用的"简历原文"。
 *
 * 原来无条件把候选人对象序列化成 JSON 当原文, 结构化字段没覆盖到的简历内容
 * (项目背景、职责长段落) 就这样丢了 —— 人才画像的"可溯源项目"正是拿原文核对项目名,
 * 原文不全这项校验就失真。优先用调用方给的原文, 都没有才退回序列化。
 */
export function resumeTextFor(c: Record<string, any>): string {
  const fromParsed = typeof c.rawResumeText === "string" ? c.rawResumeText.trim() : "";
  if (fromParsed) return fromParsed;
  const fromRaw = typeof c.rawText === "string" ? c.rawText.trim() : "";
  if (fromRaw) return fromRaw;
  try {
    return JSON.stringify(c);
  } catch {
    return "";
  }
}

/** 技能: 数组或字符串都收成逗号串 */
export function skillsToString(skills: unknown): string {
  return multiValue(skills);
}

// ============== 读侧: 同一列历史上有多种写法, 读取必须都认 ==============

/**
 * 把"多值列"还原成字符串数组。
 *
 * 为什么需要一个统一解码器: `Candidate.skills` 这一列在库里有**五种**写法 ——
 *
 *   | 来源                        | 落库形态                          | 库里实测 |
 *   | --------------------------- | --------------------------------- | -------- |
 *   | 早期 seed / 扩展采集         | JSON 数组串 `["Java","Go"]`       | 23 人    |
 *   | 现在所有 import/ingest 路径   | 逗号串 `Java,Go`                  | 1 人 + 今后全部 |
 *   | admin 手工新建               | 字面量 `"[]"`                     | —        |
 *   | 早期手工录入                 | 斜杠串 `Java/K8s/微服务`          | 4 人     |
 *   | 无技能                       | 空串                             | 6 人     |
 *
 * 结果就是每个读取点各按一种假设去解:
 *   - `JSON.parse(c.skills)` 遇到逗号串/空串直接抛 → 搜索接口 500
 *   - `decodeArr()` 遇到逗号串 catch 成 `[]` → 候选人被当成"没有任何技能", 岗位适配静默失分
 *   - `skills.split(",")` 遇到 JSON 串 → 页面上显示成 `["Java"` 这种带引号方括号的标签
 *
 * 三种假设各自都对一部分数据、错另一部分。所以不能各自打补丁, 只能收敛到一个函数。
 *
 * 分隔符包含 `/`: 早期手工录入习惯写 `React/TypeScript`。副作用是 `C/C++` 会拆成
 * `C` 与 `C++` 两项 —— 在"技能是否命中"的语义下不影响判断, 展示上也能接受, 故不特殊处理。
 */
export function parseStringList(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  if (Array.isArray(v)) {
    return v.map((x) => String(x ?? "").trim()).filter(Boolean);
  }
  // 纯对象形态 (2026-11-29 第十二轮): 格式普查在库里查到 techStack 存成了
  //   {"Go":{"level":"expert","years":4},"Java":{"level":"proficient","years":8}}
  // 这是早期某个扩展版本写的"技能+熟练度"结构。按分隔符切会切出
  // `{"Go":{"level":"expert"` 这种碎片, 比不解析更糟。
  // 对象一律取**键名**当列表项 (技能名就是键), 值里的熟练度/年限不做猜测。
  if (typeof v === "object") {
    return Object.keys(v as Record<string, unknown>)
      .map((k) => String(k).trim())
      .filter(Boolean);
  }
  const text = String(v).trim();
  if (!text) return [];
  // JSON 数组串 (含历史上被写成字面量 "[]" 的情况)
  if (text.startsWith("[")) {
    try {
      const arr = JSON.parse(text);
      if (Array.isArray(arr)) return arr.map((x) => String(x ?? "").trim()).filter(Boolean);
    } catch {
      // 不是合法 JSON, 落回分隔符切分 (e.g. "[急招] Java,Go")
    }
  }
  // JSON 对象串 (库里 techStack 的另一种落库形态)
  if (text.startsWith("{")) {
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        return Object.keys(obj).map((k) => k.trim()).filter(Boolean);
      }
    } catch {
      // 落到分隔符切分
    }
  }
  return text
    // 分隔符含换行: 自由文本列表常是每行一项 (画像里原来的 toList 也这么切)
    .split(/[,，、;；|/\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 工作经历: 数组 → JSON 串; 字符串原样; 其它 → null */
export function workExpToString(workExp: unknown): string | null {
  if (!workExp) return null;
  if (Array.isArray(workExp)) return JSON.stringify(workExp);
  if (typeof workExp === "string") return workExp;
  return null;
}

/**
 * 解析产物里"富字段"的统一落库口径。
 *
 * 可空列 (techStack / projectExperiences / managementExp / careerTimeline / careerGaps)
 * 空值给 null; 必填 String 列 (industryExp 等 6 个) 空值给 "" —— 否则 prisma 会报约束错误。
 */
export function richFields(c: Record<string, any>) {
  const nullable = (s: string) => (s ? s : null);
  return {
    techStack: nullable(multiValue(c.techStack)),
    projectExperiences: nullable(jsonValue(c.projectExperiences)),
    managementExp: nullable(jsonValue(c.managementExp)),
    careerTimeline: nullable(jsonValue(c.careerTimeline)),
    careerGaps: nullable(jsonValue(c.careerGaps)),
    industryExp: jsonValue(c.industryExp),
    companyTierHistory: jsonValue(c.companyTierHistory),
    businessFocus: jsonValue(c.businessFocus),
    softSkillsSignals: jsonValue(c.softSkillsSignals),
    potentialSignals: jsonValue(c.potentialSignals),
    redFlagSignals: jsonValue(c.redFlagSignals),
  };
}

/**
 * 数值归一: 接受 number, 也接受 "30-50K" / "15000-20000" 这类字符串 (取最大数当上限)。
 * 解析不出来给 undefined —— 不写 0, 因为 0 会被下游当成"期望薪资 0 万"。
 */
export function numValue(v: unknown): number | undefined {
  if (v === null || v === undefined || v === "") return undefined;
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  const nums = String(v).match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length === 0) return undefined;
  const max = Math.max(...nums.map((n) => parseFloat(n)));
  return Number.isNaN(max) ? undefined : max;
}

/**
 * 解析产物 → Candidate 可写列。
 *
 * 这是**入库字段清单的唯一一份定义**。原来 `/api/extension/ingest` 手写一份、
 * `candidate-importer.ts` 又手写一份, 两份都漏了字段, 而且漏的是不同的字段 ——
 * 修好一条链路, 另一条照旧丢数据。
 *
 * 不含 name / email / phone: 这三个在入库前要做归一 (trim + email 小写) 和查重,
 * 由调用方显式传, 避免这里的处理覆盖掉查重用的规整值。
 *
 * 也不含 workspace / owner 关联与 rawResumeText / sourceUrl / status。
 */
export function candidateFieldsFromParsed(p: Record<string, any>) {
  return {
    gender: p.gender || undefined,
    age: numValue(p.age),
    location: p.location || undefined,
    currentCompany: p.currentCompany || undefined,
    currentPosition: p.currentPosition || undefined,
    currentLevel: p.currentLevel || undefined,
    currentSalary: numValue(p.currentSalary),
    expectedSalary: numValue(p.expectedSalary),
    totalWorkYears: numValue(p.totalWorkYears),
    // 必填 String 列
    skills: multiValue(p.skills),
    languages: multiValue(p.languages),
    certifications: multiValue(p.certifications),
    // 三段经历的 JSON 列 (schema 标 deprecated, 仍保留给老 API 读;
    // 人才画像一律走三张子表, 见 syncResumeSections)
    //
    // education 这里用 jsonValue 而不是 ||: 浏览器扩展/前端有时直接传数组,
    // 直接写进 String 列 prisma 会报错, 序列化一下才安全 (传字符串时原样返回)。
    workExperiences: workExpToString(p.workExperiences),
    education: jsonValue(p.education) || null,
    ...richFields(p),
  };
}

/**
 * 覆盖更新 (mode=update) 的写库数据 (2026-12-18)。
 *
 * 起因: 批量导入查重命中的行, 维护者希望能「用最新简历覆盖旧档案」。
 *   - 字段清单跟创建统一走 candidateFieldsFromParsed。原来 update 分支手写一份, 漏了
 *     gender / languages / certifications, 且 totalWorkYears 只认 years 别名 ⇒ 批量解析
 *     出的 totalWorkYears 一覆盖就被写成 null, 富字段也各漏各的。
 *   - 覆盖前把旧 rawResumeText 归档进 rawResumeHistory, 旧简历仍可追溯。
 */
export function buildOverwriteData(
  candidate: Record<string, any>,
  existing: {
    email?: string | null;
    phone?: string | null;
    rawResumeText?: string | null;
    rawResumeHistory?: string | null;
    sourceUrl?: string | null;
  } | null,
): { data: Record<string, any>; archived: boolean } {
  const normalized = {
    ...candidate,
    currentPosition: candidate.currentPosition ?? candidate.expectedPosition,
    totalWorkYears: candidate.totalWorkYears ?? candidate.years,
    workExperiences: candidate.workExperiences ?? candidate.workExperience,
  };
  const nextRaw = resumeTextFor(candidate);
  const data: Record<string, any> = {
    name: candidate.name,
    // 新简历没写邮箱/手机时别把旧联系方式清掉 (覆盖的是简历内容, 不是联系人资料)
    email: candidate.email || existing?.email || null,
    phone: candidate.phone || existing?.phone || null,
    sourceUrl: candidate.rawUrl || existing?.sourceUrl || null,
    rawResumeText: nextRaw,
    ...candidateFieldsFromParsed(normalized),
    dedupedAt: new Date(),
  };

  const prevRaw = (existing?.rawResumeText || "").trim();
  let archived = false;
  // 旧原文只在"有旧内容且跟新内容不同"时归档, 否则重复点覆盖会堆一串相同快照
  if (prevRaw && prevRaw !== (nextRaw || "").trim()) {
    let hist: any[] = [];
    try {
      const parsed = existing?.rawResumeHistory ? JSON.parse(existing.rawResumeHistory) : [];
      if (Array.isArray(parsed)) hist = parsed;
    } catch {
      hist = [];
    }
    hist.push({
      capturedAt: new Date().toISOString(),
      rawText: existing?.rawResumeText,
      source: existing?.sourceUrl || "previous_ingest",
      note: "被最新简历覆盖 (overwrite)",
    });
    data.rawResumeHistory = JSON.stringify(hist);
    archived = true;
  }
  return { data, archived };
}
