// AI Hunter · 鉴权常量 (2026-09-11 交接优化拆出)
//
// 为什么独立文件: middleware 跑在 Edge Runtime, 之前直接 import @/lib/auth
//   导致 node "crypto" 模块被打进 edge bundle (build warning: Node.js module
//   is loaded which is not supported in the Edge Runtime)。
//   middleware 只需要 COOKIE_NAMES 常量, 拆到无依赖文件即可。

/** cookie name (跟 RoleSwitcher 兼容) */
export const COOKIE_NAMES = {
  userId: "ai-hunter-user-id",
  session: "ai-hunter-session",
} as const;
