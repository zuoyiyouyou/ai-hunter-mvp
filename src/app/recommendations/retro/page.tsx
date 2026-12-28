// AI Hunter · 推荐质量复盘页 (2026-12-17)
// 路径: /recommendations/retro
// 用途: 推荐漏斗 / 拒绝归因 / 面试评估分布 / 不一致线索 / 硬性条件有效性 / 规则化建议
// 鉴权: getSessionFromCookiesAsync (server component, 与 /recommendations 同一套风格)
// 数据: 客户端组件 RetroView 调 GET /api/recommendations/retro

import Link from "next/link";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { PageHeader } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { RetroView } from "./RetroView";

export const dynamic = "force-dynamic";
export const revalidate = 0;

interface PageProps {
  searchParams?: Promise<{ projectId?: string; days?: string }>;
}

export default async function RecommendationRetroPage(props: PageProps) {
  const searchParams = (await props.searchParams) ?? {};
  let session;
  try {
    session = await getSessionFromCookiesAsync();
  } catch {
    redirect("/login");
  }
  void session;

  const workspaceId = await resolveDefaultWorkspaceId();
  const projects = await prisma.project.findMany({
    where: { workspaceId },
    orderBy: { title: "asc" },
    select: { id: true, title: true },
  });

  return (
    <div className="ai-page ai-page--wide">
      <PageHeader
        title={
          <span className="retrop-title">
            <Icon name="chart" size={20} />
            推荐质量复盘
          </span>
        }
        description="基于推荐、客户反馈、面试评估、面试评分与 Offer 数据的规则化复盘；不输出黑盒总分，样本不足会明确标注"
        actions={
          <Link href="/recommendations" className="ds-btn ds-btn--default ds-btn--sm">
            返回推荐汇总
          </Link>
        }
      />

      <RetroView
        projects={projects.map((p) => ({ id: p.id, title: p.title }))}
        initialProjectId={searchParams.projectId ?? ""}
        initialDays={searchParams.days ?? "180"}
      />
    </div>
  );
}
