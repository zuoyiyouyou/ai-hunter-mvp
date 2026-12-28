// AI Hunter · 平台化基础 · Deploy 自动化 (M2-8)
// 文件: src/lib/platform/deploy.ts
//
// 职责:
//   1. plan(version): 检查 build 状态 / DB migration / env 差异 (不真 deploy)
//   2. execute(version): 执行 deploy (复用 ai-hunter-tat-deployer/ai-hunter-deploy-tat.mjs)
//   3. rollback(version): 回滚到上一个 BUILD_ID
//   4. getStatus(): 返当前生产版本 + build 时间 + git commit
//
// 复用:
//   - ai-hunter-tat-deployer/ai-hunter-deploy-tat.mjs: 走 TAT API 跑 deploy
//   - src/lib/prisma: DB migration 状态
//   - 走 child_process spawn 调 ai-hunter-deploy-tat.mjs 子进程
//
// 不重复造轮子:
//   - 不重新实现 TAT 协议
//   - 不实现 MD5 验证 / 拉包 / build 调度 (ai-hunter-deploy-tat.mjs 都有)

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { execSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { prisma } from "@/lib/prisma";

// ============== 类型 ==============

export interface PlanCheck {
  name: string;
  ok: boolean;
  message: string;
  details?: Record<string, unknown>;
}

export interface DeployPlan {
  version: string;
  checks: PlanCheck[];
  ready: boolean;
  summary: string;
  checkedAt: string;
}

export interface DeployExecuteResult {
  ok: boolean;
  version: string;
  mode: "rebuild" | "incremental";
  exitCode: number;
  stdout: string;
  stderr: string;
  durationSec: number;
  startedAt: string;
  finishedAt: string;
}

export interface RollbackResult {
  ok: boolean;
  fromVersion: string;
  toVersion: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationSec: number;
  message: string;
}

export interface DeployStatus {
  currentVersion: string | null;
  buildId: string | null;
  builtAt: string | null;
  gitCommit: string | null;
  gitBranch: string | null;
  workspaceDirty: boolean;
  envMode: string;
  databaseFile: string | null;
  m2Module: string;
}

// ============== 路径 ==============

// ai-hunter-tat-deployer 路径 (Mac mini 端)
// MacBook 端可能在不同位置, 优先查 $AI_HUNTER_TAT_DEPLOYER_PATH env, 兜底默认
// 注意: 每次调用时读 env (不用 const 缓存, 支持测试时改 env)
function getDeployerDir(): string {
  return process.env.AI_HUNTER_TAT_DEPLOYER_PATH || path.join(os.homedir(), "ai-hunter-tat-deployer");
}

function getDeployScript(): string {
  return path.join(getDeployerDir(), "ai-hunter-deploy-tat.mjs");
}

// AI Hunter 项目根 (本仓库根)
const PROJECT_ROOT = process.cwd();
const NEXT_DIR = path.join(PROJECT_ROOT, ".next");
const BUILD_ID_FILE = path.join(NEXT_DIR, "BUILD_ID");
const PACKAGE_JSON = path.join(PROJECT_ROOT, "package.json");

// ============== 主类 ==============

export class DeployManager {
  /**
   * plan: 检查 deploy 前置条件 (不真 deploy)
   * - BUILD_ID 存在?
   * - DB migration 已应用?
   * - env 差异 (DATABASE_URL 是否设置)?
   * - .next/BUILD_ID vs package.json version
   */
  async plan(version: string): Promise<DeployPlan> {
    if (!version || typeof version !== "string") {
      version = "unknown";
    }
    const checks: PlanCheck[] = [];

    // 1) ai-hunter-deploy-tat.mjs 存在?
    const deployScript = getDeployScript();
    const deployScriptOk = existsSync(deployScript);
    checks.push({
      name: "deploy_script_exists",
      ok: deployScriptOk,
      message: deployScriptOk ? `✅ ${deployScript}` : `❌ 找不到 ${deployScript}, 设 AI_HUNTER_TAT_DEPLOYER_PATH env`,
      details: { path: deployScript },
    });

    // 2) package.json 存在?
    const pkgExists = existsSync(PACKAGE_JSON);
    let pkgVersion: string | null = null;
    if (pkgExists) {
      try {
        const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8"));
        pkgVersion = pkg.version || null;
      } catch {}
    }
    checks.push({
      name: "package_json",
      ok: pkgExists,
      message: pkgExists ? `✅ package.json (v${pkgVersion})` : "❌ package.json 不存在",
      details: { version: pkgVersion },
    });

    // 3) 当前 .next/BUILD_ID
    let currentBuildId: string | null = null;
    if (existsSync(BUILD_ID_FILE)) {
      try {
        currentBuildId = readFileSync(BUILD_ID_FILE, "utf-8").trim();
      } catch {}
    }
    checks.push({
      name: "current_build_id",
      ok: currentBuildId !== null,
      message: currentBuildId
        ? `✅ 当前 BUILD_ID = ${currentBuildId}`
        : "⚠️ .next/BUILD_ID 不存在 (未 build 过或 build 中)",
      details: { buildId: currentBuildId },
    });

    // 4) DB 连接 (SELECT 1)
    let dbOk = false;
    let dbError: string | null = null;
    try {
      // SQLite + prisma 返 BigInt (1n), 跟 number 1 不严格相等, 用 Number() 强转
      const r = await prisma.$queryRaw<Array<{ ok: number | bigint }>>`SELECT 1 as ok`;
      dbOk = r.length > 0 && Number(r[0].ok) === 1;
    } catch (e) {
      dbError = e instanceof Error ? e.message : String(e);
    }
    checks.push({
      name: "db_connection",
      ok: dbOk,
      message: dbOk ? "✅ DB 连接正常 (SELECT 1)" : `❌ DB 连接失败: ${dbError}`,
      details: { error: dbError },
    });

    // 5) DB migration 状态
    let migrationOk = false;
    let appliedMigrations: string[] = [];
    let pendingMigrations: string[] = [];
    try {
      // prisma._migrations 表存在 + 至少 1 条
      const migrations = await prisma.$queryRaw<Array<{ migration_name: string; finished_at: number | null }>>`SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY started_at`;
      appliedMigrations = migrations
        .filter((m) => m.finished_at !== null)
        .map((m) => m.migration_name);
      // pending = 没 finished 的
      pendingMigrations = migrations
        .filter((m) => m.finished_at === null)
        .map((m) => m.migration_name);
      migrationOk = appliedMigrations.length > 0;
    } catch (e) {
      // _prisma_migrations 表可能不存在 (从 db push 来的)
      dbError = e instanceof Error ? e.message : String(e);
    }
    checks.push({
      name: "db_migrations",
      ok: migrationOk,
      message: migrationOk
        ? `✅ 已应用 ${appliedMigrations.length} 个 migration${pendingMigrations.length ? `, ⚠️ ${pendingMigrations.length} 个 pending` : ""}`
        : `⚠️ 无 migration 历史 (可能用 prisma db push, 推荐走 migrate dev)`,
      details: { applied: appliedMigrations, pending: pendingMigrations },
    });

    // 6) env 检查 (DATABASE_URL)
    const dbUrl = process.env.DATABASE_URL || "";
    const hasDbUrl = dbUrl.length > 0;
    checks.push({
      name: "env_database_url",
      ok: hasDbUrl,
      message: hasDbUrl
        ? `✅ DATABASE_URL 已设置 (${dbUrl.replace(/:[^:@/]+@/, ":***@").slice(0, 80)})`
        : "❌ DATABASE_URL 未设置",
      details: { length: dbUrl.length, preview: dbUrl.slice(0, 30) },
    });

    // 7) TAT 凭证 (TENCENTCLOUD_*)
    const hasTatCreds = !!(
      process.env.TENCENTCLOUD_SECRET_ID &&
      process.env.TENCENTCLOUD_SECRET_KEY &&
      process.env.TENCENTCLOUD_REGION &&
      process.env.TENCENTCLOUD_INSTANCE_ID
    );
    checks.push({
      name: "tat_credentials",
      ok: hasTatCreds,
      message: hasTatCreds
        ? "✅ TAT 凭证齐全 (TENCENTCLOUD_*)"
        : "❌ TAT 凭证缺失 (TENCENTCLOUD_SECRET_ID/SECRET_KEY/REGION/INSTANCE_ID)",
    });

    // 8) version 一致性 (传入 vs package.json)
    const versionMatch = !pkgVersion || pkgVersion === version || version === "unknown";
    checks.push({
      name: "version_consistency",
      ok: versionMatch,
      message: versionMatch
        ? `✅ version 一致 (target=${version}, package.json=${pkgVersion})`
        : `❌ version 不匹配: target=${version}, package.json=${pkgVersion}`,
    });

    const ready = checks.filter((c) => !c.ok).length === 0;
    const summary = ready
      ? `✅ 全部 ${checks.length} 项检查通过, 可以 deploy v${version}`
      : `⚠️ ${checks.filter((c) => !c.ok).length} 项检查失败, deploy 前先修`;

    return {
      version,
      checks,
      ready,
      summary,
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * execute: 真 deploy (调 ai-hunter-deploy-tat.mjs 子进程)
   * @param version  部署版本 (v0.8.23 等)
   * @param url      部署包 URL (paste.rs / uguu.se)
   * @param md5      部署包 MD5
   * @param mode     "rebuild" (默认) / "incremental"
   */
  async execute(
    version: string,
    url: string,
    md5: string,
    mode: "rebuild" | "incremental" = "rebuild"
  ): Promise<DeployExecuteResult> {
    if (!version) throw new Error("execute: version 必填");
    if (!url) throw new Error("execute: url 必填");
    if (!md5) throw new Error("execute: md5 必填");
    if (!["rebuild", "incremental"].includes(mode)) {
      throw new Error(`execute: mode 必须是 rebuild/incremental (got: ${mode})`);
    }
    if (!existsSync(getDeployScript())) {
      throw new Error(`ai-hunter-deploy-tat.mjs 不存在: ${getDeployScript()}, 设 AI_HUNTER_TAT_DEPLOYER_PATH env`);
    }

    const startedAt = new Date().toISOString();
    const t0 = Date.now();

    return new Promise<DeployExecuteResult>((resolve) => {
      const child = spawn(
        "node",
        [getDeployScript(), "--url", url, "--md5", md5, "--mode", mode],
        { stdio: ["ignore", "pipe", "pipe"], cwd: PROJECT_ROOT }
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => (stdout += d.toString()));
      child.stderr.on("data", (d) => (stderr += d.toString()));
      child.on("close", (code) => {
        const finishedAt = new Date().toISOString();
        resolve({
          ok: code === 0,
          version,
          mode,
          exitCode: code ?? -1,
          stdout: stdout.slice(-2000),   // 只留最后 2000 字, 避免爆
          stderr: stderr.slice(-2000),
          durationSec: Math.floor((Date.now() - t0) / 1000),
          startedAt,
          finishedAt,
        });
      });
      child.on("error", (e) => {
        const finishedAt = new Date().toISOString();
        resolve({
          ok: false,
          version,
          mode,
          exitCode: -1,
          stdout: "",
          stderr: `spawn error: ${e.message}`,
          durationSec: Math.floor((Date.now() - t0) / 1000),
          startedAt,
          finishedAt,
        });
      });
    });
  }

  /**
   * rollback: 回滚到上一个 BUILD_ID
   * - 读 .next/BUILD_ID → 上一个 BUILD_ID (从 deploy 历史拿, 或 .bak 目录)
   * - 真回滚: 走 ai-hunter-deploy-tat.mjs incremental 模式 + 上一个 tar URL
   *
   * 注意: 当前实现是 stub-ish, 返回 from/to 信息 + message 说明
   * 真实回滚需要 deploy 历史 (历史 BUILD_ID + URL + MD5), M2-8 阶段先打桩
   * 后续可加 DeployHistory 表存每次 deploy 的 { version, url, md5, ts }
   */
  async rollback(version: string): Promise<RollbackResult> {
    if (!version) throw new Error("rollback: version 必填");

    const t0 = Date.now();
    const currentBuildId = await this.getCurrentBuildId();

    // 当前没有 deploy 历史, 给出说明性 message
    // 实操中需要查 deploy history (M2-8 stub, 后续加)
    return {
      ok: false,
      fromVersion: currentBuildId || "unknown",
      toVersion: version,
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationSec: Math.floor((Date.now() - t0) / 1000),
      message:
        `⚠️ 回滚到 v${version} 需要 deploy 历史 (历史 URL + MD5).\n` +
        `当前 BUILD_ID = ${currentBuildId || "unknown"}.\n` +
        `M2-8 阶段 rollback 是 stub, 完整实现需加 DeployHistory 表 + 历史回放.\n` +
        `实战方案: 手动跑 ai-hunter-deploy-tat.mjs --url <history_url> --md5 <history_md5> --mode incremental`,
    };
  }

  /**
   * getStatus: 返当前生产状态
   */
  async getStatus(): Promise<DeployStatus> {
    const buildId = await this.getCurrentBuildId();
    let builtAt: string | null = null;
    let gitCommit: string | null = null;
    let gitBranch: string | null = null;
    let workspaceDirty = false;
    let dbFile: string | null = null;

    // git 信息
    try {
      gitCommit = execSync("git rev-parse --short HEAD", { cwd: PROJECT_ROOT, encoding: "utf-8" }).trim();
    } catch {}
    try {
      gitBranch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: PROJECT_ROOT, encoding: "utf-8" }).trim();
    } catch {}
    try {
      const status = execSync("git status --porcelain", { cwd: PROJECT_ROOT, encoding: "utf-8" });
      workspaceDirty = status.trim().length > 0;
    } catch {}

    // builtAt: 从 .next/BUILD_ID 文件 mtime
    if (existsSync(BUILD_ID_FILE)) {
      try {
        const stat = require("node:fs").statSync(BUILD_ID_FILE);
        builtAt = stat.mtime.toISOString();
      } catch {}
    }

    // DATABASE_URL
    const dbUrl = process.env.DATABASE_URL || "";
    if (dbUrl.startsWith("file:")) {
      dbFile = dbUrl.replace(/^file:/, "");
    }

    // package.json version
    let currentVersion: string | null = null;
    if (existsSync(PACKAGE_JSON)) {
      try {
        const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf-8"));
        currentVersion = pkg.version || null;
      } catch {}
    }

    return {
      currentVersion,
      buildId,
      builtAt,
      gitCommit,
      gitBranch,
      workspaceDirty,
      envMode: process.env.NODE_ENV || "development",
      databaseFile: dbFile,
      m2Module: "M2-8",
    };
  }

  /** 内部: 读当前 BUILD_ID */
  private async getCurrentBuildId(): Promise<string | null> {
    if (!existsSync(BUILD_ID_FILE)) return null;
    try {
      return readFileSync(BUILD_ID_FILE, "utf-8").trim();
    } catch {
      return null;
    }
  }
}

// ============== 单例 ==============

export const deployManager = new DeployManager();
