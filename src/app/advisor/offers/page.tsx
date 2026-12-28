// AI Hunter · Offer 管理页
// 路径: /advisor/offers
// 鉴权: getSessionFromCookiesAsync (server component)
// 数据: 按 workspace + Offer 隐私 scope 过滤 (admin/finance 全部, 其余本人及下级链)
// 注意: 不用嵌套 include 拉关联 (生产 Prisma 曾因关系查询报错), 改为按 id 分别查再拼 map。

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync, getScopedUserIds } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { PageHeader, DataTable, Tag, EmptyState, Card, CardBody } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { OfferCreateButton } from "./OfferCreateButton";
import { OfferRowActions } from "./OfferRowActions";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// 项目名/职位名过长会把「操作」列挤出首屏 (表格 auto 布局按内容撑宽)。
// 超长就截断 + title 给出全文; 12 个字符时项目/职位两列各约 150px, 操作列才不会被挤出首屏。
const CELL_MAX = 12;
function clampCell(s: string): string {
  return s.length > CELL_MAX ? s.slice(0, CELL_MAX) + "…" : s;
}

const STATUS_META: Record<string, { label: string; tone: "neutral" | "info" | "ok" | "warn" }> = {
  draft: { label: "草稿", tone: "neutral" },
  issued: { label: "已发出", tone: "info" },
  accepted: { label: "已接受", tone: "ok" },
  invoiced: { label: "已开票", tone: "warn" },
  closed: { label: "已关闭", tone: "neutral" },
};

function formatSalaryWan(salary: number): string {
  if (!Number.isFinite(salary) || salary <= 0) return "—";
  const wan = (salary / 10000).toFixed(1).replace(/\.0$/, "");
  return `${wan} 万`;
}

function formatDate(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("zh-CN");
}

export default async function AdvisorOffersPage() {
  let me;
  try {
    me = await getSessionFromCookiesAsync();
  } catch {
    redirect("/login");
  }
  if (!me) redirect("/login");

  const workspaceId = await resolveDefaultWorkspaceId();
  const scopedIds = await getScopedUserIds(me.id);

  const where: any = { workspaceId };
  if (scopedIds !== null) {
    where.createdById = { in: scopedIds };
  }

  const offers = await (prisma as any).offer.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 100,
  });

  const candidateIds = Array.from(new Set(offers.map((o: any) => o.candidateId).filter(Boolean)));
  const projectIds = Array.from(new Set(offers.map((o: any) => o.projectId).filter(Boolean)));
  const clientIds = Array.from(new Set(offers.map((o: any) => o.clientId).filter(Boolean)));
  const userIds = Array.from(new Set(offers.map((o: any) => o.createdById).filter(Boolean)));

  const [candidates, projects, clients, users] = await Promise.all([
    candidateIds.length
      ? (prisma as any).candidate.findMany({
          where: { id: { in: candidateIds } },
          select: { id: true, name: true },
        })
      : [],
    projectIds.length
      ? (prisma as any).project.findMany({
          where: { id: { in: projectIds } },
          select: { id: true, title: true },
        })
      : [],
    clientIds.length
      ? (prisma as any).client.findMany({
          where: { id: { in: clientIds } },
          select: { id: true, name: true },
        })
      : [],
    userIds.length
      ? (prisma as any).user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, name: true },
        })
      : [],
  ]);

  const candidateMap = new Map<string, string>(candidates.map((c: any) => [c.id, c.name]));
  const projectMap = new Map<string, string>(projects.map((p: any) => [p.id, p.title]));
  const clientMap = new Map<string, string>(clients.map((c: any) => [c.id, c.name]));
  const userMap = new Map<string, string>(users.map((u: any) => [u.id, u.name]));

  return (
    <div className="adv-page">
      <PageHeader
        title="Offer 管理"
        description={`共 ${offers.length} 份 Offer · 可见范围：${scopedIds === null ? "全部" : "本人及下级"}`}
        actions={<OfferCreateButton />}
      />

      <Card>
        <CardBody>
          {offers.length === 0 ? (
            <EmptyState
              icon={<Icon name="inbox" size={24} />}
              title="暂无 Offer"
              description="点右上角「新建 Offer」开始。"
            />
          ) : (
            <DataTable
              flush
              minWidth={920}
              head={
                <>
                  <th>状态</th>
                  <th>候选人</th>
                  <th>项目</th>
                  <th>客户</th>
                  <th>职位</th>
                  <th>年薪</th>
                  <th>到期日</th>
                  <th>操作</th>
                </>
              }
              footer={`共 ${offers.length} 份`}
            >
              {offers.map((o: any) => {
                const meta = STATUS_META[o.status] ?? { label: o.status || "—", tone: "neutral" as const };
                const candidateName = candidateMap.get(o.candidateId) ?? "—";
                const projectTitle = projectMap.get(o.projectId) ?? "—";
                const clientName = o.clientId ? clientMap.get(o.clientId) ?? "—" : "—";
                const creatorName = userMap.get(o.createdById);
                return (
                  <tr key={o.id}>
                    <td data-label="状态">
                      <Tag tone={meta.tone}>{meta.label}</Tag>
                      {o.status === "accepted" && o.resignStatus === "resigning" ? (
                        <Tag tone="info" size="sm">离职办理中</Tag>
                      ) : null}
                      {o.status === "accepted" && o.resignStatus === "done" ? (
                        <Tag tone="ok" size="sm">已离职</Tag>
                      ) : null}
                    </td>
                    <td data-label="候选人">
                      <span className="adv-cell-name">{candidateName}</span>
                    </td>
                    <td data-label="项目">
                      <div title={projectTitle}>{clampCell(projectTitle)}</div>
                      {creatorName ? <div className="adv-sub">创建人 {creatorName}</div> : null}
                    </td>
                    <td data-label="客户">{clientName}</td>
                    <td data-label="职位">
                      <span title={o.position || ""}>{clampCell(o.position || "—")}</span>
                    </td>
                    <td data-label="年薪">
                      {formatSalaryWan(Number(o.salary))}
                      {o.fee != null ? (
                        <div className="adv-sub">费用 ¥{Number(o.fee).toLocaleString("zh-CN")}</div>
                      ) : null}
                    </td>
                    <td data-label="到期日">
                      <span className="adv-sub">{formatDate(o.expireDate)}</span>
                    </td>
                    <td data-label="操作">
                      <OfferRowActions
                        offer={{
                          id: o.id,
                          status: o.status,
                          salary: Number(o.salary),
                          note: o.note ?? null,
                          resignStatus: o.resignStatus ?? null,
                        }}
                      />
                    </td>
                  </tr>
                );
              })}
            </DataTable>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
