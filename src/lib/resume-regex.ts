// AI Hunter 简历解析 — 纯 regex/词典版 (v0.7.20 新增)
// 用途: 不调 LLM, < 1s 解析基础字段, 80%+ 场景覆盖
// 优势: 快 + 便宜 + 简历不出本机
// 局限: 30 字段里只覆盖 8-10 个基础字段, JSON 结构化字段 (workExperiences / education 等) 留空给 LLM 兜底
// 调用方: /api/resume/parse?mode=regex
//
// 设计:
//   - 段识别 (找【工作经历】【教育背景】等标题, 切段)
//   - 简单字段: 姓名/手机/邮箱/性别/年龄/学历/学校/城市 = regex 全文
//   - 工作年限 = 段内最早开始日期
//   - 当前公司 = 段内"至今"最近一段窗口
//   - 当前职位 = 段内"至今"最近一段职位关键词
//   - 技能 = 词典匹配 (300+ 词典)
//   - 输出 schema 兼容 ResumeParseResult (缺的填 null/空字符串, 让 LLM 后续兜底)

import type { ResumeParseResult } from "./resume-parser";
import { techStackFromResume, extractCandidateName, pickLatestWorkSegment, positionFromIntent } from "./resume-postprocess";

// ============== 词典 ==============

const CITIES = [
  "北京", "上海", "广州", "深圳", "杭州", "成都", "南京", "武汉", "苏州", "西安",
  "重庆", "天津", "长沙", "郑州", "青岛", "东莞", "宁波", "佛山", "合肥", "厦门",
  "福州", "济南", "无锡", "沈阳", "大连", "南昌", "南宁", "昆明", "贵阳", "太原",
  "石家庄", "哈尔滨", "长春", "兰州", "海口", "三亚", "香港", "澳门", "台北",
];

const TOP_COMPANIES = [
  "华为", "腾讯", "Tencent", "阿里", "阿里巴巴", "Alibaba", "蚂蚁", "蚂蚁集团", "字节", "字节跳动", "ByteDance", "美团",
  "京东", "百度", "小米", "滴滴", "快手", "网易", "拼多多", "B站", "哔哩哔哩",
  "新浪", "微博", "搜狐", "360", "奇虎", "携程", "去哪儿", "贝壳", "链家",
  "丰巢", "顺丰", "京东物流", "菜鸟", "盒马", "沃尔玛", "家乐福",
  "招商银行", "工商银行", "建设银行", "中国银行", "农业银行", "平安", "中国人寿",
  "中国移动", "中国联通", "中国电信", "国家电网", "南方电网", "中石油", "中石化",
  "比亚迪", "蔚来", "理想", "小鹏", "特斯拉", "宝马", "奔驰", "奥迪", "大众",
  "宝洁", "联合利华", "强生", "辉瑞", "默沙东", "诺华", "罗氏", "阿斯利康",
  "麦肯锡", "波士顿", "贝恩", "罗兰贝格", "埃森哲", "德勤", "普华永道", "安永", "毕马威",
  "中信", "中金", "高盛", "摩根", "摩根士丹利", "瑞银", "汇丰", "花旗",
  "微软", "Microsoft", "Google", "谷歌", "Apple", "苹果", "Meta", "Facebook",
  "Amazon", "亚马逊", "Oracle", "甲骨文", "IBM", "Salesforce", "Adobe",
  "Tesla", "英伟达", "NVIDIA", "Intel", "英特尔", "AMD", "高通", "Qualcomm",
  "华为技术", "中兴", "中兴通讯", "ZTE", "联想", "海尔", "美的", "格力", "长虹",
  "用友", "金蝶", "神州数码", "紫光", "浪潮", "曙光", "东软", "中软国际",
  "中科院", "中国电科", "航天科技", "航天科工", "航空工业", "兵工", "兵装",
  "兴业银行", "浦发", "民生银行", "光大银行", "华夏银行", "广发银行", "交通银行",
  "上交所", "深交所", "证监会", "银保监会", "人民银行",
  "复星", "海航", "万达", "恒大", "碧桂园", "万科", "保利", "融创",
  "今日头条", "抖音", "西瓜视频", "火山小视频", "番茄小说", "剪映", "飞书", "Lark",
  "BOSS直聘", "智联", "智联招聘", "前程无忧", "猎聘", "拉勾", "脉脉",
  "小红书", "知乎", "豆瓣", "微信", "WeChat",
  "BEDMATE",
];

const SKILLS = [
  "Java", "Python", "JavaScript", "TypeScript", "Go", "Golang", "C++", "C#", "Ruby", "PHP",
  "Swift", "Kotlin", "Rust", "Scala", "R", "MATLAB", "Lua", "Perl", "Shell", "Bash", "SQL",
  "HTML", "CSS",
  "React", "Vue", "Angular", "Next.js", "Nuxt", "Webpack", "Vite", "Svelte", "jQuery",
  "Bootstrap", "Tailwind", "Ant Design", "Element",
  "Spring", "Spring Boot", "Spring Cloud", "Django", "Flask", "FastAPI", "Express",
  "NestJS", "Rails", "Laravel", "Gin", "Echo", "Fiber",
  "MySQL", "PostgreSQL", "MongoDB", "Redis", "Elasticsearch", "Oracle", "SQL Server",
  "SQLite", "Cassandra", "ClickHouse", "TiDB", "HBase", "Kafka", "RabbitMQ", "RocketMQ",
  "Docker", "Kubernetes", "K8s", "AWS", "Azure", "GCP", "阿里云", "腾讯云", "华为云",
  "Terraform", "Ansible", "Jenkins", "GitLab CI", "GitHub Actions", "Prometheus", "Grafana", "ELK",
  "Hadoop", "Spark", "Flink", "Storm", "Hive", "Pig", "Presto", "Impala", "Druid", "Kylin",
  "Airflow", "Azkaban",
  "TensorFlow", "PyTorch", "Keras", "Scikit-learn", "Pandas", "NumPy", "OpenCV",
  "NLP", "LLM", "LangChain", "RAG",
  "iOS", "Android", "React Native", "Flutter",
  "Figma", "Sketch", "Photoshop", "Illustrator", "Premiere", "After Effects", "XD", "Axure",
  "Jira", "Confluence", "Notion", "Slack",
  "Tableau", "PowerBI", "Looker", "Metabase", "Superset",
  "Linux", "Ubuntu", "CentOS", "Windows Server", "MacOS",
  "微服务", "架构设计", "团队管理", "数据分析", "用户研究", "A/B 测试", "增长黑客",
  "OKR", "跨部门协作", "产品设计", "原型制作", "国际贸易", "客户开发", "销售策略",
  "英语", "法语", "日语",
];

const POSITION_KEYWORDS =
  /(总经理|副总经理|总裁|副总裁|总监|副总监|经理|副经理|主管|架构师|工程师|专家|顾问|分析师|设计师|产品经理|产品总监|运营|运营总监|销售|销售总监|市场|市场总监|人力|行政|财务|会计|出纳|律师|医生|教师|教授|研究员|科学家|CEO|CTO|CIO|COO|CFO|CMO|CHO|VP|SVP|AVP|Director|Manager|Engineer|Developer|Architect|Lead|Principal|Senior|Junior|Head|Chief|副总)/;

