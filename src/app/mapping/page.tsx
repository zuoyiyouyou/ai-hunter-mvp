// AI Hunter · R1 Mapping 跨项目总览 (2026-09-03 M5 P4 R1 阶段三-1)
// 路径: /mapping
// 用途: 全公司所有项目的 mapping 总览 (不受单一项目限制), 给 leader/boss/admin 全局掌控
// 鉴权: 复用 getSessionFromCookiesAsync (未登录跳 /login)
//
// 设计: server component 拉数据, 按 project 分组, 展示漏斗 + 公司/目标统计
// 权限: admin/leader 全看, advisor 看自己 owner+member 的项目, boss 只读全看, finance 拒

import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";

import { Card, CardBody, CardHeader, PageHeader, StatTile, Tag } from "@/components/ds";
import type { TagTone } from "@/components/ds";

export const dynamic = "force-dynamic";

interface ProjectFunnel {
  projectId: string;
  projectTitle: string;
  companyCount: number;
  totalTargets: number;
  untouched: number;
  contacted: number;
  interested: number;
  recommended: number;
  rejected: number;
  promoted: number;  // 已 promote 到 candidate
  recentlyUpdatedAt: string | null;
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

// 角色名只做展示层翻译, 权限判断仍用原始 role。
const ROLE_LABEL: Record<string, string> = {
  admin: "管理员",
  leader: "主管",
  advisor: "顾问",
  boss: "老板",
  finance: "财务",
};

export default async function MappingOverviewPage() {
  let session;
  try {
    session = await getSessionFromCookiesAsync();
  } catch {
    redirect("/login");
  }

  const role = session.activeRole ?? session.role;
  const userId = session.userId;

  // finance 全拒
  if (role === "finance") {
    return (
      <div className="pg-page">
        <Card>
          <CardBody>
            <div className="pg-map__deny">
              <h2>无权访问</h2>
              <p className="pg-muted">财务角色不参与人才地图协作</p>
            </div>
          </CardBody>
        </Card>
      </div>
    );
  }

  // 角色决定可见项目范围
  // admin/boss: 全看
  // leader/advisor: 自己 owner + mainConsultant + member 关系 内的项目
  let projectWhere: any = {};
  if (role === "advisor" || role === "leader") {
    projectWhere = {
      OR: [
        { ownerId: userId },
        { mainConsultantId: userId },
        { members: { some: { userId } } },
      ],
    };
  }

  // 拉项目
  const projects = await prisma.project.findMany({
    where: projectWhere,
    select: { id: true, title: true, stage: true, status: true },
    orderBy: { createdAt: "desc" },
  });

  // 拉项目下所有 mappingCompany + targets (两次查询, Project schema 无 companies 关系字段)
  const projectIds = projects.map((p) => p.id);
  const allCompanies = projectIds.length > 0 ? await prisma.mappingCompany.findMany({
    where: { projectId: { in: projectIds } },
    select: {
      id: true,
      name: true,
      priority: true,
      projectId: true,
      targets: { select: { id: true, status: true, candidateId: true, updatedAt: true } },
    },
    orderBy: [{ priority: "asc" }, { createdAt: "desc" }],
  }) : [];

  // 按 projectId group
  const companiesByProject: Record<string, typeof allCompanies> = {};
  for (const c of allCompanies) {
    if (!companiesByProject[c.projectId]) companiesByProject[c.projectId] = [];
    companiesByProject[c.projectId].push(c);
  }

  // 计算每个项目的漏斗
  const projectFunnels: ProjectFunnel[] = projects.map((p) => {
    const companies = companiesByProject[p.id] ?? [];
    const funnel: ProjectFunnel = {
      projectId: p.id,
      projectTitle: p.title,
      companyCount: companies.length,
      totalTargets: 0,
      untouched: 0,
      contacted: 0,
      interested: 0,
      recommended: 0,
      rejected: 0,
      promoted: 0,
      recentlyUpdatedAt: null,
    };
    let latestUpdate: string | null = null;
    for (const c of companies) {
      for (const t of c.targets) {
        funnel.totalTargets++;
        if (t.status in funnel) (funnel as any)[t.status]++;
        if (t.candidateId) funnel.promoted++;
        const iso = t.updatedAt.toISOString();
        if (!latestUpdate || iso > latestUpdate) latestUpdate = iso;
      }
    }
    funnel.recentlyUpdatedAt = latestUpdate;
    return funnel;
  });

  // 全局统计
  const globalStats = {
    projectCount: projectFunnels.length,
    companyCount: 0,
    totalTargets: 0,
    untouched: 0,
    contacted: 0,
    interested: 0,
    recommended: 0,
    rejected: 0,
    promoted: 0,
  };
  for (const f of projectFunnels) {
    globalStats.companyCount += f.companyCount;
    globalStats.totalTargets += f.totalTargets;
    globalStats.untouched += f.untouched;
    globalStats.contacted += f.contacted;
    globalStats.interested += f.interested;
    globalStats.recommended += f.recommended;
    globalStats.rejected += f.rejected;
    globalStats.promoted += f.promoted;
  }

  // 计算转化漏斗 (推荐率 / promote 率)
  const conversionRate = globalStats.totalTargets > 0
    ? ((globalStats.recommended / globalStats.totalTargets) * 100).toFixed(1)
    : "0.0";
  const promoteRate = globalStats.recommended > 0
    ? ((globalStats.promoted / globalStats.recommended) * 100).toFixed(1)
    : "0.0";

  const funnelStages = [
    { key: "untouched", label: STATUS_LABEL.untouched, count: globalStats.untouched, tone: STATUS_TONE.untouched },
    { key: "contacted", label: STATUS_LABEL.contacted, count: globalStats.contacted, tone: STATUS_TONE.contacted },
    { key: "interested", label: STATUS_LABEL.interested, count: globalStats.interested, tone: STATUS_TONE.interested },
    { key: "recommended", label: STATUS_LABEL.recommended, count: globalStats.recommended, tone: STATUS_TONE.recommended },
    { key: "rejected", label: STATUS_LABEL.rejected, count: globalStats.rejected, tone: STATUS_TONE.rejected },
  ];

  return (
    <div className="pg-page">
      <PageHeader
        title="Mapping"
        description={`${role === "admin" || role === "boss" ? "全公司所有项目" : "您所在项目"} · 当前角色 ${ROLE_LABEL[role] || role}`}
      />

      {/* 全局统计卡 */}
      <div className="pg-stat-row pg-mb-4">
        <StatTile label="项目" value={globalStats.projectCount} accent />
        <StatTile label="公司" value={globalStats.companyCount} />
        <StatTile label="目标人选" value={globalStats.totalTargets} />
        <StatTile label="已推荐" value={globalStats.recommended} tone="ok" />
        <StatTile label="已转候选人" value={globalStats.promoted} tone="ok" />
        <StatTile label="推荐率" value={`${conversionRate}%`} tone="info" />
        <StatTile label="转候选人率" value={`${promoteRate}%`} tone="ok" />
      </div>

      {/* 转化漏斗 (横向条) */}
      {globalStats.totalTargets > 0 && (
        <Card className="pg-mb-4">
          <CardHeader title="转化漏斗" />
          <CardBody>
            <FunnelBar stages={funnelStages} total={globalStats.totalTargets} />
          </CardBody>
        </Card>
      )}

      {/* 项目列表 */}
      <Card>
        <CardHeader title={`项目 (${projectFunnels.length})`} />
        <CardBody>
          {projectFunnels.length === 0 ? (
            <p className="pg-muted pg-map__empty">暂无项目</p>
          ) : (
            <div className="pg-map__proj-grid">
              {projectFunnels.map((f) => (
                <Link key={f.projectId} href={`/projects/${f.projectId}/mapping`} className="pg-map__proj">
                  <h3 className="pg-map__proj-title">{f.projectTitle}</h3>
                  <div className="pg-muted">
                    {f.companyCount} 公司 · {f.totalTargets} 目标
                  </div>
                  <div className="pg-map__proj-tags">
                    {(["untouched", "contacted", "interested", "recommended", "rejected"] as const).map((s) => {
                      const count = f[s];
                      if (count === 0) return null;
                      return (
                        <Tag key={s} tone={STATUS_TONE[s]} size="sm">
                          {STATUS_LABEL[s]} {count}
                        </Tag>
                      );
                    })}
                  </div>
                  {f.recentlyUpdatedAt && (
                    <div className="pg-muted pg-mt-2">
                      最近更新: {new Date(f.recentlyUpdatedAt).toLocaleString("zh-CN", { hour12: false })}
                    </div>
                  )}
                </Link>
              ))}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

function FunnelBar({ stages, total }: { stages: { key: string; label: string; count: number; tone: TagTone }[]; total: number }) {
  return (
    <div>
      <div className="pg-funnel">
        {stages.map((s) => {
          if (s.count === 0) return null;
          const pct = (s.count / total) * 100;
          return (
            <div
              key={s.key}
              className={`pg-funnel__seg pg-funnel__seg--${s.tone}`}
              style={{ width: `${pct}%` }}
              title={`${s.label}: ${s.count} (${pct.toFixed(1)}%)`}
            >
              {pct > 6 ? `${s.label} ${s.count}` : ""}
            </div>
          );
        })}
      </div>
      <div className="pg-legend">
        {stages.map((s) => (
          <span key={s.key} className="pg-legend__item">
            <span className={`pg-legend__dot pg-legend__dot--${s.tone}`} />
            {s.label}: <strong className="pg-strong">{s.count}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}
