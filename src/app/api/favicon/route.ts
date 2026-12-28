// AI Hunter · /api/favicon (v0.8.7 新增)
// 公开 GET 端点, 无需登录, 给浏览器 tab 图标用
// 从 CompanySetting.favicon (data URI) 解析成二进制图片返回
// 没设 favicon → 302 跳 /favicon.ico (next.js 默认)

import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest) {
  try {
    const cs = await prisma.companySetting.findFirst({ select: { favicon: true } });
    const dataUri = cs?.favicon;
    if (!dataUri) {
      // fallback: 302 跳 next.js 默认 /favicon.ico (public/favicon.ico)
      // 2026-12-21: 不要用 Response.redirect(new URL(..., req.url)) —— 反代后 req.url 是
      // https://localhost:3000/...，302 的 Location 会变成 localhost，浏览器报 SSL 错误。
      // 相对 Location 由浏览器按当前域名解析，线上/本地都对。
      return new Response(null, { status: 302, headers: { Location: "/favicon.ico" } });
    }
    // 解析 data URI: "data:image/png;base64,iVBORw0..."
    const m = dataUri.match(/^data:([^;,]+)(?:;base64)?,(.*)$/);
    if (!m) {
      return new Response("invalid favicon data uri", { status: 400 });
    }
    const contentType = m[1]; // image/png | image/x-icon | image/svg+xml
    const isBase64 = dataUri.includes(";base64,");
    let body: Buffer;
    if (isBase64) {
      body = Buffer.from(m[2], "base64");
    } else {
      body = Buffer.from(decodeURIComponent(m[2]), "utf-8");
    }
    // Buffer 兼容 BodyInit: 用 ArrayBuffer 视图 + cast (TS lib.dom 跟 node Uint8Array 类型不兼容)
    const bodyBytes = new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
    return new Response(bodyBytes as unknown as BodyInit, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Length": body.length.toString(),
        "Cache-Control": "public, max-age=3600, must-revalidate",
      },
    });
  } catch (e: any) {
    return new Response(`favicon error: ${e?.message?.substring(0, 200) || "unknown"}`, { status: 500 });
  }
}
