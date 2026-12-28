// AI Hunter · 健康检查 endpoint (v0.7.60 后端加固)
// GET /api/health
//
// 返回: { status, uptime, dbStatus, lastWebhookAt, buildId, version }
//   - status: "ok" | "degraded" | "down"
//   - uptime: process.uptime() 秒
//   - dbStatus: "ok" | "error"
//   - lastWebhookAt: lh 端 audit log 最近 1 条 xiaoyou_feishu_incoming 的 createdAt
//   - buildId: 从 .next/BUILD_ID 读
//   - version: 从 package.json 读
//
// 设计 (维护者 2026-07-28 拍板, v0.7.60 后端加固):
//   1. nginx upstream health check 用 (5s 超时)
//   2. cron monitor 用来发 P0 告警
//   3. 不返敏感信息 (不返 user count, 不返 env)
//   4. db 错误不抛 500, 而是 status="degraded" + dbStatus="error"

import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { readFile } from "fs/promises";
import { join } from "path";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface HealthResponse {
  status: "ok" | "degraded" | "down";
  uptime: number;
  dbStatus: "ok" | "error";
  dbError?: string;
  lastWebhookAt: string | null;
  buildId: string | null;
  version: string | null;
  timestamp: string;
}

async function readBuildId(): Promise<string | null> {
  try {
    // 找 .next/BUILD_ID (在 standalone 模式下 cwd 是 .next/standalone, .next 相对上一级)
    const cwd = process.cwd();
    const candidates = [
      join(cwd, "BUILD_ID"),
      join(cwd, "..", "BUILD_ID"),
      join(cwd, ".next", "BUILD_ID"),
    ];
    for (const p of candidates) {
      try {
        const data = await readFile(p, "utf-8");
        return data.trim();
      } catch {}
    }
    return null;
  } catch {
    return null;
  }
}

async function readVersion(): Promise<string | null> {
  try {
    const cwd = process.cwd();
    const candidates = [
      join(cwd, "package.json"),
      join(cwd, "..", "package.json"),
    ];
    for (const p of candidates) {
      try {
        const data = await readFile(p, "utf-8");
        const pkg = JSON.parse(data);
        return pkg.version || null;
      } catch {}
    }
    return null;
  } catch {
    return null;
  }
}

async function checkDb(): Promise<{ ok: boolean; error?: string }> {
  try {
    // 测 db 连通性 + 最新 webhook audit log
    await prisma.auditLog.findFirst({
      where: { action: "xiaoyou_feishu_incoming" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message?.substring(0, 200) || "unknown" };
  }
}

export async function GET() {
  const startTs = Date.now();
  const [buildId, version, db] = await Promise.all([
    readBuildId(),
    readVersion(),
    checkDb(),
  ]);

  // 查 lastWebhookAt (复用 db 连接)
  let lastWebhookAt: string | null = null;
  if (db.ok) {
    try {
      const last = await prisma.auditLog.findFirst({
        where: { action: "xiaoyou_feishu_incoming" },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      lastWebhookAt = last?.createdAt?.toISOString() || null;
    } catch {}
  }

  const uptime = process.uptime();
  // 状态判定: db 失败 = degraded, process 异常 = down
  const status: HealthResponse["status"] = !db.ok ? "degraded" : "ok";

  const body: HealthResponse = {
    status,
    uptime: Math.floor(uptime),
    dbStatus: db.ok ? "ok" : "error",
    dbError: db.error,
    lastWebhookAt,
    buildId,
    version,
    timestamp: new Date().toISOString(),
  };

  return NextResponse.json(body, {
    status: (status as string) === "down" ? 503 : 200,
    headers: {
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
  });
}
