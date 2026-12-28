// AI Hunter · 人才画像 v3 · 院校层次判定 (2026-11-27)
//
// 背景 (真实数据暴露的 bug):
//   原先 talent-profile.ts 用
//     /c9|清华|北大|复旦|上交|浙大|中科大|南大|哈工大|西安交大/.test(schoolText)
//   在院校文本里做 **中文简称子串** 匹配, 造成严重误判:
//     - 「中南大学」包含「南大」 ⇒ 命中 C9 分支, 给 96 分
//     - 「东北大学」包含「北大」 ⇒ 同样被判为 C9
//   实测 02-新材料研发 (中南大学, 985) 院校层次得 96 分, 与清华北大同档, 明显失真。
//
// 方案:
//   1. 改用 **完整校名白名单**, 不再用两字简称做子串匹配
//   2. 匹配顺序 **按校名长度降序** —— 否则「西安电子科技大学」(211) 会先命中
//      「电子科技大学」(985) 的子串, 又是一次误判
//   3. 校名识别不到时, 才回退到 schoolTier 字段里显式写明的 "985/211/双一流" 文案
//   4. 都识别不到 ⇒ 普通本科 62, 不再默认给高分
//
// 纯函数, 零依赖, 客户端安全。

export interface SchoolTierResult {
  /** 0-100 */
  score: number;
  /** 档位文字, 如 "C9" / "985" / "211/双一流" / "普通本科" / "海外院校" */
  tier: string;
  /** 命中依据, 用于 evidence 展示 */
  matched: string;
}

/** 档位分档 (越靠前越优先匹配) */
const TIER_SCORE = {
  c9: 96,
  p985: 92,
  p211: 82,
  overseas: 85,
  ordinary: 62,
} as const;

/** C9 联盟 (九校联盟) */
const C9 = [
  "清华大学",
  "北京大学",
  "复旦大学",
  "上海交通大学",
  "浙江大学",
  "中国科学技术大学",
  "南京大学",
  "哈尔滨工业大学",
  "西安交通大学",
];

/** 其余 985 (共 39 所 - C9 9 所 = 30 所) */
const P985 = [
  "中国人民大学",
  "北京航空航天大学",
  "北京理工大学",
  "中国农业大学",
  "北京师范大学",
  "中央民族大学",
  "南开大学",
  "天津大学",
  "大连理工大学",
  "吉林大学",
  "同济大学",
  "华东师范大学",
  "东南大学",
  "厦门大学",
  "山东大学",
  "中国海洋大学",
  "武汉大学",
  "华中科技大学",
  "湖南大学",
  "中南大学",
  "中山大学",
  "华南理工大学",
  "四川大学",
  "电子科技大学",
  "重庆大学",
  "西北工业大学",
  "兰州大学",
  "国防科技大学",
  "西北农林科技大学",
  "东北大学",
];

/** 211 / 双一流 (节选常见校名; 不在名单内的统一按普通本科计) */
const P211 = [
  "西安电子科技大学",
  "北京邮电大学",
  "北京交通大学",
  "北京科技大学",
  "北京化工大学",
  "北京工业大学",
  "北京林业大学",
  "北京中医药大学",
  "华北电力大学",
  "中国政法大学",
  "中央财经大学",
  "对外经济贸易大学",
  "上海财经大学",
  "上海大学",
  "东华大学",
  "华东理工大学",
  "上海外国语大学",
  "南京航空航天大学",
  "南京理工大学",
  "南京师范大学",
  "河海大学",
  "苏州大学",
  "江南大学",
  "中国药科大学",
  "合肥工业大学",
  "安徽大学",
  "武汉理工大学",
  "华中师范大学",
  "中南财经政法大学",
  "中国地质大学",
  "华中农业大学",
  "暨南大学",
  "华南师范大学",
  "西南交通大学",
  "西南财经大学",
  "四川农业大学",
  "西北大学",
  "长安大学",
  "陕西师范大学",
  "中国矿业大学",
  "中国石油大学",
  "天津医科大学",
  "郑州大学",
  "湖南师范大学",
  "福州大学",
  "南昌大学",
  "广西大学",
  "云南大学",
  "贵州大学",
  "太原理工大学",
  "河北工业大学",
  "内蒙古大学",
  "辽宁大学",
  "大连海事大学",
  "东北师范大学",
  "哈尔滨工程大学",
  "东北林业大学",
  "东北农业大学",
];

/** 校名 → 档位 索引, 按校名长度降序 (长名优先, 避免子串抢匹配) */
const INDEX: { name: string; score: number; tier: string }[] = [
  ...C9.map((name) => ({ name, score: TIER_SCORE.c9, tier: "C9" })),
  ...P985.map((name) => ({ name, score: TIER_SCORE.p985, tier: "985" })),
  ...P211.map((name) => ({ name, score: TIER_SCORE.p211, tier: "211/双一流" })),
].sort((a, b) => b.name.length - a.name.length);

/** 海外院校信号 */
const OVERSEAS_RE =
  /海外|留学|国外|境外|qs\s*top|qs\s*\d|times\s*higher|常春藤|藤校|ivy|university|institute of technology|college/i;

/** 显式档位文案 → 分数 (校名识别不到时的兜底) */
const HINT_RULES: { re: RegExp; score: number; tier: string }[] = [
  { re: /c9|九校联盟/i, score: TIER_SCORE.c9, tier: "C9" },
  { re: /985/, score: TIER_SCORE.p985, tier: "985" },
  { re: /211|双一流/, score: TIER_SCORE.p211, tier: "211/双一流" },
];

function normSchool(s: string): string {
  return String(s || "")
    .replace(/[\s\u3000]+/g, "")
    .replace(/[（(].*?[)）]/g, "");
}

/**
 * 判定院校层次。
 *
 * @param school    院校名 (Education.school)
 * @param tierHint  Education.schoolTier 之类的显式档位文案, 可为空
 * @returns 判定结果; 院校信息完全缺失时返回 null (由调用方按 missing 处理)
 */
export function schoolTierScore(
  school: string | null | undefined,
  tierHint?: string | null
): SchoolTierResult | null {
  const name = normSchool(String(school || ""));
  const hint = String(tierHint || "");

  // 1. 完整校名精确优先 (长名在前)
  if (name) {
    for (const item of INDEX) {
      if (name.includes(item.name)) {
        return { score: item.score, tier: item.tier, matched: item.name };
      }
    }
    // 2. 海外院校 (校名带英文或明确海外信号)
    if (OVERSEAS_RE.test(name) || /^[a-zA-Z\s.'&-]+$/.test(name)) {
      return { score: TIER_SCORE.overseas, tier: "海外院校", matched: name };
    }
  }

  // 3. 显式档位文案
  const hintText = `${name} ${hint}`;
  for (const rule of HINT_RULES) {
    if (rule.re.test(hintText)) {
      return { score: rule.score, tier: rule.tier, matched: hint.trim() || name };
    }
  }
  if (name && OVERSEAS_RE.test(hintText)) {
    return { score: TIER_SCORE.overseas, tier: "海外院校", matched: name };
  }

  // 4. 有校名但不在任何名单 ⇒ 普通本科
  if (name) {
    return { score: TIER_SCORE.ordinary, tier: "普通本科", matched: name };
  }
  if (hint.trim()) {
    return { score: TIER_SCORE.ordinary, tier: "普通本科", matched: hint.trim() };
  }
  return null;
}
