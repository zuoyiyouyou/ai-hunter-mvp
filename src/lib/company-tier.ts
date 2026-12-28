// 公司层级识别 (2026-11-30 第二十七轮)
//
// 为什么需要它:
//   画像原有的 22 个子指标, 全部从"技术描述文本"里提取信号 —— 技能、项目、成果、软技能。
//   这导致一个结构性问题: 「简历详实度」成了所有指标的共同因子,
//   简历写得长的人每项都高, 于是专业能力与成长潜力跨维度相关 0.66, 同时区分度被压窄。
//
//   公司层级是简历里**唯一一处与技术文本无关**的强信号:
//     同样 10 年经验, 在字节做到技术专家 vs 在 20 人公司叫"架构师",
//     市场价差 2-3 倍, 这是真实差异, 而画像此前完全没有捕捉。
//
//   由于它与现有指标近似正交, 加入后能同时做到两件事:
//     1) 抬高专业能力的方差 (区分度)
//     2) 稀释与其他维度的共享方差 (降相关)
//   这两件事在原结构里是互相冲突的, 靠调权重解决不了。
//
// 打分口径 (刻意保守):
//   T1 一线平台 88 / T2 知名中大型 76 / T3 一般企业 58 / T4 无法识别 50
//   strength 只给 0.6 —— 公司强不等于个人强, 大厂也有长期不动的人。
//   所以它只作为"平台层级"参与专业能力, 权重压到 0.18, 不主导判断。

export type CompanyTier = "T1" | "T2" | "T3" | "T4";

export interface CompanyTierResult {
  tier: CompanyTier;
  /** 平台层级得分。雇主要么能识别、要么不能 —— 不能识别时为 null, 由画像记为缺失 */
  score: number | null;
  /** 命中的最高层级公司名 (用于证据展示) */
  best: string | null;
  /** 有多少段经历落在 T1/T2 平台 */
  strongCount: number;
  totalCount: number;
  evidence: string;
}

// 一线平台: 互联网大厂 + 全球顶级科技外企。
// 注意: 只收"进入门槛高、市场普遍认这个招牌"的公司, 不收"名气大但 IT 非核心"的。
const TIER1 = [
  "字节跳动", "字节", "bytedance", "阿里巴巴", "阿里", "alibaba", "蚂蚁集团", "蚂蚁金服", "ant group",
  "腾讯", "tencent", "百度", "baidu", "美团", "meituan", "京东", "jd.com", "拼多多", "pinduoduo",
  "网易", "netease", "快手", "kuaishou", "滴滴", "didi", "小米", "xiaomi", "华为", "huawei",
  "shein", "希音", "大疆", "dji", "商汤", "sensetime", "旷视", "megvii", "地平线", "horizon robotics",
  "谷歌", "google", "微软", "microsoft", "亚马逊", "amazon", "苹果", "apple", "meta", "facebook",
  "英伟达", "nvidia", "高通", "qualcomm", "英特尔", "intel", "甲骨文", "oracle",
];

// 知名中大型 / 头部上市 / 一线外企咨询
const TIER2 = [
  "深信服", "sangfor", "金蝶", "kingdee", "用友", "yonyou", "中兴", "zte", "浪潮", "inspur",
  "科大讯飞", "iflytek", "海康", "hikvision", "大华", "dahua", "舜宇", "sunny optical",
  "汇川", "inovance", "比亚迪", "byd", "宁德时代", "catl", "美的", "midea", "格力", "gree",
  "海尔", "haier", "tcl", "创维", "skyworth", "京东方", "boe", "中芯国际", "smic",
  "长江存储", "ymtc", "韦尔股份", "兆易创新", "紫光", "unis", "展讯", "锐捷", "ruijie",
  "新华三", "h3c", "星网锐捷", "烽火", "fiberhome", "普联", "tp-link", "汇顶", "goodix",
  "平安", "ping an", "招商银行", "中国银行", "工商银行", "建设银行", "农业银行", "交通银行",
  "中国电信", "中国移动", "中国联通", "国家电网", "中石油", "中石化", "中国中车",
  "埃森哲", "accenture", "德勤", "deloitte", "毕马威", "kpmg", "普华永道", "pwc", "安永", "ey",
  "ibm", "sap", "思科", "cisco", "西门子", "siemens", "施耐德", "schneider", "abb",
  "唯品会", "vipshop", "携程", "ctrip", "去哪儿", "微博", "weibo", "新浪", "sina", "搜狐", "sohu",
  "360", "奇虎", "猎豹", "b站", "哔哩哔哩", "bilibili", "知乎", "zhihu", "小红书", "xiaohongshu",
  "理想汽车", "蔚来", "nio", "小鹏", "xpeng", "特斯拉", "tesla", "大华股份",
];

// 外包/人力服务商 —— 常驻大厂办公, 简历里写"服务华为/腾讯", 容易被误判为大厂经历。
// 这类经历的平台层级按 T3 计 (雇主是外包公司), 而不是按驻场客户。
const OUTSOURCING = [
  "中软国际", "博彦科技", "软通动力", "文思海辉", "中软", "东软", "neusoft", "神州数码",
  "宇信科技", "高伟达", "京北方", "法本信息", "润和软件", "天源迪科", "先进数通", "宝信软件",
];

