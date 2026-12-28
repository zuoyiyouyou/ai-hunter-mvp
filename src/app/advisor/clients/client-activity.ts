// AI Hunter · 客户联系活跃度口径 (2026-12-28 品聘借鉴 · 客户模块)
//
// 口径 (全模块唯一实现, 列表 / 详情 / 测试共用):
//   - 「多久未联系」= 当前时间 - 该客户最新一条 ClientContactLog.contactedAt
//   - 没有任何联系记录 => 从未联系 (天数为 null)
//   - 筛选阈值按「超过 N 天」累积:
//       超 1 个月 > 30 天 / 超 2 个月 > 60 天 / 超 3 个月 > 90 天 / 超 6 个月 > 180 天
//     (超过 6 个月的客户同时命中 1 / 2 / 3 个月档, 方便只看「3 个月以上没联系」)
//   - 展示分档按最长档位归桶: 超 6 个月 > 超 3 个月 > 超 2 个月 > 超 1 个月 > 1 个月内

export type ContactGapBucket = "never" | "recent" | "gt1m" | "gt2m" | "gt3m" | "gt6m";
export type ContactGapFilter = "never" | "gt1m" | "gt2m" | "gt3m" | "gt6m";
export type ContactTime = Date | string | number | null | undefined;

export const CONTACT_GAP_LABEL: Record<ContactGapBucket, string> = {
  never: "从未联系",
  recent: "1 个月内",
  gt1m: "超 1 个月",
  gt2m: "超 2 个月",
  gt3m: "超 3 个月",
  gt6m: "超 6 个月",
};

export const CONTACT_FILTER_OPTIONS: Array<{ value: ContactGapFilter; label: string }> = [
  { value: "never", label: "从未联系" },
  { value: "gt1m", label: "超 1 个月" },
  { value: "gt2m", label: "超 2 个月" },
  { value: "gt3m", label: "超 3 个月" },
  { value: "gt6m", label: "超 6 个月" },
];

export const CONTACT_GAP_THRESHOLDS: Record<Exclude<ContactGapFilter, "never">, number> = {
  gt1m: 30,
  gt2m: 60,
  gt3m: 90,
  gt6m: 180,
};

const DAY_MS = 86400000;

export function toValidDate(v: ContactTime): Date | null {
  if (v === null || v === undefined || v === "") return null;
  const d = v instanceof Date ? v : new Date(v as string | number);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 距最近一次联系过了多少天; 从未联系 (或时间非法) 返回 null */
export function daysSinceLastContact(lastContactedAt: ContactTime, now: Date = new Date()): number | null {
  const d = toValidDate(lastContactedAt);
  if (!d) return null;
  return Math.floor((now.getTime() - d.getTime()) / DAY_MS);
}

/** 展示分档 (按最长档位归桶) */
export function contactGapBucket(lastContactedAt: ContactTime, now: Date = new Date()): ContactGapBucket {
  const days = daysSinceLastContact(lastContactedAt, now);
  if (days === null) return "never";
  if (days > CONTACT_GAP_THRESHOLDS.gt6m) return "gt6m";
  if (days > CONTACT_GAP_THRESHOLDS.gt3m) return "gt3m";
  if (days > CONTACT_GAP_THRESHOLDS.gt2m) return "gt2m";
  if (days > CONTACT_GAP_THRESHOLDS.gt1m) return "gt1m";
  return "recent";
}

/** 筛选命中: 从未联系只看无记录; 其余按 > N 天累积阈值 */
export function matchesContactGap(
  lastContactedAt: ContactTime,
  filter: ContactGapFilter | "all" | "" | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!filter || filter === "all") return true;
  const days = daysSinceLastContact(lastContactedAt, now);
  if (filter === "never") return days === null;
  if (days === null) return false;
  return days > CONTACT_GAP_THRESHOLDS[filter];
}

/** 从联系记录里取每个客户最新一条 contactedAt, 返回 clientId -> ISO 字符串 */
export function lastContactMap(
  logs: Array<{ clientId: string; contactedAt: ContactTime }>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const log of logs) {
    const d = toValidDate(log.contactedAt);
    if (!d || !log.clientId) continue;
    const prev = out[log.clientId];
    if (!prev || d.getTime() > new Date(prev).getTime()) out[log.clientId] = d.toISOString();
  }
  return out;
}

/** 列表「最近联系」列文案: 从未联系 / 今天 / N 天前 */
export function formatLastContact(lastContactedAt: ContactTime, now: Date = new Date()): string {
  const days = daysSinceLastContact(lastContactedAt, now);
  if (days === null) return "从未联系";
  if (days <= 0) return "今天";
  return `${days} 天前`;
}

/** 客户健康度中文名 (advisor 用 GOOD/WARN/DEAD, 历史数据里也有 FAIR/POOR) */
export const CLIENT_HEALTH_LABEL: Record<string, string> = {
  GOOD: "健康",
  FAIR: "一般",
  WARN: "观察",
  POOR: "差",
  DEAD: "失效",
};

export const HEALTH_FILTER_OPTIONS: string[] = ["GOOD", "FAIR", "WARN", "POOR"];

/** 联系记录类型 (ClientContactLog.type) */
export const CONTACT_LOG_TYPE_LABEL: Record<string, string> = {
  call: "电话",
  visit: "拜访",
  wechat: "微信",
  email: "邮件",
  note: "备注",
};

export const CONTACT_LOG_TYPES: string[] = ["call", "visit", "wechat", "email", "note"];
