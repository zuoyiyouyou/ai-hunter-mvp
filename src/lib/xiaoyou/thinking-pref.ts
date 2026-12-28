/**
 * AI Hunter · 小有 Thinking Mode DB 偏好读取 (M2-2, v0.8.42+)
 *
 * User 表的 UserPreference.thinkingMode 默认 "adaptive"。
 * 没记录 (首次) → upsert 自动建一条, 返 DEFAULT_THINKING_MODE。
 *
 * 用于:
 *   - agent.ts xiaoyouStream 默认 thinkingMode (无 session override 时)
 *   - API 端点 /api/xiaoyou/thinking-mode GET 返用户当前档
 */

import { prisma } from "../prisma";
import {
  DEFAULT_THINKING_MODE,
  isValidThinkingMode,
  type ThinkingMode,
} from "./thinking-mode.ts";

/**
 * 取 user 的 thinking mode (DB UserPreference.thinkingMode)
 *
 * 失败 fallback: 返 DEFAULT_THINKING_MODE (不抛错, 不阻塞 chat)
 */
export async function getUserThinkingMode(userId: string | undefined): Promise<ThinkingMode> {
  if (!userId) return DEFAULT_THINKING_MODE;
  try {
    const row = await prisma.userPreference.findUnique({
      where: { userId },
      select: { thinkingMode: true },
    });
    if (row && isValidThinkingMode(row.thinkingMode)) {
      return row.thinkingMode as ThinkingMode;
    }
    return DEFAULT_THINKING_MODE;
  } catch (e) {
    // DB 不可用 / 表没建 → fallback, 不阻塞 chat
    console.warn(
      "[thinking-pref] getUserThinkingMode failed, fallback to default:",
      (e as Error).message?.slice(0, 100),
    );
    return DEFAULT_THINKING_MODE;
  }
}

/**
 * 设 user 的 thinking mode (upsert)
 *
 * mode 不合法 → 抛 Error (上层要校验)
 */
export async function setUserThinkingMode(
  userId: string,
  mode: ThinkingMode,
): Promise<void> {
  if (!userId) throw new Error("userId required");
  if (!isValidThinkingMode(mode)) throw new Error(`invalid thinkingMode: ${mode}`);

  await prisma.userPreference.upsert({
    where: { userId },
    create: {
      userId,
      thinkingMode: mode,
    },
    update: {
      thinkingMode: mode,
    },
  });
}