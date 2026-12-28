// AI Hunter · R1 Mapping 简单列表页 (2026-09-02 M5 P4 R1)
// 路径: /projects/[id]/mapping
// 用途: 项目下所有目标公司 + 目标人选 + 状态统计 (PCB 挖角地图, 替代 Excel 散落)
// 鉴权: 复用 getSessionFromCookiesAsync (未登录跳 /login)
//
// 设计: server component 拉数据 + 客户端操作 (状态机下拉 / promote / maimai 导入)

import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync, getMappingAccess } from "@/lib/admin-auth";
import type { TagTone } from "@/components/ds";
import { MappingBoard } from "./MappingBoard";

export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ id: string }>;
}

const STATUS_LABEL: Record<string, string> = {
  untouched: "未触达",
  contacted: "已沟通",
  interested: "有意向",
  recommended: "已推荐",
  rejected: "已淘汰",
};

const STATUS_TONE: Record<string, TagTone> = {
  untouched: "neutral",
  contacted: "info",
  interested: "warn",
  recommended: "ok",
  rejected: "danger",
};

const PRIORITY_LABEL: Record<number, string> = {
  1: "P1 高",
  2: "P2 中",
  3: "P3 低",
};

export default async function ProjectMappingPage(props: PageProps) {
  const params = await props.params;
  let session;
  try {
    session = await getSessionFromCookiesAsync();
  } catch {
    redirect("/login");
  }
  void session;

  const project = await prisma.project.findUnique({
    where: { id: params.id },
    select: { id: true, title: true, stage: true },
  });
  if (!project) notFound();

  const companies = await prisma.mappingCompany.findMany({
    where: { projectId: params.id },
    orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
    include: {
      targets: { orderBy: { createdAt: "desc" } },
    },
  });

  const stats = { total: 0, untouched: 0, contacted: 0, interested: 0, recommended: 0, rejected: 0, promoted: 0 };
  for (const c of companies) {
    for (const t of c.targets) {
      stats.total++;
      if (t.status in stats) (stats as any)[t.status]++;
      if (t.candidateId) stats.promoted++;
    }
  }

  // M5 P4 #3 R1 RBAC (2026-09-02): 算 access 给 UI 决定按钮 disabled
  const access = await getMappingAccess(session!, params.id);
  if (!access.canRead) {
    // finance 等无读权限, 直接 notFound 不暴露项目存在性
    notFound();
  }

  return (
    <MappingBoard
      project={{ id: project.id, title: project.title, stage: project.stage }}
      canWrite={access.canWrite}
      accessRole={access.role}
      companies={companies.map((c) => ({
        id: c.id,
        name: c.name,
        priority: c.priority,
        note: c.note,
        createdAt: c.createdAt.toISOString(),
        targets: c.targets.map((t) => ({
          id: t.id,
          name: t.name,
          currentRole: t.currentRole,
          contact: t.contact,
          source: t.source,
          status: t.status,
          candidateId: t.candidateId,
          note: t.note,
          updatedAt: t.updatedAt.toISOString(),
        })),
      }))}
      stats={stats}
      labels={{ STATUS_LABEL, STATUS_TONE, PRIORITY_LABEL }}
    />
  );
}
