import { requireUser, authErrorResponse } from "@/lib/admin-auth";
// AI Hunter 扩展 API · 候选人查重
// POST /api/extension/check-duplicate
//
// 接入 src/lib/dedup.ts 三维查重:
// 1) 精确匹配 (name+phone) → isDuplicate: true
// 2) 公司匹配 (name+company) → isDuplicate: true
// 3) LLM 履历段模糊 → < 0.7 走 manual_review
// ⚠️ 2026-12-10: 原来第 4 步"没 email+phone 就早退成无重复"已删除 ——
//    平台采集来的候选人基本都没有联系方式, 那个早退让查重形同虚设。
//    现在: 无联系方式时仍查, 但只采信"姓名+现任公司"精确相等这一维。
//
// Body: { name, email, phone, currentCompany?, workExperiences? }
// Response: { isDuplicate, candidate?, matchBy?, matchFields?, confidence?, reason? }

import { NextRequest, NextResponse } from "next/server";
import { quickCheckDuplicate } from "@/lib/dedup";
// 2026-12-10: 扩展令牌通道 (Bearer) + 人的会话通道并存
import { resolveExtensionCaller, requireScope } from "@/lib/extension-auth";

export async function POST(req: NextRequest) {
  // 2026-12-04 安全收口: 原实现无任何身份校验。
  //   src/middleware.ts:88-96 在生产只检查 ai-hunter-session cookie 是否存在、不验签,
  //   ⇒ 任意伪造 cookie 即可调用本端点。补路由级守卫 (requireUser)。
  //   GET 仍公开: 返回的是纯静态工具元数据, 无 DB 访问、无数据。
  // 2026-12-10: 扩展令牌 (Bearer aiext_xxx) 也可调用, 但只授 "dup:check" 这一个 scope;
  //   人的会话 (Cookie) 仍然走老路, 权限等同本人。两条通道并存。
  const auth = await resolveExtensionCaller(req);
  if (!auth.ok) return auth.response!;
  const scopeErr = requireScope(auth.caller!, "dup:check");
  if (scopeErr) return scopeErr;

  let body: {
    name?: string;
    email?: string;
    phone?: string;
    currentCompany?: string;
    currentPosition?: string;
    /** 2026-12-10: 排除调用方自己 (顾问在人选详情页上查重的必需条件) */
    excludeCandidateId?: string;
    workExperiences?: Array<{
      company: string;
      title?: string;
      start?: string;
      end?: string;
      description?: string;
    }>;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const { name, email, phone, currentCompany, currentPosition, workExperiences, excludeCandidateId } = body;

  if (!name) {
    return NextResponse.json({ error: "name_required" }, { status: 400 });
  }

  // ⚠️ 2026-12-10 删掉了原来的早退:
  //   "没 email + phone ⇒ 直接返 isDuplicate:false (no_email_or_phone)"。
  //   平台采集来的候选人**几乎都没有联系方式** (猎聘/脉脉 手机号掩码, 邮箱要消耗沟通点数),
  //   这个早退让查重**永远返"无重复"** ——
  //   (1) 扩展的"重复时给四个动作"永远不触发, 同一个人被反复录成新档案;
  //   (2) 顾问在人选页上查重, 对没联系方式的候选人也是永远查不出重复。
  //   现在交给 quickCheckDuplicate 判: 没联系方式时只采信"姓名+现任公司"精确相等这一维。

  try {
    const result = await quickCheckDuplicate(
      {
        name,
        phone,
        email,
        currentCompany,
        currentPosition,
        workExperiences,
      },
      // 2026-12-10: 排除调用方自己 —— 顾问在人选详情页上查重时的必需条件
      { excludeCandidateId },
    );

    if (result.isDuplicate && result.candidate) {
      // 命中: 精确/公司/履历段 都走 merge 建议
      return NextResponse.json({
        isDuplicate: true,
        // v0.7.15 修: 加 reason + message 字段, 老版本 UI 渲染时 () 空
        reason: result.reason || "命中重复",
        message: `匹配字段: ${(result.matchFields || []).join(", ")} · 置信度 ${(result.confidence || 0) * 100}%`,
        confidence: result.confidence,
        matchFields: result.matchFields,
        recommendedAction: "merge",
        candidate: {
          id: result.candidate.id,
          name: result.candidate.name,
          email: result.candidate.email,
          phone: result.candidate.phone,
          currentCompany: result.candidate.currentCompany,
          currentPosition: result.candidate.currentPosition,
          createdAt: result.candidate.createdAt,
          updatedAt: result.candidate.updatedAt,
        },
      });
    }

    // 未命中
    if (result.reason === "manual_review") {
      return NextResponse.json({
        isDuplicate: false,
        reason: "manual_review",
        confidence: result.confidence,
        matchFields: result.matchFields,
        recommendedAction: "manual_review",
        candidate: result.candidate
          ? {
              id: result.candidate.id,
              name: result.candidate.name,
              email: result.candidate.email,
              phone: result.candidate.phone,
              currentCompany: result.candidate.currentCompany,
              currentPosition: result.candidate.currentPosition,
            }
          : undefined,
        message: "置信度低于 0.7, 建议人工审核",
      });
    }

    return NextResponse.json({
      isDuplicate: false,
      reason: result.reason || "no_match",
    });
  } catch (e: any) {
    console.error("[check-duplicate] error:", e);
    return NextResponse.json(
      { error: "internal_error", message: e?.message || "未知错误" },
      { status: 500 }
    );
  }
}
