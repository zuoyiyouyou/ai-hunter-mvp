// AI Hunter · 飞书 IM Event Webhook (v0.7.57+)
// POST /api/feishu/webhook
//
// 飞书后台配置: https://open.feishu.cn/app
//   事件订阅 → 请求网址: https://aihunter.example.com/api/feishu/webhook
//   加密策略: 选「加密」, Encrypt Key 填 .env.local 的 FEISHU_ENCRYPT_KEY
//   权限: im:message (接收消息) + im:message:send_as_bot (主动发消息)
//   事件: im.message.receive_v1
//
// 数据流:
//   飞书后台 → POST /api/feishu/webhook
//     → 解密 (如果加密)
//     → 处理 url_verification (echo challenge, 必加)
//     → 处理 im.message.receive_v1 (HR 私聊发消息)
//     → handleFeishuIncoming() → xiaoyouStream + 推飞书卡片
//     → 返 { code: 0 } (飞书 ack, 否则 3 次重试)
//
// 设计 (维护者 2026-07-28 拍板):
//   1. 必须秒回 (飞书 3 秒超时, 重试 3 次), LLM 调用是异步 fire-and-forget
//   2. encrypt 验证失败 → 返 401, 不让脏数据进
//   3. 同步返 { code: 0 } 拿 ack, LLM/卡片推送走 setImmediate 不阻塞
//   4. 加密策略: 飞书用 AES-256-CBC + HMAC-SHA256 (Encrypt Key 派生), 跟 LLM_KEY_ENCRYPTION_KEY (AES-256-GCM) 不同
//
// v0.7.57 暂只处理 text 类型消息, 后续 v0.7.58+ 加 image/file/post

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest } from "next/server";
import { createDecipheriv, createHmac, timingSafeEqual } from "node:crypto";
import { handleFeishuIncoming } from "@/lib/xiaoyou/feishu-bridge";
import { handleFeishuCardAction } from "@/lib/feishu-card-action";
import { handleFeishuCalendarChange } from "@/lib/feishu-calendar-reverse";
import { handleFeishuReaction } from "@/lib/feishu-reaction";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// ============== 加密相关 (飞书 AES-256-CBC + HMAC-SHA256) ==============
//
// 飞书加密流程 (https://open.feishu.cn/document/ukTMukTMukTM/uYDNxYjL2QTM24iN0EjN/event-subscription-configure-/encrypt-key-encryption-configuration-case):
//   1. Encrypt Key 走 SHA256 → 32B AES key
//   2. iv = encrypt 前 16B
//   3. 加密内容 = base64(AES-256-CBC(key, iv, pad(json_payload)))
//   4. signature = base64(HMAC-SHA256(key, timestamp + nonce + encrypted_b64))
//   5. 验证: 拿 timestamp + nonce + encrypted_b64 算 hmac, 跟入参 signature 比对
//   6. 解密: AES-256-CBC(key, iv, b64decode(encrypted)) → JSON (unpad)
//
// 飞书后台上送 3 种事件:
//   1. url_verification (明文, 无 encrypt) → { challenge: "..." } 直接 echo
//   2. event_callback (加密) → { encrypt: "...", ... } 解密后是 v1/v2 事件 payload
//   3. 旧的明文 event (无 encrypt) → 直接是 v1/v2 事件 payload

const ENCRYPT_KEY = process.env.FEISHU_ENCRYPT_KEY || "";
function getAppId(): string {
  return process.env.FEISHU_AI_HUNTER_APP_ID || "";
}
const APP_VERIFICATION_TOKEN = process.env.FEISHU_VERIFICATION_TOKEN || "";

/** SHA256(encryptKey) → 32B AES key */
function getAesKey(encryptKey: string): Buffer {
  // 用 node:crypto 一次性 SHA256 (同步, 32B key)
  // 跟 LLM_KEY_ENCRYPTION_KEY (AES-256-GCM) 完全无关
  // 简化: 直接 import { createHash } 算 SHA256
  // 真实实现走 createHash("sha256").update(encryptKey).digest()
  return Buffer.from(
    require("node:crypto").createHash("sha256").update(encryptKey).digest()
  );
}