const SECTION_KEYWORDS = {
  workExp: ["工作经历", "工作经验", "职业经历", "Work Experience", "EMPLOYMENT", "Employment"],
  eduBg: ["教育背景", "教育经历", "Education", "EDUCATION"],
  personal: ["个人信息", "联系方式", "基本信息", "Contact", "CONTACT"],
  skills: ["技能", "专业技能", "Skills", "SKILLS", "技术栈"],
};

const ALL_END_KEYWORDS = [
  ...SECTION_KEYWORDS.workExp,
  ...SECTION_KEYWORDS.eduBg,
  ...SECTION_KEYWORDS.personal,
  ...SECTION_KEYWORDS.skills,
  "项目经验", "自我评价", "兴趣爱好", "证书",
];

// ============== 工作经历解析 (v0.7.30.2 新增) ==============
// 用途: regex 路线补 workExperiences JSON 字段 (老版本留空, v0.7.30.2 修)
// 来源: 找【工作经历】段 → 按时间段切分 → 提 startDate / endDate / company / position
// 兜底: 段太短或匹配不上 → 整段当一条记录 (description=整段)

export interface WorkExperience {
  startDate: string;
  endDate: string;
  company: string;
  position: string;
  description: string;
}

// 优先级: "至今" 优先于 "今" 避免 2018.06-至今 被截成 "今"
/**
 * 期间正则 —— 覆盖招聘网站导出简历里实际出现的 5 种写法:
 *
 *   A. 2020.05-2026.03          (点分隔, 起止都完整)
 *   B. 2026.6-至今               (点分隔, 结束是"至今")
 *   B2. 2023.12-2026.至今         (结束写成「年份.至今」—— 招聘网站导出常见, 2026-12-18 补)
 *   C. 2021.4 - 至今             (带空格)
 *   D. 2025年3月-9月             (中文年月日, **结束只有月**, 年份继承起始年)
 *   E. 2023年11月重庆临空技术...  (**只有起始年月**, 没有结束时间)
 *
 * 结束时间整个是可选的 —— 实习/校园经历经常只写开始时间。
 *
 * ⚠️ 结束部分必须在分隔符后**真的跟一个时间或"至今"**。
 *   写成"分隔符 + 可选"的话,「2026.6-至今重庆建桥...」会被截成「2026.6」,
 *   剩下「-至今重庆建桥...」去参与公司名识别 ⇒ 公司名变成「-至今重庆建桥...」(实测踩过)。
 * ⚠️ 2026-12-18: B2 这种「2023.12-2026.至今」原来会掉进「结束只有月」分支, 把 "2026"
 *   的前两位当月份 ⇒ endDate="2023.20", 公司/职位整行失配 (冷梅钦简历实测);
 *   月份分支加 (?!\d) 防止吃年份前缀, 并新增「YYYY.至今」结尾。
 */
const WORK_PERIOD_SRC =
  "((?:19|20)\\d{2})\\s*[.\\-/年]\\s*(\\d{1,2})\\s*月?(?:\\s*[至到\\-–~]\\s*(?:(?:(?:19|20)\\d{2}\\s*[.\\-/年]?\\s*)?(?:至今|现在|present|Present|今)|((?:19|20)\\d{2})\\s*[.\\-/年]\\s*(\\d{1,2})\\s*月?|(\\d{1,2})(?!\\d)\\s*月?))?";
/** 全局副本只给"while(exec)"那种循环用 —— 别在别处 exec 它, 会互相踩 lastIndex */
const WORK_PERIOD_RE = new RegExp(WORK_PERIOD_SRC, "g");

/**
 * 只有年份的期间 (2026-12-11 新增)。
 *
 * 只在标准期间正则**匹配不上**时才用 —— 所以「2023年11月重庆临空技术...」这种
 * 会被标准正则先吃掉 (它匹配 "2023年11月"), 不会走到这里。
 * 负向前瞻只防"年份后面紧跟另一个数字" (如 20261 这种)。
 *
 * ⚠️ 曾经写成 (?!\s*[.\-/年]) —— 那会把「2026-辉烨集团人事专员」这种
 *   **年份后面直接跟公司名**的写法也排除掉, 结果整行解析不出来 (实测踩过)。
 */
const WORK_YEAR_PERIOD_SRC = "((?:19|20)\\d{2})(?!\\d)(?!\\s*[.\\-/年]\\s*\\d)";
const WORK_YEAR_PERIOD_RE = new RegExp(WORK_YEAR_PERIOD_SRC, "g");

/**
 * 公司名后缀 (按**长度降序**尝试, 保证拿到最完整的那个)。
 *
 * ⚠️ 不能靠一个正则的 lazy 量词去撞 (2026-12-11 实测):
 *   「深圳市斯比克斯科技有限公司」会抓到「深圳市斯比克斯科技」——
 *   因为 lazy 量词 + 候选表里"科技"比"有限公司"短, 先撞上短的就停了。
 *   「重庆建桥高新技术发展(集团)有限公司」更糟: 括号让 run 断在 "(",
 *   引擎退到最右边的「有限公司」才匹配上 ⇒ 公司名只剩「有限公司」。
 *
 * 正确做法: 找到**最靠右**的后缀位置, 再从那里往前取到最近的空白/分隔符为止。
 */
const COMPANY_SUFFIXES = [
  "有限责任公司", "股份有限公司", "有限公司", "工作室", "WorkShop", "Studio",
  "集团", "公司", "科技", "有限", "股份", "银行", "证券", "学院", "医院",
];

/** 公司名的合法字符 (含数字, "58同城" 这种) */
const COMPANY_NAME_CHARS = /[\u4e00-\u9fa5A-Za-z0-9·.&\-（）()]/;
/** 公司名与后文之间的分隔符 */
const COMPANY_NAME_SEP = /[\s|｜·•\t]/;
/** 内联时长标记（招聘网站导出常见）：「【3年】」「[1年2个月]」「（2年）」— 既不是段标题也不能混进公司/职位 */
const INLINE_DURATION_RE = /[【\[（(]\s*\d+(?:\.\d+)?\s*年(?:\s*\d{1,2}\s*个?月)?\s*[】\]）)]/g;

/**
 * 按后缀找公司名: 取**最靠右**的完整后缀, 公司名 = 从最近分隔符之后到后缀结束。
 */
