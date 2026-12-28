// AI Hunter · 候选人查重 API (v0.7.39 新增)
// GET /api/admin/candidates/check-duplicate?name=xxx&phone=yyy
// 用途: 录入新候选人页面, name 输入框 debounce 300ms 触发, 命中疑似重复弹提示
// 鉴权: requireBusinessUser (advisor/leader/boss 都能, 排除 admin/finance)
//
// 查重规则 (v0.7.39 简化版):
//   - name 模糊匹配 (case-insensitive, contains)
//   - phone 精确匹配
//   - 最多返 5 条 (避免一次返太多干扰 UI)
//   - 同一 workspace 内
//
// 后续 v0.7.40+ 可扩展:
//   - email 精确匹配
//   - 跨 workspace 查 (admin 用)
//   - 排序按更新时间倒序

import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { NextRequest, NextResponse } from "next/server";
import { requireBusinessUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_RESULTS = 5;

export async function GET(req: NextRequest) {
  try {
    await requireBusinessUser(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const { searchParams } = new URL(req.url);
  const name = (searchParams.get("name") || "").trim();
  const phone = (searchParams.get("phone") || "").trim();

  if (!name && !phone) {
    return NextResponse.json({ duplicates: [] });
  }

  // 至少 2 字符才查 (避免输入 1 个字就查, 性能 + UX)
  if (name && name.length < 2 && !phone) {
    return NextResponse.json({ duplicates: [] });
  }

  try {
    const where: any = {
      workspaceId: (await resolveDefaultWorkspaceId()),
      OR: [],
    };

    if (name && name.length >= 2) {
      where.OR.push({ name: { contains: name } });
    }
    if (phone) {
      where.OR.push({ phone });
    }

    if (where.OR.length === 0) {
      return NextResponse.json({ duplicates: [] });
    }

    const candidates = await (prisma as any).candidate.findMany({
      where,
      take: MAX_RESULTS,
      select: {
        id: true,
        name: true,
        phone: true,
        currentCompany: true,
        currentPosition: true,
        ownerId: true,
        updatedAt: true,
      },
      orderBy: { updatedAt: "desc" },
    });

    // 查 owner 名字 (1 次批量查)
    const ownerIds = Array.from(new Set(candidates.map((c: any) => c.ownerId).filter(Boolean)));
    const owners = ownerIds.length
      ? await (prisma as any).user.findMany({
          where: { id: { in: ownerIds } },
          select: { id: true, name: true },
        })
      : [];
    const ownerMap = new Map(owners.map((o: any) => [o.id, o.name]));

    // 标 matchType
    const duplicates = candidates.map((c: any) => {
      let matchType: "name" | "phone" | "both" = "name";
      if (name && c.name?.includes(name) && phone && c.phone === phone) {
        matchType = "both";
      } else if (phone && c.phone === phone) {
        matchType = "phone";
      }
      return {
        id: c.id,
        name: c.name,
        phone: c.phone || "",
        currentCompany: c.currentCompany || "",
        currentPosition: c.currentPosition || "",
        ownerId: c.ownerId,
        ownerName: ownerMap.get(c.ownerId) || "未知",
        matchType,
        updatedAt: c.updatedAt,
      };
    });

    return NextResponse.json({
      duplicates,
      count: duplicates.length,
      query: { name, phone },
    });
  } catch (e: any) {
    return NextResponse.json(
      { error: "query_failed", message: e?.message || String(e) },
      { status: 500 }
    );
  }
}
