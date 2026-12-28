// AI Hunter · 入职跟进话术 · 场景常量(客户端安全)
//
// 2026-11-26 拆分原因: follow-up-scripts.ts 顶部 import 了 ./llm,
// 而 llm → llm-pool → @/lib/prisma 是**服务端**依赖链。
// client 组件(如 /post-hire)只需要这里的常量, 却因为整模块 import
// 把服务端代码拖进了客户端 bundle ⇒ 浏览器里 eval('require') 抛 ReferenceError。
// 把纯数据拆出来单独放, client 组件只引这个文件。
//
// 本文件**不得**引入任何服务端依赖(llm / prisma / fs / crypto)。

// ============== 类型 ==============

export type FollowUpScenario =
  | "care"      // 关怀维系
  | "progress"  // 进展推进
  | "close"     // 临门促成
  | "retain"    // 离职挽回
  | "referral"; // 内部推荐

export const SCENARIO_LABELS: Record<FollowUpScenario, string> = {
  care: "关怀维系",
  progress: "进展推进",
  close: "临门促成",
  retain: "离职挽回",
  referral: "内部推荐",
};

export const SCENARIO_DESCRIPTIONS: Record<FollowUpScenario, string> = {
  care: "入职 1-2 周,关心适应情况,解答疑问",
  progress: "入职 1 月,跟进工作进展,了解是否有挑战",
  close: "入职 2 月,临门促成转正 / 谈薪资",
  retain: "入职 3 月,询问职业发展,留人",
  referral: "入职周年,推荐公司其他岗位 / 同事",
};

export const ALL_SCENARIOS: FollowUpScenario[] = [
  "care",
  "progress",
  "close",
  "retain",
  "referral",
];
