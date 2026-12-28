// AI Hunter · 平台化基础 · 配额守护 (M2-8)
// 文件: src/lib/platform/quota-guard.ts
//
// 职责:
//   1. 跟踪每个 LLMKey 的实时用量 (日 / 月 / 总)
//   2. 计算剩余配额 + 告警等级 (ok / warning / critical)
//   3. 定时扫描所有 key, 80% / 95% 触发飞书 P1 告警
//   4. 持久化到 prisma LLMUsageLog (跟 LLMUsage 区分, 平台用)
//
// 跟 src/lib/llm-key-manager.ts 的边界:
//   - llm-key-manager.trackUsage: 业务用, 写 LLMUsage, 含 caller/candidateId/projectId
//   - 本模块 QuotaTracker: 平台用, 写 LLMUsageLog, 强调 quota 监控 + 告警
//   - 两者互不干扰, 数据可独立分析
//
// 告警去重 (铁律):
//   - 同一 keyId + level (warning/critical) 5min 内不重复推
//   - 用 in-memory Map, 单进程够用, 进程重启重新计数 (生产可换 Redis)

import { prisma } from "@/lib/prisma";
import { sendNotifyCard } from "@/lib/feishu-notify";
import { decryptKey } from "@/lib/llm-key-manager";

// ============== 类型 ==============

export type AlertLevel = "ok" | "warning" | "critical";

export interface QuotaSnapshot {
  keyId: string;
  keyHint: string;
  modelName: string;
  providerName: string;
  quotaMonthlyTokens: number | null;  // null = 未知
  monthlyUsedTokens: number;
  dailyUsedTokens: number;
  totalUsedTokens: number;
  remaining: number | null;           // null = 配额未知
  percent: number;                    // 0-100+
  alertLevel: AlertLevel;
  lastUsedAt: Date | null;
  lastErrorAt: Date | null;
  errorRate: number;                  // 0-1
  isActive: boolean;
  isDead: boolean;
}

export interface RecordUsageInput {
  keyId: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  success: boolean;
  errorCode?: string | null;
  latencyMs: number;
}

export interface CheckAndAlertResult {
  scanned: number;
  alerts: { keyId: string; level: AlertLevel; percent: number }[];
  deduped: { keyId: string; level: AlertLevel; sinceMs: number }[];
}

// ============== 常量 ==============

const ALERT_THRESHOLD_80 = Number(process.env.LLM_ALERT_THRESHOLD_80 || 80);
const ALERT_THRESHOLD_95 = Number(process.env.LLM_ALERT_THRESHOLD_95 || 95);
const ALERT_DEDUPE_MS = Number(process.env.PLATFORM_ALERT_DEDUPE_MS || 5 * 60 * 1000);

// ============== 告警去重缓存 ==============

interface AlertDedupEntry {
  level: AlertLevel;
  sentAt: number;
}

const alertDedupMap = new Map<string, AlertDedupEntry>();

/** 内部: 检查给定 keyId+level 是否在去重窗口内 */
function isInDedupWindow(keyId: string, level: AlertLevel, now: number = Date.now()): { deduped: boolean; sinceMs: number } {
  const entry = alertDedupMap.get(keyId);
  if (!entry) return { deduped: false, sinceMs: 0 };
  if (entry.level !== level) return { deduped: false, sinceMs: 0 };
  const sinceMs = now - entry.sentAt;
  if (sinceMs < ALERT_DEDUPE_MS) {
    return { deduped: true, sinceMs };
  }
  return { deduped: false, sinceMs };
}

/** 内部: 标记告警已发送 */
function markAlertSent(keyId: string, level: AlertLevel, now: number = Date.now()): void {
  alertDedupMap.set(keyId, { level, sentAt: now });
}

