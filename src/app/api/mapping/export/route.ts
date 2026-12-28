// AI Hunter · R1 Mapping CSV 导出 (2026-09-03 M5 P4 R1 阶段三-4)
// GET /api/mapping/export?projectId=xxx
// 返: text/csv (浏览器触发下载, Content-Disposition: attachment)
// 列: 公司名/优先级/公司备注/姓名/现职/联系方式/状态/标签/候选人ID/创建时间/更新时间
// 权限: 任意登录用户 (走 getMappingAccess 读权限校验)

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser, authErrorResponse, getMappingAccess } from "@/lib/admin-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  untouched: "未触达",
  contacted: "已沟通",
  interested: "有意向",
  recommended: "已推荐",
  rejected: "已淘汰",
};

function csvEscape(v: any): string {
  if (v == null) return "";
  const s = String(v);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function GET(req: NextRequest) {
  let user;
  try { user = requireUser(req); } catch (e) { const authErr = authErrorResponse(e); if (authErr) return NextResponse.json(authErr.body, { status: authErr.status }); throw e; }

  const { searchParams } = new URL(req.url);
  const projectId = searchParams.get("projectId");
  if (!projectId) return NextResponse.json({ error: "projectId_required" }, { status: 400 });

  // 校验项目存在
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, title: true },
  });
  if (!project) return NextResponse.json({ error: "project_not_found" }, { status: 404 });

  // 读权限校验 (走 RBAC: admin/leader 全读, advisor 限本项目, boss 只读, finance 拒)
  const access = await getMappingAccess(user, projectId);
  if (!access.canRead) {
    return NextResponse.json(
      { error: "forbidden", message: "无读权限" },
      { status: 403 }
    );
  }

  // 拉所有 company + target
  const companies = await prisma.mappingCompany.findMany({
    where: { projectId },
    orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
    include: {
      targets: { orderBy: { createdAt: "asc" } },
    },
  });

  // 生成 CSV
  const header = [
    "公司名", "优先级", "公司备注",
    "姓名", "现职", "联系方式", "状态", "标签",
    "候选人ID", "备注",
    "创建时间", "更新时间",
  ];
  const rows: string[] = [header.map(csvEscape).join(",")];

  for (const c of companies) {
    if (c.targets.length === 0) {
      rows.push([
        c.name,
        `P${c.priority}`,
        c.note ?? "",
        "", "", "", "", "", "", "",
        c.createdAt.toISOString(),
        c.updatedAt.toISOString(),
      ].map(csvEscape).join(","));
    } else {
      for (const t of c.targets) {
        let tagsStr = "";
        if (t.tags) {
          try {
            const tags = JSON.parse(t.tags);
            if (Array.isArray(tags)) tagsStr = tags.join("; ");
          } catch { /* ignore */ }
        }
        rows.push([
          c.name,
          `P${c.priority}`,
          c.note ?? "",
          t.name,
          t.currentRole ?? "",
          t.contact ?? "",
          STATUS_LABEL[t.status] ?? t.status,
          tagsStr,
          t.candidateId ?? "",
          t.note ?? "",
          c.createdAt.toISOString(),
          t.updatedAt.toISOString(),
        ].map(csvEscape).join(","));
      }
    }
  }

  // BOM 头让 Excel 识别 UTF-8
  const csv = "\uFEFF" + rows.join("\n");

  // 文件名: project-slug-mapping-yyyymmdd.csv
  const slug = project.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const filename = `${slug}-mapping-${date}.csv`;

  return new NextResponse(csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    },
  });
}
