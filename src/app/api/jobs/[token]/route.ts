// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12)
// GET /api/jobs/[token]
//
// 候选人扫码 / 点链接 → 访问公开页 → 调这个 API
//
// Response: {
//   ok: true,
//   job: {
//     title, salaryRange, jdBody (脱敏后),
//     region, companyDisplay (脱敏后), expiresAt
//   }
// }
//
// 关键:
//   - 公开 API, 无鉴权 (候选人无需登录)
//   - 命中后 clickCount + 1
//   - hideCompany → 显示 "XX 公司"
//   - hideAddress → 自动 mask 地址到 县/区 级别
//   - 过期返回 410 Gone

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { extractTitle, extractSalary, maskAddress } from "@/lib/job-share-text";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// 2026-12-08 GET 侧限速 (进程内滑动窗口, 与 apply 路由同款范式)
//   为什么需要: 这个接口公开可达(候选人扫码无需登录), 且每次成功调用会 clickCount + 1。
//     不限速的话, 拿到链接的人(或爬虫)可以无限刷 ⇒ 统计数据失真, 顾问看到的点击量不可信。
//   维度: ip + token, 10 分钟窗口内最多 30 次 (浏览是正常行为, 阈值比 apply 宽);
//     超限直接 429, 不查库不计数。
//   取舍: 进程内 Map, 重启清零、换 IP 即重置 —— 这是"防统计失真"的够用级别, 不是防攻击。
const GET_WINDOW_MS = 10 * 60_000;
const GET_MAX_PER_WINDOW = 30;
const getBuckets = new Map<string, number[]>();

function getRateKey(token: string, req: NextRequest): string {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  return `${ip}|${token}`;
}
function isGetRateLimited(key: string): boolean {
  const now = Date.now();
  const arr = (getBuckets.get(key) || []).filter((t) => now - t < GET_WINDOW_MS);
  if (arr.length === 0) {
    getBuckets.delete(key);
    return false;
  }
  getBuckets.set(key, arr);
  return arr.length >= GET_MAX_PER_WINDOW;
}
function recordGetHit(key: string): void {
  const arr = getBuckets.get(key) || [];
  arr.push(Date.now());
  getBuckets.set(key, arr);
}

export async function GET(req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params;

  // 0. 限速 (先判后记, 与 apply 路由同款)
  //   注意计数时机: 必须在"查库之前"记一次, 否则拿随机 token 狂刷时
  //   每次都走到 404 分支、计数永不增长 ⇒ 限速形同虚设, DB 仍被打满。
  //   clickCount (业务统计) 与限速计数是两回事: 前者只在成功返回职位时 +1。
  const rateKey = getRateKey(params.token, req);
  if (isGetRateLimited(rateKey)) {
    return NextResponse.json(
      { error: "rate_limited", message: "访问过于频繁,请稍后再试" },
      { status: 429 }
    );
  }
  recordGetHit(rateKey);

  // 1. 查 share
  const share = await prisma.jobShare.findUnique({
    where: { shareToken: params.token },
  });

  if (!share) {
    return NextResponse.json(
      { error: "not_found", message: "链接不存在或已删除" },
      { status: 404 }
    );
  }

  // 2. 校验过期
  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return NextResponse.json(
      { error: "expired", message: "链接已过期" },
      { status: 410 }
    );
  }

  // 3. clickCount + 1 (异步,失败不影响主流程)
  //   业务统计口径: 只在真正成功返回职位时才 +1, 刷流量的 429/404 不计入
  prisma.jobShare
    .update({
      where: { id: share.id },
      data: { clickCount: { increment: 1 } },
    })
    .catch((e: any) => console.warn("[jobs/[token]] clickCount update failed:", e?.message));

  // 4. 脱敏 + 提取
  const title = extractTitle(share.jdText);
  const salaryRange = extractSalary(share.jdText);
  const jdBody = share.hideAddress ? maskAddress(share.jdText) : share.jdText;
  const companyDisplay = share.hideCompany ? "XX 公司" : "某公司";

  return NextResponse.json({
    ok: true,
    job: {
      title,
      salaryRange,
      jdBody,
      region: share.region,
      companyDisplay,
      expiresAt: share.expiresAt,
    },
    // 元数据: 用于前端判断脱敏是否生效
    hideCompany: Boolean(share.hideCompany),
    hideAddress: Boolean(share.hideAddress),
  });
}
