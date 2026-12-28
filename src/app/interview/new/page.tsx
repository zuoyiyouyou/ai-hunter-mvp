// AI Hunter · 面试安排页 (推荐 → 约面 → 落库 下一步入口)
//
// 路径: /interview/new?candidateId=&projectId=
// 角色: advisor+ (POST /api/admin/candidates/[id]/interviews 走 requireBusinessUser)
//
// 三件事:
//   1) 选候选人 + 面试所属项目 (候选人没加入项目时可一键加入)
//   2) 填写面试安排并提交 → 落 Interview 表 (POST /api/admin/candidates/[id]/interviews)
//   3) AI 辅助: 推荐面试官 / 智能排时间 / 邀约话术 / 面试议程, 时段与面试官可一键回填表单
//
// 集成 P1-7: 智能推荐面试官 + 智能排时间 + 邀约话术 + 面试 agenda

"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { Banner, Button, Card, CardBody, CardHeader, Field, PageHeader } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { openNativePicker } from "@/lib/datetime-picker";

interface CandidateOption {
  id: string;
  name: string;
  currentCompany?: string | null;
  currentPosition?: string | null;
}

interface ProjectOption {
  id: string;
  title: string;
  clientName?: string | null;
}

interface ProgressItem {
  id: string; // ProjectCandidate.id
  projectId: string;
  projectTitle: string;
  currentStage: string;
  currentStageLabel: string;
}

interface UserOption {
  id: string;
  name: string;
  title?: string | null;
  role: string;
  status?: string | null;
}

interface Interviewer {
  id: string;
  name: string;
  title: string | null;
  role: string;
  openId: string | null;
  reason: string;
}

interface Slot {
  start: string;
  end: string;
  durationMin: number;
  reason: string;
  availableInterviewerIds: string[];
}

const TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "onsite", label: "现场面试" },
  { value: "video", label: "视频面试" },
  { value: "phone", label: "电话面试" },
  { value: "written", label: "笔试" },
];

const ROLE_LABEL: Record<string, string> = {
  advisor: "顾问",
  leader: "组长",
  boss: "负责人",
  admin: "管理员",
  finance: "财务",
};