function companyBySuffix(line: string): string {
  let best: { start: number; end: number } | null = null;
  for (const suf of COMPANY_SUFFIXES) {
    let idx = line.indexOf(suf);
    while (idx !== -1) {
      const cand = { start: idx, end: idx + suf.length };
      if (!best || cand.end > best.end) best = cand;
      idx = line.indexOf(suf, idx + 1);
    }
  }
  if (!best) return "";

  // 从后缀位置往前, 找到最近的空白/分隔符
  let start = best.start;
  while (start > 0 && !COMPANY_NAME_SEP.test(line[start - 1]) && COMPANY_NAME_CHARS.test(line[start - 1])) {
    start--;
  }
  const name = line.slice(start, best.end).trim();
  // 公司名至少 3 个字才算数 ("有限公司" 这种单独出现的不算)
  if (name.length < 3) return "";
  // 「佛山市乐从供销集团集团助理总经理」: 职位以「集团」开头时, 最靠右后缀会抓到职位那个
  //   ⇒ 公司名叠成「…集团集团」。收掉重复后缀, 后面的「集团助理总经理」仍留在职位里。
  const dedup = name.replace(/(集团|公司|科技|有限|股份)\1$/, "$1");
  // 右括号闭合: 「58同城（深圳分公司）」的后缀 "公司" 在右括号**之前**,
  //   直接切会把右括号留在外面 ⇒ 公司名变成 "58同城（深圳分公司"。
  if (name.includes("（") && !name.includes("）")) {
    const after = line[best.end];
    if (after === "）" || after === ")") return dedup + after;
  }
  return dedup;
}

const COMPANY_SUFFIX_RE = /([\u4e00-\u9fa5·.&\-\s（）()]{2,24}?(?:有限公司|股份有限公司|有限责任公司|集团|公司|科技|有限|股份|工作室|WorkShop|Studio|银行|证券|学院|医院))/;
const POSITION_KEYWORD_RE = /(总经理|副总经理|总裁|副总裁|总监|副总监|经理|副经理|主管|架构师|工程师|专家|顾问|分析师|设计师|产品经理|产品总监|运营|运营总监|销售|销售总监|市场|市场总监|人力|行政|财务|会计|出纳|律师|医生|教师|教授|研究员|科学家|CEO|CTO|CIO|COO|CFO|CMO|CHO|VP|SVP|AVP|Director|Manager|Engineer|Developer|Architect|Lead|Principal|Senior|Junior|Head|Chief)/;

/**
 * 段标题 (纯文本行形式, 不是【】括号形式)。
 *
 * 为什么需要 (2026-12-11): 原来工作经历段只在遇到**【xxx】** 形式的下个标题时才收尾,
 * 于是「工作经历 / 项目经历 / 教育经历」这种纯文本排版的简历 —— 段尾找不到,
 * 整篇正文都算成工作经历 ⇒ **项目经历和教育经历的日期行被当成工作经历塞进子表**,
 * 而项目经历子表反而是空的 (人才画像读的就是那三张子表)。
 */
const PLAIN_SECTION_TITLES = [
  "工作经历", "工作经验", "职业经历", "项目经历", "项目经验", "项目概况", "主要项目",
  "教育背景", "教育经历", "个人信息", "基本信息", "联系方式", "技能", "专业技能",
  "技术栈", "自我评价", "兴趣爱好", "证书", "获奖经历", "期望职位", "求职意向",
];

/** 项目经历的段标题 */
const PROJECT_SECTION_KEYWORDS = [
  "项目经历", "项目经验", "项目概况", "主要项目", "Projects", "PROJECTS",
];

/** 剥掉行首的时间段 (「2018.05 - 至今」), 只留后面的正文 */
const PERIOD_PREFIX_RE =
  /((?:19|20)\d{2})[.\-/年](\d{1,2})[^\d\n]{0,3}[至到\-–~]+\s*((?:(?:19|20)\d{2}[.\-/年]\d{1,2})|至今|现在|present|Present|今)/g;

/**
 * 按标题切出一段正文 (段尾 = 下一个【xxx】标题 或 下一个纯文本段标题)。
 *
 * 找不到标题就返回空串 (调用方据此判定"这段没写")。
 */
function extractSectionByTitle(rawText: string, titles: string[]): string {
  if (!rawText) return "";
  let start = -1;
  for (const t of titles) {
    const pats = [
      new RegExp(`[【\\[]\\s*${t}\\s*[】\\]]`),
      new RegExp(`^\\s*${t}\\s*[:：]?\\s*\\n`),
      new RegExp(`\\n\\s*${t}\\s*[:：]?\\s*\\n`),
      new RegExp(`\\n\\s*#+\\s*${t}\\s*\\n`),
    ];
    for (const p of pats) {
      const m = rawText.match(p);
      if (m && m.index !== undefined && (start === -1 || m.index < start)) {
        start = m.index + m[0].length;
      }
    }
  }
  if (start === -1) return "";

  const after = rawText.slice(start);
  let end = after.length;
  // 下一个【xxx】标题 —— 必须**独占行首**才算标题!
  //   2026-12-18 实测: 招聘网站导出的工作经历行写成「2023.12-2026.至今【3年】佛山市乐从供销集团…」,
  //   旧写法把行内的【3年】(时长标记) 当成下一段标题, 工作经历段被截成只剩「2023.12-2026.至今」
  //   ⇒ 公司/职位/整段经历全丢 (冷梅钦简历实测)。
  const bracket = after.match(/(?:^|\n)\s*[【\[][^\]】\n]{1,30}[】\]]/);
  if (bracket && bracket.index !== undefined) end = Math.min(end, bracket.index);
  // 下一个纯文本段标题
  for (const t of PLAIN_SECTION_TITLES) {
    const m = after.match(new RegExp(`\\n\\s*(?:#+\\s*)?${t}\\s*[:：]?\\s*\\n`));
    if (m && m.index !== undefined) end = Math.min(end, m.index);
  }
  return after.slice(0, end);
}

/**
 * 一行里找时间段。
 *
 * 返回:
 *   - full: 匹配到的整段文本
 *   - start / end: 在这一行里的起止下标 (用来判断日期在行首还是行尾)
 *   - startDate / endDate
 */
/**
 * 从一段文本里解析出 (起始, 结束)。
 *
 * 工作经历和项目经历**共用**这一套 —— 之前两份各写一份, 正则一改就有一边对不上
 * (2026-12-11 踩过: 改了组的编号, 项目经历那边还在读旧的 m[3])。
 */
export function parsePeriodText(text: string): { startDate: string; endDate: string } | null {
  const m = findPeriodInLine(text);
  if (!m) return null;
  return { startDate: m.startDate, endDate: m.endDate };
}

/**
 * 一行里找时间段。
 *
 * 返回:
 *   - full: 匹配到的整段文本
 *   - start / end: 在这一行里的起止下标 (用来判断日期在行首还是行尾)
 *   - startDate / endDate
 */
