// AI Hunter · 平台化基础 · 系统健康监控 (M2-8)
// 文件: src/lib/platform/monitor.ts
//
// 职责:
//   1. 定时检查 5 组件: DB / LLM 池 / 飞书 API / 磁盘 / 内存
//   2. 任一 fail → 推飞书红色 P1
//   3. 全部 ok → 静默
//   4. 5min 同样告警不重复推 (去重, 跟 QuotaTracker 共享去重 Map 也行, 这里独立维护)
//
// 跟 QuotaTracker 区别:
//   - QuotaTracker: 业务告警 (key 配额), 推到默认接收人
//   - SystemHealth: 基础设施告警 (server down), 推到默认接收人
//   - 都用 5min 去重窗口, 但用独立 Map (不同 concern)
//
// 复用:
//   - src/lib/prisma: DB 健康检查
//   - src/lib/llm-key-manager: getActiveLLMKeys (LLM 池健康)
//   - src/lib/feishu-notify: 推 P1 卡片

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { prisma } from "@/lib/prisma";
import { getActiveLLMKeys } from "@/lib/llm-key-manager";
import { sendNotifyCard } from "@/lib/feishu-notify";
import { statfs } from "node:fs/promises";
import { platform, cpus, totalmem, freemem, arch, release } from "node:os";

// ============== 类型 ==============

export type ComponentStatus = "ok" | "fail";

export interface ComponentHealth {
  status: ComponentStatus;
  latencyMs?: number;
  message?: string;
  meta?: Record<string, unknown>;
}

export interface SystemHealthReport {
  db: ComponentHealth;
  llm: ComponentHealth;
  feishu: ComponentHealth;
  disk: ComponentHealth;
  memory: ComponentHealth;
  overall: ComponentStatus;
  checkedAt: string;
  uptimeSec: number;
  platform: {
    node: string;
    os: string;
    arch: string;
  };
}

// ============== 常量 ==============

const FEISHU_HEARTBEAT_TIMEOUT_MS = 5000;
const DISK_MIN_FREE_PERCENT = Number(process.env.PLATFORM_DISK_MIN_FREE_PERCENT || 5);   // 剩余 < 5% 视为 fail
const MEMORY_MIN_FREE_PERCENT = Number(process.env.PLATFORM_MEMORY_MIN_FREE_PERCENT || 10); // 剩余 < 10% 视为 fail
const ALERT_DEDUPE_MS = Number(process.env.PLATFORM_ALERT_DEDUPE_MS || 5 * 60 * 1000);

const startTime = Date.now();

// ============== 告警去重 ==============

interface HealthAlertEntry {
  failureKey: string;  // e.g. "db:fail" / "llm:fail" / "memory:critical"
  sentAt: number;
}

const healthAlertMap = new Map<string, HealthAlertEntry>();

function shouldSendAlert(failureKey: string, now: number = Date.now()): boolean {
  const entry = healthAlertMap.get(failureKey);
  if (!entry) return true;
  return now - entry.sentAt >= ALERT_DEDUPE_MS;
}

function markHealthAlertSent(failureKey: string, now: number = Date.now()): void {
  healthAlertMap.set(failureKey, { failureKey, sentAt: now });
}

/** 测试用 */
export function _resetHealthAlertCache(): void {
  healthAlertMap.clear();
}

export function _getHealthAlertCacheSize(): number {
  return healthAlertMap.size;
}

// ============== 主类 ==============

export class SystemHealth {
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private running = false;

  /** 测试用 hook: 暴露 runCheckAndAlert 走真实告警路径 (不被 startMonitoring 定时器污染) */
  runCheckAndAlertForTest(): Promise<SystemHealthReport> {
    return this._runCheckAndAlertInternal();
  }

  private async _runCheckAndAlertInternal(): Promise<SystemHealthReport> {
    const report = await this.checkHealth();
    if (report.overall === "ok") {
      return report;
    }
    const failedComponents: { name: string; health: ComponentHealth }[] = [];
    for (const [name, h] of [
      ["db", report.db],
      ["llm", report.llm],
      ["feishu", report.feishu],
      ["disk", report.disk],
      ["memory", report.memory],
    ] as Array<[string, ComponentHealth]>) {
      if (h.status === "fail") {
        failedComponents.push({ name, health: h });
      }
    }
    for (const c of failedComponents) {
      const failureKey = `${c.name}:fail`;
      if (!shouldSendAlert(failureKey)) continue;
      const sent = await this.sendHealthAlert(c.name, c.health, report);
      if (sent) {
        markHealthAlertSent(failureKey);
      }
    }
    return report;
  }

