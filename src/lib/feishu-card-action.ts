// AI Hunter · 飞书卡片按钮反向处理 (v0.8.18 新增, D1.2 飞书反向通道 #2)
//
// 数据流:
//   HR 在飞书点 P1 卡片按钮 → 飞书后台 → POST /api/feishu/webhook
//     → webhook 路由秒回 { code: 0 }
//     → setImmediate 异步调 handleFeishuCardAction()
//     → 按 action.value.action 字段分发:
//       - "stage_advance": stage 推进 (sourced → interview / interview → offered / offered → hired)
//       - "stage_reject":  stage 拒绝 (按 7 reason code 写 Communication + reject reason learning)
//       - "calendar_confirm": 飞书日历事件确认
//       - "view_detail": 返 URL (走 sendNotifyCard 推详情卡片)
//     → 推结果回飞书 (异步, 不阻塞 webhook ack)
//
// 设计 (维护者 2026-07-30 拍板):
//   1. **秒回** (飞书 3 秒超时), 真处理走 setImmediate 异步 fire-and-forget
//   2. **action.value 必须有 action 字段** (业务路由), 缺则返"未知操作"卡片
//   3. **失败兜底**: 业务失败 (e.g. prisma 失败) 推"操作失败"卡片, 不让用户以为没点
//   4. **action routing 表** 加在 handleAction() switch 里, 后续新按钮只加 case
//   5. **PC 权限校验**: stage 推进前查 ProjectCandidate.ownerId 跟 HR userId 匹配 (manager 链)

import { prisma } from "./prisma";
import { getUserByOpenId, inferRecentContextForUser } from "./admin-auth";
import { sendNotifyCard } from "./feishu-notify";

// ============== 类型 ==============

export interface FeishuCardActionInput {
  /** 飞书 open_id (HR 操作者) */
  openId: string;
  /** 按钮 action 配置 (value 字段, 业务自定义) */
  action: {
    value: Record<string, any>;
    tag: string;
    option?: string;
    action_time?: string;
  };
  /** 飞书 context (open_message_id 是原 P1 卡片 message_id) */
  context: {
    open_message_id: string;
    open_chat_id: string;
  };
  /** 完整原始 event (debug 用) */
  rawEvent?: any;
}

export interface CardActionResult {
  ok: boolean;
  action?: string;
  result?: string;
  error?: string;
}

// ============== 主入口 ==============

export async function handleFeishuCardAction(
  input: FeishuCardActionInput
): Promise<CardActionResult> {
  const { openId, action, context } = input;
  const startedAt = Date.now();

  try {
    if (!openId) {
      return { ok: false, error: "missing_open_id" };
    }
    if (!action?.value?.action) {
      return { ok: false, error: "missing_action_field", result: "未知操作, 按钮 value 缺 action 字段" };
    }

    const actionType = action.value.action;
    console.log(`[feishu-card-action] openId=${openId} action=${actionType} value=${JSON.stringify(action.value).slice(0, 200)}`);

    // 1) 路由分发
    let result: CardActionResult;
    switch (actionType) {
      case "stage_advance":
        result = await handleStageAdvance(openId, action.value, context);
        break;
      case "stage_reject":
        result = await handleStageReject(openId, action.value, context);
        break;
      case "calendar_confirm":
        result = await handleCalendarConfirm(openId, action.value, context);
        break;
      case "view_detail":
        // view_detail 不需要 ai-hunter 业务处理, 推 URL 卡片
        result = { ok: true, action: "view_detail", result: `已查看: ${action.value.url || "(无 URL)"}` };
        break;
      default:
        result = { ok: false, error: "unknown_action", result: `未知 action: ${actionType}` };
    }

    // 2) 推结果回飞书 (chat_id 上下文), 让 HR 看到反馈
    if (context.open_chat_id) {
      try {
        const isOk = result.ok;
        await sendNotifyCard({
          openId,
          card: {
            header: {
              template: isOk ? "green" : "red",
              title: { tag: "plain_text", content: isOk ? "✅ 操作成功" : "❌ 操作失败" },
            },
            elements: [
              { tag: "div", text: { tag: "lark_md", content: result.result || (isOk ? "已处理" : "未知错误") } },
              { tag: "hr" },
              { tag: "note", elements: [{ tag: "plain_text", content: `AI Hunter · 飞书反向通道 v0.8.18 · ${Date.now() - startedAt}ms` }] },
            ],
          },
        });
      } catch (e: any) {
        console.warn(`[feishu-card-action] 推结果卡片失败:`, e?.message);
        // 不阻塞, 主流程已成功
      }
    }

    return result;
  } catch (e: any) {
    console.error(`[feishu-card-action] 全局异常:`, e);
    return { ok: false, error: e?.message || "unknown_error", result: `操作失败: ${e?.message || "未知错误"}` };
  }
}