function findPeriodInLine(line: string): {
  full: string; start: number; end: number; startDate: string; endDate: string;
  /** true = 只是「年份」宽松匹配 (可能来自正文描述里的年份, 调用方需把描述句挡掉) */
  loose: boolean;
} | null {
  // 标准期间 (见 WORK_PERIOD_SRC 的注释, 覆盖 5 种写法)
  // ⚠️ 用**局部副本**, 不碰全局 WORK_PERIOD_RE 的 lastIndex ——
  //   项目经历解析器那边是 while(exec) 循环, 这里重置 lastIndex 会让它死循环 (实测 OOM)。
  const m = new RegExp(WORK_PERIOD_SRC).exec(line);
  if (m && m[1]) {
    const startDate = `${m[1]}.${String(m[2]).padStart(2, "0")}`;
    let endDate = "";
    if (m[3] && m[4]) {
      endDate = `${m[3]}.${String(m[4]).padStart(2, "0")}`;
    } else if (m[5]) {
      // 结束只有月 → 年份继承起始年 (「2025年3月-9月」⇒ 2025.09)
      endDate = `${m[1]}.${String(m[5]).padStart(2, "0")}`;
    } else if (/至今|现在|今/.test(m[0])) {
      endDate = "至今";
    } else if (/present|now|current/i.test(m[0])) {
      // 英文的保留原词 (既有测试锁的就是 "present")
      const w = m[0].match(/present|now|current/i);
      endDate = w ? w[0] : "至今";
    }
    return {
      full: m[0],
      start: m.index,
      end: m.index + m[0].length,
      startDate,
      endDate,
      loose: false,
    };
  }
  // 宽松期间: 只有年份 —— 「2026-辉烨集团人事专员」
  const y = new RegExp(WORK_YEAR_PERIOD_SRC).exec(line);
  if (y) {
    // 年份后面的分隔符要一并吃掉, 否则公司名会变成「-辉烨集团」(实测踩过)
    let end = y.index + y[0].length;
    while (end < line.length && /[\s.\-/]/.test(line[end])) end++;
    const after = line.slice(end);
    const ongoing = /^(至今|现在|present|Present|今)/i.test(after);
    return {
      full: y[0],
      start: y.index,
      end,
      startDate: y[1],
      endDate: ongoing ? "至今" : "",
      loose: true,
    };
  }
  return null;
}

/** 一行是不是描述句 (而不是公司名 / 职位) */
function looksLikeDescription(line: string): boolean {
  const s = line.trim();
  if (!s) return true;
  if (s.startsWith("•") || s.startsWith("·") || s.startsWith("-") || s.startsWith("*")) return true;
  if (s.length > 26) return true;
  if (/[，。；、,;]/.test(s)) return true;
  return false;
}

/**
 * 从一行里拆出「公司」和「职位」。
 *
 * 核心规则 (2026-12-11): **公司名后面的剩余文本就是职位**。
 * 这比职位关键词匹配稳得多 ——
 * 招聘网站导出的简历里, 公司和职位经常是**连写**的, 没有空格:
 *   「2020.05-2026.03深圳迈恩企业管理有限公司高级BD/招聘交付」
 *   「2026.6-至今重庆建桥高新技术发展(集团)有限公司」
 * 靠关键词匹配必然抓不到「高级BD」, 但把公司名切掉, 剩下的就是职位。
 */
function splitCompanyAndPosition(text: string): { company: string; position: string } {
  // 先剥掉内联时长标记「【3年】」—— 否则会混进公司名 (「年」是汉字) 或职位里
  const line = text.trim().replace(INLINE_DURATION_RE, " ").replace(/\s+/g, " ").trim();
  if (!line) return { company: "", position: "" };

  // 1) 公司名后缀优先 (取**最靠右**的完整后缀, 见 companyBySuffix 的注释)
  //    必须排在词典前面: 词典里有「阿里巴巴」但没有「阿里巴巴集团」,
  //    先撞词典就会把「阿里巴巴集团 高级前端工程师」切成 公司=阿里巴巴 / 职位=集团 高级前端工程师。
  let company = companyBySuffix(line);

  // 2) 词典兜底 (中兴通讯 / 华为 / 字节跳动 / 猎聘 …… 这些没有公司后缀)
  if (!company) {
    const sortedCompanies = [...TOP_COMPANIES].sort((a, b) => b.length - a.length);
    for (const c of sortedCompanies) {
      if (line.includes(c)) { company = c; break; }
    }
  }
  // 3) "在 X 公司" 模式
  if (!company) {
    const inCompanyMatch = line.match(/在\s*([\u4e00-\u9fa5A-Za-z0-9·.&\-（）()]{2,20}?(?:公司|集团|科技|有限|股份|工作室|银行|证券))/);
    if (inCompanyMatch) company = inCompanyMatch[1];
  }

  if (!company) {
    // 公司抓不到时, 退到职位关键词
    return { company: "", position: positionByKeyword(line) };
  }

  // 公司名之后的剩余 = 职位候选
  let rest = line.replace(company, " ").replace(/[\s|｜·•\-–~至到]+/g, " ").trim();
  // 剩余里如果还有日期, 剥掉
  rest = rest.replace(WORK_PERIOD_RE, " ").replace(WORK_YEAR_PERIOD_RE, " ").trim();
  rest = rest.replace(/[\s|｜·•\-–~]+/g, " ").trim();

  const position = rest.length > 0 && rest.length <= 24 ? rest : positionByKeyword(line);
  return { company, position };
}

/** 职位关键词匹配 (公司名抓不到时的兜底) */
function positionByKeyword(line: string): string {
  const candidate = line.replace(/[\s\-–~至到]+/g, " ").trim();
  const pm = candidate.match(POSITION_KEYWORD_RE);
  if (!pm || !pm[0]) return "";
  const idx = candidate.indexOf(pm[0]);
  let start = 0;
  for (let j = idx - 1; j >= 0; j--) {
    if (/[\s,，]/.test(candidate[j])) { start = j + 1; break; }
    start = j;
  }
  let end = idx + pm[0].length;
  while (end < candidate.length && !/[\s,，。]/.test(candidate[end])) end++;
  const position = candidate.slice(start, end).trim();
  return position.length > 30 ? position.slice(0, 30) : position;
}

/** 教育机构后缀 —— 公司名长这样的, 是学校不是雇主, 不能当工作经历 */
const EDUCATION_ORG_SUFFIX = /(学院|大学|学校|研究院|研究所|中专|职校|中学|小学|培训中心|教学点)$/;
/** 职位里的教育特征 —— 出现这些说明这行是教育经历, 不是工作经历 */
const EDUCATION_POSITION_HINT = /(本科|硕士|博士|大专|专科|专业|班级|学院|大学|学校|应届|在校|函授|自考|全日制)/;

/**
 * 没有「工作经历」段标题时的全文兜底扫描。
 *
 * 为什么需要 (2026-12-11 实测): 招聘网站导出的简历**经常没有「工作经历」标题**,
 * 工作信息散在正文里, 甚至被塞到最后一段「自我评价」后面:
 *   「开林集团 | 数据专员 | 2025.04 - 2025.08」
 *   「2026.07-2026.10」/「萍宇企业管理咨询有限公司」/「人力资源实习生」三行式
 * 这种简历切不出段, 整篇当一条 → 公司职位全丢。
 *
 * 全文扫有把**项目经历**收进来的风险 (「2021.03-2022.12 智能客服平台重构 项目负责人」),
 * 所以这里**要求必须有公司名** —— 项目行没有公司后缀, 自然被挡掉;
 * 教育机构 (学院/大学/学校) 另外排除。
 */
