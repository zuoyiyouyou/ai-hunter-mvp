/**
 * 简历解析结果的后处理: 可用性判定 + 字段互相校验。
 *
 * 单独成模块的原因和 resume-parse-budget.ts 一样 —— 这里的规则全是"踩过才知道"的，
 * 必须能被单测钉住；而 resume-parser.ts 会拖进 prisma / llm，测试环境跑不起来。
 *
 * 两件事:
 *
 * 1) 可用性判定 (isUsableParseResult)
 *    事故 (2026-11-28, 孙源): 原判定是"name/email/phone 三项全空 → 丢弃整份结果"。
 *    这份简历 3466 字, 模型返回 filled=18, current_company/current_position/
 *    total_work_years/work_experiences/education/skills **全部有值**,
 *    只是姓名没抽出来, 于是整份结果被丢掉, 候选人以空 schema 入库。
 *    一个字段的空缺不该让一个人彻底消失。改成: 只有"身份三项空 且 结构化证据也不足"
 *    才判无效 —— 原来要防的是"模型答非所问/返回空壳", 不是"漏一个姓名"。
 *
 * 2) 现公司回填 (reconcileCurrentCompany)
 *    事故同上批次: currentCompany 判错 6/46, 其中 **5 份是 null**, 而这 5 份的
 *    work_experiences[0].company 全是对的。模型能给出工作经历, 却没填"现公司"这一个
 *    汇总字段。这是纯机械推导, 不该指望模型每次都对 —— 由代码补。
 *    实测这条回填 40/46 → 45/46, 无一处误伤 (只在 null 时动手, 绝不覆盖已有值)。
 */

import { detectSkillTokens, expandSkillTerm } from "./tech-taxonomy";

/** 结构化证据字段: 这几个有值, 说明模型确实读懂了简历, 只是可能漏了某个字段 */
export const EVIDENCE_KEYS = [
  "current_company",
  "current_position",
  "total_work_years",
  "work_experiences",
  "education",
  "skills",
] as const;

/** 证据字段至少有这么多个, 才认为"模型确实在读这份简历" */
export const MIN_EVIDENCE_FIELDS = 3;

