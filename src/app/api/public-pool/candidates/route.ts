// AI Hunter · 公共人才库 (内部人才市场) · 候选人列表 API (v0.7.32 新增)
//
// GET /api/public-pool/candidates
//   query: ?keyword=xxx&industry=xxx&function=xxx&status=xxx&minYears=0&maxYears=99&ownerId=u-1&onlyOthers=1&limit=50&offset=0
//   行为: 全员可见, **不按 ownerId 过滤** (自己负责的也在列表里, 行尾标「已是您的」);
//         传 onlyOthers=1 则只看别人负责的
//   筛选: 关键字(姓名/公司/职位)、行业、职能、状态、年限范围、owner(可指定看某人的)
//
// 权限: requireUser (全员都能看, 包括 admin/finance)
//
// 风格: 跟现有 list API 保持一致 (prisma 查询 + select 控制字段, JSON 不返回)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  void user;

  const url = new URL(req.url);
  const keyword = (url.searchParams.get("keyword") || "").trim();
  const industry = (url.searchParams.get("industry") || "").trim();
  const jobFunction = (url.searchParams.get("function") || "").trim();
  const status = (url.searchParams.get("status") || "").trim();
  const minYearsParam = url.searchParams.get("minYears");
  const maxYearsParam = url.searchParams.get("maxYears");
  const filterOwnerId = (url.searchParams.get("ownerId") || "").trim();
  // 2026-12-11: 原来是 includeMine=1「含我负责的」, 但它的实现是**不加任何 owner 过滤**
  //   ⇒ 勾上以后返回的是**所有人**(不是"我的"), 不勾则把"我负责的"全排掉。
  //   维护者把自己录入的 12 个候选人全导进来后, 打开公共人才库看到的是
  //   「没有符合条件的候选人」—— 以为人没进去。
  // 现在改成语义正确的「只看别人负责的」(onlyOthers), **默认不过滤 owner**:
  //   公共人才库本来就是"内部人才市场, 全员可见", 自己负责的自然也在列表里
  //   (行尾有「已是您的」标记), 想只看别人负责的再勾这个。
  const onlyOthers = url.searchParams.get("onlyOthers") === "1";
  // 2026-11-29 修 P1-4: 地区/认领两个筛选器原来只是 UI 装饰 —— 点了没反应, 也不参与查询。
  const region = (url.searchParams.get("region") || "").trim();
  const claimed = (url.searchParams.get("claimed") || "").trim(); // claimed | unclaimed | ""
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 200);
  const offset = Math.max(parseInt(url.searchParams.get("offset") || "0", 10) || 0, 0);

  // 拼 where 条件
  const where: any = {};

  if (keyword) {
    // 姓名/公司/职位/邮箱 任一匹配
    where.OR = [
      { name: { contains: keyword } },
      { currentCompany: { contains: keyword } },
      { currentPosition: { contains: keyword } },
      { email: { contains: keyword } },
    ];
  }
  if (industry) where.industryExp = { contains: industry };  // industryExp JSON
  if (jobFunction) where.businessFocus = { contains: jobFunction };  // businessFocus JSON
  if (status) where.status = status;
  if (filterOwnerId) where.ownerId = filterOwnerId;

  // 工作年限范围 (totalWorkYears 数字)
  if (minYearsParam || maxYearsParam) {
    where.totalWorkYears = {};
    if (minYearsParam) where.totalWorkYears.gte = parseFloat(minYearsParam);
    if (maxYearsParam) where.totalWorkYears.lte = parseFloat(maxYearsParam);
  }

  // 地区: "其他" 表示排除列表里的主要城市 —— 否则选"其他"会和选"不限"没区别
  const MAIN_CITIES = ["北京", "上海", "广州", "深圳", "杭州", "成都", "武汉", "苏州"];
  const notConds: any[] = [];

  if (region) {
    if (region === "其他") {
      for (const city of MAIN_CITIES) notConds.push({ location: { contains: city } });
    } else {
      where.location = { contains: region };
    }
  }

  // 认领: 口径与页面统计里的"已被认领"保持一致 (originalOwnerId 非空即视为被认领过)
  if (claimed === "claimed") where.originalOwnerId = { not: null };
  else if (claimed === "unclaimed") where.originalOwnerId = null;

  // 默认**不过滤** owner (全员可见, 自己负责的也在列表里, 行尾标「已是您的」)
  // 勾了「只看别人负责的」才排除自己 —— 见上面 onlyOthers 的注释。
  if (onlyOthers && !filterOwnerId) {
    notConds.push({ ownerId: user.id });
  }
  // 注意: Prisma 的 NOT 接数组是 "NOT(a AND b AND …)", 不是"每条都不成立"。
  // 直接塞数组会把多个排除条件互相削弱 (实测: 选了地区后 "排除某人自己" 的约束会失效),
  // 所以显式展开成 AND of NOT。
  if (notConds.length === 1) where.NOT = notConds[0];
  else if (notConds.length > 1) where.AND = notConds.map((c: any) => ({ NOT: c }));

  try {
    const [candidates, total] = await Promise.all([
      (prisma as any).candidate.findMany({
        where,
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          currentCompany: true,
          currentPosition: true,
          currentLevel: true,
          location: true,
          totalWorkYears: true,
          expectedSalary: true,
          status: true,
          tags: true,
          favorite: true,
          ownerId: true,
          originalOwnerId: true,
          updatedAt: true,
          owner: { select: { id: true, name: true } },
          originalOwner: { select: { id: true, name: true } },
        },
        orderBy: { updatedAt: "desc" },
        take: limit,
        skip: offset,
      }),
      (prisma as any).candidate.count({ where }),
    ]);

    return NextResponse.json({
      ok: true,
      total,
      limit,
      offset,
      hasMore: offset + limit < total,
      candidates: candidates.map((c: any) => ({
        ...c,
        // 标记是否被认领过
        claimed: !!c.originalOwnerId && c.originalOwnerId !== c.ownerId,
      })),
    });
  } catch (e: any) {
    console.error("[public-pool candidates] error:", e?.message);
    return NextResponse.json(
      { ok: false, error: "query_failed", message: e?.message || "查询失败" },
      { status: 500 }
    );
  }
}