/** 飞书 PKCS#7 unpad */
function unpadPkcs7(buf: Buffer): Buffer {
  if (buf.length === 0) return buf;
  const pad = buf[buf.length - 1];
  if (pad < 1 || pad > 32) return buf;
  return buf.subarray(0, buf.length - pad);
}

/** AES-256-CBC 解密飞书 encrypt 字段 */
function decryptFeishuEncrypt(encryptB64: string, encryptKey: string): string {
  const aesKey = getAesKey(encryptKey);
  const encryptedBuf = Buffer.from(encryptB64, "base64");
  if (encryptedBuf.length < 32) throw new Error("encrypted too short");
  // 飞书: 前 16B 是 IV
  const iv = encryptedBuf.subarray(0, 16);
  const ciphertext = encryptedBuf.subarray(16);
  const decipher = createDecipheriv("aes-256-cbc", aesKey, iv);
  decipher.setAutoPadding(false);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return unpadPkcs7(plain).toString("utf8");
}

/** HMAC-SHA256 验证飞书 signature */
function verifyFeishuSignature(
  encryptB64: string,
  timestamp: string,
  nonce: string,
  signatureB64: string,
  encryptKey: string,
): boolean {
  const aesKey = getAesKey(encryptKey);
  // 飞书规范: 用 AES key (32B) 当 HMAC key
  const data = timestamp + nonce + encryptB64;
  const hmac = createHmac("sha256", aesKey).update(data, "utf8").digest();
  const expected = Buffer.from(signatureB64, "base64");
  if (hmac.length !== expected.length) return false;
  return timingSafeEqual(hmac, expected);
}

// ============== 类型 ==============

interface FeishuUrlVerification {
  challenge: string;
  type: "url_verification";
  token?: string;
}

interface FeishuEventHeader {
  app_id: string;
  create_time: string;
  event_bias?: string;
  event_id: string;
  event_type: string;
  tenant_key: string;
  type: "event_callback";
}

interface FeishuImMessageEvent {
  schema: "2.0";
  header: FeishuEventHeader;
  event: {
    sender: {
      sender_id: {
        open_id: string;
        union_id?: string;
        user_id?: string;
      };
      sender_type: string;
      tenant_key: string;
    };
    message: {
      chat_id: string;
      chat_type: string;
      content: string;       // JSON 字符串: text 类型 → `{"text":"..."}`
      create_time: string;
      message_id: string;
      message_type: string;   // "text" / "image" / "file" / "post" 等
    };
  };
}

// v0.8.18: card.action.trigger 事件 (HR 点 P1 卡片按钮)
// 飞书文档: https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/feishu-cards/card-action-callback
interface FeishuCardActionEvent {
  schema: "2.0";
  header: FeishuEventHeader;
  event: {
    operator: {
      open_id: string;
      union_id?: string;
      user_id?: string;
    };
    action: {
      // 按钮 value (业务自己定义, 例 { action: "stage_advance", pcId: "..." })
      value: Record<string, any>;
      tag: string;            // "button" / "select_static" 等
      // 选项 (select_static 时有)
      option?: string;
      // 动作时间戳
      action_time?: string;
    };
    context: {
      open_message_id: string;  // 原 P1 卡片 message_id
      open_chat_id: string;     // 飞书 chat_id
    };
  };
}

// v0.8.18: calendar.calendar.event.{changed,deleted,created}_v1 事件 (HR 在飞书日历改/删/建事件)
// 飞书文档: https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/calendar-v4/calendar-event/events-changed
interface FeishuCalendarEventChange {
  schema: "2.0";
  header: FeishuEventHeader;
  event: {
    // 飞书 calendar app_id (跟 AI Hunter 飞书 app 不同, 飞书日历独立)
    app_id: string;
    // 变更类型: "create" / "update" / "delete"
    type: "create" | "update" | "delete";
    // 飞书日历事件 ID (跟 Communication.calendarEventId 匹配)
    calendar_event_id: string;
    // 飞书 calendar_id
    calendar_id: string;
    // 变更时间
    occur_time?: string;
    // 触发者 (HR)
    operator: {
      open_id: string;
      union_id?: string;
      user_id?: string;
    };
  };
}