function hasValue(v: unknown): boolean {
  if (v === null || v === undefined || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}

export interface ParseUsability {
  usable: boolean;
  hasIdentity: boolean;
  evidence: number;
  reason: string | null;
}

/**
 * 判定一次 LLM 解析结果是否值得收下。
 *
 * 收下的条件 (任一即可):
 *   - 有身份信息 (name/email/phone 至少一个)
 *   - 结构化证据字段 ≥ 3 个
 * 都不满足才丢 —— 那才是真正"答非所问"的空壳。
 */
export function isUsableParseResult(data: Record<string, unknown> | null | undefined): ParseUsability {
  if (!data || typeof data !== "object") {
    return { usable: false, hasIdentity: false, evidence: 0, reason: "not_an_object" };
  }
  const hasIdentity = hasValue(data.name) || hasValue(data.email) || hasValue(data.phone);
  const evidence = EVIDENCE_KEYS.filter((k) => hasValue(data[k])).length;

  if (hasIdentity) return { usable: true, hasIdentity, evidence, reason: null };
  if (evidence >= MIN_EVIDENCE_FIELDS) {
    // 有结构但没姓名: 收下, 由调用方从文件名/用户输入补
    return { usable: true, hasIdentity, evidence, reason: null };
  }
  return { usable: false, hasIdentity, evidence, reason: "no_identity_and_thin_structure" };
}

// ============== 从文件名兜底姓名 ==============

/**
 * 文件名里不该被当成姓名的词。
 *
 * 猎头上传的文件名五花八门: "孙源-图形引擎开发-5年.pdf"、"张三的简历.pdf"、
 * "【研发架构师】李四 8年.docx"、"王五 简历 最新版.pdf"。要的是人名, 其余全是噪声。
 */
const FILE_NAME_NOISE = [
  "个人简历", "简历", "求职简历", "应聘", "求职", "附件", "预览版", "最新版", "最新",
  "更新", "版本", "副本", "终版", "修改版", "复制", "resume", "cv", "pdf", "docx", "doc",
  "word", "copy", "final", "new", "updated",
  "研发架构师", "架构师", "工程师", "开发工程师", "高级工程师", "技术专家", "技术负责人",
  "产品经理", "项目经理", "算法工程师", "全栈工程师", "后端", "前端", "测试", "运维",
];

/**
 * 判断"姓名"其实只是尊称而不是人名。
 *
 * 事故 (2026-11-28): 32_于江永那份, 模型把 name 抽成了「于先生」。
 * 这种值比 null 更糟 —— null 会走文件名兜底, 「于先生」会被当成真名入库,
 * 后面对不上人、也发不出正确的沟通话术。
 */
export function isPlaceholderName(name: string | null | undefined): boolean {
  const s = String(name ?? "").trim();
  if (!s) return false;
  // 纯尊称
  if (/^(先生|女士|小姐|老师|同学|候选人)$/.test(s)) return true;
  // 单姓 + 尊称 (于先生 / 李女士)
  if (/^[\u4e00-\u9fff]{1,2}(先生|女士|小姐|老师)$/.test(s)) return true;
  return false;
}

/** 不是姓名的常见片段 (岗位职责、状态词) */
const NOT_A_NAME = new Set([
  "先生", "女士", "小姐", "老师", "同学", "候选人", "已离职", "在职", "离职",
  "深圳", "北京", "上海", "广州", "杭州", "成都", "武汉", "南京",
]);

/** 复姓: 剥掉称谓后只剩复姓, 说明拿不到全名 */
const COMPOUND_SURNAMES = new Set([
  "欧阳", "司马", "上官", "诸葛", "东方", "慕容", "皇甫", "尉迟", "公孙", "长孙",
  "宇文", "司徒", "独孤", "南宫", "西门", "夏侯", "轩辕", "令狐", "端木", "呼延",
]);

const CJK_RUN_RE = /^[\u4e00-\u9fff]{2,4}$/;

/**
 * 「姓名: xxx」这类**显式标签行**。
 *
 * 为什么需要 (2026-12-11, 批量导入压测时发现的真缺陷):
 *   原来的正则只认「前 10 行里, 行首 2-4 个汉字 + 分隔符」的版式 (如「张伟 | 男 | 30」),
 *   并且**故意排除**了以「姓名」二字开头的行 —— 于是「姓名: 张三」这个最常见的中文简历
 *   版式反而抽不到名字: 行首先匹配到「姓名」二字, 随即被排除规则挡掉,
 *   真正写在冒号后面的「张三」从头到尾没被读过。
 *   单份录入时 LLM 兜底能救回来, 批量场景下这条正则就是唯一一道保险, 漏了就直接
 *   变成「一行候选人没有名字」→ 顾问没法批量入库 (ingest 缺姓名会 400 missing_name)。
 */
const NAME_LABEL_RE =
  /(?:姓\s*名|名\s*字|(?<![A-Za-z])Name)\s*[:：|｜]\s*([^\n\r|｜\t，,。;；]{1,40})/;

/**
 * 表头/字段名 —— 这些词是「简历里有哪些栏目」, 不是人名。
 *
 * 为什么需要 (2026-12-11): 支持「姓名|孙七|男|30岁」这种竖线表格版式后,
 * 表头行「姓名|性别|年龄|学历」也会命中标签正则, 值取到「性别」。
 * 姓名栏被塞进「性别」比没有姓名更糟 (会当成真人入库), 必须挡掉。
 */
const FIELD_LABEL_WORDS = new Set([
  "姓名", "名字", "性别", "年龄", "年龄岁", "岁", "生日", "出生", "出生日期", "民族", "籍贯",
  "电话", "手机", "手机号", "联系电话", "邮箱", "邮件", "电子邮箱", "微信", "wechat",
  "公司", "单位", "公司名称", "现公司", "职位", "岗位", "职务", "现任职位", "行业",
  "城市", "现居", "现居城市", "所在地", "住址", "期望城市", "期望岗位", "期望薪资",
  "学历", "最高学历", "毕业院校", "学校", "专业", "院校", "学院", "大学",
  "婚否", "婚育", "政治面貌", "籍贯民族", "状态", "求职状态", "到岗时间",
  "自我评价", "技能", "技能特长", "工作经历", "教育经历", "项目经历", "期望",
  "name", "gender", "age", "phone", "email", "city", "address", "school", "major",
]);

/**
 * 从「姓名: 张三」这类显式标签行里取候选人姓名。
 *
 * 只在**前 15 行**里找 —— 简历正文深处出现的「姓名」多半是表格列头或注意事项,
 * 不是这个人的名字。
 *
 * 猜不出就返回 null (宁可空着让人补, 也不能塞错名字)。
 */
export function extractNameFromLabel(text: string | null | undefined): string | null {
  if (!text) return null;
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 15);
  for (const line of lines) {
    const m = line.match(NAME_LABEL_RE);
    if (!m) continue;
    const name = cleanNameValue(m[1]);
    if (name) return name;
  }
  return null;
}