/** 内部: 清理过期条目 (定时器调用, 防内存泄漏) */
export function clearExpiredDedupEntries(now: number = Date.now()): number {
  let cleared = 0;
  for (const [k, v] of alertDedupMap.entries()) {
    if (now - v.sentAt > ALERT_DEDUPE_MS * 2) {
      alertDedupMap.delete(k);
      cleared++;
    }
  }
  return cleared;
}

/** 测试用: 重置去重缓存 */
export function _resetDedupCache(): void {
  alertDedupMap.clear();
}

/** 测试用: 查当前去重缓存大小 */
export function _getDedupCacheSize(): number {
  return alertDedupMap.size;
}

// ============== 主类 ==============

export class QuotaTracker {
  /**
   * 记录一次 LLM 调用 (走 prisma LLMUsageLog)
   * - 异步写库, 不阻塞调用方
   * - 错误不抛出, 静默 + console.error (平台监控不应破坏业务)
   */
  async recordUsage(input: RecordUsageInput): Promise<{ logged: boolean; id?: string }> {
    if (!input.keyId) {
      return { logged: false };
    }
    if (typeof input.promptTokens !== "number" || input.promptTokens < 0) {
      input.promptTokens = 0;
    }
    if (typeof input.completionTokens !== "number" || input.completionTokens < 0) {
      input.completionTokens = 0;
    }
    if (typeof input.totalTokens !== "number" || input.totalTokens < 0) {
      input.totalTokens = input.promptTokens + input.completionTokens;
    }
    if (typeof input.latencyMs !== "number" || input.latencyMs < 0) {
      input.latencyMs = 0;
    }

    try {
      const row = await prisma.lLMUsageLog.create({
        data: {
          keyId: input.keyId,
          model: input.model || "unknown",
          promptTokens: input.promptTokens,
          completionTokens: input.completionTokens,
          totalTokens: input.totalTokens,
          success: input.success,
          errorCode: input.errorCode || null,
          latencyMs: input.latencyMs,
        },
        select: { id: true },
      });
      return { logged: true, id: row.id };
    } catch (e) {
      console.error("[QuotaTracker] recordUsage failed:", e);
      return { logged: false };
    }
  }

