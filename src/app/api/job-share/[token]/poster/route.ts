// AI Hunter · T3.4 朋友圈招聘分享链接 (D1 #12)
// GET /api/job-share/[token]/poster
//
// 下载招聘海报 PNG (800x1200)
//
// Response: image/png (binary)
//
// 用法: <img src="/api/job-share/{TOKEN}/poster" />
//       或 <a href="/api/job-share/{TOKEN}/poster" download="招聘海报.png">下载海报</a>

import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { generatePoster } from "@/lib/job-share";
import { extractTitle, extractSalary } from "@/lib/job-share-text";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, props: { params: Promise<{ token: string }> }) {
  const params = await props.params;
  const share = await prisma.jobShare.findUnique({
    where: { shareToken: params.token },
  });

  if (!share) {
    return new Response("Not Found", { status: 404 });
  }
  if (share.expiresAt && new Date(share.expiresAt) < new Date()) {
    return new Response("Gone", { status: 410 });
  }

  const baseUrl = process.env.BASE_URL || process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000";
  const shareUrl = `${baseUrl}/jobs/${share.shareToken}`;

  const title = extractTitle(share.jdText);
  const salary = extractSalary(share.jdText);

  const png = await generatePoster({ shareUrl }, title, salary);

  return new Response(new Uint8Array(png), {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Content-Disposition": `inline; filename="job-share-${share.shareToken.slice(0, 8)}.png"`,
      "Cache-Control": "public, max-age=3600",
    },
  });
}