  // ============== 5 组件检查 ==============

  /** DB 健康: SELECT 1 */
  async checkDB(): Promise<ComponentHealth> {
    const t0 = Date.now();
    try {
      // prisma 用 SQLite 时 $queryRaw 是必要的 raw 通道
      // 注意: SQLite + prisma 返 BigInt (1n), 跟 number 1 不严格相等
      const rows = await prisma.$queryRaw<Array<{ ok: number | bigint }>>`SELECT 1 as ok`;
      const latencyMs = Date.now() - t0;
      if (!rows || rows.length === 0) {
        return { status: "fail", latencyMs, message: "SELECT 1 返空结果" };
      }
      const ok = Number(rows[0].ok);
      if (ok !== 1) {
        return { status: "fail", latencyMs, message: `SELECT 1 返非 1: ${String(rows[0].ok)}` };
      }
      return { status: "ok", latencyMs, meta: { result: "1" } };
    } catch (e) {
      return {
        status: "fail",
        latencyMs: Date.now() - t0,
        message: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /**
   * LLM 池健康: 至少 1 个 active key 可用
   *
   * 口径铁律 (2026-11-26): 判定必须与 **真实供给路径** 一致。
   *   llm-pool.ts 的 initClientsAsync 是「DB LLMKey 优先 + .env fallback」:
   *   DB 里 0 个 active key 时会自动回落 MINIMAX_API_KEY_PRIMARY/SECONDARY。
   *   所以只查 DB 供给池会在「DB 池未初始化」的环境里永久报 fail
   *   (实测生产 LLMProvider/LLMModel/LLMKey 三张表均 0 行, /api/admin/health 长期 503),
   *   而实际 env 直连完全可用 ⇒ 那是误报, 不是故障。
   */
  async checkLLM(): Promise<ComponentHealth> {
    const t0 = Date.now();
    // .env 直连兜底 (与 llm-pool.ts 的 KEY_PRIMARY / KEY_SECONDARY 同源)
    const envKeyCount = [process.env.MINIMAX_API_KEY_PRIMARY, process.env.MINIMAX_API_KEY_SECONDARY].filter(
      (k) => !!k && k.trim().length > 0
    ).length;
    const envMeta = {
      source: "env",
      model: MINIMAX_MODEL,
      baseUrl: process.env.MINIMAX_BASE_URL || "https://api.minimax.chat/v1",
      envKeyCount,
    };
    try {
      // 查 default model (provider.isActive + model.isActive + key.isActive + key.isDead=false)
      const defaultModel = await prisma.lLMModel.findFirst({
        where: { isActive: true, isDefault: true },
        select: { id: true, name: true, provider: { select: { name: true, isActive: true } } },
      });
      if (!defaultModel) {
        // DB 供给池未初始化 ⇒ 实际调用走 .env 直连 ⇒ 同口径判定
        if (envKeyCount > 0) {
          return {
            status: "ok",
            latencyMs: Date.now() - t0,
            message: "DB 供给池未初始化, 当前走 .env 直连",
            meta: envMeta,
          };
        }
        return { status: "fail", latencyMs: Date.now() - t0, message: "无 default model 且无 .env 直连 key" };
      }
      if (!defaultModel.provider.isActive) {
        // provider 被停用 ⇒ getActiveLLMKeysByName 同样取不到 key ⇒ llm-pool 会回落 .env
        if (envKeyCount > 0) {
          return {
            status: "ok",
            latencyMs: Date.now() - t0,
            message: `default provider (${defaultModel.provider.name}) inactive, 已回落 .env 直连`,
            meta: { ...envMeta, dbModel: defaultModel.name, dbProvider: defaultModel.provider.name },
          };
        }
        return { status: "fail", latencyMs: Date.now() - t0, message: `default provider (${defaultModel.provider.name}) inactive` };
      }
      const keys = await getActiveLLMKeys(defaultModel.id);
      const latencyMs = Date.now() - t0;
      if (keys.length === 0) {
        // DB 有 default model 但无可用 key ⇒ llm-pool 同样 fallback .env ⇒ 同口径判定
        if (envKeyCount > 0) {
          return {
            status: "ok",
            latencyMs,
            message: "DB 供给池无可用 key, 已回落 .env 直连",
            meta: { ...envMeta, dbModel: defaultModel.name, dbProvider: defaultModel.provider.name },
          };
        }
        return { status: "fail", latencyMs, message: "无可用 key (active+alive+有配额), 且无 .env 直连 key" };
      }
      return {
        status: "ok",
        latencyMs,
        meta: {
          source: "db",
          defaultModel: defaultModel.name,
          provider: defaultModel.provider.name,
          activeKeyCount: keys.length,
          keyHints: keys.map((k) => k.keyHint),
        },
      };
    } catch (e) {
      return {
        status: "fail",
        latencyMs: Date.now() - t0,
        message: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** 飞书 API 健康: 调 get token 端点 (最小请求, 不发消息) */
  async checkFeishu(): Promise<ComponentHealth> {
    const t0 = Date.now();
    const APP_ID = process.env.FEISHU_AI_HUNTER_APP_ID;
    const APP_SECRET = process.env.FEISHU_AI_HUNTER_APP_SECRET;
    if (!APP_ID || !APP_SECRET) {
      return {
        status: "fail",
        latencyMs: Date.now() - t0,
        message: "FEISHU_AI_HUNTER_APP_ID / APP_SECRET 未配置",
      };
    }
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), FEISHU_HEARTBEAT_TIMEOUT_MS);
      const res = await fetch("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const latencyMs = Date.now() - t0;
      if (!res.ok) {
        return { status: "fail", latencyMs, message: `HTTP ${res.status}` };
      }
      const data = (await res.json()) as { code: number; msg: string };
      if (data.code !== 0) {
        return { status: "fail", latencyMs, message: `code=${data.code} ${data.msg}` };
      }
      return { status: "ok", latencyMs, meta: { appId: APP_ID.slice(0, 12) + "..." } };
    } catch (e) {
      return {
        status: "fail",
        latencyMs: Date.now() - t0,
        message: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** 磁盘健康: 查当前 cwd 的 fs 剩余空间 */
  async checkDisk(): Promise<ComponentHealth> {
    const t0 = Date.now();
    try {
      const targetPath = process.cwd();
      const s = await statfs(targetPath);
      const totalBytes = s.bsize * s.blocks;
      const freeBytes = s.bsize * s.bfree;
      const freePercent = totalBytes > 0 ? (freeBytes / totalBytes) * 100 : 0;
      const latencyMs = Date.now() - t0;
      const meta = {
        path: targetPath,
        totalGB: Number((totalBytes / 1024 / 1024 / 1024).toFixed(2)),
        freeGB: Number((freeBytes / 1024 / 1024 / 1024).toFixed(2)),
        freePercent: Number(freePercent.toFixed(2)),
      };
      if (freePercent < DISK_MIN_FREE_PERCENT) {
        return {
          status: "fail",
          latencyMs,
          message: `磁盘剩余 ${freePercent.toFixed(1)}% < ${DISK_MIN_FREE_PERCENT}%`,
          meta,
        };
      }
      return { status: "ok", latencyMs, meta };
    } catch (e) {
      return {
        status: "fail",
        latencyMs: Date.now() - t0,
        message: e instanceof Error ? e.message : String(e),
      };
    }
  }

  /** 内存健康 */
  async checkMemory(): Promise<ComponentHealth> {
    const t0 = Date.now();
    const total = totalmem();
    const free = freemem();
    const freePercent = total > 0 ? (free / total) * 100 : 0;
    const latencyMs = Date.now() - t0;
    const meta = {
      totalGB: Number((total / 1024 / 1024 / 1024).toFixed(2)),
      freeGB: Number((free / 1024 / 1024 / 1024).toFixed(2)),
      freePercent: Number(freePercent.toFixed(2)),
      cpuCount: cpus().length,
    };
    if (freePercent < MEMORY_MIN_FREE_PERCENT) {
      return {
        status: "fail",
        latencyMs,
        message: `内存剩余 ${freePercent.toFixed(1)}% < ${MEMORY_MIN_FREE_PERCENT}%`,
        meta,
      };
    }
    return { status: "ok", latencyMs, meta };
  }

  // ============== 聚合 ==============

  /** 完整检查一遍, 返 SystemHealthReport */
  async checkHealth(): Promise<SystemHealthReport> {
    const [db, llm, feishu, disk, memory] = await Promise.all([
      this.checkDB(),
      this.checkLLM(),
      this.checkFeishu(),
      this.checkDisk(),
      this.checkMemory(),
    ]);
    const overall: ComponentStatus =
      db.status === "ok" &&
      llm.status === "ok" &&
      feishu.status === "ok" &&
      disk.status === "ok" &&
      memory.status === "ok"
        ? "ok"
        : "fail";

    return {
      db,
      llm,
      feishu,
      disk,
      memory,
      overall,
      checkedAt: new Date().toISOString(),
      uptimeSec: Math.floor((Date.now() - startTime) / 1000),
      platform: {
        node: process.version,
        os: `${platform()} ${release()}`,
        arch: arch(),
      },
    };
  }

  /**
   * 完整 JSON 报告 (admin 端点用)
   */
  async getHealthReport(): Promise<SystemHealthReport> {
    return this.checkHealth();
  }

  // ============== 定时器 ==============

  /**
   * 启动定时监控
   * - 默认 5min 一次
   * - 异常时推飞书 (去重 5min)
   * - 全部 ok 静默
   * - 返 { stop(): 停定时器 }
   */
  startMonitoring(intervalMs: number = Number(process.env.PLATFORM_MONITOR_INTERVAL_MS || 5 * 60 * 1000)): { stop: () => void } {
    if (this.running) {
      return { stop: () => this.stopMonitoring() };
    }
    this.running = true;

    // 立即跑一次 (启动时立刻检查)
    void this.runCheckAndAlert();

    const handle = setInterval(() => {
      void this.runCheckAndAlert();
    }, intervalMs);
    // Node Timeout 在 unref 后不会阻止进程退出
    if (typeof handle.unref === "function") {
      handle.unref();
    }
    this.intervalHandle = handle;

    return {
      stop: () => this.stopMonitoring(),
    };
  }

  stopMonitoring(): void {
    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
    this.running = false;
  }

  /** 内部: 跑一次检查 + 告警 */
  private async runCheckAndAlert(): Promise<SystemHealthReport> {
    const report = await this.checkHealth();
    if (report.overall === "ok") {
      return report;
    }
    // 至少一个 fail, 推飞书
    const failedComponents: { name: string; health: ComponentHealth }[] = [];
    for (const [name, h] of [
      ["db", report.db],
      ["llm", report.llm],
      ["feishu", report.feishu],
      ["disk", report.disk],
      ["memory", report.memory],
    ] as Array<[string, ComponentHealth]>) {
      if (h.status === "fail") {
        failedComponents.push({ name, health: h });
      }
    }

    for (const c of failedComponents) {
      const failureKey = `${c.name}:fail`;
      if (!shouldSendAlert(failureKey)) continue;
      const sent = await this.sendHealthAlert(c.name, c.health, report);
      if (sent) {
        markHealthAlertSent(failureKey);
      }
    }
    return report;
  }

  /** 内部: 推飞书健康告警卡片 */
  private async sendHealthAlert(
    componentName: string,
    h: ComponentHealth,
    fullReport: SystemHealthReport
  ): Promise<boolean> {
    const card = {
      config: { wide_screen_mode: true },
      header: {
        template: "red",
        title: {
          tag: "plain_text",
          content: `🚨 系统健康异常 · ${componentName.toUpperCase()}`,
        },
      },
      elements: [
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content:
              `**组件** · ${componentName}\n` +
              `**状态** · ❌ FAIL\n` +
              `**消息** · ${h.message || "(无)"}\n` +
              `**延迟** · ${h.latencyMs ?? "?"}ms`,
          },
        },
        { tag: "hr" },
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content:
              `**5 组件总览**\n` +
              `- DB: ${fullReport.db.status} (${fullReport.db.latencyMs ?? "?"}ms)\n` +
              `- LLM: ${fullReport.llm.status}\n` +
              `- 飞书: ${fullReport.feishu.status}\n` +
              `- 磁盘: ${fullReport.disk.status} (${(fullReport.disk.meta as any)?.freePercent ?? "?"}% free)\n` +
              `- 内存: ${fullReport.memory.status} (${(fullReport.memory.meta as any)?.freePercent ?? "?"}% free)`,
          },
        },
        { tag: "hr" },
        {
          tag: "div",
          text: {
            tag: "lark_md",
            content:
              `**环境** · ${fullReport.platform.os} (${fullReport.platform.arch}) · Node ${fullReport.platform.node}\n` +
              `**Uptime** · ${fullReport.uptimeSec}s\n` +
              `**Checked** · ${fullReport.checkedAt}`,
          },
        },
        { tag: "hr" },
        {
          tag: "note",
          elements: [{ tag: "plain_text", content: "AI Hunter · M2-8 平台化基础 · SystemHealth 自动告警" }],
        },
      ],
    };
    try {
      const r = await sendNotifyCard(card);
      return r.ok;
    } catch (e) {
      console.error("[SystemHealth] sendHealthAlert failed:", e);
      return false;
    }
  }
}

// ============== 单例 ==============

export const systemHealth = new SystemHealth();