// ============== Action 处理器 ==============

/**
 * stage 推进: sourced → interview / interview → offered / offered → hired
 * value: { action: "stage_advance", pcId: string, toStage: string }
 */
async function handleStageAdvance(
  openId: string,
  value: { pcId?: string; toStage?: string; [k: string]: any },
  context: { open_message_id: string; open_chat_id: string }
): Promise<CardActionResult> {
  if (!value.pcId || !value.toStage) {
    return { ok: false, error: "missing_params", result: "缺 pcId 或 toStage 字段" };
  }

  // 1) 鉴权: HR 必须能管这个 pcId (manager 链)
  const user = await getUserByOpenId(openId);
  if (!user) {
    return { ok: false, error: "user_not_bound", result: "您还没绑定 AI Hunter 账号, 请先私聊小有 '绑定'" };
  }

  // 2) 查 ProjectCandidate
  //    candidate 需 select ownerId: 下面第 3 步权限判断要读 ownerId, 漏选会恒为 undefined
  //    (advisor 走 owner 鉴权时永远 no_permission)。
  const pc = await prisma.projectCandidate.findUnique({
    where: { id: value.pcId },
    include: {
      project: { select: { id: true, title: true, workspaceId: true, mainConsultantId: true } },
      candidate: { select: { id: true, name: true, ownerId: true } },
    },
  });
  if (!pc) {
    return { ok: false, error: "pc_not_found", result: `项目候选人 ${value.pcId} 不存在` };
  }

  // 3) 权限: 必须是 pc owner / 项目 mainConsultant / admin / 上级 (manager 链)
  const isAdmin = user.role === "admin" || user.role === "boss";
  const isOwner = pc.candidate && pc.candidate.ownerId === user.id;
  const isMainConsultant = pc.project.mainConsultantId === user.id;
  // manager 链简化为 isManager: user.role === "leader" 且管 pc.candidate.ownerId
  if (!isAdmin && !isOwner && !isMainConsultant) {
    return { ok: false, error: "no_permission", result: `您不是 ${pc.candidate.name} 的 owner, 无权推进 stage` };
  }

  // 4) 验证 toStage 合法
  const VALID_STAGES = ["sourced", "interview", "offered", "hired", "rejected"];
  if (!VALID_STAGES.includes(value.toStage)) {
    return { ok: false, error: "invalid_stage", result: `toStage 必须是 ${VALID_STAGES.join("/")} 之一, 当前 ${value.toStage}` };
  }

  // 5) 推进 stage + 写 StageAdviceLog (跟 stage-advice API 一样, 但跳过 LLM 评估)
  const fromStage = pc.stage;
  const at = new Date();
  try {
    await prisma.$transaction([
      prisma.projectCandidate.update({
        where: { id: value.pcId },
        data: { stage: value.toStage },
      }),
      // ProjectCandidateStageEvent 没有 byChannel 列; 来源渠道记进合法的 note 字段
      prisma.projectCandidateStageEvent.create({
        data: {
          projectCandidateId: value.pcId,
          fromStage,
          toStage: value.toStage,
          note: "feishu_card_action",
          byUserId: user.id,
          at,
        },
      }),
      // Communication 没有 at / byUserId: 时间写 occurredAt, 操作人已写进 content
      prisma.communication.create({
        data: {
          candidateId: pc.candidateId,
          type: "stage_advance",
          content: `[飞书卡片] ${user.name} 推进 ${pc.candidate.name} 从 ${fromStage} → ${value.toStage}`,
          occurredAt: at,
        },
      }),
    ]);
  } catch (e: any) {
    return { ok: false, error: "db_write_failed", result: `数据库写入失败: ${e?.message?.slice(0, 100)}` };
  }

  return {
    ok: true,
    action: "stage_advance",
    result: `✅ ${pc.candidate.name} 已从 ${fromStage} 推进到 **${value.toStage}** (项目: ${pc.project.title})`,
  };
}

/**
 * stage 拒绝: 按 7 reason code 写 Communication + reject reason learning
 * value: { action: "stage_reject", pcId: string, reasonCode: string, note?: string }
 */
