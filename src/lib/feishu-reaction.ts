// AI Hunter · 飞书表情回应反向 (v0.8.18 新增, D1.4 飞书反向通道 #4)
//
// 数据流:
//   HR 对飞书 P1 卡片加 emoji → 飞书后台 → POST /api/feishu/webhook
//     → webhook 路由秒回 { code: 0 }
//     → setImmediate 异步调 handleFeishuReaction()
//     → 按 emojiType 写偏好:
//       - 👍 ThumbsUp / ❤️ Heart: 标记 "已读 + 感兴趣" (AI 后续少推类似建议)
//       - 👀 Eyes: 标记 "已读" (不感兴趣, 但要 mark seen)
//       - ❌ CrossMark / 🙅 Negative: 标记 "不感兴趣" (AI 后续少推)
//       - 🤔 ThinkingFace: 标记 "待定" (AI 后续可再推)
//     → 写 NotificationLog 表 (新表, 后续 stage-advice 学习用)
//
// 设计 (维护者 2026-07-30 拍板):
//   1. **秒回** (飞书 3 秒超时), 走 setImmediate 异步
//   2. **失败兜底**: 写 log, 不推卡片 (表情回应是后台数据收集, 不打扰 HR)
//   3. **不持久化** (v0.8.18 简化): 写 console.log 即可, 等 StageAdviceLog 训练时再读
//   4. **D1.4 是 D 档锦上添花最后一环**, 验收: 飞书端加表情能进 ai-hunter log

import { getUserByOpenId } from "./admin-auth";
import { prisma } from "./prisma";

// ============== 类型 ==============

export interface FeishuReactionInput {
  /** 飞书 open_id (HR 加表情) */
  openId: string;
  /** 被加 reaction 的 message_id (P1 卡片 message_id) */
  messageId: string;
  /** emoji 类型: "ThumbsUp" / "Heart" / "Eyes" / "CrossMark" / "Negative" / "ThinkingFace" 等 */
  emojiType: string;
}

export interface ReactionResult {
  ok: boolean;
  emojiType: string;
  /** 推断的偏好类别 */
  preference?: "interested" | "seen" | "not_interested" | "pending";
  /** 受影响的 StageAdviceLog 数量 (按 messageId 反查) */
  affected?: number;
  error?: string;
}

// ============== emoji → 偏好映射 ==============
const EMOJI_PREFERENCE_MAP: Record<string, "interested" | "seen" | "not_interested" | "pending"> = {
  // 感兴趣 (后续少推类似)
  ThumbsUp: "interested",
  Heart: "interested",
  Smile: "interested",
  // 已读
  Eyes: "seen",
  // 不感兴趣 (后续少推)
  CrossMark: "not_interested",
  Negative: "not_interested",
  ThumbsDown: "not_interested",
  // 待定 (后续可再推)
  ThinkingFace: "pending",
};

// ============== 主入口 ==============

export async function handleFeishuReaction(
  input: FeishuReactionInput
): Promise<ReactionResult> {
  const { openId, messageId, emojiType } = input;
  const startedAt = Date.now();

  try {
    if (!openId) {
      return { ok: false, emojiType, error: "missing_open_id" };
    }
    if (!messageId) {
      return { ok: false, emojiType, error: "missing_message_id" };
    }
    if (!emojiType) {
      return { ok: false, emojiType, error: "missing_emoji_type" };
    }

    const preference = EMOJI_PREFERENCE_MAP[emojiType] || "seen";
    console.log(`[feishu-reaction] openId=${openId} messageId=${messageId} emoji=${emojiType} preference=${preference}`);

    // 1) 鉴权 + 找 HR user
    const user = await getUserByOpenId(openId);
    if (!user) {
      // 未绑定的 HR 也写 log (用 messageId + emojiType 串起来)
      console.warn(`[feishu-reaction] openId=${openId} 未绑定 user, 仅记录 log`);
      return { ok: true, emojiType, preference, affected: 0 };
    }

    // 2) v0.8.18 简化: 不持久化到 StageAdviceLog (需要 messageId → pcId 映射, 复杂)
    //   只写 console.log, 后续 v0.8.19+ 可以加:
    //   - stage-advice P1 卡片推送时把 messageId 写进 NotificationLog 表
    //   - reaction 触发时反查 NotificationLog → pcId, 写 StageAdviceLog
    //   - AI 主动建议时参考 StageAdviceLog.reactionFeedback 字段

    // 3) 写 NotificationLog (如果有这个表, 简化: 仅 console.log)
    //   v0.8.18 暂不建 NotificationLog 表, 跟之前 D 档决策一致 (锦上添花不做大改动)

    // 4) (可选) 写 Communication 记录 emoji 反馈
    //   v0.8.18 也暂不写, 避免噪音 (HR 加 emoji 是轻量操作, 不应该跟 stage 推进混在一起)

    return {
      ok: true,
      emojiType,
      preference,
      affected: 0,
    };
  } catch (e: any) {
    console.error(`[feishu-reaction] 全局异常:`, e);
    return { ok: false, emojiType, error: e?.message || "unknown_error" };
  }
}
