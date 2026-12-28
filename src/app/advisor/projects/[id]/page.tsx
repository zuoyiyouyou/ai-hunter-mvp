// AI Hunter · 项目详情页 (顾问端)
// 显示项目基本信息 + 项目组成员 + 添加/移除成员
// 视觉: 设计系统 (PageHeader + DataTable + Field)

"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  PageHeader,
  Tag,
} from "@/components/ds";
import type { TagTone } from "@/components/ds";
import { PROJECT_STAGE_LABEL } from "@/lib/labels";
import { normalizeReviewStatus, reviewStatusLabel, reviewStatusTone } from "@/lib/review-shared";
import { detectSalaryConflict } from "@/lib/salary-jd-conflict";
import { AddCandidatePicker } from "./AddCandidatePicker";
import { ProjectEditButton } from "@/components/ProjectEditButton";
import { ProjectCandidateTable } from "./ProjectCandidateTable";
import { ProjectReviewActions } from "@/components/ProjectReviewActions";
import { ProjectStagePanel } from "@/components/ProjectStagePanel";

interface Member {
  id: string;
  userId: string;
  role: string;
  joinedById: string;
  joinedAt: string;
  user: {
    id: string;
    name: string;
    role: string;
    title: string;
    avatar?: string;
    initials?: string;
  };
}

interface Project {
  id: string;
  title: string;
  stage: string;
  status: string;
  budget: number | null;
  ownerId: string;
  owner?: { id: string; name: string } | null;
  mainConsultantId?: string | null;
  mainConsultant?: { id: string; name: string } | null;
  clientId?: string | null;
  jdText?: string;
  salaryMin?: number | null;
  salaryMax?: number | null;
  stalledDays?: number;
  stageHistory?: string | null;
  reviewStatus?: string;
  reviewNote?: string | null;
  reviewedAt?: string | null;
  reviewedById?: string | null;
  createdAt: string;
  updatedAt?: string;
  // 2026-12-22 品聘借鉴: 预计到岗日期
  dateNeeded?: string | null;
  // 2026-12-25 品聘借鉴: 共享给全员可见
  isShared?: boolean;
  // 2026-12-28 品聘借鉴: 我关注的项目
  favorite?: boolean;
}

interface ProjectReviewInfo {
  canReview: boolean;
  canResubmit: boolean;
  reviewerId: string | null;
  reviewerName: string | null;
}

const ROLE_LABEL: Record<string, string> = {
  owner: "主顾问",
  consultant: "组员",
  contributor: "协作",
  // 2026-12-22 品聘借鉴: 项目成员增加 BD (商务) 角色
  bd: "BD",
};

const ROLE_TONE: Record<string, "accent" | "ok" | "neutral"> = {
  owner: "accent",
  consultant: "ok",
  contributor: "neutral",
  bd: "neutral",
};

// 阶段中文标签 (与 pipeline/page.tsx 的 11 态对齐, 兼容 contacted/communicated/offer 等别名)
const STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  contacted: "已沟通",
  communicated: "已沟通",
  recommended: "已推荐",
  screened: "已沟通",
  interview: "面试中",
  negotiating: "谈薪",
  offer: "Offer 阶段",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  left: "离职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
};

const STAGE_TONE: Record<string, "neutral" | "accent" | "info" | "warn" | "ok"> = {
  sourced: "neutral",
  sourcing: "neutral",
  contacted: "accent",
  communicated: "accent",
  recommended: "accent",
  screened: "accent",
  interview: "warn",
  negotiating: "accent",
  interviewing: "warn",
  interviewed: "warn",
  offer: "accent",
  offered: "accent",
  hired: "ok",
  onJob: "ok",
  left: "neutral",
  paused: "neutral",
  rejected: "warn",
  closed: "neutral",
};

// 候选人状态中文标签 (与 candidates/CandidatesFilter.tsx 的 STATUS_LABELS 同口径;
// 该常量是组件私有未导出, 这里按同一套 label/tone 复刻, 避免另造一套文案)
const CANDIDATE_STATUS_LABEL: Record<string, { label: string; tone: TagTone }> = {
  active: { label: "在库", tone: "ok" },
  passive: { label: "看机会", tone: "info" },
  interviewing: { label: "面试中", tone: "accent" },
  offered: { label: "已 Offer", tone: "warn" },
  placed: { label: "已入职", tone: "ok" },
  archived: { label: "归档", tone: "neutral" },
};