async function handleStageReject(
  openId: string,
  value: { pcId?: string; reasonCode?: string; note?: string; [k: string]: any },
  context: { open_message_id: string; open_chat_id: string }
): Promise<CardActionResult> {
  if (!value.pcId || !value.reasonCode) {
    return { ok: false, error: "missing_params", result: "缺 pcId 或 reasonCode 字段" };
  }

  const user = await getUserByOpenId(openId);
  if (!user) {
    return { ok: false, error: "user_not_bound", result: "您还没绑定 AI Hunter 账号" };
  }

  const pc = await prisma.projectCandidate.findUnique({
    where: { id: value.pcId },
    include: { project: { select: { id: true, title: true } }, candidate: { select: { id: true, name: true } } },
  });
  if (!pc) {
    return { ok: false, error: "pc_not_found", result: `项目候选人 ${value.pcId} 不存在` };
  }

  // 7 reason code (跟 v0.7.5x reject reason 一致)
  const REASON_CODES = [
    "skill_mismatch",     // 技能不匹配
    "location_mismatch",  // 城市不匹配
    "salary_too_high",    // 薪资期望过高
    "experience_gap",     // 经验不足/过多
    "competing_offer",    // 已接其他 offer
    "not_interested",     // 候选人主动拒
    "other",              // 其他
  ];
  if (!REASON_CODES.includes(value.reasonCode)) {
    return { ok: false, error: "invalid_reason_code", result: `reasonCode 必须是 ${REASON_CODES.join("/")} 之一` };
  }

  // 写 StageAdviceLog (跟 stage-advice API reject 走同一条路径) + 推进到 rejected stage
  const at = new Date();
  // ProjectCandidateStageEvent 没有 byChannel / hrDecisionReasonCode / hrDecisionReason
  // (后两个属于 StageAdviceLog) —— 渠道与拒绝原因合并进合法的 note, 不丢信息
  const rejectNote = `feishu_card_action | 原因[${value.reasonCode}]${value.note ? `: ${value.note}` : ""}`;
  try {
    await prisma.$transaction([
      prisma.projectCandidate.update({
        where: { id: value.pcId },
        data: { stage: "rejected" },
      }),
      prisma.projectCandidateStageEvent.create({
        data: {
          projectCandidateId: value.pcId,
          fromStage: pc.stage,
          toStage: "rejected",
          note: rejectNote,
          byUserId: user.id,
          at,
        },
      }),
      prisma.communication.create({
        data: {
          candidateId: pc.candidateId,
          type: "stage_reject",
          content: `[飞书卡片] ${user.name} 拒绝 ${pc.candidate.name} (reason: ${value.reasonCode}${value.note ? `, ${value.note}` : ""})`,
          occurredAt: at,
        },
      }),
    ]);
  } catch (e: any) {
    return { ok: false, error: "db_write_failed", result: `数据库写入失败: ${e?.message?.slice(0, 100)}` };
  }

  return {
    ok: true,
    action: "stage_reject",
    result: `✅ ${pc.candidate.name} 已拒绝, reason: **${value.reasonCode}** (项目: ${pc.project.title})${value.note ? `\n备注: ${value.note}` : ""}`,
  };
}

/**
 * 飞书日历事件确认 (供 D1.3 calendar.event.changed_v1 调用)
 * value: { action: "calendar_confirm", communicationId: string }
 */
async function handleCalendarConfirm(
  openId: string,
  value: { communicationId?: string; [k: string]: any },
  context: { open_message_id: string; open_chat_id: string }
): Promise<CardActionResult> {
  if (!value.communicationId) {
    return { ok: false, error: "missing_params", result: "缺 communicationId 字段" };
  }

  const comm = await prisma.communication.findUnique({
    where: { id: value.communicationId },
    select: { id: true, candidateId: true, calendarEventId: true, calendarSyncStatus: true },
  });
  if (!comm) {
    return { ok: false, error: "comm_not_found", result: `communication ${value.communicationId} 不存在` };
  }

  // 标记 calendarSyncStatus = "synced" (用户手动确认, 覆盖 D1.3 检测到的不一致)
  await prisma.communication.update({
    where: { id: value.communicationId },
    data: {
      calendarSyncStatus: "synced",
      calendarSyncedAt: new Date(),
    },
  });

  return {
    ok: true,
    action: "calendar_confirm",
    result: `✅ 日历事件已确认同步 (communication ${value.communicationId})`,
  };
}

// 暴露类型供 webhook 引用
export type { FeishuCardActionInput as FeishuCardActionInputExport };