/** 旧版式启发式要排除的行首 (这些是栏目名, 不是人名) */
const OLD_HEURISTIC_EXCLUDE = /^(简历|个人|联系方式|基本信息|求职|姓名|现居|住址)/;

/**
 * 姓名抽取总入口: 显式标签行优先, 退回「行首 2-4 个汉字」启发式。
 *
 * ⚠️ 两条路径都必须过 FIELD_LABEL_WORDS 这道闸。
 *
 * 事故 (2026-12-11, 批量导入压测时发现): 旧启发式只排除了「简历/个人/联系方式/基本信息/
 * 求职/姓名/现居/住址」这几个词, 于是标准中文简历
 *
 *     姓名：李思远
 *     性别：男
 *     年龄：31
 *
 * 被抽出来的**姓名是「性别」** —— 行首匹配到「性别」二字, 后面跟个冒号, 不在排除名单里,
 * 直接当成人名。而且它比抽不到还糟: 抽不到会走 LLM 兜底, 抽错了反而让置信度变高
 * (姓名这项算"填上了"), 于是 **不会触发 LLM**, 错的姓名一路写进库。
 * 那时候界面上会出现一个叫「性别」的候选人。
 *
 * 所以标签路径与启发式路径共用同一个"像不像人名"的判断。
 */
export function extractCandidateName(text: string | null | undefined): string | null {
  if (!text) return null;

  // 1) 显式标签行 (「姓名: 张三」/「Name: John Smith」/「姓名|孙七|男|30岁」)
  const fromLabel = extractNameFromLabel(text);
  if (fromLabel) return fromLabel;

  // 2) 退回旧启发式: 前 10 行里, 行首 2-4 个汉字 + 分隔符 (如「张伟 | 男 | 30」)
  const lines = String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = 0; i < Math.min(10, lines.length); i++) {
    const m = lines[i].match(/^([\u4e00-\u9fa5]{2,4})(?:[|\s,:：]|$)/);
    if (!m) continue;
    if (OLD_HEURISTIC_EXCLUDE.test(m[1])) continue;
    if (FIELD_LABEL_WORDS.has(m[1])) continue;
    if (isPlaceholderName(m[1])) continue;
    return m[1];
  }
  return null;
}