function isoToLocalInput(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatLocal(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function NewInterviewPage() {
  const searchParams = useSearchParams();
  const urlCandidateId = searchParams?.get("candidateId") || "";
  const urlProjectId = searchParams?.get("projectId") || "";
  // 2026-12-25: URL 带 round (下一轮) → 预填轮次, 默认 1
  const urlRound = Number(searchParams?.get("round"));

  // 选项数据
  const [candidates, setCandidates] = useState<CandidateOption[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);

  // 选中的候选人 / 项目关联
  const [candidateId, setCandidateId] = useState(urlCandidateId);
  const [progress, setProgress] = useState<ProgressItem[]>([]);
  const [progressLoaded, setProgressLoaded] = useState(false);
  const [progressLoading, setProgressLoading] = useState(false);
  const [pcId, setPcId] = useState(""); // ProjectCandidate.id
  const [joinProjectId, setJoinProjectId] = useState(urlProjectId);
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  // 面试表单
  const [round, setRound] = useState(
    Number.isFinite(urlRound) && urlRound >= 1 ? Math.min(99, Math.round(urlRound)) : 1
  );
  const [type, setType] = useState("onsite");
  const [scheduledAt, setScheduledAt] = useState(""); // datetime-local
  const [durationMin, setDurationMin] = useState(60);
  const [location, setLocation] = useState("");
  const [interviewerIds, setInterviewerIds] = useState<string[]>([]);
  // 面试官输入方式: 下拉点选已有用户, 或手动填写姓名(不在系统里的外部面试官/客户方)
  const [interviewerPick, setInterviewerPick] = useState("");
  const [manualInterviewer, setManualInterviewer] = useState("");
  // 2026-12-25: KPI 归属 (选填 User.id, 空串 = 不指定)
  const [kpiUserId, setKpiUserId] = useState("");

  // 提交状态
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ id: string; scheduledAt: string; round: number } | null>(null);

  // AI 辅助
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{
    suggestedInterviewers: Interviewer[];
    suggestedSlots: Slot[];
    inviteText: string | null;
    agenda: string | null;
    totalDurationMs: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 拉候选人 + 项目 + 面试官候选
  useEffect(() => {
    (async () => {
      try {
        const [cRes, pRes, uRes] = await Promise.all([
          fetch("/api/advisor/candidates?limit=50"),
          fetch("/api/projects/search?limit=20").catch(() => null),
          fetch("/api/settings/users").catch(() => null),
        ]);
        if (cRes.ok) {
          const cj = await cRes.json();
          setCandidates(cj.candidates || []);
        }
        if (pRes && pRes.ok) {
          const pj = await pRes.json();
          setProjects(pj.projects || pj.items || []);
        }
        if (uRes && uRes.ok) {
          const uj = await uRes.json();
          const list: UserOption[] = (uj.users || []).filter(
            (u: UserOption) => u.status !== "disabled" && u.status !== "locked"
          );
          setUsers(list);
        }
      } catch {
        // 静默
      }
    })();
  }, []);

  // 候选人变化 → 拉他参与的项目 (ProjectCandidate)
  useEffect(() => {
    if (!candidateId) {
      setProgress([]);
      setProgressLoaded(false);
      setPcId("");
      return;
    }
    let cancelled = false;
    (async () => {
      setProgressLoading(true);
      setProgressLoaded(false);
      setJoinError(null);
      try {
        const res = await fetch(`/api/admin/candidates/${candidateId}/project-progress`);
        const j = await res.json().catch(() => null);
        if (cancelled) return;
        const items: ProgressItem[] = (j?.projects || []).map((p: any) => ({
          id: p.id,
          projectId: p.projectId,
          projectTitle: p.projectTitle || "(未填项目)",
          currentStage: p.currentStage || "",
          currentStageLabel: p.currentStageLabel || p.currentStage || "",
        }));
        setProgress(items);
        setProgressLoaded(true);
        // 预选: URL 带了 projectId 就选它, 否则选第一条
        const byUrl = urlProjectId ? items.find((p) => p.projectId === urlProjectId) : null;
        setPcId(byUrl ? byUrl.id : items[0]?.id || "");
      } catch (e: any) {
        if (!cancelled) {
          setProgress([]);
          setProgressLoaded(true);
          setJoinError(e?.message || "加载候选人项目失败");
        }
      } finally {
        if (!cancelled) setProgressLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [candidateId, urlProjectId]);

  const selectedCandidate = useMemo(
    () => candidates.find((c) => c.id === candidateId) || null,
    [candidates, candidateId]
  );
  const selectedPc = useMemo(() => progress.find((p) => p.id === pcId) || null, [progress, pcId]);
  const aiProjectId = selectedPc?.projectId || "";
  // URL 预填的轮次可能超出 1-5, 补进下拉选项
  const roundOptions = useMemo(() => {
    const arr = [1, 2, 3, 4, 5];
    if (!arr.includes(round)) arr.push(round);
    return arr.sort((a, b) => a - b);
  }, [round]);

  // 需要提示"加入项目"的情况: 还没加入任何项目, 或 URL 指定项目不在其参与列表里
  const urlProjectMissing = !!urlProjectId && progressLoaded && !progress.some((p) => p.projectId === urlProjectId);
  const showJoin = !!candidateId && progressLoaded && (progress.length === 0 || urlProjectMissing);
  const joinableProjects = useMemo(
    () => projects.filter((p) => !progress.some((pc) => pc.projectId === p.id)),
    [projects, progress]
  );

  function toggleInterviewer(id: string) {
    setInterviewerIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  /** 添加面试官 (用户 id 或手动填写姓名); 为空/重复忽略 */
  function addInterviewer(value: string) {
    const v = value.trim();
    if (!v) return;
    setInterviewerIds((prev) => (prev.includes(v) ? prev : [...prev, v]));
  }

  /** 手动填写面试官后回车/点添加 */
  function addManualInterviewer() {
    const v = manualInterviewer.trim();
    if (!v) return;
    addInterviewer(v);
    setManualInterviewer("");
  }

  /** 显示用: 已选面试官是用户 id 就显示姓名, 手填的原样显示 */
  function interviewerLabel(v: string) {
    const u = users.find((x) => x.id === v);
    if (u) return u.title ? `${u.name} · ${u.title}` : u.name;
    const ai = result?.suggestedInterviewers.find((x) => x.id === v);
    if (ai) return ai.name;
    return v;
  }

  async function handleJoinProject() {
    if (!candidateId || !joinProjectId) return;
    setJoining(true);
    setJoinError(null);
    try {
      const res = await fetch(`/api/projects/${joinProjectId}/candidates`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateId }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.ok) {
        setJoinError(j?.message || j?.error || `加入项目失败 (HTTP ${res.status})`);
        return;
      }
      // 重新拉项目进展, 并选中刚加入的这一条
      const pRes = await fetch(`/api/admin/candidates/${candidateId}/project-progress`);
      const pj = await pRes.json().catch(() => null);
      const items: ProgressItem[] = (pj?.projects || []).map((p: any) => ({
        id: p.id,
        projectId: p.projectId,
        projectTitle: p.projectTitle || "(未填项目)",
        currentStage: p.currentStage || "",
        currentStageLabel: p.currentStageLabel || p.currentStage || "",
      }));
      setProgress(items);
      const target = items.find((p) => p.id === j.id) || items.find((p) => p.projectId === joinProjectId);
      setPcId(target ? target.id : items[0]?.id || "");
      setJoinProjectId("");
    } catch (e: any) {
      setJoinError(e?.message || "网络错误");
    } finally {
      setJoining(false);
    }
  }

  async function handleAiSuggest() {
    if (!candidateId) {
      setError("请先选候选人");
      return;
    }
    setError(null);
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch("/api/interview/ai-suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId,
          projectId: aiProjectId || undefined,
          durationMin,
          maxInterviewers: 3,
          maxSlots: 3,
        }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.ok) {
        setError(`${j?.error || `HTTP ${res.status}`}: ${j?.message || ""}`);
        return;
      }
      setResult({
        suggestedInterviewers: j.suggestedInterviewers || [],
        suggestedSlots: j.suggestedSlots || [],
        inviteText: j.inviteText || null,
        agenda: j.agenda || null,
        totalDurationMs: j.totalDurationMs || 0,
      });
    } catch (e: any) {
      setError(e?.message || "AI 推荐失败");
    } finally {
      setLoading(false);
    }
  }

  async function handleCreate() {
    if (!candidateId) {
      setSubmitError("请先选候选人");
      return;
    }
    if (!pcId) {
      setSubmitError("请先选择面试所属项目（候选人需先加入项目）");
      return;
    }
    if (!scheduledAt) {
      setSubmitError("请选择面试时间");
      return;
    }
    const when = new Date(scheduledAt);
    if (isNaN(when.getTime())) {
      setSubmitError("面试时间格式不正确");
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    setCreated(null);
    try {
      const res = await fetch(`/api/admin/candidates/${candidateId}/interviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectCandidateId: pcId,
          round,
          type,
          scheduledAt: when.toISOString(),
          durationMin,
          location: location.trim() || undefined,
          interviewerIds,
          kpiUserId: kpiUserId || null,
          status: "scheduled",
        }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok || !j?.ok) {
        setSubmitError(j?.message || j?.error || `安排面试失败 (HTTP ${res.status})`);
        return;
      }
      setCreated({
        id: j.interview?.id || "",
        scheduledAt: j.interview?.scheduledAt || when.toISOString(),
        round: j.interview?.round ?? round,
      });
    } catch (e: any) {
      setSubmitError(e?.message || "网络错误，请重试");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="pg-page">
      <PageHeader
        title="安排面试"
        description="选候选人与项目 → 填写面试安排 → 提交后进入面试记录；AI 可推荐面试官、时段、邀约话术与面试议程"
        breadcrumb={
          <Link href="/interviews" className="pg-back-link">
            <Icon name="chevron-down" size={12} className="pg-icon-rotate" />
            面试记录
          </Link>
        }
        actions={
          <Link href="/interviews" className="ds-btn ds-btn--default ds-btn--sm">
            查看全部面试
          </Link>
        }
      />

      <div className="pg-stack">
        {/* 1. 候选人 + 项目 */}
        <Card>
          <CardHeader title="1. 选候选人与面试项目" />
          <CardBody>
            <Field label="候选人" required>
              <select
                className="ds-field__control"
                value={candidateId}
                onChange={(e) => setCandidateId(e.target.value)}
              >
                <option value="">-- 请选候选人 --</option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {c.currentCompany ? ` · ${c.currentCompany}` : ""}
                    {c.currentPosition ? ` · ${c.currentPosition}` : ""}
                  </option>
                ))}
              </select>
            </Field>

            {urlCandidateId && !candidates.some((c) => c.id === urlCandidateId) && candidates.length > 0 && (
              <Banner tone="warn" className="pg-mt-3">
                链接里的候选人不在当前账号可见的候选人列表里（可能已超范围），仍可直接提交已选候选人的安排。
              </Banner>
            )}

            {candidateId && (
              <div className="pg-mt-4">
                {progressLoading && <p className="pg-muted">正在读取候选人的项目进展…</p>}

                {!progressLoading && progress.length > 0 && (
                  <Field label="面试所属项目" required hint="候选人已加入的项目；面试会挂在这个项目下">
                    <select
                      className="ds-field__control"
                      value={pcId}
                      onChange={(e) => setPcId(e.target.value)}
                    >
                      <option value="">-- 请选择项目 --</option>
                      {progress.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.projectTitle} · 当前阶段：{p.currentStageLabel}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}

                {showJoin && (
                  <div className="pg-mt-3">
                    <Banner tone="info">
                      {progress.length === 0
                        ? "该候选人尚未加入任何项目。先选一个项目加入，才能给这个项目安排面试。"
                        : "该候选人尚未加入链接指定的项目。可直接把他加入该项目。"}
                    </Banner>
                    {joinError && (
                      <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="pg-mt-3">
                        {joinError}
                      </Banner>
                    )}
                    <div className="pg-row pg-mt-3">
                      <select
                        className="ds-field__control"
                        value={joinProjectId}
                        onChange={(e) => setJoinProjectId(e.target.value)}
                      >
                        <option value="">-- 选一个项目加入 --</option>
                        {joinableProjects.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.title}
                            {p.clientName ? ` · ${p.clientName}` : ""}
                          </option>
                        ))}
                      </select>
                      <Button
                        variant="default"
                        onClick={handleJoinProject}
                        loading={joining}
                        disabled={!joinProjectId || joining}
                      >
                        加入项目
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </CardBody>
        </Card>

        {/* 2. 面试安排表单 */}
        <Card>
          <CardHeader title="2. 填写面试安排" description="带 * 的为必填；提交后状态为「已约」" />
          <CardBody>
            <div className="pg-grid-2 pg-mb-4">
              <Field label="面试轮次" required>
                <select
                  className="ds-field__control"
                  value={round}
                  onChange={(e) => setRound(Number(e.target.value) || 1)}
                >
                  {roundOptions.map((n) => (
                    <option key={n} value={n}>
                      第 {n} 轮
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="面试类型" required>
                <select
                  className="ds-field__control"
                  value={type}
                  onChange={(e) => setType(e.target.value)}
                >
                  {TYPE_OPTIONS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <div className="pg-grid-2 pg-mb-4">
              <Field label="面试时间" required aside="点输入框任意位置即可弹出日期时间选择器">
                <input
                  type="datetime-local"
                  className="ds-field__control"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                  onClick={(e) => openNativePicker(e.currentTarget)}
                />
              </Field>
              <Field label="时长（分钟）">
                <input
                  type="number"
                  min={15}
                  max={480}
                  step={15}
                  className="ds-field__control"
                  value={durationMin}
                  onChange={(e) => setDurationMin(Number(e.target.value) || 60)}
                />
              </Field>
            </div>

            <Field label="地点 / 会议链接" className="pg-mb-4">
              <input
                type="text"
                className="ds-field__control"
                placeholder="如：上海办公室 3F 会议室 / 腾讯会议链接"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
              />
            </Field>

            <Field label="面试官" aside="选填，可下拉点选或手动填写">
              <div className="pg-row">
                <select
                  className="ds-field__control"
                  value={interviewerPick}
                  onChange={(e) => {
                    const v = e.target.value;
                    setInterviewerPick("");
                    if (v) addInterviewer(v);
                  }}
                  aria-label="点选已有面试官"
                >
                  <option value="">-- 点选已有面试官 --</option>
                  {users
                    .filter((u) => !interviewerIds.includes(u.id))
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                        {u.title ? ` · ${u.title}` : ` · ${ROLE_LABEL[u.role] || u.role}`}
                      </option>
                    ))}
                </select>
                <input
                  type="text"
                  className="ds-field__control"
                  placeholder="或手动填写面试官姓名，回车添加"
                  value={manualInterviewer}
                  onChange={(e) => setManualInterviewer(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addManualInterviewer();
                    }
                  }}
                  aria-label="手动填写面试官"
                />
                <Button
                  variant="default"
                  onClick={addManualInterviewer}
                  disabled={!manualInterviewer.trim()}
                >
                  添加
                </Button>
              </div>
              {interviewerIds.length > 0 && (
                <div className="pg-chip-row pg-mt-3">
                  {interviewerIds.map((v) => (
                    <button
                      key={v}
                      type="button"
                      className="pg-chip pg-chip--on"
                      onClick={() => toggleInterviewer(v)}
                      title="点击移除"
                    >
                      {interviewerLabel(v)} ×
                    </button>
                  ))}
                </div>
              )}
            </Field>

            <Field label="KPI 归属（可选）" aside="选填，用于业绩 / KPI 归属；默认不指定" className="pg-mb-4">
              <select
                className="ds-field__control"
                value={kpiUserId}
                onChange={(e) => setKpiUserId(e.target.value)}
                aria-label="KPI 归属"
              >
                <option value="">不指定</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                    {u.title ? ` · ${u.title}` : ` · ${ROLE_LABEL[u.role] || u.role}`}
                  </option>
                ))}
              </select>
            </Field>

            {submitError && (
              <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="pg-mt-3">
                {submitError}
              </Banner>
            )}

            {created && (
              <Banner
                tone="ok"
                title="面试已安排"
                icon={<Icon name="check-circle" size={16} />}
                className="pg-mt-3"
                action={
                  <div className="pg-row">
                    <Link href="/interviews" className="ds-btn ds-btn--default ds-btn--sm">
                      去面试记录
                    </Link>
                    {candidateId && (
                      <Link
                        href={`/advisor/candidates/${candidateId}`}
                        className="ds-btn ds-btn--ghost ds-btn--sm"
                      >
                        回候选人详情
                      </Link>
                    )}
                  </div>
                }
              >
                {selectedCandidate?.name || "候选人"} · 第 {created.round} 轮 ·{" "}
                {formatLocal(created.scheduledAt)}。可继续安排下一轮，或到面试记录里录入面试反馈。
              </Banner>
            )}

            <div className="pg-row pg-mt-4">
              <Button
                variant="primary"
                onClick={handleCreate}
                loading={submitting}
                disabled={submitting || !candidateId || !pcId || !scheduledAt}
                icon={submitting ? undefined : <Icon name="calendar" size={16} />}
              >
                {submitting ? "提交中..." : "安排面试"}
              </Button>
              {selectedPc && (
                <span className="pg-muted">
                  将挂在项目「{selectedPc.projectTitle}」下 · 当前阶段 {selectedPc.currentStageLabel}
                </span>
              )}
            </div>
          </CardBody>
        </Card>

        {/* 3. AI 辅助 */}
        <Card>
          <CardHeader
            title="3. AI 辅助（可选）"
            description="根据候选人简历与项目要求，推荐面试官、可用时段、邀约话术与面试议程"
          />
          <CardBody>
            <div className="pg-row">
              <Button
                variant="default"
                onClick={handleAiSuggest}
                disabled={loading || !candidateId}
                loading={loading}
                icon={loading ? undefined : <Icon name="sparkles" size={16} />}
              >
                {loading ? "推荐中 (约 1-2 分钟)..." : "智能推荐面试官与时段"}
              </Button>
              {aiProjectId && <span className="pg-muted">按当前所选项目生成建议</span>}
            </div>
            {error && (
              <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="pg-mt-3">
                {error}
              </Banner>
            )}
          </CardBody>
        </Card>

        {/* 4 维 AI 输出 */}
        {result && (
          <>
            <p className="pg-sub">
              推荐耗时 <strong>{Math.round(result.totalDurationMs / 1000)}</strong> 秒 · 点「用此时段」「加入面试官」可直接回填上面的表单
            </p>

            {/* 面试官 */}
            <Card>
              <CardHeader title={`推荐面试官 (${result.suggestedInterviewers.length})`} />
              <CardBody>
                {result.suggestedInterviewers.length === 0 ? (
                  <p className="pg-muted">暂无推荐, 请先在管理后台为面试官开通日历权限</p>
                ) : (
                  <ul className="pg-iv__list">
                    {result.suggestedInterviewers.map((i) => {
                      const on = interviewerIds.includes(i.id);
                      return (
                        <li key={i.id} className="pg-iv__item">
                          <div className="pg-iv__hd">
                            <div className="pg-row">
                              <strong>{i.name}</strong>
                              <span className="pg-muted">
                                {i.title || "未填"} · {ROLE_LABEL[i.role] || i.role}
                              </span>
                            </div>
                            <Button
                              variant={on ? "default" : "primary"}
                              size="sm"
                              onClick={() => toggleInterviewer(i.id)}
                            >
                              {on ? "已加入" : "加入面试官"}
                            </Button>
                          </div>
                          <p className="pg-sub pg-mt-2">{i.reason}</p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardBody>
            </Card>

            {/* 时间槽 */}
            <Card>
              <CardHeader title={`智能排时间 (${result.suggestedSlots.length})`} />
              <CardBody>
                {result.suggestedSlots.length === 0 ? (
                  <p className="pg-muted">暂无推荐时段, 可改为手动安排时间</p>
                ) : (
                  <ul className="pg-iv__list">
                    {result.suggestedSlots.map((s, idx) => {
                      const localVal = isoToLocalInput(s.start);
                      return (
                        <li key={idx} className="pg-iv__item">
                          <div className="pg-iv__hd">
                            <div className="pg-row">
                              <strong className="pg-mono">{formatLocal(s.start)}</strong>
                              <span className="pg-muted">{s.durationMin} 分钟</span>
                            </div>
                            <Button
                              variant="default"
                              size="sm"
                              disabled={!localVal}
                              onClick={() => {
                                if (localVal) {
                                  setScheduledAt(localVal);
                                  if (s.durationMin) setDurationMin(s.durationMin);
                                }
                              }}
                            >
                              用此时段
                            </Button>
                          </div>
                          <p className="pg-sub pg-mt-2">{s.reason}</p>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardBody>
            </Card>

            {/* 邀约话术 */}
            {result.inviteText && (
              <Card>
                <CardHeader title="邀约话术" />
                <CardBody>
                  <pre className="pg-iv__pre">{result.inviteText}</pre>
                  <Button
                    variant="default"
                    size="sm"
                    className="pg-mt-3"
                    onClick={() => navigator.clipboard?.writeText(result.inviteText || "")}
                    icon={<Icon name="clipboard" size={14} />}
                  >
                    复制话术
                  </Button>
                </CardBody>
              </Card>
            )}

            {/* 面试议程 */}
            {result.agenda && (
              <Card>
                <CardHeader title="面试议程 (面前必读)" />
                <CardBody>
                  <pre className="pg-iv__pre">{result.agenda}</pre>
                </CardBody>
              </Card>
            )}
          </>
        )}
      </div>
    </main>
  );
}
