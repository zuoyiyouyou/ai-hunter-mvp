// AI Hunter · R1 Mapping maimai 批量导入 API (2026-09-02 M5 P4 R1)
// POST /api/mapping/import/maimai
// Body: {
//   projectId: "p-1",
//   companies: [{
//     name: "胜宏科技",
//     priority?: 2,
//     note?: "HDI 一厂, 惠州",
//     targets: [{ name: "张三", currentRole?: "...", contact?: "...", note?: "..." }]
//   }]
// }
// 返: { summary: { companiesCreated, companiesExisted, targetsCreated, targetsExisted, targetsSkipped } }
// 权限: 任意登录用户
// 行为:
//   - 每家公司 upsert (projectId, name) 唯一 — 重复 company 用现有
//   - 每个 target 走 (companyId, name, currentRole) 查重 — 重复跳过
//   - 不自动 promote (人工 review 后再点 promote, 走查重)
//
// 设计: 配合体外 maimai_search.py 离线采集 → JSON 输出 → 本端点批量入库

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, requireMappingWrite } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface MaimaiTarget {
  name: string;
  currentRole?: string;
  contact?: string;
  note?: string;
}
interface MaimaiCompany {
  name: string;
  priority?: number;
  note?: string;
  targets?: MaimaiTarget[];
}
interface MaimaiBody {
  projectId: string;
  companies: MaimaiCompany[];
}

export async function POST(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  let body: MaimaiBody;
  try { body = await req.json(); }
  catch { return NextResponse.json({ error: "invalid_json" }, { status: 400 }); }

  if (!body.projectId) return NextResponse.json({ error: "projectId_required" }, { status: 400 });
  if (!Array.isArray(body.companies) || body.companies.length === 0) {
    return NextResponse.json({ error: "companies_required" }, { status: 400 });
  }

  // 校验项目
  const project = await prisma.project.findUnique({
    where: { id: body.projectId },
    select: { id: true },
  });
  if (!project) return NextResponse.json({ error: "project_not_found" }, { status: 404 });

  // M5 P4 #3 角色权限 (2026-09-02): 写权限校验
  try {
    await requireMappingWrite(user, body.projectId);
  } catch (e) {
    const r = authErrorResponse(e);
    if (r) return NextResponse.json(r.body, { status: r.status });
    throw e;
  }

  const summary = {
    companiesCreated: 0,
    companiesExisted: 0,
    targetsCreated: 0,
    targetsExisted: 0,
    targetsSkipped: 0,
  };
  const errors: { company?: string; target?: string; reason: string }[] = [];

  // 2026-09-11 交接优化: 整个导入循环包进交互式事务
  //   原先逐条 findUnique/create 无事务, 半途失败留下部分导入数据无法回滚
  //   (飞书通知仍在事务外 — 外部 HTTP 调用不能放进 DB 事务)
  await prisma.$transaction(async (tx) => {
    for (const comp of body.companies) {
      const name = (comp.name ?? "").trim();
      if (!name) {
        errors.push({ reason: "company_name_empty" });
        continue;
      }

      // upsert company
      const existing = await tx.mappingCompany.findUnique({
        where: { projectId_name: { projectId: body.projectId, name } },
      });
      let company = existing;
      if (!existing) {
        company = await tx.mappingCompany.create({
          data: {
            projectId: body.projectId,
            name,
            priority: comp.priority ?? 2,
            note: comp.note?.trim() || null,
          },
        });
        summary.companiesCreated++;
      } else {
        summary.companiesExisted++;
      }

      // 处理 targets
      if (!Array.isArray(comp.targets)) continue;
      for (const t of comp.targets) {
        const tName = (t.name ?? "").trim();
        if (!tName) {
          errors.push({ company: name, reason: "target_name_empty" });
          summary.targetsSkipped++;
          continue;
        }
        const tRole = t.currentRole?.trim() || null;

        const dupTarget = await tx.mappingTarget.findFirst({
          where: { companyId: company.id, name: tName, currentRole: tRole },
        });
        if (dupTarget) {
          summary.targetsExisted++;
          continue;
        }

        await tx.mappingTarget.create({
          data: {
            companyId: company.id,
            name: tName,
            currentRole: tRole,
            contact: t.contact?.trim() || null,
            source: "maimai",
            note: t.note?.trim() || null,
          },
        });
        summary.targetsCreated++;
      }
    }
  });

  // M5 P4 R2 实战应用 (2026-09-03): maimai 批量导入 → P2 通知 leader
  //   - 通知对象: project.mainConsultantId + project.ownerId, 去重 + 排除操作人自己
  //   - 触发条件: 有新增 (companiesCreated > 0 || targetsCreated > 0), 避免重复跑全是 existed 时打扰
  try {
    if (summary.companiesCreated > 0 || summary.targetsCreated > 0) {
      const { buildMaimiImportCard, sendFeishuCard } = await import("@/lib/feishu");
      const project = await prisma.project.findUnique({
        where: { id: body.projectId },
        select: { id: true, title: true, mainConsultantId: true, ownerId: true },
      });
      if (project) {
        const candidateIds: string[] = [];
        for (const id of [project.mainConsultantId, project.ownerId]) {
          if (id) candidateIds.push(id);
        }
        const recipientIds = Array.from(new Set(candidateIds.filter(id => id !== user.id)));
        if (recipientIds.length > 0) {
          const recipients = await prisma.user.findMany({
            where: { id: { in: recipientIds } },
            select: { id: true, name: true, openId: true, feishuUserId: true },
          });
          const card = buildMaimiImportCard({
            projectId: project.id,
            projectTitle: project.title,
            byUserName: user.name,
            companiesCreated: summary.companiesCreated,
            companiesExisted: summary.companiesExisted,
            targetsCreated: summary.targetsCreated,
            targetsExisted: summary.targetsExisted,
          });
          if (card) {
            await Promise.all(recipients.map(async (r) => {
              const receiveId = r.openId || r.feishuUserId;
              if (!receiveId) {
                await prisma.feishuNotification.create({
                  data: {
                    workspaceId: await resolveDefaultWorkspaceId(),
                    userId: r.id,
                    type: "maimai_import",
                    payload: JSON.stringify({ projectId: body.projectId, summary, reason: "no_feishu_openId" }),
                    status: "skipped",
                    errorMsg: "leader 无飞书 openId, 跳过推送",
                  },
                }).catch(() => {});
                return;
              }
              const result = await sendFeishuCard(card, receiveId);
              await prisma.feishuNotification.create({
                data: {
                  workspaceId: await resolveDefaultWorkspaceId(),
                  userId: r.id,
                  type: "maimai_import",
                  payload: JSON.stringify({ projectId: body.projectId, summary }),
                  status: result.ok ? "sent" : "failed",
                  feishuMsgId: result.messageId,
                  errorMsg: result.error,
                  sentAt: result.ok ? new Date() : null,
                },
              }).catch(() => {});
            }));
          }
        }
      }
    }
  } catch (notifyErr: any) {
    console.warn("[maimai import notify] 失败:", notifyErr?.message);
  }

  return NextResponse.json({ summary, errors: errors.length > 0 ? errors : undefined }, { status: 200 });
}
