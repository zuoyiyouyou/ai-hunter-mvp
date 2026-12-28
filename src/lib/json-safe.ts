// AI Hunter · 安全 JSON 解析工具 (2026-12-08)
//
// 背景: 全仓有 15 处自定义 JSON 解析实现, 但它们【语义分三类, 不能一律合并】。
//
//   A 类 · 纯 JSON.parse + fallback (9 处) —— 本文件收口的就是这一类
//     与纯 JSON.parse 等价, 只在解析失败时返回 fallback。
//   B 类 · LLM 输出专用 (2 处) —— 【不要合并】
//     src/lib/resume-parser.ts:411
//     src/lib/resume-risk-analyzer.ts:147
//     它们会依次尝试: 原始 → 去 <think> 标签 → 提取 ```json 围栏块,
//     因为 LLM 经常在 JSON 外面包 think 标签或 markdown 围栏。
//     纯 JSON.parse 对这类输出会直接失败。
//     (src/lib/llm.ts 的 safeJsonParse 是这一族的正规版, 会抛错, 被 57 处引用, 保持独立)
//
//   C 类 · 数组专用 (2 处) —— 【不要合并】
//     src/lib/talent-profile.ts:880  safeJsonArray  (有 startsWith("[") 前置检查 + Array.isArray 兜底)
//     src/lib/post-hire-prompts.ts:282 decodeArr      (已转调公共的 parseStringList)
//
// ⚠️ A 类内部还有【两个不可混用的语义】, 所以本文件提供两个函数而不是一个:
//   parseJsonSafe(s, fallback)  —— 带 `if (!s) return fallback` 守卫
//     s 为 null/undefined/空串 ⇒ 返回 fallback
//   parseJsonLoose(s, fallback) —— 无守卫, 直接 try JSON.parse
//     s 为 null ⇒ JSON.parse(null) 解析成功返回 JSON null（【不是】fallback!）
//     s 为 undefined/空串 ⇒ 解析失败 ⇒ 返回 fallback
//   两者在 s=null 时结果不同 (fallback vs null), 混用会静默改变行为。

/**
 * 解析 JSON, 空值/失败一律返回 fallback。
 * 等价于原先散落各处的 `decodeJsonSafe(s, fallback = null): any`。
 *
 * 返回类型刻意保持 `any` (不用泛型): 原实现就是 `any`,
 *   用泛型会在 fallback 传 null 时把返回类型收窄成 null ⇒ 调用方访问字段就报 TS 错。
 */
export function parseJsonSafe(s: string | null | undefined, fallback: any = null): any {
  if (!s) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

/**
 * 解析 JSON, 失败返回 fallback; 但 s 为 null 时 JSON.parse(null) 成功 ⇒ 返回 JSON null。
 * 等价于原先散落各处的 `safeJsonParse(s, fallback): any` / `decodeJson(s): any`。
 *
 * @param fallback 解析失败时返回的值; 省略时为 null
 *   注意: s 为 null 时【不】走 fallback —— JSON.parse(null) 解析成功返回 JSON null,
 *   这是原实现的行为, 收口时逐字保留。
 */
export function parseJsonLoose(s: string | null | undefined, fallback: any = null): any {
  try {
    return JSON.parse(s as any);
  } catch {
    return fallback;
  }
}
