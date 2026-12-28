/**
 * AI Hunter · 小有 Thinking Session Context (M2-2, v0.8.42+)
 *
 * Session 级别 thinking mode 覆盖 (内存):
 *   - 用户在 chat 中调 xiaoyou_set_thinking_mode tool 切换,本次 session 后续消息生效
 *   - sessionKey 跨 web + 飞书共享, 所以同一用户在同一 candidate 下聊, mode 一致
 *
 * 设计:
 *   - 内存 Map<sessionKey, ThinkingMode>  (无 DB, 不持久化)
 *   - 进程重启清空 → 退化到 UserPreference.thinkingMode (DB 默认值)
 *   - 单调 API: getMode / setMode / clear / clearAll / size (调试)
 *
 * 不依赖 prisma / openai, 纯 in-memory 单测。
 */

import {
  DEFAULT_THINKING_MODE,
  isValidThinkingMode,
  THINKING_MODES,
  type ThinkingMode,
} from "./thinking-mode.ts";

// ============== 内存 store ==============

/** sessionKey → ThinkingMode */
const _store: Map<string, ThinkingMode> = new Map();

// ============== 公开 API ==============

/**
 * 取 session 的 thinking mode
 * @returns mode (没设过 → DEFAULT_THINKING_MODE)
 */
export function getThinkingModeForSession(sessionKey: string): ThinkingMode {
  if (!sessionKey) return DEFAULT_THINKING_MODE;
  const m = _store.get(sessionKey);
  return m && isValidThinkingMode(m) ? m : DEFAULT_THINKING_MODE;
}

/**
 * 设 session 的 thinking mode
 * @returns 是否成功 (mode 不合法返 false)
 */
export function setThinkingModeForSession(
  sessionKey: string,
  mode: string | undefined,
): boolean {
  if (!sessionKey) return false;
  if (!isValidThinkingMode(mode)) return false;
  _store.set(sessionKey, mode as ThinkingMode);
  return true;
}

/**
 * 清某 session 的 mode
 */
export function clearThinkingModeForSession(sessionKey: string): void {
  if (!sessionKey) return;
  _store.delete(sessionKey);
}

/** 清全部 (测试用) */
export function clearAllThinkingModes(): void {
  _store.clear();
}

/** 当前 store size (调试 / 测试用) */
export function thinkingSessionSize(): number {
  return _store.size;
}

/** 列三档常量 (UI / 调试用) */
export { THINKING_MODES };