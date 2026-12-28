// AI Hunter · M2-4 Smart Failover 核心 (v0.8.42+)
// D-12 阶段 3 续: smart-failover.ts 842 行 拆 3 文件 - 3/3 (主入口, re-export 全部)
//
// 职责: 智能切 key / 失败重试 / 错误恢复 / 配额监控选择
// 关键设计:
//   - 纯类 (不 import clientPool / quotaTracker), 方便单测注入 mock
//   - Strategy 模式: pickKey / classifyError / retry / circuitBreaker 都可换
//   - 独立可配: SmartFailoverError / KeyState / FailoverEvent 全部 type export
//   - 配合: src/lib/xiaoyou/smart-failover-singleton.ts 拿 clientPool + quotaTracker 装配
//
// 跟旧 (M1.6) 简单 failover 的区别:
//   旧: 1 次失败 → mark dead + 立即切下一个; 没熔断, 没重试
//   新: 1 次失败 → classifyError (401/403 切; 429 重试同 key 退避; 5xx 切+重试)
//        重试 3 次, 跨 key 5 次, 仍失败 → SmartFailoverError
//        连续 3 次失败 → 熔断 30min, 不再用 (recordSuccess 重置)
//        选 key: 健康分 = quota_remaining * 0.5 + success_rate * 0.3 + recency * 0.2
//
// 跟 quota-guard (M2-8) 关系:
//   - quota-guard: 平台化基础, 80%/95% 告警, 异步写 LLMUsageLog
//   - 本模块: 实时选 key + 重试 + 熔断, 同步决策
//   - 两者不冲突, quota-guard 的 QuotaSnapshot 注入 usageProvider 给本模块用
//
// 文件拆分 (D-12 阶段 3 续, 2026-08-19):
//   - smart-failover.ts (本文件, ~85 行): re-export 全部
//   - smart-failover-types.ts (~190 行): 17 类型 + SmartFailoverError class
//   - smart-failover-core.ts (~645 行): defaultClassifyError + computeKeyScore + pickKeyByHealth + DEFAULT_STRATEGY + SmartFailover class
//
// 1 个外部 import 路径不变 (向后兼容):
//   - src/lib/xiaoyou/smart-failover-singleton.ts: import { ... } from "./smart-failover"

// ============== 导入 ==============

import {
  type ActiveKey,
  type ClassifiedError,
  type CircuitBreakerPolicy,
  type ExecuteOptions,
  type FailoverEvent,
  type FailoverEventType,
  type FailoverStrategy,
  type KeyScore,
  type KeyState,
  type KeyStatus,
  type QuotaProvider,
  type RetryPolicy,
  type SmartFailoverOptions,
  type SmartFailoverStatus,
  type UsageStats,
  SmartFailoverError,
} from "./smart-failover-types";

import {
  defaultClassifyError,
  computeKeyScore,
  pickKeyByHealth,
  DEFAULT_STRATEGY,
  SmartFailover,
} from "./smart-failover-core";

// ============== Re-export 1: 类型层 (17 类型 + SmartFailoverError class) ==============

export {
  type ActiveKey,
  type ClassifiedError,
  type CircuitBreakerPolicy,
  type ExecuteOptions,
  type FailoverEvent,
  type FailoverEventType,
  type FailoverStrategy,
  type KeyScore,
  type KeyState,
  type KeyStatus,
  type QuotaProvider,
  type RetryPolicy,
  type SmartFailoverOptions,
  type SmartFailoverStatus,
  type UsageStats,
  SmartFailoverError,
};

// ============== Re-export 2: 业务层 (4 函数 + 1 常量 + SmartFailover class) ==============

export {
  defaultClassifyError,
  computeKeyScore,
  pickKeyByHealth,
  DEFAULT_STRATEGY,
  SmartFailover,
};