const STATUS_TONE: Record<string, "ok" | "neutral"> = {
  active: "ok",
  paused: "neutral",
  completed: "ok",
  closed: "neutral",
  archived: "neutral",
};

// 项目状态中文标签 (2026-12-15): 原来只把 active 翻成「进行中」, 其余直接露英文原值。
// paused/closed/archived 与 STATUS_TONE 的 key 同源; 未知值原样显示。
const PROJECT_STATUS_LABEL: Record<string, string> = {
  active: "进行中",
  paused: "暂停",
  completed: "已完成",
  closed: "已关闭",
  archived: "已归档",
};

const ROLE_NAME_LABEL: Record<string, string> = {
  advisor: "顾问",
  leader: "Leader",
  boss: "老板",
  admin: "管理员",
  finance: "财务",
};

export default function ProjectDetailPage() {
  const params = useParams();
  const router = useRouter();
  const projectId = decodeURIComponent((params?.id as string) || "");

  const [project, setProject] = useState<Project | null>(null);
  const [review, setReview] = useState<ProjectReviewInfo | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [allUsers, setAllUsers] = useState<{ id: string; name: string; role: string }[]>([]);
  const [clients, setClients] = useState<{ id: string; name: string }[]>([]);
  const [projectCandidates, setProjectCandidates] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addUserId, setAddUserId] = useState("");
  const [addRole, setAddRole] = useState("consultant");
  const [saving, setSaving] = useState(false);
  const [me, setMe] = useState<{ id: string; role: string; userRoles: string[] } | null>(null);
  const [canManageFlag, setCanManageFlag] = useState(false);
  // 2026-12-28 品聘借鉴: 关注项目 + 复制项目 按钮的忙碌态
  const [favBusy, setFavBusy] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      // 并行查项目 + 成员 + user 列表 + 客户列表 + 项目候选人
      const [pRes, mRes, uRes, cRes] = await Promise.all([
        fetch(`/api/advisor/projects/${encodeURIComponent(projectId)}`),
        fetch(`/api/projects/${encodeURIComponent(projectId)}/members`),
        fetch("/api/admin/users").catch(() => null),
        fetch("/api/advisor/clients").catch(() => null),
      ]);
      if (!pRes.ok) {
        const j = await pRes.json().catch(() => ({}));
        throw new Error(j.message || `项目 ${projectId} 不存在`);
      }
      const pj = await pRes.json();
      setProject(pj.project);
      setReview(pj.review ?? null);
      setCanManageFlag(Boolean(pj.canManage));
      // 拿到当前 user (me)
      // 2026-11-26 越权收口: 裸 cookie ai-hunter-user-id 明文可伪造, 改走 /api/auth/me
      //   (服务端校验 HMAC session token, 身份不可伪造)
      const meRes = await fetch("/api/auth/me").catch(() => null);
      if (meRes?.ok) {
        const meJson = await meRes.json().catch(() => ({}));
        setMe({
          id: meJson.id || "",
          role: meJson.activeRole || meJson.role || "",
          userRoles: Array.isArray(meJson.userRoles) ? meJson.userRoles : [],
        });
      } else {
        setMe({ id: "", role: "", userRoles: [] });
      }

      if (mRes.ok) {
        const mj = await mRes.json();
        setMembers(mj.members || []);
      } else {
        setMembers([]);
      }
      // 拉 user 列表 (下拉用)
      if (uRes && uRes.ok) {
        const uj = await uRes.json();
        setAllUsers(uj.users || []);
      }
      // 拉客户列表 (把 clientId 翻译成客户名)
      if (cRes && cRes.ok) {
        const cj = await cRes.json().catch(() => ({}));
        setClients(cj.clients || []);
      } else {
        setClients([]);
      }
      // 拉项目候选人 (修 B1 跳 404)
      const pcRes = await fetch(`/api/projects/${encodeURIComponent(projectId)}/candidates`).catch(() => null);
      if (pcRes && pcRes.ok) {
        const pcj = await pcRes.json();
        setProjectCandidates(pcj.items || []);
      } else {
        setProjectCandidates([]);
      }
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (projectId) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const handleAddMember = async () => {
    if (!addUserId.trim()) {
      setError("请选择要添加的成员");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: addUserId.trim(), role: addRole }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || "加成员失败");
      }
      const j = await r.json();
      setAddUserId("");
      await load();
      alert(j.message || "已加入");
    } catch (e: any) {
      setError(e?.message || "加成员失败");
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateMemberRole = async (userId: string, role: string) => {
    setSaving(true);
    setError(null);
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/members`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, role }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || "更新成员角色失败");
      }
      setMembers((prev) => prev.map((m) => (m.userId === userId ? { ...m, role } : m)));
    } catch (e: any) {
      setError(e?.message || "更新成员角色失败");
    } finally {
      setSaving(false);
    }
  };

  // 2026-12-28 品聘借鉴: 项目关注切换 (POST /favorite, 服务端复用 getProjectAccess 可见性校验)
  const handleToggleFavorite = async () => {
    if (!project) return;
    setFavBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/projects/${encodeURIComponent(projectId)}/favorite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: !project.favorite }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || "关注操作失败");
      }
      const j = await r.json();
      setProject((prev) => (prev ? { ...prev, favorite: Boolean(j.favorite) } : prev));
    } catch (e: any) {
      setError(e?.message || "关注操作失败");
    } finally {
      setFavBusy(false);
    }
  };

  // 2026-12-28 品聘借鉴: 复制项目 (POST /copy 克隆基础字段, 不带候选人/Offer 等数据) → 跳新项目详情
  const handleCopyProject = async () => {
    setCopyBusy(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/projects/${encodeURIComponent(projectId)}/copy`, {
        method: "POST",
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || "复制项目失败");
      }
      const j = await r.json();
      const newId = j.id || j.projectId || j.project?.id;
      if (!newId) throw new Error("复制项目失败：未返回新项目 ID");
      router.push(`/advisor/projects/${encodeURIComponent(newId)}`);
    } catch (e: any) {
      setError(e?.message || "复制项目失败");
      setCopyBusy(false);
    }
  };

  const handleRemoveMember = async (userId: string) => {
    const targetName = members.find((m) => m.userId === userId)?.user?.name || "该成员";
    if (!confirm(`确定要移除成员 ${targetName}?`)) return;
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`, {
        method: "DELETE",
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || "移除失败");
      }
      await load();
    } catch (e: any) {
      setError(e?.message || "移除失败");
    }
  };

  if (loading && !project) {
    return <div className="adv-page adv-note adv-mt-4">加载中...</div>;
  }

  if (error && !project) {
    return (
      <div className="adv-page">
        <Card>
          <CardBody>
            <div className="adv-strong adv-mb-2">加载失败</div>
            <div className="adv-note adv-mb-3">{error}</div>
            <Link href="/advisor/projects" className="ds-btn ds-btn--default ds-btn--md">
              返回项目列表
            </Link>
          </CardBody>
        </Card>
      </div>
    );
  }

  if (!project) return null;

  // 2026-12-24: 是否能管理成员由后端按项目权限算 (owner / 主顾问 / 上级链 / admin)
  //   前端不再用「有 advisor 角色就能管」的宽口径, 避免普通组员看到按钮但接口 403
  const canManage = canManageFlag;

  // 阶段历史 (原 admin 项目详情页并入): project.stageHistory 是 JSON 字符串
  const stageHistory: Array<{ stage: string; at: string; from?: string }> = (() => {
    try {
      const parsed = project.stageHistory ? JSON.parse(project.stageHistory) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  })();

  // 阶段中文: 优先 lib/labels 全量映射 (含 interviewed/sourcing 等别名), 再回落本页 STAGE_LABEL
  const stageLabel = (s: string) => PROJECT_STAGE_LABEL[s] || STAGE_LABEL[s] || s;

  // 客户名: 用 clientId 匹配客户列表, 匹配不到才显示「未指定」
  const clientName =
    (project.clientId && clients.find((c) => c.id === project.clientId)?.name) || "未指定";

  // Owner / 主顾问: 优先项目接口带回的姓名, 再查全员列表, 最后才回落内部 ID
  const userName = (id: string, fallback?: string | null) =>
    fallback || allUsers.find((u) => u.id === id)?.name || id;

  // 成员表里的「加入人」: 只展示可读姓名, 查不到显示占位符, 不暴露内部 ID
  const memberUserName = (id: string) =>
    allUsers.find((u) => u.id === id)?.name ||
    members.find((m) => m.userId === id)?.user?.name ||
    "—";

  // 2026-12-24: 顾问可多位 — 主顾问 = mainConsultantId + 成员表 role="owner"
  const consultantIds = Array.from(
    new Set([
      ...(project.mainConsultantId ? [project.mainConsultantId] : []),
      ...members.filter((m) => m.role === "owner").map((m) => m.userId),
    ])
  );
  const consultantNames = consultantIds.map((cid) =>
    cid === project.mainConsultantId
      ? userName(cid, project.mainConsultant?.name)
      : userName(cid)
  );

  // 预算: 空值显示「未填写」, 有值显示「xx 万」
  const budgetLabel =
    project.budget != null && Number(project.budget) > 0 ? `${project.budget} 万` : "未填写";

  // 项目职位审核状态: 历史数据缺省按 approved 处理
  const reviewStatus = normalizeReviewStatus(project.reviewStatus);
  const isProjectApproved = reviewStatus === "approved";

  // 2026-12-22 品聘借鉴: 项目薪资 (万/月) 与 JD 原文写薪不一致时提示核对
  const salaryConflict = detectSalaryConflict(project.jdText, project.salaryMin, project.salaryMax);

  return (
    <div className="adv-page">
      <PageHeader
        title={
          <span className="adv-row">
            <span>{project.title}</span>
            <Tag tone={STAGE_TONE[project.stage] || "neutral"}>
              {stageLabel(project.stage)}
            </Tag>
            <Tag tone={STATUS_TONE[project.status] || "neutral"}>
              {PROJECT_STATUS_LABEL[project.status] || project.status}
            </Tag>
            {/* 2026-12-25 品聘借鉴: 共享给全员的项目展示「共享」标签 */}
            {project.isShared && <Tag tone="info">共享</Tag>}
          </span>
        }
        description={
          <>
            预算: {budgetLabel} · 客户: {clientName} · 创建于{" "}
            {new Date(project.createdAt).toLocaleDateString()}
            <br />
            Owner: {userName(project.ownerId, project.owner?.name)}
            {consultantNames.length > 0 && (
              <>
                {" "}· 顾问: {consultantNames.join("、")}
              </>
            )}
            <br />
            {project.dateNeeded ? (<>预计到岗: {new Date(project.dateNeeded).toLocaleDateString()} · </>) : null}
            停滞 {project.stalledDays ?? 0} 天 · 更新于{" "}
            {project.updatedAt
              ? new Date(project.updatedAt).toLocaleString("zh-CN", { hour12: false })
              : "-"}
          </>
        }
        actions={
          <>
            <Button
              variant="default"
              onClick={() => {
                document.getElementById("project-candidates-section")?.scrollIntoView({ behavior: "smooth" });
              }}
            >
              候选人 ({projectCandidates.length})
            </Button>
            {/* 2026-12-27: Pipeline 看板入口 (原来看板页全站无入口) */}
            <Link href={`/advisor/projects/${project.id}/pipeline`} className="ds-btn ds-btn--default ds-btn--md">
              Pipeline 看板
            </Link>
            {/* 2026-11-29: 岗位适配排序 —— 按"跟这个岗位有多合"排, 而不是按综合分排 */}
            <Link href={`/advisor/projects/${project.id}/fit`} className="ds-btn ds-btn--default ds-btn--md">
              岗位适配排序
            </Link>
            {/* 2026-12-14 (维护者): 「项目缺少编辑入口」。
                ⚠️ 不要用 canManage 控制显示 —— canManage 只在有 advisor/leader/boss
                角色时为真 (单纯的 admin 角色不算), 而 PATCH 的鉴权 checkProjectEditor
                是**明确允许 admin** 的 (src/lib/admin-auth.ts: admin 例外直接 allowed)。
                照 canManage 藏起来, 维护者本人就又看不到编辑入口了
                (跟之前 ClaimButton「admin 不显示」的坑同源)。 */}
            <ProjectEditButton projectId={project.id} />
            {/* 2026-12-28 品聘借鉴: 项目关注 + 复制项目 */}
            <Button
              variant={project.favorite ? "primary" : "default"}
              onClick={handleToggleFavorite}
              loading={favBusy}
              title={project.favorite ? "取消关注该项目" : "加入「我关注的项目」"}
            >
              {project.favorite ? "已关注" : "关注"}
            </Button>
            <Button
              variant="default"
              onClick={handleCopyProject}
              loading={copyBusy}
              title="复制项目基础信息（不带候选人/推荐/面试/Offer）"
            >
              复制项目
            </Button>
            <Link href="/advisor/projects" className="ds-btn ds-btn--ghost ds-btn--md">
              返回
            </Link>
          </>
        }
      />

      {salaryConflict && (
        <div className="adv-note adv-mb-3">{salaryConflict}</div>
      )}

      {/* 项目职位审核状态 (2026-12-15): pending 由创建者直属上级审核, rejected 可修改后重新提交 */}
      <Card className="adv-mb-5">
        <CardBody>
          <div
            className="adv-proj-detail-review-row"
          >
            <span className="adv-strong">审核状态</span>
            <Tag tone={reviewStatusTone(project.reviewStatus)}>
              {reviewStatusLabel(normalizeReviewStatus(project.reviewStatus))}
            </Tag>
            {project.reviewedAt && (
              <span className="adv-sub">
                审核时间：
                {new Date(project.reviewedAt).toLocaleString("zh-CN", { hour12: false })}
              </span>
            )}
            {review?.reviewerName && (
              <span className="adv-sub">审核人：{review.reviewerName}</span>
            )}
            {project.reviewNote && (
              <span className="adv-sub">审核意见：{project.reviewNote}</span>
            )}
          </div>

          {reviewStatus === "pending" && (
            <div className="adv-mt-3">
              <Banner tone="warn">
                项目职位待审核：待审核期间可编辑项目信息，但暂不能加候选人、生成推荐报告或约面试。
              </Banner>
            </div>
          )}

          {reviewStatus === "rejected" && (
            <div className="adv-mt-3">
              <Banner tone="danger">
                项目职位已驳回{project.reviewNote ? `：${project.reviewNote}` : ""}
                ，可修改项目信息后重新提交审核。
              </Banner>
            </div>
          )}

          <div className="adv-mt-3">
            <ProjectReviewActions
              projectId={project.id}
              projectTitle={project.title}
              reviewStatus={normalizeReviewStatus(project.reviewStatus)}
              canReview={review?.canReview ?? false}
              canResubmit={review?.canResubmit ?? false}
              reviewNote={project.reviewNote ?? null}
            />
          </div>
        </CardBody>
      </Card>

      {/* 项目阶段 (原 admin 项目详情页并入): 阶段切换 + 阶段进展时间线 */}
      <Card className="adv-mb-5">
        <CardHeader
          title="项目阶段"
          description={
            stageHistory.length > 0 ? `${stageHistory.length} 条历史` : "暂无阶段变更历史"
          }
        />
        <CardBody>
          <ProjectStagePanel
            projectId={project.id}
            currentStage={project.stage}
            onChanged={load}
          />
          <div className="adv-mt-4">
            {stageHistory.length === 0 ? (
              <div className="adv-note">
                暂无阶段变更历史, 当前阶段: {stageLabel(project.stage)}
              </div>
            ) : (
              <ol className="adm-steps adm-steps--roomy">
                {stageHistory.map((h, i) => (
                  <li key={i}>
                    <Tag tone={STAGE_TONE[h.stage] || "neutral"} size="sm">
                      {stageLabel(h.stage)}
                    </Tag>{" "}
                    {h.from && (
                      <span className="adm-sub">从 {stageLabel(h.from)} →</span>
                    )}{" "}
                    <span className="adm-sub">
                      {new Date(h.at).toLocaleString("zh-CN", { hour12: false })}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </CardBody>
      </Card>

      {/* 成员区块 */}
      <Card className="adv-mb-5" padded={false}>
        <CardHeader
          title={`项目组成员 (${members.length} 人)`}
          description={canManage ? "您可以管理成员" : "只读"}
        />
        <CardBody>
          {members.length === 0 ? (
            <EmptyState title="暂无项目组成员" />
          ) : (
            <DataTable
              flush
              minWidth={760}
              head={
                <>
                  <th>成员</th>
                  <th>角色</th>
                  <th>加入时间</th>
                  <th>加入人</th>
                  <th className="adv-proj-detail-th-right">操作</th>
                </>
              }
              footer={`共 ${members.length} 位成员`}
            >
              {members.map((m) => (
                <tr key={m.id}>
                  <td data-label="成员">
                    <div className="adv-row">
                      <span className="adv-avatar">{m.user.initials || m.user.name?.[0] || "?"}</span>
                      <div className="adv-cell-stack">
                        <span className="adv-cell-name">{m.user.name}</span>
                        <span className="adv-sub">{m.user.title}</span>
                      </div>
                    </div>
                  </td>
                  <td data-label="角色">
                    {canManage && m.userId !== project.ownerId && m.userId !== project.mainConsultantId ? (
                      <select
                        className="ds-field__control"
                        value={m.role}
                        onChange={(e) => handleUpdateMemberRole(m.userId, e.target.value)}
                        disabled={saving}
                        aria-label={`${m.user.name} 的项目角色`}
                      >
                        <option value="consultant">组员</option>
                        <option value="contributor">协作</option>
                        <option value="bd">BD</option>
                        <option value="owner">主顾问</option>
                      </select>
                    ) : (
                      <Tag tone={ROLE_TONE[m.role] || "neutral"} size="sm">
                        {ROLE_LABEL[m.role] || m.role}
                      </Tag>
                    )}
                  </td>
                  <td data-label="加入时间">
                    <span className="adv-sub">{new Date(m.joinedAt).toLocaleDateString()}</span>
                  </td>
                  <td data-label="加入人">
                    <span className="adv-sub">{memberUserName(m.joinedById)}</span>
                  </td>
                  <td data-label="操作">
                    {canManage && m.userId !== project.ownerId && m.userId !== project.mainConsultantId && (
                      <div className="adv-cell-actions">
                        <Button variant="ghost" size="sm" onClick={() => handleRemoveMember(m.userId)}>
                          移除
                        </Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </DataTable>
          )}

        </CardBody>
      </Card>

      {/* 加成员表单 */}
      {canManage && (
        <Card className="adv-mb-5">
          <CardHeader title="添加项目成员" description="选择成员并指定在项目中的角色" />
          <CardBody>
            <div className="adv-row adv-row--end">
                <div className="adv-filter__control adv-grow">
                  <select
                    value={addUserId}
                    onChange={(e) => setAddUserId(e.target.value)}
                    className="ds-field__control"
                  >
                    <option value="">-- 选择成员 --</option>
                    {allUsers
                      .filter(
                        (u) =>
                          !members.find((m) => m.userId === u.id) &&
                          u.id !== project.ownerId &&
                          u.id !== project.mainConsultantId
                      )
                      .map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} · {ROLE_NAME_LABEL[u.role] || u.role}
                        </option>
                      ))}
                  </select>
                </div>
                <div className="adv-filter__control adv-filter__control--sm">
                  <select
                    value={addRole}
                    onChange={(e) => setAddRole(e.target.value)}
                    className="ds-field__control"
                  >
                    <option value="consultant">组员</option>
                    <option value="contributor">协作</option>
                    <option value="bd">BD</option>
                    <option value="owner">主顾问</option>
                  </select>
                </div>
                <Button variant="primary" onClick={handleAddMember} loading={saving}>
                  加入
                </Button>
              </div>
            {error && (
              <div className="adv-mt-3">
                <Banner tone="danger">{error}</Banner>
              </div>
            )}
          </CardBody>
        </Card>
      )}

      {/* 项目候选人 section (跟候选人 (N) 按钮 anchor 关联) */}
      <div id="project-candidates-section">
        <Card padded={false}>
          <CardHeader
            title={`项目候选人 (${projectCandidates.length} 人)`}
            extra={
              <Link href={`/advisor/projects/${project.id}/pipeline`} className="ds-btn ds-btn--default ds-btn--sm">
                卡片看板
              </Link>
            }
          />
          <CardBody>
            {projectCandidates.length === 0 ? (
              <EmptyState
                title="暂无项目候选人"
                description={
                  <>
                    用下面的「加入候选人」直接搜人并加进来; 也可以先去{" "}
                    <Link href="/advisor/public-pool" className="adv-link">公共人才库</Link> 或{" "}
                    <Link href="/advisor/candidates" className="adv-link">我的候选人</Link> 看看。
                  </>
                }
                action={
                  isProjectApproved ? (
                    <AddCandidatePicker
                      projectId={project.id}
                      projectTitle={project.title}
                      onChanged={load}
                    />
                  ) : (
                    <Banner tone={reviewStatus === "rejected" ? "danger" : "warn"}>
                      项目职位{reviewStatus === "rejected" ? "已驳回" : "待审核"}，通过审核后才能添加候选人。
                    </Banner>
                  )
                }
              />
            ) : (
              <ProjectCandidateTable
                projectId={project.id}
                projectTitle={project.title}
                items={projectCandidates}
                onChanged={load}
              />
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
