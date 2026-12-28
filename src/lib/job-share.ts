// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12 新功能)
// src/lib/job-share.ts
//
// 职责:
//   1. createJobShare:    写入 JobShare 表 + 生成 shareUrl + 生成 QR Code (dataURL)
//   2. generatePoster:    生成 800x1200 海报 PNG (深色背景 + 标题 + QR Code)
//   3. generateToken:     16 字节 hex 随机 token (公开导出, 给测试用)
//
// 隐私脱敏 (跟 API 层配合):
//   - hideCompany: 1 → 候选人页显示 "XX 公司", 隐藏客户公司名
//   - hideAddress: 1 → 地址字段自动 mask 到 县/区
//   - region:      HR 手动填的大致区域 (例: "上海徐汇区")
//
// 安全: QR Code 内容是 shareUrl,候选人扫码后访问的是公开页 (无鉴权,无公司名/地址暴露)

import crypto from "node:crypto";
import QRCode from "qrcode";
import sharp from "sharp";

// ============== 类型 ==============

export interface JobShareInput {
  projectId: string;
  jdText: string;
  hideCompany?: boolean;
  hideAddress?: boolean;
  region?: string;
  expiresInDays?: number;
  createdById: string;
}

export interface JobShareRecord {
  id: string;
  shareToken: string;
  expiresAt: Date;
  shareUrl: string;
  qrcodeDataUrl: string;
  hideCompany: boolean;
  hideAddress: boolean;
  region: string | null;
}

// ============== 工具函数 ==============

/**
 * 生成 16 字节 (32 字符) 随机 token
 * 公开导出, 供 tests/job-share.test.mjs 验证
 */
export function generateToken(): string {
  return crypto.randomBytes(16).toString("hex");
}

/**
 * 获取基础 URL
 * 优先级: process.env.BASE_URL > process.env.NEXT_PUBLIC_BASE_URL > localhost
 */
export function getBaseUrl(): string {
  return (
    process.env.BASE_URL ||
    process.env.NEXT_PUBLIC_BASE_URL ||
    "http://localhost:3000"
  );
}

// ============== 核心: 创建分享 ==============

/**
 * 创建 JobShare 记录 + 生成 QR Code (dataURL)
 *
 * @param prisma  PrismaClient 实例 (prisma.jobShare.create)
 * @param input   分享参数 (见 JobShareInput)
 * @returns       含 shareToken / shareUrl / qrcodeDataUrl 的完整记录
 */
export async function createJobShare(
  prisma: any,
  input: JobShareInput
): Promise<JobShareRecord> {
  // 1. 生成 id + token + 过期时间
  const id = `share-${crypto.randomBytes(8).toString("hex")}`;
  const shareToken = generateToken();
  const expiresInDays = input.expiresInDays ?? 30;
  const expiresAt = new Date(
    Date.now() + expiresInDays * 24 * 60 * 60 * 1000
  );

  // 2. 写入 JobShare
  // prisma schema 用 Boolean 字段,SQLite 内部存 0/1,这里直接传 boolean
  await prisma.jobShare.create({
    data: {
      id,
      projectId: input.projectId,
      jdText: input.jdText,
      shareToken,
      hideCompany: input.hideCompany !== false,
      hideAddress: input.hideAddress !== false,
      region: input.region || null,
      expiresAt,
      createdById: input.createdById,
    },
  });

  // 3. 生成 shareUrl + QR Code (dataURL)
  const shareUrl = `${getBaseUrl()}/jobs/${shareToken}`;
  const qrcodeDataUrl = await QRCode.toDataURL(shareUrl, {
    width: 400,
    margin: 2,
    color: {
      dark: "#2563eb",
      light: "#ffffff",
    },
  });

  return {
    id,
    shareToken,
    expiresAt,
    shareUrl,
    qrcodeDataUrl,
    hideCompany: input.hideCompany !== false,
    hideAddress: input.hideAddress !== false,
    region: input.region || null,
  };
}

// ============== 海报生成 ==============

/**
 * 生成 800x1200 招聘海报 PNG Buffer
 *
 * 内容布局:
 *   - 顶部: 标题 (jdTitle, 白色大字)
 *   - 中部: 薪酬 (salaryRange, 黄色高亮)
 *   - 下部: QR Code (居中, 白色背景, 便于扫码)
 *
 * @param share       JobShareRecord (用于 shareUrl 生成 QR)
 * @param jdTitle     JD 标题 (例: "高级 Java 工程师")
 * @param salaryRange 薪酬 (例: "35-50K · 14薪")
 * @returns           PNG Buffer
 */
export async function generatePoster(
  share: Pick<JobShareRecord, "shareUrl">,
  jdTitle: string,
  salaryRange: string
): Promise<Buffer> {
  const W = 800;
  const H = 1200;

  // 1. 背景: 紫色渐变 (单色就够, sharp 渐变需要 SVG, 简单点)
  const bg = await sharp({
    create: {
      width: W,
      height: H,
      channels: 4,
      background: { r: 79, g: 70, b: 229, alpha: 1 }, // #2563eb
    },
  })
    .png()
    .toBuffer();

  // 2. 标题文字 (SVG, 白色大字)
  const titleSafe = escapeXml(jdTitle.slice(0, 30));
  const salarySafe = escapeXml(salaryRange.slice(0, 30));
  const titleSvg = `
    <svg width="${W}" height="200" xmlns="http://www.w3.org/2000/svg">
      <text x="50" y="80" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="48" font-weight="bold" fill="#ffffff">${titleSafe}</text>
      <text x="50" y="160" font-family="PingFang SC, Microsoft YaHei, sans-serif" font-size="36" fill="#b45309">${salarySafe}</text>
    </svg>
  `.trim();
  const titleBuf = await sharp(Buffer.from(titleSvg)).png().toBuffer();

  // 3. 底部品牌
  const brandSvg = `
    <svg width="${W}" height="60" xmlns="http://www.w3.org/2000/svg">
      <text x="${W / 2}" y="35" font-family="PingFang SC, sans-serif" font-size="24" fill="#ffffff" text-anchor="middle">扫码投递 · 顾问 24h 内回复</text>
    </svg>
  `.trim();
  const brandBuf = await sharp(Buffer.from(brandSvg)).png().toBuffer();

  // 4. QR Code 居中 (300x300)
  const qrRaw = await QRCode.toBuffer(share.shareUrl, {
    width: 300,
    margin: 1,
    color: { dark: "#1e1b4b", light: "#ffffff" },
  });

  // 5. 合成
  return await sharp(bg)
    .composite([
      { input: titleBuf, top: 100, left: 0 },
      { input: qrRaw, top: 400, left: 250 },
      { input: brandBuf, top: 1100, left: 0 },
    ])
    .png()
    .toBuffer();
}

// ============== 工具: XML 转义 ==============

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