/** 把标签后面的原始值收拾成一个人名 (取不到就 null) */
function cleanNameValue(raw: string): string | null {
  let s = String(raw || "").trim();
  if (!s) return null;
  // 去掉「是/为」这类引导词
  s = s.replace(/^(是|为)\s*/, "");
  // 中文名: 取开头连续的 2-4 个汉字 (「张三 男 28岁」→ 张三; 「张三丰」→ 张三丰)
  const cjk = s.match(/^[\u4e00-\u9fff]{2,4}/);
  if (cjk) {
    if (NOT_A_NAME.has(cjk[0])) return null;
    // 表头/栏目名不是人名 (「姓名|性别|年龄」这种行)
    if (FIELD_LABEL_WORDS.has(cjk[0])) return null;
    // 「于先生」这类尊称不是人名 (见 isPlaceholderName 的注释)
    if (isPlaceholderName(cjk[0])) return null;
    return cjk[0];
  }
  // 西文名: 取最多 3 个词 (「John Michael Smith」→ John Michael Smith)
  if (/^[A-Za-z][A-Za-z.'\- ]*$/.test(s)) {
    const name = s.split(/\s+/).filter(Boolean).slice(0, 3).join(" ");
    if (!name || FIELD_LABEL_WORDS.has(name.toLowerCase())) return null;
    return name.length >= 2 ? name : null;
  }
  return null;
}

/**
 * 从文件名猜测候选人姓名。
 *
 * 为什么需要 (2026-11-28): 有些 PDF 是双栏排版, 姓名在页眉或图形区域, pdf-parse 抽不到。
 * 批次 3 的孙源, 3466 字的简历文本里 <b>一次都没有出现"孙源"两个字</b>, 而
 * candidate-importer 遇到空姓名会直接 skip —— 这个人就彻底不入库了。
 * 猎头场景下文件名几乎总带姓名, 这是最便宜的补救来源。
 *
 * 只做"明确像人名"的判断, 猜不出就返回 null (宁可空着让人补, 也不能塞错名字)。
 */
export function nameFromFileName(fileName: string | null | undefined): string | null {
  if (!fileName) return null;
  let s = String(fileName).trim();
  if (!s) return null;
  // 去扩展名
  s = s.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  // 分隔符统一成空格
  s = s.replace(/[【】\[\]（）()《》_\-.·,，、+&]/g, " ");
  // 去纯数字与日期
  s = s.replace(/\d+年/g, " ").replace(/\b\d+\b/g, " ");

  for (const w of FILE_NAME_NOISE) {
    s = s.replace(new RegExp(w, "gi"), " ");
  }

  const tokens = s.split(/\s+/).filter(Boolean);
  for (const raw of tokens) {
    // "张三的简历" 去掉"简历"后剩"张三的", 结构助词要剥掉
    const t = raw.replace(/[的之]$/, "");
    if (t.length < 2 || !CJK_RUN_RE.test(t)) continue;
    if (NOT_A_NAME.has(t) || COMPOUND_SURNAMES.has(t)) continue;
    // "维护者/李女士": 剥掉称谓后只剩单字就拿不准全名, 宁可返回 null
    const honorific = t.match(/^(.*?)(先生|女士|小姐|老师|同学)$/);
    if (honorific) {
      const core = honorific[1];
      if (core.length >= 2 && !COMPOUND_SURNAMES.has(core)) return core;
      continue;
    }
    if (/^[上下小老]/.test(t)) continue;
    return t;
  }
  return null;
}

// ============== 现公司回填 ==============

const DAY_MS = 86_400_000;
/** 结束日期距今多久以内算"在职" —— 和 talent-profile 的晋升斜率用同一时间窗, 避免口径分叉 */
const ONGOING_WINDOW_DAYS = 62;

/** 机构名归一: 去掉空白/法律后缀/地域与"科技"等虚词, 让「深信服」≈「深信服科技股份有限公司」 */
const ORG_NOISE = /[\s（）()有限公司股份集团科技责任控股信息技术网络技术深圳北京上海广州杭州成都武汉南京]+/g;
export function normalizeOrgName(s: unknown): string {
  return String(s ?? "").replace(ORG_NOISE, "").toLowerCase();
}

/** 两个机构名是否指同一家 (双向包含) */
export function isSameOrg(a: unknown, b: unknown): boolean {
  const x = normalizeOrgName(a);
  const y = normalizeOrgName(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

interface WorkSeg {
  company?: unknown;
  position?: unknown;
  start_date?: unknown;
  end_date?: unknown;
}

function segStartTime(seg: WorkSeg): number {
  const raw = String(seg?.start_date ?? "").trim();
  const t = Date.parse(raw);
  if (Number.isFinite(t)) return t;
  // "2019.04" / "2019-04" / "2019年4月" 这类非标准日期 Date.parse 会返回 NaN。
  // 而简历里的日期**几乎全是**这个格式 —— 不解析的话所有段的时间都算 0,
  // "最近一段"就退化成"文档里第一段", 简历按时间正序写时就选错了。
  const m = raw.match(/^(\d{4})\s*[.\-/年]\s*(\d{1,2})/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, 1).getTime();
  return 0;
}

function segIsOngoing(seg: WorkSeg): boolean {
  const end = seg?.end_date;
  // ⚠️ 结束日期**为空 = 未知**, 不等于"至今" (2026-12-11 修正)。
  //   实习简历常见「2023年11月 XX公司 仓储操作员」这种只写开始时间的写法;
  //   若把"未知"当成"在职", 它会压过时间更晚的段落 (实测: 易彩虹的现公司
  //   从 松筠人力资源管理有限公司 变成 重庆临空技术有限公司)。
  if (end === null || end === undefined || end === "") return false;
  if (/至今|今|present|now|current/i.test(String(end))) return true;
  const t = Date.parse(String(end));
  if (!Number.isFinite(t)) return false;
  return Date.now() - t < ONGOING_WINDOW_DAYS * DAY_MS;
}

/**
 * 取"最近一段"工作经历。
 *
 * 三个坑 (都在 2026-12-11 的真实简历上踩过):
 *   - 不能在整表里直接按 start_date 取最大: 批次 3 的郑继钊最后一段是 2024-11~2025-03
 *     但 company 为空(简历里那段没写公司), 按时间取最大会拿到 null。
 *     → 所以先把**没有公司名**的段滤掉 (named)。
 *   - 也不能只按 start_date 取最大: 2018-至今 的在职段, 和 2020-2022 的短期外包段,
 *     现任显然是前者 (既有测试锁的就是这个口径)。
 *   - 更不能"只挑在职段": 实习简历里「2023年11月 XX公司 仓储操作员」**没写结束时间**
 *     (未知, 不是至今), 若把它当在职, 会压过时间更晚的段落 (实测: 易彩虹的现公司
 *     从 松筠人力资源管理有限公司 变成 重庆临空技术有限公司)。
 *
 * 所以: 先看**开始时间最晚**的那段 —— 它若是"至今/在职"就用它;
 * 否则在**真的在职**段里挑开始时间最晚的; 都没有就用开始时间最晚的。
 */
export function pickLatestWorkSegment(works: WorkSeg[] | null | undefined): WorkSeg | null {
  const named = (works || []).filter((w) => w && String(w.company ?? "").trim() !== "");
  if (named.length === 0) return null;
  const byStart = named.slice().sort((a, b) => segStartTime(b) - segStartTime(a));
  const top = byStart[0];
  // 最新那段确实在职 (结束是"至今"或就在近期) → 用它
  if (segIsOngoing(top)) return top;
  // 否则优先"在职"的那些里, 开始时间最晚的
  const ongoing = byStart.filter(segIsOngoing);
  if (ongoing.length) return ongoing[0];
  // 都没有在职段 → 用开始时间最晚的
  return top;
}

export interface ReconcileResult {
  currentCompany: string | null;
  currentPosition: string | null;
  /** 是否发生了回填, 便于统计命中率 */
  filledCompany: boolean;
  filledPosition: boolean;
}

/**
 * 用工作经历回填 currentCompany / currentPosition。
 *
 * 只在原值为空时动手, **绝不覆盖**模型已经给出的值:
 * 覆盖需要判断"模型是不是填错了", 而"AI智能体助手"这种把项目名当公司的错误
 * 和"工行"vs"中国工商银行"这种简写无法用同一套规则区分, 硬覆盖会误伤。
 */
export function reconcileCurrentRole(
  currentCompany: string | null | undefined,
  currentPosition: string | null | undefined,
  works: WorkSeg[] | null | undefined
): ReconcileResult {
  const latest = pickLatestWorkSegment(works);
  const company = String(currentCompany ?? "").trim();
  const position = String(currentPosition ?? "").trim();
  const latestCompany = latest ? String(latest.company ?? "").trim() : "";
  const latestPosition = latest ? String(latest.position ?? "").trim() : "";

  const filledCompany = !company && !!latestCompany;
  const filledPosition = !position && !!latestPosition;

  return {
    currentCompany: company || latestCompany || null,
    currentPosition: position || latestPosition || null,
    filledCompany,
    filledPosition,
  };
}

// ============== 城市兜底 (2026-11-29) ==============
//
// 起因: 公共池修完地区筛选后发现库里 34 人里 25 人没有城市字段, 地区筛选等于只有 26% 可用。
// 拿批次 3 的 48 份简历对了一遍, 结论分三类:
//   1. 结构化结果里已有 location —— 71%, 不用动
//   2. 原文有明确的「期望城市 / 所在地 / 现居地」标签, 但没抽出来 —— 该修的就是这一类
//   3. 原文只在公司名/工作经历里出现城市 (「深圳市某某科技有限公司」) —— **不能拿来当现居**,
//      这类必须放过, 否则会把"上上家公司在深圳"当成本人所在地
//
// 所以这里只认标签, 不做全文城市扫描。宁少勿错: 城市错了会直接影响岗位适配里的城市维度
// 和地区筛选, 比留空更糟。

/** 城市标签 (按优先级排列: 期望城市 > 现居 > 所在地) */
const CITY_LABELS = [
  "期望城市",
  "期望工作地",
  "期望地点",
  "意向城市",
  "现居地",
  "现居",
  "目前所在地",
  "所在地点",
  "所在城市",
  "所在地",
  "居住地",
  "户口所在地",
];

/**
 * 求职意向 / 意向岗位 —— 当**职位**抽不到时的兜底来源。
 *
 * 为什么需要 (2026-12-11 实测): 应届生/实习生简历里根本没有工作经历,
 * 所以 currentPosition 必然是空的。但这些简历几乎都写了「求职意向: 人力资源」
 * 或「意向岗位: 会计/审计/出纳」—— 对这类人来说, 那就是他们此刻的职位。
 * 12 份实测简历里, 代淋丹 (纯校园经历) 就是靠这一条才把职位填上。
 *
 * 口径与城市兜底一致: **只认标签**, 不做全文扫描 (全文扫会把"岗位职责""培养方向"
 * 这类词当成求职意向)。
 */
const POSITION_INTENT_LABELS = [
  "求职意向",
  "意向岗位",
  "求职岗位",
  "期望职位",
  "应聘职位",
  "目标岗位",
  "求职方向",
];

/**
 * 从简历原文里取「求职意向」作为职位兜底。
 *
 * 取不到就返回 null (宁可空着让人补, 也不能塞错的)。
 */
export function positionFromIntent(text: string | null | undefined): string | null {
  if (!text) return null;
  const raw = String(text);
  // 会被当成"值"的标签词 —— 「求职意向\n意向岗位：行政」这种换行写法,
  // 换行分支会把下一个标签词「意向岗位」当成值收进来。
  const ALL_LABELS = [...POSITION_INTENT_LABELS, ...CITY_LABELS, "意向城市", "期望城市", "期望薪资"];
  for (const label of POSITION_INTENT_LABELS) {
    // 两种写法都要认:
    //   「求职意向：人力资源」  (冒号分隔)
    //   「求职意向\n人力资源」  (换行分隔, 招聘网站导出常见)
    const re = new RegExp(
      `${label}[ \\t\\u3000]*[:：][ \\t\\u3000]*([^\\s:：|｜,，、;；\\n\\r]{1,30})` +
      `|${label}[ \\t\\u3000]*\\n[ \\t\\u3000]*([^\\s:：|｜,，、;；\\n\\r]{1,30})`,
    );
    const m = raw.match(re);
    if (!m) continue;
    let v = String(m[1] || m[2] || "").trim();
    if (!v) continue;
    // 值本身就是另一个标签词 → 这个 label 没取到值, 换下一个 label
    if (ALL_LABELS.includes(v)) continue;
    // ⚠️ 不能用 /^[\d\W]+$/ 判断"纯数字或纯符号" ——
    //   JS 的 \W 包含**所有中文** (\w 只有 ASCII 字母数字下划线),
    //   所以 "人力资源" 会被判成纯符号而丢掉 (踩过)。
    // 正确口径: 必须含至少一个中文或字母。
    if (!/[\u4e00-\u9fa5A-Za-z]/.test(v)) continue;
    // 尾部粘着别的标签 → 切掉 (「行政意向城市」其实是「行政」+「意向城市」)
    for (const other of ALL_LABELS) {
      if (v.length > other.length && v.endsWith(other)) {
        v = v.slice(0, v.length - other.length).trim();
        break;
      }
    }
    // 去掉尾部常见的修饰 ("实习生（随时入职）" → "实习生")
    v = v.replace(/[（(][^）)]*[）)]\s*$/g, "").trim();
    v = v.replace(/^[（(]+|[）)]+$/g, "").trim();
    if (!v) continue;
    // 太长的多半是吞了别的字段
    if (v.length > 24) continue;
    return v;
  }
  return null;
}

/** 直辖市 + 主要城市: 用于把「广东省深圳市」这类值收敛成「深圳」 */
const KNOWN_CITIES = [
  "北京", "上海", "天津", "重庆", "广州", "深圳", "杭州", "成都", "武汉", "南京",
  "苏州", "西安", "长沙", "郑州", "青岛", "合肥", "厦门", "福州", "东莞", "佛山",
  "珠海", "宁波", "无锡", "济南", "大连", "沈阳", "哈尔滨", "长春", "昆明", "南昌",
  "贵阳", "石家庄", "太原", "南宁", "海口", "兰州", "乌鲁木齐", "呼和浩特", "银川",
  "西宁", "拉萨", "温州", "嘉兴", "绍兴", "金华", "台州", "常州", "南通", "徐州",
  "扬州", "盐城", "泰州", "镇江", "惠州", "中山", "江门", "肇庆", "汕头", "湛江",
  "洛阳", "烟台", "潍坊", "临沂", "淄博", "威海", "泉州", "漳州", "莆田", "赣州",
  "九江", "上饶", "宜昌", "襄阳", "岳阳", "株洲", "衡阳", "绵阳", "德阳", "宜宾",
  "遵义", "柳州", "桂林", "芜湖", "蚌埠", "安庆", "唐山", "保定", "廊坊", "邯郸",
  "香港", "澳门", "台北",
];

/**
 * 把原始值收敛成规范城市名。
 * 「广东省深圳市」→ 深圳 ; 「广东佛山」→ 佛山 ; 「深圳市」→ 深圳 ; 「上海浦东」→ 上海
 * 认不出来就返回 null (宁可空着, 不要存一个没法用来筛的值)。
 */
export function normalizeCity(raw: string | null | undefined): string | null {
  const s = String(raw ?? "").replace(/\s+/g, "");
  if (!s) return null;
  // 已知城市里取最先出现的那个 (「北京/深圳」取北京 —— 期望地优先)
  let best: { city: string; at: number } | null = null;
  for (const city of KNOWN_CITIES) {
    const at = s.indexOf(city);
    if (at >= 0 && (!best || at < best.at)) best = { city, at };
  }
  if (best) return best.city;
  // 不在词表里但带"市"的 (如「信阳市」): 取最后一个 市 结尾的连续中文
  const m = s.match(/([\u4e00-\u9fa5]{2,6})市/);
  if (m) return m[1];
  // 词表和"市"后缀都没命中 ⇒ 放弃。
  // 曾经写过"2-4 个中文字就当中小城市名"的兜底, 实测会把「面议」「不限」「全国」收进来,
  // 存进库里既不能筛也不能展示, 比空着更糟。
  return null;
}

/**
 * 从简历原文里按标签抽城市。只认标签, 不扫全文 (理由见上方注释)。
 * 返回规范城市名或 null。
 */
export function locationFromResumeText(text: string | null | undefined): string | null {
  const raw = String(text ?? "");
  if (raw.length < 10) return null;
  for (const label of CITY_LABELS) {
    // 冒号**前后**只允许空格/全角空格, 不允许换行 —— 否则「现居地:」后面空一行的写法,
    // 会把下一行的「工作经历：深圳市某某公司」当成城市值 (实测踩过)。
    // 值里也不能再出现冒号, 避免把后面的字段名一起吞进来。
    const re = new RegExp(`${label}[ \\t\\u3000]*[:：][ \\t\\u3000]*([^\\s:：|｜,，、;；\\n\\r]{1,20})`);
    const m = raw.match(re);
    if (m) {
      const city = normalizeCity(m[1]);
      // 「现居地:」后面直接换行 (空值) 这种情况 m 匹配不到, 天然跳过
      if (city) return city;
    }
  }
  return null;
}

// ============== 技术栈兜底 (2026-11-29 第八轮) ==============

/**
 * 把 skills 文本拆成数组。
 *
 * 为什么要单独一个函数: 库里的 skills 有两种历史格式并存 ——
 *   CSV        "Java, Go, Kubernetes"        (导入器写的)
 *   JSON 文本  "[\"Java\",\"Go\"]"            (早期测试数据与部分外部导入)
 * 直接按逗号拆, JSON 那批会变成 `["Java"` / `"Go"]`, 方括号和引号跟着入库,
 * 既没法展示也没法匹配 (实测 split 后用逗号拼回来恰好等于原串, 极难发现)。
 */
function splitSkillText(raw: string): string[] {
  const t = raw.trim();
  if (t.startsWith("[") && t.endsWith("]")) {
    try {
      const arr = JSON.parse(t);
      if (Array.isArray(arr)) return arr.map((x) => String(x ?? ""));
    } catch {
      /* 不是合法 JSON, 按普通文本拆 */
    }
  }
  return t.split(/[,，、;；|]/);
}

/**
 * 从「自述技能 + 简历原文」里认出技术栈, 供模型没返回 tech_stack 时兜底。
 *
 * 为什么需要这一层: `Candidate.techStack` 这一列一直存在, 但整条链路没有任何一处往里写 ——
 * 解析 prompt 里没这个字段, 导入器也不写。而人才画像的"技术深度/技能增长"一直在读它,
 * 读到空就当"这个人没有技术栈"。全库 34 人只有 3 人有值, 还是历史测试数据。
 *
 * 口径 (两段):
 *   1. **优先保留候选人自己写的原样条目** —— 只要它像技术 (纯 ASCII 标识符) 或能被赛道词表认出。
 *      保留原文是为了给人看: 简历页展示的是 "OpenCASCADE, Qt, 计算几何",
 *      而不是词表规范名 "几何内核, Qt/桌面客户端"。
 *   2. 完全没有自述技能时, 才用词表从原文里认出规范名。宁可少也不要凭空造 ——
 *      技术栈会直接影响技能覆盖率和岗位必备项匹配, 塞进一个"看着像技术"的词比少一个词危险。
 *
 * @param skills        候选人自述技能 (逗号分隔或数组, 任意)
 * @param rawResumeText 简历原文
 * @returns 逗号分隔的技术栈, 无命中时返回空串
 */
export function techStackFromResume(
  skills: string | string[] | null | undefined,
  rawResumeText: string | null | undefined
): string {
  const items = (Array.isArray(skills) ? skills : splitSkillText(String(skills ?? "")))
    .map((x) => String(x ?? "").trim().replace(/^[["'\s]+|[\]"'\s]+$/g, ""))
    .filter(Boolean);

  const seen = new Set<string>();
  const out: string[] = [];
  const push = (t: string) => {
    const k = t.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(t);
  };

  for (const it of items) {
    // 单条技能最长 30 字: 再长就是一句话, 不是技能
    if (it.length > 30) continue;
    // "像技术"的判据: 纯 ASCII 标识符 (C++/Qt/OpenCASCADE/K8s), 或词表能认出 (计算几何/三维建模)
    const asciiLike = /^[A-Za-z0-9+#./_\- ]+$/.test(it) && /[A-Za-z]/.test(it);
    if (asciiLike || detectSkillTokens(it).length > 0) push(it);
    if (out.length >= 40) break;
  }

  // 自述技能里一个技术都没有 → 退回词表从原文认
  if (out.length === 0) {
    for (const t of detectSkillTokens(String(rawResumeText ?? ""))) {
      push(t);
      if (out.length >= 40) break;
    }
  } else if (out.length < 5) {
    // 自述技能太少 (regex 路线常常只抓到 1-2 项), 用原文补。
    // 补的是词表规范名, 所以要先跳过"已经被原样条目覆盖"的那些 ——
    // 否则会出现 "C++" 和 "C++ 工程" 并存、"Qt" 和 "Qt/桌面客户端" 并存。
    const lower = new Set(out.map((x) => x.toLowerCase()));
    for (const t of detectSkillTokens(String(rawResumeText ?? ""))) {
      const aliases = expandSkillTerm(t).map((a) => a.toLowerCase());
      if (aliases.some((a) => lower.has(a))) continue;
      push(t);
      if (out.length >= 40) break;
    }
  }
  return out.join(",");
}
