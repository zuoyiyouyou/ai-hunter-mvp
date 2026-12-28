import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-default";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { getScopedUserIds } from "@/lib/admin-auth";
import { computeBatchFit, deriveRequirement, type ProjectForFit } from "@/lib/server/job-fit-batch";
import BatchInterviewButton from "./BatchInterviewButton";
import CandidatesFilter from "./CandidatesFilter";
// 2026-12-28 品聘借鉴 第 1 项: 收藏夹 / 最近浏览 / 快捷分类 / 状态三语义 服务端派生
import { loadCandidateListExtras, openToWorkWithinWindow } from "./favorites-server";
// 2026-12-18: 导入简历栏统一成两个页签 (批量 / 单份), 只显示当前页签面板
import { ResumeImportBar } from "@/components/ResumeImportBar";
// 2026-12-19 P0 收口: 页头/卡片/空态改用设计系统组件
import { PageHeader, Card, EmptyState, Tag } from "@/components/ds";

export const dynamic = "force-dynamic";

// 把 prisma Candidate 转成 UI 用的形状
// v0.7.28: 加 status/favorite/tags/age 字段 (OA 字段对齐 路线 A Day 2)
function toUiCandidate(c: any) {
  // tags 是 JSON 数组字符串, 解析回数组
  let tagsArr: string[] = [];
  if (c.tags) {
    try {
      const parsed = JSON.parse(c.tags);
      if (Array.isArray(parsed)) tagsArr = parsed.map((t: any) => String(t));
    } catch {
      // 旧数据可能不是 JSON, 当文本标签
      tagsArr = String(c.tags).split(/[,，、]/).map((s) => s.trim()).filter(Boolean);
    }
  }
  return {
    id: c.id,
    name: c.name,
    location: c.location || "",
    currentCompany: c.currentCompany || "",
    currentPosition: c.currentPosition || "",
    currentLevel: c.currentLevel || "",
    totalWorkYears: c.totalWorkYears ?? null,
    expectedSalary: c.expectedSalary ? `${c.expectedSalary}W` : "",
    stage: "sourced" as "sourced" | "screened" | "interview" | "offer" | "hired",
    active: true,
    lastContact: c.updatedAt
      ? new Date(c.updatedAt).toLocaleDateString("zh-CN")
      : "—",
    ownerId: c.ownerId,
    // v0.7.28 OA 字段
    age: c.age ?? null,                              // 年龄
    status: c.status || "active",                    // 候选人状态机 (default 'active')
    favorite: Boolean(c.favorite),                   // 收藏 (0/1 → bool)
    tags: tagsArr,                                   // 标签数组
  };
}

