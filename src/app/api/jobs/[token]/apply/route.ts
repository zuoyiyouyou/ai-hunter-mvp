// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12)
// POST /api/jobs/[token]/apply
//
// 候选人公开页 → 填表 → 提交 → 这个 API
//
// Body:
//   {
//     candidateName:  string (required)
//     candidatePhone?: string
//     candidateEmail?: string
//     resumeText?:     string
//     message?:        string
//   }
//
// Response: { ok: true, applicationId, message }
//
// 行为:
//   1. 写入 JobApplication 表
//   2. share.applyCount + 1
//   3. 推飞书卡片通知 share.createdById (HR/顾问 owner)
//
// 公开 API,无鉴权 (候选人无需登录)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendNotifyCard } from "@/lib/feishu-notify";
import crypto from "node:crypto";

export const runtime = "nodejs"; // prisma + 飞书 fetch
export const dynamic = "force-dynamic";

// 2026-12-08 公开投递接口限速 (进程内滑动窗口, 沿用 login 路由的同款范式)
//   为什么需要: 这个接口公开可达(候选人扫码无需登录), 且每次调用会
//     ① 写一条 JobApplication ② +1 applyCount ③ 推一张飞书卡片给顾问。
//     不限速的话, 拿到链接的人(或爬虫)可以无限刷 —— 污染库 + 刷爆顾问的飞书。
//   维度: ip + token, 10 分钟窗口内最多 5 次; 超了直接 429, 不写库不推飞书。
//   取舍: 单实例进程内 Map (与 login 限速同款), 重启清零 —— 对防滥用够用。
const APPLY_WINDOW_MS = 10 * 60_000;
const APPLY_MAX_PER_WINDOW = 5;
const applyBuckets = new Map<string, number[]>();

function applyRateKey(token: string, req: NextRequest): string {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  return `${ip}|${token}`;
}
function isApplyRateLimited(key: string): boolean {
  const now = Date.now();
  const arr = (applyBuckets.get(key) || []).filter((t) => now - t < APPLY_WINDOW_MS);
  if (arr.length === 0) {
    // 窗口内已无记录 ⇒ 顺手清掉空桶, 避免 Map 随 ip+token 组合无限增长
    applyBuckets.delete(key);
    return false;
  }
  applyBuckets.set(key, arr);
  return arr.length >= APPLY_MAX_PER_WINDOW;
}
function recordApplyHit(key: string): void {
  const arr = applyBuckets.get(key) || [];
  arr.push(Date.now());
  applyBuckets.set(key, arr);
}

export async function POST(req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params;

  // 0. 限速 (在解析 body 之前, 拦掉纯刷流量的请求)
  const rateKey = applyRateKey(params.token, req);
  if (isApplyRateLimited(rateKey)) {
    return NextResponse.json(
      { error: "rate_limited", message: "提交过于频繁,请稍后再试" },
      { status: 429 }
    );
  }
  recordApplyHit(rateKey);

  // 1. 解析 body
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid_json", message: "请求体格式错误" },
      { status: 400 }
    );
  }

  const {
    candidateName,
    candidatePhone,
    candidateEmail,
    resumeText,
    message,
  } = body;

  if (!candidateName || typeof candidateName !== "string") {
    return NextResponse.json(
      { error: "missing_name", message: "姓名必填" },
      { status: 400 }
    );
  }

  // 2. 查 share
  const share = await prisma.jobShare.findUnique({
    where: { shareToken: params.token },
  });

  if (!share) {
    return NextResponse.json(
      { error: "not_found", message: "链接不存在" },
      { status: 404 }
    );
  }

  // 3. 校验过期
  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return NextResponse.json(
      { error: "expired", message: "链接已过期" },
      { status: 410 }
    );
  }

  // 4. 写入 JobApplication
  const applicationId = `app-${crypto.randomBytes(8).toString("hex")}`;
  try {
    await prisma.jobApplication.create({
      data: {
        id: applicationId,
        shareId: share.id,
        candidateName: candidateName.trim(),
        candidatePhone: candidatePhone?.trim() || null,
        candidateEmail: candidateEmail?.trim() || null,
        resumeText: resumeText?.trim() || null,
        message: message?.trim() || null,
        source: "job_share",
      },
    });
  } catch (e: any) {
    console.error("[jobs/[token]/apply] create application failed:", e);
    return NextResponse.json(
      { error: "create_failed", message: e?.message || "投递失败,请重试" },
      { status: 500 }
    );
  }

  // 5. applyCount + 1 (异步,失败不影响主流程)
  prisma.jobShare
    .update({
      where: { id: share.id },
      data: { applyCount: { increment: 1 } },
    })
    .catch((e: any) =>
      console.warn("[jobs/[token]/apply] applyCount update failed:", e?.message)
    );

  // 6. 推飞书卡片 (候选人入库 + 通知顾问)
  // 6.1 拉 owner (createdById) 拿 feishuUserId
  let advisorFeishuId: string | undefined;
  try {
    const owner = await prisma.user.findUnique({
      where: { id: share.createdById },
      select: { feishuUserId: true },
    });
    if (owner?.feishuUserId) {
      advisorFeishuId = owner.feishuUserId;
    }
  } catch (e: any) {
    // 拿不到 owner 不阻塞主流程,推默认接收人
    console.warn("[jobs/[token]/apply] load owner failed:", e?.message);
  }

  // 备注: 当前 demo user (user-default-001 / u-9 等) 没绑 feishuUserId,
  //       sendNotifyCard 走默认接收人 (维护者),卡片仍会推成功。

  // 6.2 构造飞书卡片
  const card = {
    header: {
      template: "blue",
      title: { tag: "plain_text", content: "📥 候选人投递 · 朋友圈招聘" },
    },
    elements: [
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**姓名**: ${candidateName}\n` +
            `**电话**: ${candidatePhone || "未填"}\n` +
            `**邮箱**: ${candidateEmail || "未填"}\n` +
            `**附言**: ${(message || "无").slice(0, 200)}`,
        },
      },
      { tag: "hr" },
      {
        tag: "div",
        text: {
          tag: "lark_md",
          content:
            `**来源**: 朋友圈招聘链接\n` +
            `**项目 ID**: ${share.projectId}\n` +
            `**点击数**: ${share.clickCount + 1}\n` +
            `**投递数**: ${share.applyCount + 1}`,
        },
      },
      ...(resumeText
        ? [
            { tag: "hr" },
            {
              tag: "div",
              text: {
                tag: "lark_md",
                content: `**简历片段**\n${resumeText.slice(0, 500)}${resumeText.length > 500 ? "..." : ""}`,
              },
            },
          ]
        : []),
      { tag: "hr" },
      {
        tag: "note",
        elements: [{ tag: "plain_text", content: "AI Hunter · T3.4 朋友圈招聘 · 自动通知" }],
      },
    ],
  };

  // 6.3 推送 (失败不阻塞, 仅 console warn)
  sendNotifyCard(card, advisorFeishuId).catch((e: any) =>
    console.warn("[jobs/[token]/apply] feishu notify failed:", e?.message)
  );

  return NextResponse.json({
    ok: true,
    applicationId,
    message: "投递成功,顾问已收到通知,会尽快与您联系",
  });
}
