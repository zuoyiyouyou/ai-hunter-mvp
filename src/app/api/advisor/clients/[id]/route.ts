// AI Hunter · Advisor Client 修改/详情 API (v0.7.7.18 新增)
// /api/advisor/clients/[id]
//   GET    - 详情 (requireNonAdmin, advisor/leader/boss)
//   PATCH  - 修改 (requireNonAdmin, advisor/leader/boss)
//   DELETE - 软删 (requireNonAdmin, 仅 admin 之外的业务角色, 软删置 health=DEAD)
//
// 鉴权: 业务数据修改用 requireNonAdmin (维护者 13:24 决策)
// 实现: 走 prisma Client.update, 7 字段全部可改 (name 必填, tag 枚举校验)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireNonAdmin, authErrorResponse } from "@/lib/admin-auth";
// 2026-12-10: 组织画像字段的归一化 (枚举校验 + 文化关键词切分)
import { normalizeOrgProfile, ORG_PROFILE_FIELDS } from "@/lib/preference-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VALID_TAGS = ["KA", "PS", "PRO", "MPC"];
const VALID_HEALTH = ["GOOD", "WARN", "DEAD"];

export async function GET(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const client = await (prisma as any).client.findUnique({ where: { id: params.id } });
  if (!client) {
    return NextResponse.json({ error: "not_found", message: "客户不存在" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, client });
}

export async function PATCH(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const existing = await (prisma as any).client.findUnique({ where: { id: params.id } });
  if (!existing) {
    return NextResponse.json({ error: "not_found", message: "客户不存在" }, { status: 404 });
  }

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const data: any = {};
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) return NextResponse.json({ error: "missing_name", message: "公司名不能为空" }, { status: 400 });
    data.name = name;
  }
  if (body.tag !== undefined) {
    const tag = String(body.tag).trim();
    if (!VALID_TAGS.includes(tag)) {
      return NextResponse.json({ error: "invalid_tag", message: `tag 必须是 ${VALID_TAGS.join(",")} 之一` }, { status: 400 });
    }
    data.tag = tag;
  }
  if (body.industry !== undefined) data.industry = body.industry ? String(body.industry).trim() : null;
  if (body.size !== undefined) data.size = body.size ? String(body.size).trim() : null;
  if (body.funding !== undefined) data.funding = body.funding ? String(body.funding).trim() : null;
  if (body.keyContact !== undefined) data.keyContact = body.keyContact ? String(body.keyContact).trim() : null;
  if (body.revenue !== undefined) data.revenue = body.revenue ? String(body.revenue).trim() : null;
  // v0.7.30: 6 财务字段 (PATCH 支持)
  if (body.bankName !== undefined) data.bankName = body.bankName ? String(body.bankName).trim() : null;
  if (body.bankAccount !== undefined) data.bankAccount = body.bankAccount ? String(body.bankAccount).trim() : null;
  if (body.taxId !== undefined) data.taxId = body.taxId ? String(body.taxId).trim() : null;
  if (body.financePhone !== undefined) data.financePhone = body.financePhone ? String(body.financePhone).trim() : null;
  if (body.website !== undefined) data.website = body.website ? String(body.website).trim() : null;
  if (body.financeEmail !== undefined) data.financeEmail = body.financeEmail ? String(body.financeEmail).trim() : null;
  if (body.health !== undefined) {
    const h = String(body.health).trim();
    if (!VALID_HEALTH.includes(h)) {
      return NextResponse.json({ error: "invalid_health", message: `health 必须是 ${VALID_HEALTH.join(",")} 之一` }, { status: 400 });
    }
    data.health = h;
  }
  // 2026-12-10 组织画像 5 字段 (orgStage/decisionStyle/reportingLine/incentiveStructure/cultureKeywords)
  //   枚举字段必须落进枚举 (落不进来的值没法聚合统计), 文化关键词走逗号切分去重。
  //   归一化逻辑复用 src/lib/preference-schema.ts 的 normalizeOrgProfile (纯函数, 有性质测试)。
  //
  //   清空语义 (2026-12-10 UI 反馈): 显式传 null / "" ⇒ 该字段置空。
  //   (不传这个键 ⇒ 保持原值不动; 传了枚举外的值 ⇒ 忽略, 不覆盖已有值)
  if (body.orgProfile !== undefined && body.orgProfile && typeof body.orgProfile === "object") {
    const rawProfile = body.orgProfile as Record<string, unknown>;
    const norm = normalizeOrgProfile(rawProfile, { minConfidence: 0 });
    for (const f of ORG_PROFILE_FIELDS) {
      if (!(f in rawProfile)) continue; // 没传 ⇒ 不动
      const v = rawProfile[f];
      if (v === null || v === "" || v === "null") {
        data[f] = null; // 显式清空
        continue;
      }
      const nv = norm.fields[f];
      if (nv === null) continue; // 枚举外的值 ⇒ 忽略, 不覆盖
      data[f] = nv;
    }
    // cultureKeywords 允许直接传字符串 (UI 表单是文本框)
    if (typeof rawProfile.cultureKeywords === "string") {
      const kwText = rawProfile.cultureKeywords.trim();
      if (!kwText) {
        data.cultureKeywords = null;
      } else {
        const kws = Array.from(
          new Set(
            kwText
              .split(/[,，、;；\s]+/)
              .map((s: unknown) => String(s).trim())
              .filter(Boolean),
          ),
        )
          .slice(0, 8)
          .map((s: unknown) => {
            const t = String(s);
            return t.length > 20 ? t.slice(0, 20) : t;
          });
        if (kws.length) data.cultureKeywords = kws.join(",");
      }
    }
  }
  // v0.7.30: 补 maintainerId 字段 (v0.7.7.18 PATCH 漏了, 详情页 4 标签权限依赖此字段)
  if (body.maintainerId !== undefined) {
    // 传 null 字符串或空字符串都视为清空
    if (body.maintainerId === null || body.maintainerId === "" || body.maintainerId === "null") {
      data.maintainerId = null;
    } else {
      data.maintainerId = String(body.maintainerId).trim();
    }
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "no_fields", message: "至少传一个可修改字段" }, { status: 400 });
  }

  try {
    const updated = await (prisma as any).client.update({ where: { id: params.id }, data });
    return NextResponse.json({ ok: true, client: updated, message: "客户已更新" });
  } catch (e: any) {
    return NextResponse.json({ error: "update_failed", message: e?.message || String(e) }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  try {
    await requireNonAdmin(req);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }
  // 软删: 置 health=DEAD, 不真删 (保历史 Project 关联)
  try {
    const updated = await (prisma as any).client.update({ where: { id: params.id }, data: { health: "DEAD" } });
    return NextResponse.json({ ok: true, client: updated, message: "客户已置为失效 (DEAD), 历史项目保留" });
  } catch (e: any) {
    return NextResponse.json({ error: "delete_failed", message: e?.message || String(e) }, { status: 500 });
  }
}
