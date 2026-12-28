// AI Hunter · 模型名唯一来源 (2026-12-04 第二批)
//
// 背景: 切 M3.1-Flash 时全仓有 30 处 `process.env.MINIMAX_MODEL || "MiniMax-M3"`
//   + 4 处纯硬编码 "MiniMax-M3" (连 env 都不读) ⇒ 改 env 只能改到 30 处, 另外 4 处永远停在 M3。
//   现在统一到这里, 全仓只有这一个地方写模型名。
//
// 实测 (2026-12-04, 同 key 同 prompt):
//   MiniMax-M3.1-Flash  content 是干净 JSON (reasoning 走独立 reasoning_content 字段)
//   MiniMax-M3.1-Flash  max_tokens=50/200/300 都返回完整 JSON (reasoning 不占 content 预算)
//   MiniMax-M3.1-Flash  response_format=json_object → 合法 JSON
//     (M3 在此模式下 content 混着 <think> 标签, JSON.parse 直接失败, 全靠 cleanLlmContent 兜)
//   MiniMax-M3.1-Flash  拒绝 thinking:{type:"disabled"} (HTTP 400) → src/lib/llm.ts 已按模型能力分流
//
// 注意: `MINIMAX_MODEL` 是模块加载时求值的常量。
//   改了 .env 需重启进程 (next start / dev server) 才生效 —— 这是 Next.js 加载 env 的机制, 不是 bug。

/** 默认模型 (env 没配时用这个) */
export const DEFAULT_MINIMAX_MODEL = "MiniMax-M3.1-Flash";

/** 实际使用的模型 (env 优先) */
export const MINIMAX_MODEL = process.env.MINIMAX_MODEL || DEFAULT_MINIMAX_MODEL;