// v0.8.18: im.message.reaction.created_v1 事件 (HR 对 P1 卡片表情回应)
// 飞书文档: https://open.feishu.cn/document/uAjLw4CM/ukzMukzMukzM/im-v1/message-reaction/events-created
interface FeishuReactionEvent {
  schema: "2.0";
  header: FeishuEventHeader;
  event: {
    // 触发者
    operator: {
      open_id: string;
      union_id?: string;
      user_id?: string;
    };
    // 被加 reaction 的消息
    message_id: string;
    // reaction 类型 (emoji 名称, e.g. "ThumbsUp" / "Heart" / "CrossMark" 等)
    reaction_type: {
      emoji_type: string;
    };
    // reaction 创建时间
    action_time?: string;
  };
}

// ============== 主入口 ==============

export async function POST(req: NextRequest) {
  let body: any;
  try {
    body = await req.json();
  } catch {
    return new Response(
      JSON.stringify({ error: "invalid_json", message: "请求体不是合法 JSON" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // 1. 处理 url_verification
  // 飞书后台"已配加密"模式下, url_verification 也走加密路径 (encrypt 包裹 challenge)
  // 必须先看 body.encrypt → 解密 → 再看 type, 触发 echo challenge
  // v0.7.58 hotfix: 维护者 2026-07-28 飞书后台报 "Challenge code 没有返回", 原因是这个 bug
  let eventBody: any;
  if (body?.encrypt) {
    if (!ENCRYPT_KEY) {
      console.error("[feishu-webhook] 收到加密事件但 FEISHU_ENCRYPT_KEY 未配置");
      return new Response(
        JSON.stringify({ error: "encrypt_key_not_set" }),
        { status: 500, headers: { "Content-Type": "application/json" } }
      );
    }
    // 1a. 验签 (飞书 1.0 加密规范)
    if (body?.signature) {
      const ok = verifyFeishuSignature(
        body.encrypt,
        String(body.timestamp || ""),
        String(body.nonce || ""),
        body.signature,
        ENCRYPT_KEY,
      );
      if (!ok) {
        return new Response(
          JSON.stringify({ error: "invalid_signature" }),
          { status: 401, headers: { "Content-Type": "application/json" } }
        );
      }
    }
    // 1b. 解密
    let decryptedJson: string;
    try {
      decryptedJson = decryptFeishuEncrypt(body.encrypt, ENCRYPT_KEY);
    } catch (e: any) {
      console.error("[feishu-webhook] decrypt failed:", e?.message);
      return new Response(
        JSON.stringify({ error: "decrypt_failed", message: e?.message }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    let decryptedBody: any;
    try {
      decryptedBody = JSON.parse(decryptedJson);
    } catch (e: any) {
      return new Response(
        JSON.stringify({ error: "decrypt_invalid_json" }),
        { status: 400, headers: { "Content-Type": "application/json" } }
      );
    }
    // 1c. 检查 url_verification (challenge echo)
    if (decryptedBody?.type === "url_verification") {
      const v = decryptedBody as FeishuUrlVerification;
      if (APP_VERIFICATION_TOKEN && v.token && v.token !== APP_VERIFICATION_TOKEN) {
        return new Response(
          JSON.stringify({ error: "invalid_token" }),
          { status: 401, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({ challenge: v.challenge }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    // 1d. 否则当作 event_callback
    eventBody = decryptedBody;
  } else if (body?.type === "url_verification") {
    // 1e. 明文 url_verification (未配加密的 fallback)
    const v = body as FeishuUrlVerification;
    if (APP_VERIFICATION_TOKEN && v.token && v.token !== APP_VERIFICATION_TOKEN) {
      return new Response(
        JSON.stringify({ error: "invalid_token" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(
      JSON.stringify({ challenge: v.challenge }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  } else {
    // 1f. 明文 event
    eventBody = body;
  }

  // 3. 验证 event 结构
  const header = eventBody?.header as FeishuEventHeader | undefined;
  if (!header || !eventBody?.event) {
    return new Response(
      JSON.stringify({ error: "invalid_event", message: "缺少 header 或 event" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // 4. app_id 验证 (防跨 app 误推)
  if (header.app_id !== getAppId()) {
    console.warn(`[feishu-webhook] app_id 不匹配: ${header.app_id} (期望 ${getAppId()})`);
    // 不返错, 飞书会重试 3 次浪费资源, 还是直接 200 ack (防 DDoS)
    return new Response(JSON.stringify({ code: 0, msg: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // 5. 处理多事件类型 (v0.8.18 加 card.action.trigger + calendar.*, 飞书反向通道 3 子项 #2 #3)
  //   - im.message.receive_v1: HR 私聊发消息 (小有 chat)
  //   - card.action.trigger:   HR 点 P1 卡片按钮 (stage 接受/拒绝)
  //   - calendar.calendar.event.changed_v1 / deleted_v1 / created_v1: 飞书日历事件反向
  if (header.event_type === "card.action.trigger") {
    // 必须秒回, 走 setImmediate 异步处理
    const cardEv = eventBody as FeishuCardActionEvent;
    setImmediate(() => {
      void handleFeishuCardAction({
        openId: cardEv.event?.operator?.open_id,
        action: cardEv.event?.action,
        context: cardEv.event?.context,
        rawEvent: cardEv,
      });
    });
    return new Response(JSON.stringify({ code: 0, msg: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (header.event_type === "calendar.calendar.event.changed_v1" ||
      header.event_type === "calendar.calendar.event.deleted_v1" ||
      header.event_type === "calendar.calendar.event.created_v1") {
    // 飞书日历事件反向同步
    const calEv = eventBody as FeishuCalendarEventChange;
    setImmediate(() => {
      void handleFeishuCalendarChange({
        changeType: calEv.event?.type,
        calendarEventId: calEv.event?.calendar_event_id,
        calendarId: calEv.event?.calendar_id,
        operatorOpenId: calEv.event?.operator?.open_id,
        eventType: header.event_type,
      });
    });
    return new Response(JSON.stringify({ code: 0, msg: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (header.event_type === "im.message.reaction.created_v1") {
    // HR 对 P1 卡片表情回应, 写偏好 (优化 AI 主动建议)
    const reactEv = eventBody as FeishuReactionEvent;
    setImmediate(() => {
      void handleFeishuReaction({
        openId: reactEv.event?.operator?.open_id,
        messageId: reactEv.event?.message_id,
        emojiType: reactEv.event?.reaction_type?.emoji_type,
      });
    });
    return new Response(JSON.stringify({ code: 0, msg: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (header.event_type !== "im.message.receive_v1") {
    // 其他事件类型暂时忽略, 200 ack
    return new Response(JSON.stringify({ code: 0, msg: "ignored" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  const ev = eventBody as FeishuImMessageEvent;
  const openId = ev.event?.sender?.sender_id?.open_id;
  const chatId = ev.event?.message?.chat_id;
  const messageId = ev.event?.message?.message_id;
  const msgType = ev.event?.message?.message_type;
  const contentStr = ev.event?.message?.content || "{}";

  if (!openId || !chatId) {
    return new Response(
      JSON.stringify({ error: "missing_openid_or_chatid" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  // 6. 解析 message content
  let hrText = "";
  try {
    const parsed = JSON.parse(contentStr);
    if (msgType === "text") {
      hrText = (parsed?.text || "").trim();
      // 飞书 @bot 会在 text 前面加 "@_user_1 " 之类, 去掉
      hrText = hrText.replace(/^@\S+\s*/, "").trim();
    } else if (msgType === "file" || msgType === "image") {
      // v0.8.42 P1-6: 飞书 IM 候选人发简历 → 自动入库
      // 1) 同步返 200 ack (飞书 3s 超时)
      // 2) setImmediate 异步: 下载附件 → parseResume → importCandidate
      const fileKey = parsed?.file_key || "";
      const fileName = parsed?.file_name || "(unknown)";
      setImmediate(() => {
        void handleFeishuFileImport({
          messageId: messageId!,
          openId: openId!,
          chatId: chatId!,
          fileKey,
          fileName,
          msgType,
        });
      });
      return new Response(JSON.stringify({ code: 0, msg: "file_accepted" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    } else {
      // v0.7.57 暂只支持 text + file/image, 其他类型返友好提示
      return new Response(JSON.stringify({ code: 0, msg: "unsupported_msg_type" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
  } catch {
    return new Response(
      JSON.stringify({ error: "invalid_message_content" }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  if (!hrText) {
    // 空消息直接 ack, 不调用 LLM
    return new Response(JSON.stringify({ code: 0, msg: "empty_message" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // 7. 调小有反向通道 — 必须 3 秒内 ack 飞书, LLM 调用走 setImmediate 异步
  // 飞书规范: webhook 必须在 3 秒内返 200, 否则重试 3 次
  // 我们用 fire-and-forget: 立刻返 200, LLM + 推卡片在后台跑
  setImmediate(() => {
    handleFeishuIncoming({
      openId,
      chatId,
      messageId,
      text: hrText,
      senderId: openId,
    }).catch((e) => {
      console.error(`[feishu-webhook] handleFeishuIncoming failed:`, e);
    });
  });

  return new Response(JSON.stringify({ code: 0, msg: "ok" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

// ============== 健康检查 ==============

export async function GET() {
  return new Response(
    JSON.stringify({
      status: "ok",
      name: "飞书 IM Event Webhook",
      version: "0.7.57",
      appId: getAppId(),
      encryptEnabled: Boolean(ENCRYPT_KEY),
      endpoint: "POST /api/feishu/webhook (飞书后台)",
    }),
    { status: 200, headers: { "Content-Type": "application/json" } }
  );
}

// ============== v0.8.42 P1-6: 飞书 IM 简历导入 ==============
//
// 流程:
//   1) 飞书后台 → webhook 收 file/image 消息 → 同步返 200 ack
//   2) setImmediate 异步: 调 getTenantAccessToken (复用 feishu-notify) +
//      GET /im/v1/messages/{messageId}/resources/{fileKey} 下载附件
//   3) 调 parseResume 拿 30 字段 (LLM)
//   4) 调 importCandidate (dedup + create)
//   5) 推卡片告诉 HR 入库结果
//
// 设计 (维护者 2026-08-03 拍板, P1-6 自动入库):
//   - 不阻塞 webhook ack: setImmediate 异步
//   - 失败不抛: 写 log + 推错误卡片
//   - 复用 feishu-notify.getTenantAccessToken (避免重复维护)

async function handleFeishuFileImport(input: {
  messageId: string;
  openId: string;
  chatId: string;
  fileKey: string;
  fileName: string;
  msgType: "file" | "image";
}): Promise<void> {
  const startedAt = Date.now();
  const { messageId, openId, chatId, fileKey, fileName, msgType } = input;

  try {
    // 1) 拿 token (复用 feishu-notify)
    const { getTenantAccessToken } = await import("@/lib/feishu-notify");
    const token = await getTenantAccessToken();

    // 2) 下载附件
    // 飞书 API: GET /im/v1/messages/{message_id}/resources/{file_key}
    // 文档: https://open.feishu.cn/document/server-docs/im-v1/message/get
    const downloadRes = await fetch(
      `https://open.feishu.cn/open-apis/im/v1/messages/${messageId}/resources/${fileKey}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    if (!downloadRes.ok) {
      throw new Error(`download_failed: HTTP ${downloadRes.status}`);
    }
    const buffer = Buffer.from(await downloadRes.arrayBuffer());
    if (buffer.length === 0) {
      throw new Error("empty_file_buffer");
    }
    const contentBase64 = buffer.toString("base64");

    // 3) 调 parseResume (按文件名/类型判定)
    const lowerName = fileName.toLowerCase();
    const isPdf = lowerName.endsWith(".pdf") || msgType === "image";
    const isDocx = lowerName.endsWith(".docx") || lowerName.endsWith(".doc");
    const parseSource: "pdf" | "docx" | "manual" = isPdf ? "pdf" : isDocx ? "docx" : "manual";

    const { parseResumeFromInput } = await import("@/lib/resume-parser");
    const parsed = await parseResumeFromInput({
      source: parseSource,
      content: "",
      contentBase64,
      sourceUrl: `feishu://${messageId}`,
    });

    // 4) 调 importCandidate (dedup + create)
    const { importCandidate } = await import("@/lib/candidate-importer");
    const result = await importCandidate({
      parsed,
      source: "feishu-im",
      workspaceId: await resolveDefaultWorkspaceId(),
      ownerId: "u-1",
      sourceRef: messageId,
    });

    // 5) 推卡片告诉 HR 结果
    const { sendFeishuCard } = await import("@/lib/feishu");
    const card = result.candidateId
      ? {
          config: { wide_screen_mode: true },
          header: { title: { tag: "plain_text", content: "候选人已入库 ✓" }, template: "green" },
          elements: [
            { tag: "div", text: { tag: "lark_md", content: `**${result.candidateName}** 已自动创建 (P1-6 自动入库)` } },
            { tag: "div", text: { tag: "lark_md", content: `[查看详情](/advisor/candidates/${result.candidateId})` } },
            { tag: "note", elements: [{ tag: "plain_text", content: `${(Date.now() - startedAt) / 1000}s · 飞书 IM` }] },
          ],
        }
      : result.duplicateId
      ? {
          config: { wide_screen_mode: true },
          header: { title: { tag: "plain_text", content: "候选人已存在" }, template: "blue" },
          elements: [
            { tag: "div", text: { tag: "lark_md", content: `**${result.candidateName}** 已在系统中 (按 ${result.dedupField} 命中)\n\n[查看详情](/advisor/candidates/${result.duplicateId})` } },
            { tag: "note", elements: [{ tag: "plain_text", content: `dedup 命中 · 不重复入库` }] },
          ],
        }
      : {
          config: { wide_screen_mode: true },
          header: { title: { tag: "plain_text", content: "简历解析失败" }, template: "red" },
          elements: [
            { tag: "div", text: { tag: "lark_md", content: `**${result.candidateName || fileName}** 解析失败: ${result.error || result.skipped || "unknown"}` } },
            { tag: "note", elements: [{ tag: "plain_text", content: `请检查简历格式或手动导入` }] },
          ],
        };

    await sendFeishuCard(card, openId);
    console.log(`[feishu-webhook] file import done: msgId=${messageId} ok=${result.ok} candidateId=${result.candidateId || "-"} duplicateId=${result.duplicateId || "-"} ${Date.now() - startedAt}ms`);
  } catch (e: any) {
    console.error(`[feishu-webhook] file import failed: msgId=${messageId} err=${e?.message}`);
    // 推错误卡片
    try {
      const { sendFeishuCard } = await import("@/lib/feishu");
      await sendFeishuCard({
        config: { wide_screen_mode: true },
        header: { title: { tag: "plain_text", content: "简历导入失败" }, template: "red" },
        elements: [
          { tag: "div", text: { tag: "lark_md", content: `**${fileName}** 导入失败: ${e?.message || "unknown"}` } },
          { tag: "note", elements: [{ tag: "plain_text", content: "请检查简历或联系 ai-hunter" }] },
        ],
      }, openId);
    } catch {}
  }
}