function scanWorkExperiencesInWholeText(rawText: string): WorkExperience[] {
  const out = parseWorkExperienceLines(String(rawText).split(/\r?\n/), true);
  return out;
}

/**
 * 逐行解析工作经历 —— 主流程与全文兜底共用。
 *
 * @param requireCompany true 时只收"有公司名"的记录 (全文兜底用,
 *   避免把项目经历收成工作经历)。
 */
function parseWorkExperienceLines(lines: string[], requireCompany: boolean): WorkExperience[] {
  const experiences: WorkExperience[] = [];
  /** 「日期独占一行」版式: 先记下这条, 后面几行陆续补公司与职位 */
  let pending: WorkExperience | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    let period = findPeriodInLine(line);
    // 2026-12-18: 宽松「年份」匹配只认行首且像条目的行 —— 否则正文描述里的
    //   「…，2025年开拓门店数量62家。」会被当成一段工作经历 (冷梅钦简历实测:
    //   工作经历段修好后, 描述句里的 2025/2022 年份冒出一堆公司/职位空壳记录)。
    if (period && period.loose && (period.start > 0 || line.length > 40 || looksLikeDescription(line))) {
      period = null;
    }
    if (!period) {
      // 没有日期的行 —— 可能是「上一条记录的公司/职位」(日期独占一行的版式),
      // 否则就是描述句。
      if (pending) {
        if (!pending.company && !looksLikeDescription(line)) {
          const { company } = splitCompanyAndPosition(line);
          if (company && !EDUCATION_ORG_SUFFIX.test(company)) {
            pending.company = company;
            continue;
          }
          if (!pending.position && line.length <= 24) {
            pending.position = line;
            continue;
          }
        } else if (pending.company && !pending.position && !looksLikeDescription(line)) {
          pending.position = line;
          continue;
        }
        pending.description += (pending.description ? "\n" : "") + line;
        continue;
      }
      if (experiences.length > 0) {
        experiences[experiences.length - 1].description += "\n" + line;
      }
      continue;
    }

    const before = line.slice(0, period.start).trim();
    const after = line.slice(period.end).trim();
    const payload = before || after;

    if (!payload) {
      // **日期独占一行** —— 招聘网站导出常见版式:
      //   2026.07-2026.10
      //   萍宇企业管理咨询有限公司
      //   人力资源实习生
      if (pending) experiences.push(pending);
      pending = {
        startDate: period.startDate,
        endDate: period.endDate,
        company: "",
        position: "",
        description: "",
      };
      continue;
    }

    const { company, position } = splitCompanyAndPosition(payload);
    // 公司和职位都认不出来 ⇒ 这多半是正文里带年份的描述句 (如"2023年参与校园活动"),
    // 收成一条经历会变成垃圾行 (公司空、职位空), 入库时被丢, 白占位置。
    if (!company && !position) {
      if (experiences.length > 0) {
        experiences[experiences.length - 1].description += "\n" + line;
      } else if (pending) {
        pending.description += (pending.description ? "\n" : "") + line;
      }
      continue;
    }
    if (pending) { experiences.push(pending); pending = null; }
    experiences.push({
      startDate: period.startDate,
      endDate: period.endDate,
      company,
      position,
      description: "",
    });
  }

  if (pending) experiences.push(pending);

  // 教育机构不是雇主
  let cleaned = experiences.filter((w) => !EDUCATION_ORG_SUFFIX.test(w.company || ""));
  // 全文兜底时, 没有公司名的记录不要 (项目行/校园行)
  if (requireCompany) cleaned = cleaned.filter((w) => !!w.company);
  return cleaned;
}

/**
 * 从 rawText 中找【工作经历】段并解析成结构化记录
 */
export function parseWorkExperiencesFromSection(rawText: string): WorkExperience[] {
  if (!rawText || !rawText.trim()) return [];

  // 切段: 【工作经历】段, 到下一个【xxx】**或下一个纯文本段标题**为止
  // (原来只在遇到【xxx】时才收尾 ⇒ 纯文本排版简历的项目/教育行会被当成工作经历)
  const sectionText = extractSectionByTitle(rawText, SECTION_KEYWORDS.workExp);

  // 段切不出来 ⇒ 全文兜底 (招聘网站导出的简历经常没有「工作经历」标题)
  if (!sectionText.trim()) {
    return scanWorkExperiencesInWholeText(rawText);
  }

  const cleaned = parseWorkExperienceLines(sectionText.split(/\r?\n/), false);

  // 整段都没解析出任何带日期的记录 → 兜底: 整段当一条
  if (cleaned.length === 0) {
    const desc = sectionText.trim();
    if (desc.length > 0) {
      cleaned.push({
        startDate: "",
        endDate: "",
        company: "",
        position: "",
        description: desc,
      });
    }
  }

  return cleaned;
}


// ============== 项目经历解析 (2026-12-11 新增) ==============
//
// 为什么需要:
//   人才画像读的是**三张子表** (工作/项目/教育), 而正则路线以前只填工作经历,
//   projectExperiences 写死 "[]" ⇒ 画像的「项目实操」「团队管理」两个维度永远 0。
//   代码注释里那句"全库项目经历 teamSize 填充率 0%"就是这么来的。
//   而且批量导入改成 regex 优先之后, 走正则的候选人变多了, 这个洞会更大。
//
// 版式: 「项目经历」段里按时间段切, 每段首行形如
//   2021.03 - 2022.12 智能客服平台重构 项目负责人 团队规模 8人
//   2021.03 - 2022.12 智能客服平台重构 | 项目负责人 | 8人

/** 项目角色关键词 (按长度倒序匹配) */
const PROJECT_ROLE_KEYWORDS = [
  "项目负责人", "技术负责人", "负责人", "项目总控", "项目经理", "核心开发", "主要开发",
  "核心成员", "主要成员", "技术骨干", "架构设计", "架构师", "负责人/Owner", "Owner",
  "主导", "参与", "开发", "设计", "实施", "运维", "测试", "成员", "负责", "承担",
];

/** 项目团队规模写法: 「团队规模 8人」「团队 5 人」「8人团队」「团队编制: 10」 */
const PROJECT_TEAM_SIZE_RE =
  /(?:团队(?:规模|编制|人数|成员)?|小组(?:规模|人数)?|编制)\s*[:：]?\s*(?:约)?\s*(\d{1,3})\s*(?:人|名)?|(\d{1,3})\s*人\s*(?:团队|小组)/;

export interface ProjectExperience {
  name: string;
  role: string;
  start_date: string;
  end_date: string;
  description: string;
  team_size: number | null;
  tech_stack: string;
}

