// AI Hunter · Admin LLM Seed Defaults API
// POST /api/admin/llm/seed-defaults
//   一键导入 .env 里的 minimax 配置到 DB (provider + model + 2 keys)
//   幂等: 已存在同名 provider 时跳过 (返回 skipped: true)
// 权限: admin only

import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { createLLMProvider } from "@/lib/llm-key-manager";
import { MINIMAX_MODEL } from "@/lib/llm-model";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MINIMAX_PROVIDER_NAME = "minimax";

export async function POST(req: NextRequest) {
  let user;
  try {
    user = requireAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  // 检查 .env 是否有 minimax key
  const baseURL = process.env.MINIMAX_BASE_URL || "https://api.minimax.chat/v1";
  // 2026-12-04: 模型名收口到 @/lib/llm-model (env 优先, 默认 MiniMax-M3.1-Flash)
  const modelName = MINIMAX_MODEL;
  const keyPrimary = process.env.MINIMAX_API_KEY_PRIMARY || "";
  const keySecondary = process.env.MINIMAX_API_KEY_SECONDARY || "";

  if (!keyPrimary) {
    return NextResponse.json(
      { error: "no_env_keys", message: ".env 缺少 MINIMAX_API_KEY_PRIMARY,无法 seed" },
      { status: 400 }
    );
  }

  // 幂等检查
  const existing = await prisma.lLMProvider.findFirst({ where: { name: MINIMAX_PROVIDER_NAME } });
  if (existing) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      message: `Provider "${MINIMAX_PROVIDER_NAME}" 已存在,跳过 seed`,
      provider: existing,
    });
  }

  try {
    // 1. Provider
    const provider = await createLLMProvider({
      name: MINIMAX_PROVIDER_NAME,
      displayName: "MiniMax (国内)",
      apiFormat: "openai_compatible",
      baseURL,
      description: "MiniMax M3 reasoning model,2 key failover",
    });

    // 2. Model
    const model = await prisma.lLMModel.create({
      data: {
        providerId: provider.id,
        name: modelName,
        displayName: "MiniMax M3 (旗舰, 推理强)",
        description: "200k context, reasoning model (<think>...</think>)",
        contextWindow: 200000,
        supportsJson: true,
        supportsStream: true,
        supportsTools: true,
        hasThinking: true,
        defaultTemperature: 0.3,
        defaultMaxTokens: 4000,
        useCases: JSON.stringify(["jd_parse", "resume_parse", "score", "interview", "profile_extract", "bg_check", "report"]),
        isDefault: true,
      },
    });

    // 3. Keys — 用 prisma 直接写 (避免明文进 stack trace)
    const crypto = await import("node:crypto");
    const enc = (plain: string): string => {
      const k = process.env.LLM_KEY_ENCRYPTION_KEY;
      if (!k) throw new Error("LLM_KEY_ENCRYPTION_KEY 未设置");
      const key = Buffer.from(k, "base64");
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const enc1 = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([iv, tag, enc1]).toString("base64");
    };
    const hint = (plain: string): string => {
      if (plain.length <= 8) return "****";
      return plain.substring(0, 6) + "..." + plain.substring(plain.length - 4);
    };

    const primary = await prisma.lLMKey.create({
      data: {
        modelId: model.id,
        keyCipher: enc(keyPrimary),
        keyHint: hint(keyPrimary),
        role: "primary",
        priority: 1,
        // 2026-11-26 修正: 原写死 1_000_000 是个地雷。
        //   getActiveLLMKeys() 里: quotaMonthlyTokens > 0 且 usedTokens >= quotaMonthlyTokens
        //   ⇒ 该 key 被直接 continue 跳过 ⇒ clientPool 空 ⇒ LLM 全程静默不可用。
        //   而 MiniMax Token Plan 是 5 小时滚动窗口额度, 根本不是月度 token 配额,
        //   写死上限只会误伤。置 null = 未知 (跳过该检查), 真实配额由 quota-guard
        //   (MINIMAX_QUOTA_ALERT_PERCENT) 走 API 查询监控。
        quotaMonthlyTokens: null,
        note: "公司主 key (从 .env 导入)",
        createdById: user.id,
        lastResetMonth: new Date().getMonth() + 1,
      },
    });

    const secondary = keySecondary
      ? await prisma.lLMKey.create({
          data: {
            modelId: model.id,
            keyCipher: enc(keySecondary),
            keyHint: hint(keySecondary),
            role: "secondary",
            priority: 2,
            quotaMonthlyTokens: null, // 同上: 不写死月度上限, 避免误判配额用尽而跳过 key
            note: "备用 key (从 .env 导入)",
            createdById: user.id,
            lastResetMonth: new Date().getMonth() + 1,
          },
        })
      : null;

    return NextResponse.json({
      ok: true,
      skipped: false,
      provider,
      model,
      keys: [primary, secondary].filter(Boolean),
      message: `✓ Seeded: 1 provider + 1 model + ${secondary ? 2 : 1} key`,
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "seed_failed", message: e?.message || String(e) },
      { status: 400 }
    );
  }
}