export default async function AdvisorCandidatesPage(
  props: {
    searchParams?: Promise<{ projectId?: string; import?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  // 2026-12-11: 工作台「批量导入简历」快捷入口带着这个参数过来,
  //   进来就直接展开批量卡片 —— 否则点完快捷入口还得再点一次「批量导入简历」。
  const openBatch = searchParams?.import === "batch";
  // 2026-12-23: 首页「录入简历」等入口带 ?import=single → 直达单份面板
  const openSingle = searchParams?.import === "single";
  // v0.7.21: 改用 prisma 真实 db 查 (维护者 16:00 反馈 "录入简历后不见了")
  //  原因: 之前用 CANDIDATES mock 数据, v0.7.11+ 录的候选人不显示
  //  跟 role scope: admin/finance 看全部, advisor/leader/boss 看自己+下级
  // v0.7.30.2: 支持 ?projectId=xxx 过滤, 从 MyProjectsSummary "候选人 N" chip 跳过来
  const me = await getSessionFromCookiesAsync();
  // 2026-11-26 strict: 生产环境无有效 HMAC session ⇒ 跳登录
  if (!me) redirect("/login?from=/advisor/candidates");
  const scopedIds = await getScopedUserIds(me.id);
  const projectId = searchParams?.projectId;

  // 1) 解析 project 名称 (用于显示 "已过滤: 项目名 [清除]")
  let filteredProjectTitle: string | null = null;
  let projectForFit: ProjectForFit | null = null;
  if (projectId) {
    const project = await prisma.project.findUnique({
      where: { id: projectId },
      // 2026-11-29: 多取 JD/城市/薪资, 页面要按这个岗位算适配分
      select: {
        id: true, title: true, jdText: true, jobFunction: true, industry: true,
        city: true, salaryMin: true, salaryMax: true,
        client: { select: { name: true } },
      },
    });
    filteredProjectTitle = project ? (project.client?.name ? `${project.client.name} · ${project.title}` : project.title) : projectId;
    projectForFit = project as ProjectForFit | null;
  }

  // 2) 如果有 projectId, 查 ProjectCandidate 拿真实 candidateIds
  let projectCandidateIds: string[] | null = null;
  let projectIsEmpty = false;
  if (projectId) {
    const pcs = await prisma.projectCandidate.findMany({
      where: { projectId },
      select: { candidateId: true },
    });
    projectCandidateIds = pcs.map((pc) => pc.candidateId);
    projectIsEmpty = (projectCandidateIds ?? []).length === 0;
  }

  const where: any = scopedIds
    ? { ownerId: { in: scopedIds } }
    : {};  // admin/finance 不过滤
  if (projectCandidateIds) {
    where.id = { in: projectCandidateIds };
  }

  const dbCandidates = await prisma.candidate.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  // 按项目筛选时, 顺手给每个人标上「适配分」——顾问在这个列表里最想知道的就是"谁更对口"。
  // 不筛项目时不算 (没有岗位可对, 算了也没意义, 白花钱)。
  let fitMap = new Map<string, { fit: number | null; verdict: string }>();
  if (projectForFit && dbCandidates.length > 0) {
    try {
      const req = deriveRequirement(projectForFit);
      const batch = await computeBatchFit(dbCandidates.map((c) => c.id), req);
      fitMap = new Map(
        Array.from(batch.entries()).map(([id, r]) => [id, { fit: r.fit.fit, verdict: r.fit.verdict }])
      );
    } catch (e: any) {
      // 适配算不出来不影响列表本身
      console.warn("[candidates] 适配分计算失败:", e?.message);
    }
  }

  // 拥有者真实姓名: 按 ownerId 批量查 User.name (查不到/失败时留空, 界面显示「未分配」)
  let ownerNameMap = new Map<string, string>();
  try {
    const ownerIds = [...new Set(dbCandidates.map((c) => c.ownerId).filter(Boolean))];
    if (ownerIds.length > 0) {
      const owners = await prisma.user.findMany({
        where: { id: { in: ownerIds } },
        select: { id: true, name: true },
      });
      ownerNameMap = new Map(owners.map((u) => [u.id, u.name]));
    }
  } catch {
    // 用户表读不到时留空, 不阻塞候选人列表
    ownerNameMap = new Map();
  }

  // 2026-12-28 品聘借鉴 第 1 项: 收藏夹 / 最近浏览 / 快捷分类信号 / 状态三语义
  let listExtras: Awaited<ReturnType<typeof loadCandidateListExtras>> = {
    folders: [],
    viewedAtByCandidate: {},
    recommendByMe: [],
    interviewByMe: [],
    statusMetaByCandidate: {},
  };
  try {
    const dbMe = await prisma.user.findUnique({
      where: { id: me.id },
      select: { workspaceId: true },
    });
    const listWorkspaceId = dbMe?.workspaceId ?? (await resolveDefaultWorkspaceId());
    listExtras = await loadCandidateListExtras({
      workspaceId: listWorkspaceId,
      viewerId: me.id,
      candidates: dbCandidates.map((c) => ({
        id: c.id,
        ownerId: c.ownerId,
        status: c.status,
        tags: c.tags,
        updatedAt: c.updatedAt,
      })),
    });
  } catch (e: any) {
    // 派生失败不影响候选人列表本身 (收藏夹/最近浏览/状态历史退化为空)
    console.warn("[candidates] 列表派生失败:", e?.message);
  }
  const recommendByMeSet = new Set(listExtras.recommendByMe);
  const interviewByMeSet = new Set(listExtras.interviewByMe);

  const candidates = dbCandidates.map((c) => {
    const meta = listExtras.statusMetaByCandidate[c.id];
    return {
      ...toUiCandidate(c),
      fitScore: fitMap.get(c.id)?.fit ?? null,
      fitVerdict: fitMap.get(c.id)?.verdict ?? null,
      ownerName: (c.ownerId && ownerNameMap.get(c.ownerId)) || "",
      // 2026-12-28 品聘借鉴 第 1 项 派生字段
      viewedAt: listExtras.viewedAtByCandidate[c.id] ?? null,
      statusHistory: meta?.statusHistory ?? [],
      statusByMe: meta?.statusByMe ?? [],
      recommendByMe: recommendByMeSet.has(c.id),
      interviewByMe: interviewByMeSet.has(c.id),
      open60d: openToWorkWithinWindow(c.status, c.tags, c.updatedAt),
    };
  });

  // 3) 「批量排面试」的项目下拉 = 真实项目 (prisma Project), 不是 mock PROJECTS
  //    口径跟 GET /api/advisor/projects 一致: 当前工作区 + 本人/下级可见
  //    (admin/finance 看全部 —— getScopedUserIds 对这两个角色返 null)
  let projects: Array<{ id: string; title: string; client?: string }> = [];
  try {
    // 2026-12-24: 项目下拉只列当前用户可见的项目 (项目成员 / owner / 主顾问; admin 全部)
    const { visibleProjectWhere } = await import("@/lib/project-visibility");
    const where: any = {
      workspaceId: await resolveDefaultWorkspaceId(),
      ...(await visibleProjectWhere(me.id)),
    };
    const rows = await prisma.project.findMany({
      where,
      select: { id: true, title: true, client: { select: { name: true } } },
      orderBy: { updatedAt: "desc" },
      take: 50,
    });
    projects = (rows as any[]).map((p) => ({
      id: p.id,
      title: p.title,
      client: p.client?.name || undefined,
    }));
  } catch {
    // 项目表读不到时留空, 不塞假项目
    projects = [];
  }

  return (
    <div>
      {/* 2026-12-19 P0 收口: 自定义 header → ds PageHeader (此前是裸 h1 带 fontSize 内联样式,
          与另外 51 个页面 22px 页头不一致); 过滤提示用 ds Tag; 右侧动作区由 PageHeader 统一排布。 */}
      <PageHeader
        title="候选人"
        description={
          <span className="cand-list-desc">
            <span>共 {candidates.length} 位</span>
            {filteredProjectTitle && (
              <Tag tone="accent">
                已过滤项目: <b>{filteredProjectTitle}</b>{" "}
                <a href="/advisor/candidates" className="cand-list-clear-link">
                  清除
                </a>
              </Tag>
            )}
          </span>
        }
        actions={
          <>
            {projects.length === 0 && (
              <span className="cand-list-empty-projects">暂无可选项目</span>
            )}
            <BatchInterviewButton
              candidates={candidates.map((c) => ({
                id: c.id,
                name: c.name,
                title: c.currentPosition,
                currentCompany: c.currentCompany,
                position: c.currentPosition,
              }))}
              projects={projects}
            />
          </>
        }
      />

      {/* 2026-12-18 (维护者): 批量录入入口太隐蔽 → 挪到标题正下方做成蓝底导入栏;
          同日又反馈单份/多份切换乱 → 改由 ResumeImportBar 统一管两个页签 (批量 / 单份),
          同一时间只显示一个面板, 再点当前页签收起。 */}
      <ResumeImportBar defaultOpen={openBatch} defaultSingle={openSingle} />

      {/* v0.7.50: 2 栏布局 (分组树 + 10 维筛选 + 表格) 移到 CandidatesFilter 客户端组件;
          2026-12-19 收口: 外壳 .h-card → ds Card (圆角/阴影跟全站一致), 空态 → ds EmptyState */}
      <Card>
        {projectIsEmpty ? (
          <EmptyState
            title={`项目「${filteredProjectTitle}」下暂无候选人`}
            action={
              <div className="cand-list-empty-actions">
                <a className="ds-btn ds-btn--default ds-btn--md cand-list-link-btn" href="/advisor/candidates">
                  清除项目过滤
                </a>
                <a className="ds-btn ds-btn--primary ds-btn--md cand-list-link-btn" href="/advisor/candidates/new">
                  录入新候选人
                </a>
              </div>
            }
          />
        ) : (
          <CandidatesFilter
            candidates={candidates as any}
            currentUserId={me.id}
            folders={listExtras.folders as any}
          />
        )}
      </Card>
    </div>
  );
}