// 持牌金融机构 —— 证券 / 银行 / 保险 / 公募基金 / 期货 / 信托。
//
// 2026-12-01 第六十一轮新增。这几类机构需要牌照, 且牌照本身有资本金门槛,
// 所以「有牌照」是**可判定的结构信号**, 不是猜名字:
// 民生证券、招商证券、华泰证券这类不在白名单里, 但它们一定不是"一般企业"。
// 刻意不收「资产管理」「投资管理」—— 这两个词门槛低, 大量小私募也这么叫, 收了会误判。
const LICENSED_FINANCE = [
  "证券", "银行", "保险", "人寿", "财险", "再保险", "基金", "期货", "信托",
];

function norm(s: string): string {
  return s.replace(/[\s（）()·・.,，、\-—_]/g, "").toLowerCase();
}

function matchAny(name: string, list: string[]): string | null {
  const n = norm(name);
  if (!n) return null;
  for (const kw of list) {
    const k = norm(kw);
    if (k && n.includes(k)) return kw;
  }
  return null;
}

const SCORE: Record<"T1" | "T2" | "T3", number> = { T1: 88, T2: 76, T3: 58 };

/**
 * 从工作经历里识别公司层级。
 *
 * 取"最好的一段经历"定档, 而不是平均 —— 在小公司待过, 不抹掉曾在头部平台的经历;
 * 但用"强平台经历占比"做 ±6 的微调, 全是小公司却在简历里写了一次大厂实习的, 不该按 T1 算。
 *
 * ===== 第六十一轮: 未收录的雇主不再按 T3 打分 =====
 * 原实现是 `t1 ? "T1" : t2 ? "T2" : "T3"` —— 任何不在白名单里的公司一律吃 T3 的 58 分。
 * 但 T3 的意思是「一般企业」, 那是一个**判断**; 而白名单里没有这家公司, 只是一个**无知**。
 * 白名单只有约 100 家, A 股上市公司就有 5000 多家, 于是第 4 批 60 份里 42 份被判 T3 ——
 * 万兴科技 (A 股上市)、民生证券 (持牌券商) 都在里面。
 *
 * 这不是"尺子偏严", 是拿不知道当知道用。所以现在:
 *   - 白名单命中 T1/T2 → 按名单打分
 *   - 持牌金融机构 → T2 (结构信号, 见 LICENSED_FINANCE)
 *   - 只有外包/人力服务商 → T3 (这是已知分类, 不是无知)
 *   - 其余全部 → T4「未收录」, score = null, 由画像侧记为缺失
 * 宁可显示"这家雇主未收录, 平台层级不做判断", 也不要给一个 58 分的假判断。
 */
export function companyTierOf(companies: unknown[]): CompanyTierResult | null {
  const names = companies
    .map((c) => (typeof c === "string" ? c.trim() : ""))
    .filter((c) => c.length >= 2);
  if (!names.length) return null;

  let bestTier: "T1" | "T2" | "T3" | null = null;
  let bestName: string | null = null;
  let strongCount = 0;
  let outsourcingHits = 0;
  let unknownCount = 0;
  let financeHits = 0;

  for (const name of names) {
    if (matchAny(name, OUTSOURCING) !== null) {
      outsourcingHits++;
      continue;
    }
    const t1 = matchAny(name, TIER1);
    const t2 = t1 ? null : matchAny(name, TIER2);
    let tier: "T1" | "T2" | null = t1 ? "T1" : t2 ? "T2" : null;
    if (!tier && matchAny(name, LICENSED_FINANCE) !== null) {
      tier = "T2";
      financeHits++;
    }
    if (!tier) {
      unknownCount++;
      continue;
    }
    if (tier === "T1" || tier === "T2") strongCount++;
    if (bestTier === null || SCORE[tier] > SCORE[bestTier]) {
      bestTier = tier;
      bestName = name;
    }
  }

  const total = names.length;

  // 一段可识别的平台都没有
  if (bestTier === null) {
    if (outsourcingHits > 0 && unknownCount === 0) {
      // 全是外包公司: 这是已知分类, 给 T3 并说明
      return {
        tier: "T3",
        score: Math.max(40, SCORE.T3 - 4),
        best: null,
        strongCount: 0,
        totalCount: total,
        evidence: `${outsourcingHits}/${total} 段为外包/人力服务商, 平台层级按一般企业计`,
      };
    }
    // 认不出来的雇主: 不判分。宁可缺一项, 也不给假分数。
    return {
      tier: "T4",
      score: null,
      best: null,
      strongCount: 0,
      totalCount: total,
      evidence: `${unknownCount}/${total} 段雇主未收录 (未在头部/上市/持牌机构名单内), 平台层级不做判断`,
    };
  }

  const ratio = strongCount / total;
  // 强平台占比微调: 全覆盖 +6, 完全没有 -4
  const adj = ratio >= 0.8 ? 6 : ratio >= 0.5 ? 3 : ratio > 0 ? 0 : -4;
  const score = Math.max(40, Math.min(94, SCORE[bestTier] + adj));

  const label = { T1: "一线平台", T2: "知名中大型" }[bestTier];
  const parts = [`最高层级 ${label}${bestName ? ` (${bestName})` : ""}`, `${strongCount}/${total} 段在头部或知名平台`];
  if (financeHits) parts.push(`${financeHits} 段为持牌金融机构`);
  if (outsourcingHits) parts.push(`${outsourcingHits} 段为外包/人力服务商 (不计入平台层级)`);
  if (unknownCount) parts.push(`${unknownCount} 段雇主未收录, 未计入`);

  return {
    tier: bestTier,
    score,
    best: bestName,
    strongCount,
    totalCount: total,
    evidence: parts.join(", "),
  };
}