/** 从 rawText 里找【项目经历】段并解析成结构化记录 */
export function parseProjectExperiencesFromSection(rawText: string): ProjectExperience[] {
  if (!rawText || !rawText.trim()) return [];

  const sectionText = extractSectionByTitle(rawText, PROJECT_SECTION_KEYWORDS);
  if (!sectionText.trim()) return [];

  const out: ProjectExperience[] = [];
  const matches: Array<{ start: number; end: number; startDate: string; endDate: string }> = [];
  let m: RegExpExecArray | null;
  WORK_PERIOD_RE.lastIndex = 0;
  while ((m = WORK_PERIOD_RE.exec(sectionText)) !== null) {
    // 结束时间与工作经历**共用**同一套判定 (parsePeriodText), 别各写一份
    const p = parsePeriodText(m[0]);
    matches.push({
      start: m.index,
      end: m.index + m[0].length,
      startDate: p ? p.startDate : "",
      endDate: p ? p.endDate : "",
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const segStart = matches[i].start;
    const segEnd = i + 1 < matches.length ? matches[i + 1].start : sectionText.length;
    const segment = sectionText.slice(segStart, segEnd).trim();
    const lines = segment.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) continue;

    // 首行: 剥掉时间段后, 按分隔符切成若干段
    const firstLine = lines[0].replace(PERIOD_PREFIX_RE, " ").trim();
    // 先按竖线/间隔号切, 再按空白切 —— 两种版式都要能吃:
    //   「智能客服平台重构 项目负责人 团队规模 8人」
    //   「智能客服平台重构 | 项目负责人 | 8人」
    const parts = firstLine
      .split(/\s*[|｜·•]\s*|\s{2,}/)
      .flatMap((s) => s.trim().split(/\s+/))
      .map((s) => s.trim())
      .filter(Boolean);

    let name = "";
    let role = "";
    let teamSize: number | null = null;

    // 团队规模先摘出来 (它可能横跨两个 token: 「团队规模」+「8人」)
    const tsMatch = firstLine.match(PROJECT_TEAM_SIZE_RE);
    if (tsMatch) {
      const n = Number(tsMatch[1] || tsMatch[2]);
      if (Number.isFinite(n) && n > 0 && n < 10000) teamSize = n;
    }
    // 竖线版式里团队规模是独立 token: 「… | 负责人 | 12人」
    if (teamSize === null) {
      for (const part of parts) {
        const m = part.match(/^(\d{1,3})\s*(?:人|名)$/);
        if (m) {
          const n = Number(m[1]);
          if (n > 0 && n < 10000) { teamSize = n; break; }
        }
      }
    }

    for (const part of parts) {
      // 纯数字/规模片段跳过
      if (/^\d+\s*(人|名)?$/.test(part)) continue;
      // 「团队规模」「团队编制」这种光杆栏目词 —— 数字在别的 token 里
      if (/^(团队|小组|编制)(规模|人数|成员)?$/.test(part)) continue;
      if (!role) {
        for (const kw of PROJECT_ROLE_KEYWORDS) {
          if (part === kw || part.startsWith(kw) || part.endsWith(kw)) {
            role = part;
            break;
          }
        }
      }
      if (role) continue;
      if (!name) {
        name = part;
        continue;
      }
      // 项目名可能跨空格 (「智能 客服 平台」) —— 后面没被角色认领的都并进名字
      name = `${name} ${part}`;
    }

    if (!name) {
      // 兜底: 首行去掉角色词和规模词后剩下的
      const rest = firstLine
        .replace(PROJECT_TEAM_SIZE_RE, " ")
        .replace(/[|｜·•]/g, " ")
        .trim();
      for (const kw of PROJECT_ROLE_KEYWORDS) rest.replace(kw, " ");
      name = rest.split(/\s{2,}|\s(?=[^\s])/).filter(Boolean)[0] || rest.slice(0, 40);
    }
    if (!name) continue;

    // 描述: 首行之后的正文
    const description = lines.slice(1).join("\n");

    out.push({
      name: name.slice(0, 80),
      role: role.slice(0, 40),
      start_date: matches[i].startDate,
      end_date: matches[i].endDate,
      description,
      team_size: teamSize,
      tech_stack: "",
    });
  }

  return out;
}

// ============== 段切分工具 ==============

function findSection(text: string, keywords: string[]): number {
  for (const kw of keywords) {
    const patterns = [
      new RegExp(`[【\\[]\\s*${kw}\\s*[】\\]]`),
      new RegExp(`\\n\\s*${kw}\\s*\\n`),
      new RegExp(`\\n\\s*${kw}[:：]?\\s*\\n`),
      new RegExp(`\\n\\s*#+\\s*${kw}\\s*\\n`),
    ];
    for (const p of patterns) {
      const m = text.match(p);
      if (m && m.index !== undefined) return m.index + m[0].length;
    }
  }
  return -1;
}

function extractSection(text: string, startKeywords: string[], endKeywords: string[]): string | null {
  const start = findSection(text, startKeywords);
  if (start === -1) return null;
  let end = text.length;
  for (const kw of endKeywords) {
    const patterns = [
      new RegExp(`[【\\[]\\s*${kw}\\s*[】\\]]`),
      new RegExp(`\\n\\s*${kw}\\s*\\n`),
      new RegExp(`\\n\\s*${kw}[:：]?\\s*\\n`),
    ];
    for (const p of patterns) {
      const m = text.slice(start).match(p);
      if (m && m.index !== undefined && start + m.index < end) {
        end = start + m.index;
      }
    }
  }
  return text.slice(start, end);
}

// ============== 主解析函数 ==============

export interface RegexParseSubResult {
  name: string | null;
  phone: string | null;
  email: string | null;
  gender: string | null;
  age: number | null;
  currentCity: string | null;
  totalWorkYears: number | null;
  education: string | null;
  school: string | null;
  currentCompany: string | null;
  currentPosition: string | null;
  skills: string[];
  /** 整体置信度 0-1, 抓到的字段数 / 总字段数 */
  confidence: number;
  /** 用了多少时间 */
  durationMs: number;
}

/** 纯 regex 解析 — 不调 LLM, < 1s 出结果 */
export function parseResumeByRegex(text: string): RegexParseSubResult {
  const t0 = Date.now();
  const result: RegexParseSubResult = {
    name: null,
    phone: null,
    email: null,
    gender: null,
    age: null,
    currentCity: null,
    totalWorkYears: null,
    education: null,
    school: null,
    currentCompany: null,
    currentPosition: null,
    skills: [],
    confidence: 0,
    durationMs: 0,
  };

  if (!text || text.trim().length === 0) {
    result.durationMs = Date.now() - t0;
    return result;
  }

  // ---- 段切分 ----
  const workExpSection = extractSection(text, SECTION_KEYWORDS.workExp, ALL_END_KEYWORDS) || "";
  const eduBgSection = extractSection(text, SECTION_KEYWORDS.eduBg, ALL_END_KEYWORDS) || "";
  const skillsSection = extractSection(text, SECTION_KEYWORDS.skills, ALL_END_KEYWORDS) || "";
  const header = text.slice(0, Math.min(200, text.length));

  // ---- 1. 姓名 ----
  // 两条路径 (显式标签行 / 行首启发式) 统一在 resume-postprocess 里,
  // 必须共用 FIELD_LABEL_WORDS 那道闸 —— 否则「性别: 男」会被当成姓名 (见那里的事故记录)。
  result.name = extractCandidateName(text);

  // ---- 2. 手机号 ----
  const phoneMatch = text.match(/(?<![0-9])(1[3-9]\d{9})(?![0-9])/);
  if (phoneMatch) result.phone = phoneMatch[1];

  // ---- 3. 邮箱 ----
  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch) result.email = emailMatch[0];

  // ---- 4. 性别 (横排 + 竖排) ----
  const genderMatch =
    header.match(/(?:^|性别[::]?\s*|[|｜\s])([男女])(?:\s*[|｜:,，]|$)/m) ||
    header.match(/[性别]\s*[:：]?\s*([男女])/) ||
    text.match(/[性别]\s*[:：]?\s*([男女])/);
  if (genderMatch) result.gender = genderMatch[1] === "男" ? "M" : "F";

  // ---- 5. 年龄 ----
  const ageMatch = header.match(/(\d{1,2})\s*岁/) || text.match(/(?:年龄)\s*[:：]?\s*(\d{1,2})/);
  if (ageMatch) {
    const age = parseInt(ageMatch[1]);
    if (age >= 18 && age <= 70) result.age = age;
  } else {
    const birthMatch = text.match(/(?:出生年月?|出生日期|出生)\s*[:：]?\s*((?:19|20)\d{2})[.\-/年](\d{1,2})/);
    if (birthMatch) {
      const age = new Date().getFullYear() - parseInt(birthMatch[1]);
      if (age >= 18 && age <= 70) result.age = age;
    }
  }

  // ---- 6. 现居城市 ----
  for (const city of CITIES) {
    // 「现居地址：深圳」这种带"地址/地区/城市"后缀的写法也要认 (2026-12-11 补)
    const re = new RegExp(`(?:现居|所在地|工作地点|居住地|所在城市|坐标|location|city)(?:地址|地区|城市)?\\s*[:：]?\\s*${city}`, "i");
    if (re.test(header)) {
      result.currentCity = city;
      break;
    }
  }
  if (!result.currentCity) {
    // 独占一行的地址 (如「四川省巴中市」「重庆市两江新区」) —— 招聘网站导出的常见写法。
    // 必须是**整行**, 且后面不能跟机构后缀 (否则「重庆财经学院」这种学校名会被当成现居地)。
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.length > 24) continue;
      for (const city of CITIES) {
        const idx = line.indexOf(city);
        if (idx === -1) continue;
        const after = line.slice(idx + city.length);
        if (/^(学院|大学|学校|公司|集团|科技|银行|证券|研究院|研究所|事务所|中心|分公司|校区)/.test(after)) continue;
        if (/[。；;,，]/.test(line)) continue;
        result.currentCity = city;
        break;
      }
      if (result.currentCity) break;
    }
  }
  if (!result.currentCity) {
    for (const city of CITIES) {
      const idx = header.indexOf(city);
      if (idx === -1) continue;
      // 机构名里的城市不算现居地 (「重庆财经学院」的重庆不是他住重庆)
      const after = header.slice(idx + city.length);
      if (/^(学院|大学|学校|公司|集团|科技|银行|证券|研究院|研究所|事务所|中心|分公司|校区)/.test(after)) continue;
      result.currentCity = city;
      break;
    }
  }

  // ---- 7. 最高学历 + 学校 ----
  if (eduBgSection) {
    const schoolMatch = eduBgSection.match(/([\u4e00-\u9fa5]{2,15}(?:大学|学院|理工大学|工业大学|交通大学|科技大学|师范大学|农业大学|医科大学|财经大学|政法大学|邮电大学))/);
    if (schoolMatch && !/(小学|中学|高中|驾校|训练营|补习)/.test(schoolMatch[1])) {
      result.school = schoolMatch[1];
    }
    const eduRank: Array<{ pattern: RegExp; level: string }> = [
      { pattern: /(博士|Ph\.?D)/, level: "博士" },
      { pattern: /(硕士|研究生|MBA|EMBA)/, level: "硕士" },
      { pattern: /(本科|学士|大学本科)/, level: "本科" },
      { pattern: /(大专|专科|高职)/, level: "专科" },
    ];
    for (const e of eduRank) {
      if (e.pattern.test(eduBgSection)) {
        result.education = e.level;
        break;
      }
    }
  }
  // 后备
  if (!result.education) {
    const eduRank: Array<{ pattern: RegExp; level: string }> = [
      { pattern: /(博士|Ph\.?D)/, level: "博士" },
      { pattern: /(硕士|研究生|MBA|EMBA)/, level: "硕士" },
      { pattern: /(本科|学士|大学本科)/, level: "本科" },
      { pattern: /(大专|专科|高职)/, level: "专科" },
    ];
    for (const e of eduRank) {
      if (e.pattern.test(text)) {
        result.education = e.level;
        break;
      }
    }
  }
  if (!result.school) {
    const schoolMatch = text.match(/([\u4e00-\u9fa5]{2,15}(?:大学|学院|理工大学|工业大学|交通大学|科技大学|师范大学|农业大学|医科大学|财经大学|政法大学|邮电大学))/);
    if (schoolMatch && !/(小学|中学|高中|驾校|训练营|补习)/.test(schoolMatch[1])) {
      result.school = schoolMatch[1];
    }
  }

  // ---- 8. 工作年限 ----
  if (workExpSection) {
    const pairs: RegExpExecArray[] = [];
    const pairRe = /((?:19|20)\d{2})[.\-/年]\d{1,2}\s*[-—~到至]\s*(?:(?:19|20)\d{2}[.\-/年]\d{1,2}|今|至今|现在|Present|present)/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(workExpSection)) !== null) pairs.push(pm);
    if (pairs.length > 0) {
      const startYears: number[] = [];
      for (const p of pairs) startYears.push(parseInt(p[1]));
      const minYear = Math.min.apply(null, startYears);
      const years = new Date().getFullYear() - minYear;
      if (years >= 0 && years <= 50) result.totalWorkYears = years;
    } else {
      const yearMatches: number[] = [];
      const yrRe = /(?:19|20)\d{2}/g;
      let ym: RegExpExecArray | null;
      while ((ym = yrRe.exec(workExpSection)) !== null) yearMatches.push(parseInt(ym[0]));
      if (yearMatches.length > 0) {
        const minYear = Math.min.apply(null, yearMatches);
        const years = new Date().getFullYear() - minYear;
        if (years >= 0 && years <= 50) result.totalWorkYears = years;
      }
    }
  }

  // ---- 9. 当前公司 (在"至今"段窗口内查 TOP_COMPANIES) ----
  if (workExpSection) {
    const linesInWork = workExpSection.split(/\r?\n/);
    let recentStart = 0;
    for (let i = 0; i < linesInWork.length; i++) {
      if (/(至今|今$|现在|present|Present)/i.test(linesInWork[i])) {
        recentStart = i;
        break;
      }
    }
    const startLine = Math.max(0, recentStart - 3);
    const endLine = Math.min(linesInWork.length, recentStart + 5);
    const recentSegment = linesInWork.slice(startLine, endLine).join("\n");
    for (const c of TOP_COMPANIES) {
      if (recentSegment.includes(c)) {
        result.currentCompany = c;
        break;
      }
    }
  }

  // ---- 10. 当前职位 (在"至今"段窗口内查职位关键词) ----
  if (workExpSection) {
    const linesInWork = workExpSection.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    let recentStart = 0;
    for (let i = 0; i < linesInWork.length; i++) {
      if (/(至今|今$|现在|present|Present)/i.test(linesInWork[i])) {
        recentStart = i;
        break;
      }
    }
    const startLine = Math.max(0, recentStart - 2);
    const endLine = Math.min(linesInWork.length, recentStart + 5);
    const recentLines = linesInWork.slice(startLine, endLine);
    for (const line of recentLines) {
      if (POSITION_KEYWORDS.test(line)) {
        const fields = line.split(/\s{2,}|\t|\s{4,}/);
        for (const f of fields) {
          if (POSITION_KEYWORDS.test(f) && f.length <= 20) {
            result.currentPosition = f;
            break;
          }
        }
        if (!result.currentPosition && POSITION_KEYWORDS.test(line) && line.length <= 20) {
          result.currentPosition = line;
        }
        if (result.currentPosition) break;
      }
    }
  }

  // ---- 11. 技能 (词典匹配) ----
  const skillsText = skillsSection || text;
  const skillSet = new Set<string>();
  for (const s of SKILLS) {
    const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?:^|[^a-zA-Z0-9+#.])${escaped}(?=[^a-zA-Z0-9+#.]|$)`, "i");
    if (re.test(skillsText)) {
      skillSet.add(s);
    }
  }
  const skillsArr: string[] = [];
  skillSet.forEach(s => skillsArr.push(s));
  result.skills = skillsArr.slice(0, 20);

  // ---- 置信度 ----
  const fields: Array<keyof RegexParseSubResult> = [
    "name", "phone", "email", "gender", "age", "currentCompany",
    "currentPosition", "currentCity", "totalWorkYears", "education", "school",
  ];
  const filled = fields.filter(f => result[f] !== null && result[f] !== "").length;
  result.confidence = Math.round((filled / fields.length) * 100) / 100;
  result.durationMs = Date.now() - t0;

  return result;
}