  /**
   * 查某 key 某天的 token 用量 (0 时区按 UTC 划分, 跟 prisma 默认 createdAt 一致)
   * @param date 可选, 默认 = 今天
   */
  async getDailyUsage(keyId: string, date?: Date): Promise<number> {
    if (!keyId) return 0;
    const target = date || new Date();
    const dayStart = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), target.getUTCDate(), 0, 0, 0, 0));
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

    const agg = await prisma.lLMUsageLog.aggregate({
      where: {
        keyId,
        createdAt: { gte: dayStart, lt: dayEnd },
        success: true,
      },
      _sum: { totalTokens: true },
    });
    return agg._sum.totalTokens || 0;
  }

  /**
   * 查某 key 某月 (yearMonth = "2026-08" 格式) 的 token 用量
   * - null/不传 = 当前月
   */
  async getMonthlyUsage(keyId: string, yearMonth?: string): Promise<number> {
    if (!keyId) return 0;
    let y: number, m: number;
    if (yearMonth) {
      const parts = yearMonth.split("-");
      y = Number(parts[0]);
      m = Number(parts[1]);
      if (Number.isNaN(y) || Number.isNaN(m) || m < 1 || m > 12) {
        return 0;
      }
    } else {
      const now = new Date();
      y = now.getUTCFullYear();
      m = now.getUTCMonth() + 1;
    }
    const monthStart = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0));
    const monthEnd = new Date(Date.UTC(y, m, 1, 0, 0, 0, 0));

    const agg = await prisma.lLMUsageLog.aggregate({
      where: {
        keyId,
        createdAt: { gte: monthStart, lt: monthEnd },
        success: true,
      },
      _sum: { totalTokens: true },
    });
    return agg._sum.totalTokens || 0;
  }

  /**
   * 查某 key 的总 token 用量 (本月)
   * - 跟 getMonthlyUsage(keyId) 等价, 便捷方法
   */
  async getTotalUsage(keyId: string): Promise<number> {
    return this.getMonthlyUsage(keyId);
  }

  /**
   * 查某 key 的错误率 (0-1)
   * - 窗口: 最近 7 天
   */
  async getErrorRate(keyId: string, windowDays: number = 7): Promise<number> {
    if (!keyId) return 0;
    const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000);
    const [total, errors] = await Promise.all([
      prisma.lLMUsageLog.count({ where: { keyId, createdAt: { gte: since } } }),
      prisma.lLMUsageLog.count({ where: { keyId, createdAt: { gte: since }, success: false } }),
    ]);
    return total > 0 ? errors / total : 0;
  }

  /**
   * 查某 key 的配额状态
   * - 配额未知 (quotaMonthlyTokens=null) → percent=0, alertLevel=ok, remaining=null
   * - 配额 0 → percent=0, alertLevel=ok (无意义)
   */
  async getQuotaStatus(keyId: string): Promise<QuotaSnapshot | null> {
    if (!keyId) return null;
    const key = await prisma.lLMKey.findUnique({
      where: { id: keyId },
      select: {
        id: true,
        keyHint: true,
        quotaMonthlyTokens: true,
        usedTokens: true,
        isActive: true,
        isDead: true,
        lastUsedAt: true,
        lastErrorAt: true,
        model: {
          select: {
            name: true,
            provider: { select: { name: true } },
          },
        },
      },
    });
    if (!key) return null;

    const [dailyUsed, monthlyUsed, errorRate] = await Promise.all([
      this.getDailyUsage(keyId),
      this.getMonthlyUsage(keyId),
      this.getErrorRate(keyId),
    ]);

    const quota = key.quotaMonthlyTokens || null;
    // 优先用 LLMUsageLog 实时聚合 (本模块数据源)
    // 兜底用 LLMKey.usedTokens (老数据, llm-key-manager.trackUsage 写)
    const effectiveUsed = monthlyUsed > 0 ? monthlyUsed : key.usedTokens;
    const percent = quota && quota > 0 ? (effectiveUsed / quota) * 100 : 0;
    const remaining = quota && quota > 0 ? Math.max(0, quota - effectiveUsed) : null;

    let alertLevel: AlertLevel = "ok";
    if (quota && quota > 0) {
      if (percent >= ALERT_THRESHOLD_95) alertLevel = "critical";
      else if (percent >= ALERT_THRESHOLD_80) alertLevel = "warning";
    }

    return {
      keyId: key.id,
      keyHint: key.keyHint,
      modelName: key.model.name,
      providerName: key.model.provider.name,
      quotaMonthlyTokens: quota,
      monthlyUsedTokens: effectiveUsed,
      dailyUsedTokens: dailyUsed,
      totalUsedTokens: effectiveUsed,
      remaining,
      percent,
      alertLevel,
      lastUsedAt: key.lastUsedAt,
      lastErrorAt: key.lastErrorAt,
      errorRate,
      isActive: key.isActive,
      isDead: key.isDead,
    };
  }

  /**
   * 查所有 key 的配额状态
   */
  async getAllQuotaStatuses(): Promise<QuotaSnapshot[]> {
    const keys = await prisma.lLMKey.findMany({
      select: { id: true },
      orderBy: { priority: "asc" },
    });
    const snapshots = await Promise.all(keys.map((k) => this.getQuotaStatus(k.id)));
    return snapshots.filter((s): s is QuotaSnapshot => s !== null);
  }

  /**
   * 扫描所有 key, 触发 80% / 95% 告警
   * - 5min 内同样告警不重复推 (去重)
   * - 返回 { scanned, alerts, deduped } 给调用方记录
   */
  async checkAndAlert(): Promise<CheckAndAlertResult> {
    const snapshots = await this.getAllQuotaStatuses();
    const result: CheckAndAlertResult = {
      scanned: snapshots.length,
      alerts: [],
      deduped: [],
    };

    for (const snap of snapshots) {
      if (snap.alertLevel === "ok") continue;
      // 配额未知 或 0 跳过
      if (!snap.quotaMonthlyTokens || snap.quotaMonthlyTokens <= 0) continue;

      const dedupCheck = isInDedupWindow(snap.keyId, snap.alertLevel);
      if (dedupCheck.deduped) {
        result.deduped.push({
          keyId: snap.keyId,
          level: snap.alertLevel,
          sinceMs: dedupCheck.sinceMs,
        });
        continue;
      }

      // 推飞书
      const sent = await this.sendQuotaAlert(snap);
      if (sent) {
        markAlertSent(snap.keyId, snap.alertLevel);
        result.alerts.push({
          keyId: snap.keyId,
          level: snap.alertLevel,
          percent: snap.percent,
        });
      }
    }
    return result;
  }

  /**
   * 内部: 推飞书 P1 告警卡片
   * - 不阻塞, 错误只 console.error
   */
  private async sendQuotaAlert(snap: QuotaSnapshot): Promise<boolean> {
    const card = {
      config: { wide_screen_mode: true },
      header: {
        template: snap.alertLevel === "critical" ? "red" : "orange",
        title: {
          tag: "plain_text",
          content: `⚠️ LLM 配额 ${snap.alertLevel === "critical" ? "已超 95%" : "已达 80%"} · ${snap.keyHint}`,
        },
      },
      elements: [
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content: `**Key** · \`${snap.keyHint}\` · ${snap.modelName} (${snap.providerName})`,
          },
        },
        { tag: "hr" },
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content:
              `**用量** · ${snap.monthlyUsedTokens.toLocaleString()} / ${(snap.quotaMonthlyTokens || 0).toLocaleString()} tokens\n` +
              `**占比** · **${snap.percent.toFixed(1)}%**\n` +
              `**剩余** · ${(snap.remaining || 0).toLocaleString()} tokens\n` +
              `**今日** · ${snap.dailyUsedTokens.toLocaleString()} tokens\n` +
              `**错误率** · ${(snap.errorRate * 100).toFixed(1)}% (近 7 天)`,
          },
        },
        { tag: "hr" },
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content:
              snap.alertLevel === "critical"
                ? "**🚨 严重** · 立即增配 / 切备用 key, 服务可能随时中断"
                : "**⚠️ 预警** · 建议提前增配配额, 避免告警升级",
          },
        },
        { tag: "hr" },
        {
          tag: "note",
          elements: [{ tag: "plain_text", content: "AI Hunter · M2-8 平台化基础 · QuotaTracker 自动告警" }],
        },
      ],
    };
    try {
      const r = await sendNotifyCard(card);
      return r.ok;
    } catch (e) {
      console.error("[QuotaTracker] sendQuotaAlert failed:", e);
      return false;
    }
  }

  /**
   * 内部辅助: 查 key 的 provider/model (供 API 端点)
   */
  async getKeyMeta(keyId: string): Promise<{ keyHint: string; modelName: string; providerName: string; baseURL: string | null; plaintext: string | null } | null> {
    const key = await prisma.lLMKey.findUnique({
      where: { id: keyId },
      select: {
        keyHint: true,
        keyCipher: true,
        model: {
          select: {
            name: true,
            provider: { select: { name: true, baseURL: true } },
          },
        },
      },
    });
    if (!key) return null;
    let plaintext: string | null = null;
    try {
      plaintext = decryptKey(key.keyCipher);
    } catch {
      plaintext = null;
    }
    return {
      keyHint: key.keyHint,
      modelName: key.model.name,
      providerName: key.model.provider.name,
      baseURL: key.model.provider.baseURL,
      plaintext,
    };
  }
}

// ============== 单例 (平台化基础) ==============

export const quotaTracker = new QuotaTracker();
