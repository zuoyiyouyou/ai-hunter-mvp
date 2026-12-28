// AI Hunter · M5 P4 P3 列表批量 (2026-09-03 维护者继续) — 批量打标签
// POST /api/candidate/batch-tags
// Body: { candidateIds: string[], tags: string[], mode: "add"|"replace" }
// 返: { ok, requested, updated, failed, totalTags }
// 鉴权: requireUser + getScopedUserIds
// 行为: 读每个 candidate 现有 tags (JSON 数组), 按 mode 合并, 写回 (空数组用 "[]")
//
// 设计: 跟 batch-status 一样范围限制, 但 tags 是 JSON 字段要 read-modify-write
//   - mode="add": 新 tag 加到现有数组 (去重)
//   - mode="replace": 整个数组替换
//   - 实际更新数 = 成功 read-modify-write 的数 (scope 内 + JSON 解析成功)
//
// 限制:
//   - 单次最多 200 个候选人
//   - 单个候选人 tag 数组最多 50 个 (写回前 enforce)
//   - tag 字符串 trim + 去空 + 去重 (max 20 chars each)

import { NextRequest, NextResponse } from "next/server";
import { requireUser, authErrorResponse, getScopedUserIds } from "@/lib/admin-auth";
import { prisma } from "@/lib/prisma";
import { parseStringList } from "@/lib/ingest-fields";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_TAGS_PER_CANDIDATE = 50;
const MAX_TAG_LENGTH = 20;
const VALID_MODES = ["add", "replace"] as const;

function normalizeTags(raw: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw) {
    if (typeof t !== "string") continue;
    const trimmed = t.trim().slice(0, MAX_TAG_LENGTH);
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_TAGS_PER_CANDIDATE) break;
  }
  return out;
}

// 2026-11-30 第十五轮: 本地实现换成 parseStringList。
// 原因是库里确实存在非 JSON 形态的 tags (4 行 `"P7/架构师"`), 旧实现 JSON.parse 失败返 [],
// 于是 add 模式会把这个人原有的标签整体丢掉, 只写回新标签 —— 静默数据丢失。
function currentTags(raw: unknown): string[] {
  return parseStringList(raw).map((t) => t.trim()).filter(Boolean);
}

export async function POST(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  let body: { candidateIds?: string[]; tags?: string[]; mode?: string };
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  const candidateIds = Array.isArray(body.candidateIds) ? body.candidateIds.filter((id) => typeof id === "string" && id.length > 0) : [];
  const newTags = normalizeTags(Array.isArray(body.tags) ? body.tags : []);
  const mode = String(body.mode || "").trim();

  if (candidateIds.length === 0) {
    return NextResponse.json({ error: "candidateIds_empty", message: "请至少选择 1 个候选人" }, { status: 400 });
  }
  if (candidateIds.length > 200) {
    return NextResponse.json({ error: "too_many", message: "单次最多批量 200 个候选人" }, { status: 400 });
  }
  if (!VALID_MODES.includes(mode as any)) {
    return NextResponse.json({
      error: "invalid_mode",
      message: `mode 必须是 ${VALID_MODES.join("/")} 之一, 收到: ${mode}`,
    }, { status: 400 });
  }
  if (mode === "add" && newTags.length === 0) {
    return NextResponse.json({ error: "tags_empty", message: "请至少输入 1 个 tag (add 模式)" }, { status: 400 });
  }
  if (mode === "replace" && newTags.length === 0) {
    // replace 模式允许空数组 (清空标签), 不返错
  }

  try {
    // 范围限制: advisor/leader/boss 只能改自己 scope 内 candidate
    const scopedIds = await getScopedUserIds(user.id);
    const where: any = { id: { in: candidateIds } };
    if (scopedIds) {
      where.ownerId = { in: scopedIds };
    }

    // 2026-09-11 交接优化: findMany + 逐条 update 包进交互式事务
    //   原先 200 次串行裸 update 无事务, 并发请求 read-modify-write 互相覆盖 tags (丢失更新)
    const updated = await prisma.$transaction(async (tx) => {
      // 拉所有 candidate 现有 tags (范围限制后)
      const candidates = await tx.candidate.findMany({
        where,
        select: { id: true, tags: true },
      });

      let count = 0;
      for (const c of candidates) {
        const existing = currentTags(c.tags);
        let merged: string[];
        if (mode === "add") {
          // 新 tag 加到现有, 去重
          merged = [...existing];
          for (const t of newTags) {
            if (!merged.includes(t)) {
              if (merged.length >= MAX_TAGS_PER_CANDIDATE) break;
              merged.push(t);
            }
          }
        } else {
          // replace 模式直接用新数组
          merged = newTags;
        }
        const mergedStr = JSON.stringify(merged);
        if (mergedStr !== (c.tags ?? "[]")) {
          await tx.candidate.update({
            where: { id: c.id },
            data: { tags: mergedStr },
          });
          count++;
        }
      }
      return count;
    });

    const scoped = await prisma.candidate.count({ where });

    return NextResponse.json({
      ok: true,
      requested: candidateIds.length,
      // 实际范围 (scope 限制后) 才是 updateMany/查到的数
      scoped,
      updated,
      failed: candidateIds.length - scoped,
      mode,
      totalTags: newTags.length,
    });
  } catch (e: any) {
    console.error("[api/candidate/batch-tags] 失败:", e);
    return NextResponse.json(
      { error: "internal_error", message: "服务器内部错误, 请稍后重试; 详情见服务端日志" },
      { status: 500 }
    );
  }
}
