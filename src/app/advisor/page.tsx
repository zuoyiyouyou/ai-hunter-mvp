import { redirect } from "next/navigation";
import Link from "next/link";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { getSessionFromCookiesAsync } from "@/lib/admin-auth";
import { COMM_TYPE_LABEL, labelOf } from "@/lib/labels";
import { getGreeting } from "@/lib/dashboard";
import { PageHeader, EmptyState, StatTile } from "@/components/ds";
import { PendingTasksBoard, type PendingTask } from "./PendingTasksBoard";

// v0.7.50.3: 这页用了 prisma + cookies, 必须 force dynamic, build 时不预渲染
export const dynamic = "force-dynamic";
export const revalidate = 0;

// v0.7.50.3: Workbuddy 工作台 (顾问视角)
// - 顶部问候 + 快捷按钮 (导入简历 / 新建项目)
// - 4 张 stat-card (进行中项目 / 我的候选人 / 本周面试 / 本月 Offer)
// - wb-grid 2 栏 (左: 我的项目 + 最近沟通 / 右: 今日面试 + 待办 + 导入简历)
// - 小有助手入口在 AppShell 全局浮窗 (XiaoyouChat), 本页不再重复放输入框
//
// 数据走 prisma 直查, 不新增 API
// 顾问身份识别: session.userId, fallback CURRENT_USER

async function loadAdvisorData(userId: string) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfDay = new Date(startOfDay.getTime() + 24 * 60 * 60 * 1000);
  // 本周起点: 本地周一 00:00
  const dow = (now.getDay() + 6) % 7;
  const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - dow);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  // 我的项目口径: 当前用户是 owner / 主顾问 / 项目成员 (2026-12-24 补 ProjectMember)
  const myProjectScope = {
    OR: [{ ownerId: userId }, { mainConsultantId: userId }, { members: { some: { userId } } }],
  };

  // 4 张 stat-card 数据
  const [activeProjects, myCandidates, todayInterviews, monthOffers] = await Promise.all([
    prisma.project.count({
      where: {
        stage: { in: ["sourced", "interviewed", "offered"] },
        status: "active",
        ...myProjectScope,
      },
    }),
    prisma.candidate.count({
      where: { ownerId: userId },
    }),
    prisma.interview.count({
      where: { scheduledAt: { gte: startOfWeek } },
    }),
    prisma.projectCandidate.count({
      where: { stage: "offer", createdAt: { gte: monthStart } },
    }),
  ]);

  // 2026-12-08 (第三批 · 性能): 下面 5 个查询互不依赖 (都不引用前一个的结果),
  //   原来却各自单独 await ⇒ 5 次串行往返。收进一次 Promise.all ⇒ 1 次往返。
  //   (本页开头那 4 个 stat-card count 已经是 Promise.all, 这里与它对齐)
  const [weekNewCandidates, projects, comms, todayIv, pendingTasks, pendingTasksTotal] = await Promise.all([
    // 本周新增 (myCandidates 中本周一 00:00 起新增)
    prisma.candidate.count({
      where: { ownerId: userId, createdAt: { gte: startOfWeek } },
    }),

    // 我的项目 · 进行中 5 个
    prisma.project.findMany({
      where: {
        stage: { in: ["sourced", "interviewed", "offered"] },
        status: "active",
        ...myProjectScope,
      },
      orderBy: { updatedAt: "desc" },
      take: 5,
      select: {
        id: true,
        title: true,
        stage: true,
        createdAt: true,
        _count: { select: { candidates: true } },
        client: { select: { name: true } },
      },
    }),

    // 最近沟通 4 条
    prisma.communication.findMany({
      where: { candidate: { ownerId: userId } },
      orderBy: { createdAt: "desc" },
      take: 4,
      select: {
        id: true,
        type: true,
        subject: true,
        content: true,
        createdAt: true,
        candidateId: true,
        candidate: { select: { id: true, name: true } },
      },
    }),

    // 今日面试
    prisma.interview.findMany({
      where: { scheduledAt: { gte: startOfDay, lt: endOfDay } },
      orderBy: { scheduledAt: "asc" },
      take: 5,
      select: {
        id: true,
        round: true,
        type: true,
        scheduledAt: true,
        durationMin: true,
        status: true,
        projectCandidate: {
          select: {
            candidate: { select: { id: true, name: true } },
            project: { select: { title: true, client: { select: { name: true } } } },
          },
        },
      },
    }),

    // M5 P4 业务层 P1 (2026-09-02) — 待办: owner 或 assignee 是当前 user, 状态 NEEDS-ACTION
    // 排序: 有截止日的先 (近→远), 然后 priority (低→高)
    prisma.task.findMany({
      where: {
        status: "NEEDS-ACTION",
        OR: [{ ownerId: userId }, { assigneeId: userId }],
      },
      orderBy: [{ dueDate: "asc" }, { priority: "asc" }],
      take: 4,
      select: {
        id: true,
        title: true,
        priority: true,
        dueDate: true,
        candidateId: true,
        candidate: { select: { name: true } },
      },
    }),

    // 待办真实总数 (列表 take: 4 只用于展示, 计数单独算)
    prisma.task.count({
      where: {
        status: "NEEDS-ACTION",
        OR: [{ ownerId: userId }, { assigneeId: userId }],
      },
    }),
  ]);

  return {
    stats: {
      activeProjects,
      myCandidates,
      weekNewCandidates,
      todayInterviews,
      monthOffers,
    },
    projects: projects.map((p) => ({
      id: p.id,
      title: p.title,
      stage: p.stage,
      clientName: p.client?.name ?? "",
      candidateCount: p._count.candidates,
      createdAt: p.createdAt,
    })),
    comms: comms.map((c) => ({
      id: c.id,
      type: c.type,
      subject: c.subject,
      content: c.content,
      candidateName: c.candidate?.name ?? "(未知候选人)",
      candidateId: c.candidateId,
      createdAt: c.createdAt,
    })),
    todayIv: todayIv.map((iv) => {
      const now = Date.now();
      const ts = iv.scheduledAt.getTime();
      let statusLabel: "已完成" | "进行中" | "待开始" = "待开始";
      let statusClass: "done" | "doing" | "todo" = "todo";
      if (ts + (iv.durationMin ?? 60) * 60 * 1000 < now) {
        statusLabel = "已完成";
        statusClass = "done";
      } else if (ts <= now && ts + (iv.durationMin ?? 60) * 60 * 1000 > now) {
        statusLabel = "进行中";
        statusClass = "doing";
      }
      return {
        id: iv.id,
        time: iv.scheduledAt,
        durationMin: iv.durationMin ?? 60,
        round: iv.round,
        type: iv.type,
        statusLabel,
        statusClass,
        candidateId: iv.projectCandidate.candidate.id,
        candidateName: iv.projectCandidate.candidate.name,
        projectTitle: iv.projectCandidate.project.title,
        clientName: iv.projectCandidate.project.client?.name ?? "",
      };
    }),
    pendingTasks: pendingTasks.map((t): PendingTask => ({
      id: t.id,
      title: t.title,
      priority: t.priority,
      dueDate: t.dueDate ? t.dueDate.toISOString() : null,
      candidateName: t.candidate?.name ?? null,
      candidateId: t.candidateId,
    })),
    pendingTasksCount: pendingTasksTotal,
  };
}

