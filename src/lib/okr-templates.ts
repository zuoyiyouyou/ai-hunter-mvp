// AI Hunter · OKR 10 维度模板 (v0.7.8 新增)
// 维护者 14:08 反馈: "OKR 维度去重后加入图片上的 10 个"
// 10 维度 = 猎头业务完整 funnel, 顾问录入 OKR 时从这 10 模板勾选 + 改 target
//
// 4 阶段分类 (拓源/池子/转化/业绩), 默认 weight 平分 = 0.1 (10 个) 或 0.25 (4 个) 或 0.5 (2 个)

export type OkrDirection = "up" | "down"; // 越高越好 / 越低越好 (周期越短越好)

export interface OkrTemplateItem {
  id: string;             // 模板 ID (kr_template_*)
  title: string;          // 维度名
  unit: string;           // 人/次/家/个/元
  defaultTarget: number;  // 默认 target (顾问录入时可改)
  direction: OkrDirection;
  category: "拓源" | "池子" | "转化" | "业绩";
  description: string;    // 业务含义
}

export const OKR_TEMPLATES: OkrTemplateItem[] = [
  // 拓源 (3 个, 总 weight 0.3)
  {
    id: "kr_template_recommend_contact",
    title: "推荐对接人",
    unit: "人",
    defaultTarget: 20,
    direction: "up",
    category: "拓源",
    description: "向客户/朋友推荐候选人, 建立人才触点",
  },
  {
    id: "kr_template_recommend_client",
    title: "推荐客户",
    unit: "家",
    defaultTarget: 10,
    direction: "up",
    category: "拓源",
    description: "内推的潜在客户, 拓展业务来源",
  },
  {
    id: "kr_template_call_volume",
    title: "电话量",
    unit: "次",
    defaultTarget: 200,
    direction: "up",
    category: "拓源",
    description: "主动外呼量 (漏斗顶端), 包括候选人和客户",
  },
  // 池子 (2 个, 总 weight 0.2)
  {
    id: "kr_template_new_candidate",
    title: "新增人才",
    unit: "人",
    defaultTarget: 30,
    direction: "up",
    category: "池子",
    description: "入池新候选人, 维护人才库新鲜度",
  },
  {
    id: "kr_template_candidate_comm",
    title: "人才沟通",
    unit: "次",
    defaultTarget: 80,
    direction: "up",
    category: "池子",
    description: "主动联系候选人次 (电话/微信/邮件)",
  },
  // 转化 (3 个, 总 weight 0.3)
  {
    id: "kr_template_first_interview",
    title: "一面",
    unit: "次",
    defaultTarget: 15,
    direction: "up",
    category: "转化",
    description: "通过客户一面的次数",
  },
  {
    id: "kr_template_final_interview",
    title: "终面",
    unit: "次",
    defaultTarget: 8,
    direction: "up",
    category: "转化",
    description: "通过客户终面的次数",
  },
  {
    id: "kr_template_offer",
    title: "Offer",
    unit: "个",
    defaultTarget: 5,
    direction: "up",
    category: "转化",
    description: "发出的 offer 数 (含口头/书面)",
  },
  // 业绩 (2 个, 总 weight 0.2)
  {
    id: "kr_template_offer_revenue",
    title: "Offer 业绩",
    unit: "元",
    defaultTarget: 280000,
    direction: "up",
    category: "业绩",
    description: "签约的 offer 总金额 (元)",
  },
  {
    id: "kr_template_payment_revenue",
    title: "回款业绩",
    unit: "元",
    defaultTarget: 200000,
    direction: "up",
    category: "业绩",
    description: "实际到账金额 (元), 按回款时间计入",
  },
];

/**
 * 按 category 聚合, 顾问录入 OKR 时分组显示
 */
export function getTemplatesByCategory(): Record<string, OkrTemplateItem[]> {
  const out: Record<string, OkrTemplateItem[]> = {};
  for (const t of OKR_TEMPLATES) {
    if (!out[t.category]) out[t.category] = [];
    out[t.category].push(t);
  }
  return out;
}

/**
 * 给定勾选的 template IDs, 返回初始 KR 数组 (顾问录入时用)
 * 每个 KR 包含 id/title/unit/target/current/direction, current 初始为 0
 */
export interface OkrKrInput {
  id: string;             // kr_<rand> 随机
  templateId: string;      // kr_template_*
  title: string;
  unit: string;
  target: number;
  current: number;         // 初始 0
  direction: OkrDirection;
  category: string;
  weight: number;          // 0-1, 默认按数量平均
  note?: string;
}

export function buildKrsFromTemplateIds(selectedTemplateIds: string[]): OkrKrInput[] {
  const items = OKR_TEMPLATES.filter((t) => selectedTemplateIds.includes(t.id));
  const weight = items.length > 0 ? 1 / items.length : 0;
  return items.map((t) => ({
    id: `kr_${Math.random().toString(36).slice(2, 8)}_${t.id.slice(-4)}`,
    templateId: t.id,
    title: t.title,
    unit: t.unit,
    target: t.defaultTarget,
    current: 0,
    direction: t.direction,
    category: t.category,
    weight,
  }));
}

/**
 * 计算 KR progress (0-1), 考虑 direction
 * up: current/target
 * down: 1 - current/target (但 clamp 0-1)
 */
export function computeKrProgress(kr: { current: number; target: number; direction: OkrDirection }): number {
  if (kr.target === 0) return 0;
  if (kr.direction === "up") {
    return Math.max(0, Math.min(1, kr.current / kr.target));
  }
  // down: 越低越好, 0% 表示完美
  return Math.max(0, Math.min(1, 1 - kr.current / kr.target));
}

/**
 * 计算 KR health (green/yellow/red)
 * >= 0.75 green / >= 0.5 yellow / < 0.5 red
 */
export type KrHealth = "green" | "yellow" | "red";

export function computeKrHealth(progress: number): KrHealth {
  if (progress >= 0.75) return "green";
  if (progress >= 0.5) return "yellow";
  return "red";
}

/**
 * 计算 O 整体 progress (所有 KR 加权平均)
 */
export function computeObjectiveProgress(krs: { weight: number; current: number; target: number; direction: OkrDirection }[]): number {
  if (krs.length === 0) return 0;
  const sum = krs.reduce((s, k) => s + computeKrProgress(k) * k.weight, 0);
  return sum;
}