// ============== 转 30 字段 ResumeParseResult ==============

/** 把 regex 结果转成 30 字段 ResumeParseResult, 缺的字段填 null/空字符串 */
export function regexResultTo30Fields(
  regex: RegexParseSubResult,
  rawText: string,
): ResumeParseResult {
  const genderMap: Record<string, string> = { M: "男", F: "女" };

  // 现公司/现职位优先用**结构化工作经历**里的最新一段 (2026-12-11)。
  //
  // 为什么不用原来的行启发式: 那条规则是「哪一行含职位关键词且不超过 20 字就算现职位」,
  // 很容易抓到描述句 —— 实测「2019.04 - 至今 阿里巴巴集团 高级前端工程师」这份简历,
  // 启发式给出的是「主导活动页与运营平台的开发, 页面性能优化」(第二段工作的描述),
  // 而结构化解析给出的是「阿里巴巴 / 高级前端工程师」。
  //
  // 更要紧的是**内部一致性**: 工作经历子表里存的是「高级前端工程师」,
  // 候选人卡片顶上却写着「主导活动页与运营平台的开发」—— 同一份数据两套说法。
  // 工作经历子表是顾问真正会看的那份, 汇总字段跟它对齐才对。
  const workExps = parseWorkExperiencesFromSection(rawText);
  const projectExps = parseProjectExperiencesFromSection(rawText);
  const latestSeg = pickLatestWorkSegment(
    workExps.map((w) => ({
      company: w.company,
      position: w.position,
      start_date: w.startDate,
      end_date: w.endDate,
    })),
  );
  const currentCompany =
    (latestSeg && String(latestSeg.company ?? "").trim()) || regex.currentCompany;
  let currentPosition =
    (latestSeg && String(latestSeg.position ?? "").trim()) || regex.currentPosition;

  // 职位兜底 (2026-12-11): 应届生/实习生简历没有工作经历, 职位必然空,
  // 但几乎都写了「求职意向: 人力资源」这类标签 —— 对这批人来说那就是他们此刻的职位。
  // 口径与城市兜底一致: 只认标签, 不做全文扫描。
  if (!currentPosition) {
    const intent = positionFromIntent(rawText);
    if (intent) {
      currentPosition = intent;
      console.warn(`[resume-regex] 职位由「求职意向」兜底: ${JSON.stringify(intent)}`);
    }
  }
  // 旧的行启发式会把**段标题**当职位 (实测: 「校内经历人力资源招聘实训项目」)
  if (/^(校内经历|校外经历|校园经历|实践经历|实习经历|工作经历|项目经历|教育经历)/.test(currentPosition || "")) {
    currentPosition = "";
  }

  return {
    // ===== 基础信息 (6) =====
    name: regex.name,
    email: regex.email,
    phone: regex.phone,
    gender: regex.gender ? (genderMap[regex.gender] || regex.gender) : null,
    age: regex.age,
    location: regex.currentCity,

    // ===== 职业 (4) =====
    currentCompany,
    currentPosition,
    currentLevel: null,  // regex 抓不到
    totalWorkYears: regex.totalWorkYears,

    // ===== 期望 (2) =====
    expectedSalary: null,
    expectedLocations: "",

    // ===== 结构化 JSON 字段 (5) - v0.7.30.2 workExperiences 改为 regex 提取 (老版本留空) =====
    workExperiences: JSON.stringify(workExps),
    // 项目经历也走 regex (2026-12-11): 以前写死 "[]" ⇒ 人才画像的项目维度永远是 0,
    // 而批量导入改成 regex 优先之后走这条路的候选人变多了。
    projectExperiences: JSON.stringify(projectExps),
    education: JSON.stringify(
      regex.education || regex.school
        ? [{ degree: regex.education, school: regex.school }]
        : [],
    ),
    careerTimeline: "[]",
    careerGaps: "[]",

    // ===== 多值字段 (4) =====
    skills: regex.skills.join(","),
    // 2026-11-29: regex 路线也补技术栈兜底, 否则走 regex 入库的候选人这一列永远空
    techStack: techStackFromResume(regex.skills.join(","), rawText),
    languages: "",
    certifications: "",

    // ===== 评估字段 (7) - regex 路线留空, 等 LLM 填充 =====
    managementExp: "",
    industryExp: "",
    companyTierHistory: "[]",
    businessFocus: "[]",
    softSkillsSignals: "[]",
    potentialSignals: "[]",
    redFlagSignals: "[]",

    // ===== 原始 (2) =====
    rawResumeText: rawText,
    sourceUrl: null,

    // ===== LLM 元数据 (3) - 标记为 regex 路线 =====
    parseModel: "regex-v3",
    parseTokens: 0,
    parseTime: regex.durationMs,
  };
}

/** 判断 regex 结果置信度是否够用, 低于 0.7 建议 fallback LLM */
export function shouldFallbackToLLM(regex: RegexParseSubResult): boolean {
  return regex.confidence < 0.7;
}
