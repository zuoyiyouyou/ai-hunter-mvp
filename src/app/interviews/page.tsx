// AI Hunter · 面试记录列表页
// 路径: /interviews
// 用途: 跨候选人/项目汇总所有面试记录, 支持按状态筛选 (?status=scheduled|completed|cancelled|no-show)
// 口径: 只读 Interview 表 (与候选人详情页 InterviewSection 一致, 不读旧的 Communication)
// 鉴权: getSessionFromCookiesAsync (server component)
// 查询: 分步查 (Interview → ProjectCandidate → Candidate/Project) 再 Map 拼装,
//       避免生产 Prisma 嵌套 include 关系查询报错。

import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { visibleProjectWhere } from "@/lib/project-visibility";
import {
  PageHeader,
  Card,
  CardBody,
  DataTable,
  Tag,
  EmptyState,
  type TagTone,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// 中文映射与 InterviewSection.tsx 保持一致 (未知值原样显示, 空显示「—」)
const ROUND_LABEL: Record<number, string> = {
  1: "初试",
  2: "复试",
  3: "终试",
  4: "HR面",
  5: "其他",
};

const TYPE_LABEL: Record<string, string> = {
  phone: "电话",
  onsite: "现场",
  video: "视频",
  written: "笔试",
};

const STATUS_META: Record<string, { label: string; tone: TagTone }> = {
  scheduled: { label: "已约", tone: "accent" },
  completed: { label: "完成", tone: "ok" },
  cancelled: { label: "取消", tone: "neutral" },
  "no-show": { label: "未到", tone: "danger" },
};

const RECOMMENDATION_META: Record<string, { tone: TagTone; label: string }> = {
  "strong-yes": { tone: "ok", label: "强烈推荐" },
  yes: { tone: "ok", label: "推荐" },
  maybe: { tone: "warn", label: "待定" },
  declined: { tone: "warn", label: "候选人放弃" },
  no: { tone: "danger", label: "不推荐" },
  "strong-no": { tone: "danger", label: "强烈不推荐" },
};

const STATUS_FILTERS: { value: string; label: string }[] = [
  { value: "", label: "全部" },
  { value: "scheduled", label: "已约" },
  { value: "completed", label: "完成" },
  { value: "cancelled", label: "取消" },
  { value: "no-show", label: "未到" },
];

interface PageProps {
  searchParams?: Promise<{ status?: string }>;
}

export default async function InterviewsPage(props: PageProps) {
  const searchParams = await props.searchParams;
  let session;
  try {
    session = await getSessionFromCookiesAsync();
  } catch {
    redirect("/login");
  }
  void session;

  // 仅接受合法 status, 非法值按「全部」处理
  const rawStatus = searchParams?.status;
  const activeStatus =
    rawStatus && STATUS_META[rawStatus] ? rawStatus : "";
  const activeStatusMeta = activeStatus ? STATUS_META[activeStatus] : null;

  // 2026-12-31 与 MCP 对齐: 面试记录跟随「项目成员」可见性
  //   先算当前用户可见项目 → 该项目的 ProjectCandidate → 只查这些 projectCandidateId 的面试。
  //   注意 in: [] 时 Prisma 返 0 行 (不会 500), 所以无条件赋值, 不要写成 if (ids.length)。
  const ivWorkspaceId = await resolveDefaultWorkspaceId();
  const visibleProjects = await prisma.project.findMany({
    where: { workspaceId: ivWorkspaceId, ...(await visibleProjectWhere(session.id)) },
    select: { id: true },
  });
  const visibleProjectIds = visibleProjects.map((p) => p.id);
  const visiblePcs = visibleProjectIds.length
    ? await prisma.projectCandidate.findMany({
        where: { projectId: { in: visibleProjectIds } },
        select: { id: true },
      })
    : [];
  const visiblePcIds = visiblePcs.map((pc) => pc.id);

  const where: { status?: string; projectCandidateId: { in: string[] } } = {
    projectCandidateId: { in: visiblePcIds },
  };
  if (activeStatus) where.status = activeStatus;

  // 1) 面试列表 (分步查: 不拉嵌套关系)
  const list = await prisma.interview.findMany({
    where,
    orderBy: { scheduledAt: "desc" },
    take: 100,
  });

  // 总量 (与列表同一可见范围, 只按可见项目统计, 不受状态筛选影响)
  const totalAll = await prisma.interview.count({
    where: { projectCandidateId: { in: visiblePcIds } },
  });

  // 2) ProjectCandidate 关联 (拿 candidateId / projectId)
  type PcLite = { id: string; candidateId: string; projectId: string; stage: string };
  type CandidateLite = {
    id: string;
    name: string;
    currentCompany: string | null;
    currentPosition: string | null;
  };
  type ProjectLite = { id: string; title: string };

  const pcIds = Array.from(new Set(list.map((iv) => iv.projectCandidateId)));
  const projectCandidates: PcLite[] =
    pcIds.length > 0
      ? await prisma.projectCandidate.findMany({
          where: { id: { in: pcIds } },
          select: { id: true, candidateId: true, projectId: true, stage: true },
        })
      : [];
  const pcMap = new Map<string, PcLite>();
  for (const pc of projectCandidates) pcMap.set(pc.id, pc);

  // 3) Candidate / Project 分别查, 做成 Map 拼装
  const candidateIds = Array.from(
    new Set(projectCandidates.map((pc) => pc.candidateId))
  );
  const candidates: CandidateLite[] =
    candidateIds.length > 0
      ? await prisma.candidate.findMany({
          where: { id: { in: candidateIds } },
          select: {
            id: true,
            name: true,
            currentCompany: true,
            currentPosition: true,
          },
        })
      : [];
  const candidateMap = new Map<string, CandidateLite>();
  for (const c of candidates) candidateMap.set(c.id, c);

  const projectIds = Array.from(
    new Set(projectCandidates.map((pc) => pc.projectId))
  );
  const projects: ProjectLite[] =
    projectIds.length > 0
      ? await prisma.project.findMany({
          where: { id: { in: projectIds } },
          select: { id: true, title: true },
        })
      : [];
  const projectMap = new Map<string, ProjectLite>();
  for (const p of projects) projectMap.set(p.id, p);

  const description = activeStatusMeta
    ? `共 ${totalAll} 场面试 · 当前筛选：${activeStatusMeta.label}`
    : `共 ${totalAll} 场面试`;

  return (
    <div className="ai-page ai-page--wide">
      <PageHeader
        title="面试记录"
        description={description}
        actions={
          <div className="iv-head-actions">
            <Link
              href="/interview/new"
              className="ds-btn ds-btn--primary ds-btn--md"
            >
              安排面试
            </Link>
            {STATUS_FILTERS.map((f) => {
              const active = activeStatus === f.value;
              const href = f.value
                ? `/interviews?status=${f.value}`
                : "/interviews";
              return (
                <Link
                  key={f.value || "all"}
                  href={href}
                  className={
                    active
                      ? "ds-btn ds-btn--primary ds-btn--sm"
                      : "ds-btn ds-btn--default ds-btn--sm"
                  }
                >
                  {f.label}
                </Link>
              );
            })}
          </div>
        }
      />

      <Card>
        <CardBody>
          {list.length === 0 ? (
            activeStatusMeta ? (
              <EmptyState
                icon={<Icon name="calendar" size={24} />}
                title={`暂无「${activeStatusMeta.label}」面试记录`}
                description={`当前筛选为「${activeStatusMeta.label}」，没有符合条件的面试记录。可查看全部面试，或安排一场新面试。`}
                action={
                  <div className="ai-row">
                    <Link
                      href="/interviews"
                      className="ds-btn ds-btn--primary ds-btn--md"
                    >
                      查看全部
                    </Link>
                    <Link
                      href="/interview/new"
                      className="ds-btn ds-btn--default ds-btn--md"
                    >
                      安排面试
                    </Link>
                  </div>
                }
              />
            ) : (
              <EmptyState
                icon={<Icon name="calendar" size={24} />}
                title="暂无面试记录"
                description="还没有约过面试。到「安排面试」约一场，记录会汇总到这里。"
                action={
                  <Link
                    href="/interview/new"
                    className="ds-btn ds-btn--primary ds-btn--md"
                  >
                    安排面试
                  </Link>
                }
              />
            )
          ) : (
            <DataTable
              flush
              minWidth={980}
              head={
                <>
                  <th>面试时间</th>
                  <th>候选人</th>
                  <th>项目</th>
                  <th>轮次</th>
                  <th>类型</th>
                  <th>状态</th>
                  <th>评分</th>
                  <th>结论</th>
                  <th>操作</th>
                </>
              }
              footer={`共 ${list.length} 条`}
            >
              {list.map((iv) => {
                const pc = pcMap.get(iv.projectCandidateId);
                const cand = pc ? candidateMap.get(pc.candidateId) : undefined;
                const proj = pc ? projectMap.get(pc.projectId) : undefined;
                const candidateId = pc?.candidateId ?? null;

                const stMeta = STATUS_META[iv.status];
                const recMeta = iv.recommendation
                  ? RECOMMENDATION_META[iv.recommendation]
                  : null;
                const roundLabel = ROUND_LABEL[iv.round] ?? String(iv.round);
                const typeLabel = iv.type
                  ? TYPE_LABEL[iv.type] ?? iv.type
                  : "—";
                const companyLine = cand
                  ? [cand.currentCompany, cand.currentPosition]
                      .filter(Boolean)
                      .join(" · ")
                  : "";

                return (
                  <tr key={iv.id}>
                    <td data-label="面试时间" className="ai-cell-sub">
                      {new Date(iv.scheduledAt).toLocaleString("zh-CN")}
                    </td>
                    <td data-label="候选人">
                      <div className="ai-cell-title">
                        {cand?.name ?? (pc ? "(已删除)" : "—")}
                      </div>
                      {companyLine && (
                        <div className="ai-cell-sub">{companyLine}</div>
                      )}
                    </td>
                    <td data-label="项目">
                      {proj?.title ?? (pc ? "(已删除)" : "—")}
                      {iv.interviewerNames && (
                        <div className="ai-cell-sub">面试官：{iv.interviewerNames}</div>
                      )}
                    </td>
                    <td data-label="轮次">{roundLabel}</td>
                    <td data-label="类型">{typeLabel}</td>
                    <td data-label="状态">
                      <Tag tone={stMeta?.tone ?? "neutral"}>
                        {stMeta?.label ?? (iv.status || "—")}
                      </Tag>
                    </td>
                    <td data-label="评分">
                      {iv.score != null ? `${iv.score} 分` : "—"}
                    </td>
                    <td data-label="结论">
                      {recMeta ? (
                        <Tag tone={recMeta.tone} size="sm">
                          {recMeta.label}
                        </Tag>
                      ) : (
                        <span className="ai-cell-muted">
                          {iv.recommendation || "—"}
                        </span>
                      )}
                    </td>
                    <td data-label="操作">
                      {candidateId ? (
                        <Link
                          href={`/advisor/candidates/${candidateId}`}
                          className="ai-link"
                        >
                          查看候选人
                        </Link>
                      ) : (
                        <span className="ai-cell-muted">—</span>
                      )}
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
