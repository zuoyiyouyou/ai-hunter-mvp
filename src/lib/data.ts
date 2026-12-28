// AI Hunter · 数据门面 (2026-12-08 重构)
//
// 原来这个文件把【类型】+【认证静态数据】+【265 行 mock 候选人】混在一起,
//   而 client 组件为了一个 CURRENT_USER 就把整个文件拉进 client bundle。
//
// 现在拆成三个细粒度模块, 本文件只做兼容门面 (re-export):
//   - src/lib/data-types.ts  纯类型 (client 侧 import type ⇒ 擦除)
//   - src/lib/data-auth.ts   CURRENT_USER + TEAM_MEMBERS (服务端鉴权)
//   - src/lib/data-mock.ts   CANDIDATES / CLIENTS / PROJECTS / AI_PERSONA
//     (2026-12-11: mockAIResponse 已删 —— 那是写死的假回答, 小有已改走真实 agent)
//
// ⚠️ client 组件请勿从本文件 import —— 改从 data-types / data-auth 直接引,
//    否则 mock 数据仍会进 client bundle。

export * from "./data-types";
export * from "./data-auth";
export * from "./data-mock";