function formatTime(d: Date): string {
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
}

function relativeTime(d: Date): string {
  const diffMs = Date.now() - d.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "刚刚";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH} 小时前`;
  const diffD = Math.floor(diffH / 24);
  if (diffD === 1) return "昨天";
  return `${diffD} 天前`;
}

function stageToProjStage(stage: string): { label: string; cls: string } {
  if (stage === "offered" || stage === "offer") return { label: "Offer", cls: "s-offered" };
  if (stage === "interviewed" || stage === "interviewing" || stage === "interview") return { label: "面试中", cls: "s-interviewing" };
  if (stage === "sourced" || stage === "sourcing") return { label: "寻访", cls: "s-sourcing" };
  return { label: stage, cls: "s-sourcing" };
}

export default async function AdvisorDashboard() {
  const cookieStore = await cookies();
  const session = await getSessionFromCookiesAsync();
  // 2026-11-26 strict: 生产环境无有效 HMAC session ⇒ 跳登录 (旧代码兜底 user-default-001 身份)
  if (!session) redirect("/login?from=/advisor");
  const userId = session.id;
  const greeting = getGreeting(new Date().getHours());

  const data = await loadAdvisorData(userId);

  return (
    <div className="wb3-page">
      {/* 顶部问候 + 快捷按钮 (2026-12-19 P1 收口: 统一 ds PageHeader) */}
      <PageHeader
        title={session?.name ? `${greeting},${session.name}` : greeting}
        description={
          <>
            {new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" })} · 今日 <b>{data.todayIv.length}</b> 场面试 · <b>{data.pendingTasksCount}</b> 项待办 · <b>{data.stats.monthOffers}</b> 个 Offer 待跟进
          </>
        }
        actions={
          <>
            <Link href="/advisor/candidates?import=batch" className="ds-btn ds-btn--default ds-btn--md">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/></svg>
              导入简历
            </Link>
            <Link href="/projects/new" className="ds-btn ds-btn--primary ds-btn--md">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 5v14M5 12h14"/></svg>
              新建项目
            </Link>
          </>
        }
      />

      {/* 4 张 stat-card (统一 ds StatTile) */}
      <div className="wb3-stat-grid">
        <Link href="/advisor/projects" className="adv-stat-link">
          <StatTile label="进行中项目" value={data.stats.activeProjects} hint="面试中 · Offer 阶段" accent />
        </Link>
        <Link href="/advisor/candidates" className="adv-stat-link">
          <StatTile
            label="我的候选人"
            value={data.stats.myCandidates}
            hint={<><span className="up">+{data.stats.weekNewCandidates}</span> 本周新增</>}
          />
        </Link>
        <Link href="/interviews" className="adv-stat-link">
          <StatTile label="本周面试" value={data.stats.todayInterviews} hint={`今日 ${data.todayIv.length} 场`} />
        </Link>
        <Link href="/advisor/offers" className="adv-stat-link">
          <StatTile label="本月 Offer" value={data.stats.monthOffers} hint="本月新增" />
        </Link>
      </div>

      {/* wb-grid 2 栏 */}
      <div className="wb3-grid">
        {/* 左主: 我的项目 + 最近沟通 */}
        <div className="wb3-col">
          <div className="wb3-card">
            <div className="wb3-card-hd">
              <h3>我的项目 · 进行中 <span className="adv-home-hd-count">{data.projects.length} 个</span></h3>
              <span className="extra"><Link href="/advisor/projects">全部项目 →</Link></span>
            </div>
            {data.projects.length === 0 ? (
              <EmptyState title="暂无进行中项目" />
            ) : (
              data.projects.map((p) => {
                const st = stageToProjStage(p.stage);
                // 简写: 取 clientName 第一个字作 logo
                const logoChar = (p.clientName || p.title).slice(0, 1);
                return (
                  <Link key={p.id} href={`/advisor/projects/${p.id}`} className="wb3-proj-item">
                    <div className="wb3-proj-logo">{logoChar}</div>
                    <div className="wb3-proj-body">
                      <div className="wb3-proj-name">{p.title}</div>
                      <div className="wb3-proj-meta">
                        <span>{p.createdAt.toLocaleDateString("zh-CN")} 开始</span>
                        <span className="dot">·</span>
                        <span>候选人 {p.candidateCount}</span>
                      </div>
                    </div>
                    <span className={`wb3-proj-stage ${st.cls}`}>{st.label}</span>
                  </Link>
                );
              })
            )}
          </div>

          <div className="wb3-card">
            <div className="wb3-card-hd">
              <h3>最近沟通</h3>
              <span className="extra"><Link href="/advisor/candidates">查看全部 →</Link></span>
            </div>
            {data.comms.length === 0 ? (
              <EmptyState title="暂无沟通记录" />
            ) : (
              data.comms.map((c) => (
                <div key={c.id} className="wb3-comm-item">
                  <div className="wb3-comm-dot"/>
                  <div className="adv-home-comm-body">
                    <div className="wb3-comm-line">
                      <Link href={`/advisor/candidates/${c.candidateId}`}><b>{c.candidateName}</b></Link>
                      {" "}
                      {c.subject || (c.content?.slice(0, 40) ?? "沟通记录")}
                    </div>
                    <div className="wb3-comm-time">{relativeTime(c.createdAt)} · {labelOf(COMM_TYPE_LABEL, c.type)}</div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* 右: 今日面试 + 待办 + 导入简历 */}
        <div className="wb3-col">
          <div className="wb3-card">
            <div className="wb3-card-hd">
              <h3>今日面试</h3>
              <span className="extra">{new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric" })}</span>
            </div>
            {data.todayIv.length === 0 ? (
              <EmptyState title="今日暂无面试" />
            ) : (
              data.todayIv.map((iv) => {
                const body = (
                  <>
                    <div className="wb3-iv-time">
                      {formatTime(iv.time)}
                      <small>{iv.durationMin}min</small>
                    </div>
                    <div className="wb3-iv-body">
                      <div className="wb3-iv-name">{iv.candidateName} · {iv.clientName} {iv.round} 面</div>
                      <div className="wb3-iv-meta">{iv.type === "video" ? "视频会议" : iv.type === "onsite" ? "现场" : iv.type === "phone" ? "电话" : iv.type} · {iv.projectTitle}</div>
                    </div>
                    <span className={`wb3-iv-status ${iv.statusClass}`}>{iv.statusLabel}</span>
                  </>
                );
                return iv.candidateId ? (
                  <Link key={iv.id} href={`/advisor/candidates/${iv.candidateId}`} className="wb3-iv-item">
                    {body}
                  </Link>
                ) : (
                  <div key={iv.id} className="wb3-iv-item">
                    {body}
                  </div>
                );
              })
            )}
          </div>

          <div className="wb3-card">
            <div className="wb3-card-hd">
              <h3>待办 <span className="adv-home-hd-count">{data.pendingTasksCount} 项</span></h3>
              <span className="extra"><Link href="/tasks?status=NEEDS-ACTION">全部 →</Link></span>
            </div>
            <PendingTasksBoard initialTasks={data.pendingTasks} />
          </div>

          <div className="wb3-card">
            <div className="wb3-card-hd">
              <h3>导入简历</h3>
            </div>
            <Link href="/advisor/candidates?import=batch" className="wb3-import adv-home-import">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className="adv-home-import-icon"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/></svg>
              <div className="title">点击或拖拽上传简历</div>
              <div className="hint">支持 PDF / Word · 上传后自动解析并查重</div>
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}