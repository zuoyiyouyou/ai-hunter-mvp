"use client";

// AI Hunter · 候选人详情页 client sections
//
// 包含:
//   - ProjectProgressSection - 多项目进展时间轴 (按 stageHistory 倒序)
//     · 每个 ProjectCandidate 卡片显示项目名 + 客户 + 当前 stage + 倒序 stageHistory
//     · 推进入口: 改 stage + 追加时间线 (弹 modal)
//     · 移除入口: 软删 ProjectCandidate
//
// 设计要点:
//   - 时间轴: 调 GET /api/admin/candidates/[id]/project-progress, 每个 ProjectCandidate 卡片
//     显示项目名 + 客户 + 当前 stage + 倒序 stageHistory (最新在最上面)
//   - 推进入口: 改 stage + 追加时间线 (弹 modal, PATCH /api/admin/project-candidate/[id]/stage)
//   - 移除入口: 软删 ProjectCandidate (DELETE /api/admin/project-candidates/[id])
//   - 0 emoji, 单一强调色 + 语义色, 全部走 --ds-* token

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DescList,
  EmptyState,
  Section,
  Tag,
  type TagTone,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { OUTCOME_KEYS, OUTCOME_LABELS, OUTCOME_TONES, outcomeLabel } from "@/lib/outcome";

const STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  recommended: "已推荐",
  screened: "已沟通",
  interview: "面试中",
  negotiating: "谈薪",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  left: "离职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
};

// stage → 语义色调 (深字 + 浅底, 不用纯色实心块)
const STAGE_TONE: Record<string, TagTone> = {
  sourced: "neutral",
  recommended: "accent",
  screened: "accent",
  interview: "info",
  negotiating: "accent",
  offered: "accent",
  hired: "ok",
  onJob: "ok",
  left: "neutral",
  paused: "warn",
  rejected: "danger",
  closed: "neutral",
};

function stageTone(stage: string): TagTone {
  return STAGE_TONE[stage] ?? "neutral";
}

// 2026-12-25: 推进阶段 modal 前端校验
//   - 新阶段 = rejected: 必须选结局 + 填结局原因
//   - outcome = client_rejected / candidate_declined: 原因必填
function stageFormError(e: { newStage: string; outcome: string; outcomeReason: string }): string | null {
  if (e.newStage === "rejected") {
    if (!e.outcome) return "设为「已淘汰」时必须选择结局";
    if (!e.outcomeReason.trim()) return "设为「已淘汰」时必须填写结局原因";
  }
  if (e.outcome === "failed_probation" && !e.outcomeReason.trim()) {
    return "未通过保证期必须填写原因";
  }
  if ((e.outcome === "client_rejected" || e.outcome === "candidate_declined") && !e.outcomeReason.trim()) {
    return "该结局必须填写结局原因";
  }
  return null;
}

// ============== 智能 stage 推进建议 banner ==============
// AI 评估候选人沟通内容, 给顾问建议下一 stage + 理由 + 置信度
// 顾问一键接受 → 调 PATCH 推进, 不自动推进
// 4 个不显示场景: AI 评估失败 / 置信度 < 0.6 / 不在建议范围 / 沟通 < 2 条
interface StageAdvice {
  nextStage: string | null;
  reason: string;
  confidence: number;
  alert: string | null;
}

// 拒绝原因预设 (跟 server 端 VALID_REASON_CODES 对齐)
const REJECT_REASON_OPTIONS: Array<{ code: string; label: string }> = [
  { code: "candidate_not_ready", label: "候选人没准备好" },
  { code: "mismatch_skill", label: "技能/资历不匹配" },
  { code: "location_issue", label: "城市/地点问题" },
  { code: "comp_mismatch", label: "薪资不匹配" },
  { code: "client_changed", label: "客户/项目变化" },
  { code: "candidate_declined", label: "候选人主动拒" },
  { code: "other", label: "其他" },
];

function StageAdviceBanner({
  pcId,
  currentStage,
  onAccept,
}: {
  pcId: string;
  currentStage: string;
  onAccept: (newStage: string) => Promise<void>;
}) {
  const [advice, setAdvice] = useState<StageAdvice | null>(null);
  const [loading, setLoading] = useState(true);
  const [dismissed, setDismissed] = useState(false);
  const [accepting, setAccepting] = useState(false);
  // 拒绝 reason 表单状态
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [rejectReasonCode, setRejectReasonCode] = useState<string>("");
  const [rejectReasonText, setRejectReasonText] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/project-candidate/${pcId}/stage-advice`);
        if (!r.ok) {
          if (!cancelled) setLoading(false);
          return;
        }
        const j = await r.json();
        if (!cancelled) {
          setAdvice(j);
          setLoading(false);
        }
      } catch {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pcId]);

  // 4 个不显示场景
  if (dismissed) return null;
  if (loading) {
    return (
      <div className="pg-advice pg-advice--pending">
        <Icon name="robot" size={14} />
        <span>正在分析候选人沟通...</span>
      </div>
    );
  }
  if (!advice || !advice.nextStage) return null; // 评估失败 / 不在建议范围 / 置信度 < 0.6
  if (advice.confidence < 0.6) return null;

  const stageLabel = STAGE_LABEL[advice.nextStage] || advice.nextStage;

  // 上报 decision 给后端 (接受 / 拒绝都报)
  async function reportDecision(payload: {
    decision: "accepted" | "rejected";
    reasonCode?: string;
    reason?: string;
    finalStage?: string;
  }) {
    try {
      const r = await fetch(`/api/project-candidate/${pcId}/stage-advice/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      // 不论 200/404 都关闭 banner, 4xx/5xx 让用户重试
      if (!r.ok && r.status !== 404) {
        console.warn("[stage-advice] 上报 decision 失败:", r.status);
      }
    } catch (e) {
      console.warn("[stage-advice] 上报 decision 网络错误:", e);
    }
  }

  return (
    <div className="pg-advice">
      <div className="pg-advice__hd">
        <div className="pg-grow">
          <div className="pg-advice__label">
            <Icon name="sparkles" size={14} />
            <span>小有建议</span>
            <span className="pg-muted">置信度 {(advice.confidence * 100).toFixed(0)}%</span>
          </div>
          <div className="pg-advice__text">
            可推进到 <strong>{stageLabel}</strong>，{advice.reason}
          </div>
          {advice.alert && (
            <div className="pg-advice__warn">
              <Icon name="alert" size={12} /> 流失预警: {advice.alert}
            </div>
          )}
        </div>
        {!showRejectForm && (
          <div className="pg-row">
            <Button
              variant="primary"
              size="sm"
              loading={accepting}
              onClick={async () => {
                setAccepting(true);
                try {
                  await onAccept(advice.nextStage!);
                  // 上报 accepted decision (fire-and-forget)
                  reportDecision({
                    decision: "accepted",
                    finalStage: advice.nextStage!,
                  });
                  setDismissed(true);
                } catch (e) {
                  // onAccept 内部已处理 error
                } finally {
                  setAccepting(false);
                }
              }}
            >
              一键接受
            </Button>
            <Button
              variant="default"
              size="sm"
              disabled={accepting || submitting}
              onClick={() => setShowRejectForm(true)}
            >
              拒绝
            </Button>
          </div>
        )}
      </div>

      {/* 拒绝原因表单 (inline 展开) */}
      {showRejectForm && (
        <div className="pg-advice__form">
          <div className="pg-muted pg-mb-2">
            为什么拒绝这条建议？（选 1 个，会帮小有下次建议更准）
          </div>
          <div className="pg-chip-row">
            {REJECT_REASON_OPTIONS.map((opt) => {
              const active = rejectReasonCode === opt.code;
              return (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => setRejectReasonCode(opt.code)}
                  className={`pg-chip ${active ? "pg-chip--on" : ""}`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
          {rejectReasonCode === "other" && (
            <textarea
              className="ds-field__control"
              value={rejectReasonText}
              onChange={(e) => setRejectReasonText(e.target.value)}
              placeholder="简单说下原因（≤200 字）"
              maxLength={200}
              rows={3}
            />
          )}
          <div className="pg-row pg-row--end pg-mt-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={submitting}
              onClick={() => {
                setShowRejectForm(false);
                setRejectReasonCode("");
                setRejectReasonText("");
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={submitting}
              disabled={
                submitting ||
                !rejectReasonCode ||
                (rejectReasonCode === "other" && !rejectReasonText.trim())
              }
              onClick={async () => {
                setSubmitting(true);
                try {
                  await reportDecision({
                    decision: "rejected",
                    reasonCode: rejectReasonCode,
                    reason: rejectReasonText.trim() || undefined,
                  });
                  setDismissed(true);
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              确认拒绝
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ============== 多项目进展时间轴 ==============

interface ProjectProgress {
  id: string;
  projectId: string;
  projectTitle: string;
  projectStage?: string;
  projectStatus?: string;
  clientName?: string;
  clientTag?: string;
  currentStage: string;
  currentStageLabel: string;
  currentStageColor: string;
  // 2026-12-22 品聘借鉴: 阶段 + 结局 双层
  outcome?: string | null;
  outcomeReason?: string | null;
  outcomeAt?: string | null;
  // 2026-12-22 品聘借鉴: 入职/保证期
  onboardDate?: string | null;
  probationEndDate?: string | null;
  history: Array<{
    stage: string;
    at: string;
    note?: string;
    by?: string;
    label: string;
    color: string;
  }>;
  createdAt: string;
  updatedAt: string;
}

export function ProjectProgressSection({
  candidateId,
  candidateName,
  initialProjects,
  id = "section-progress",
  ariaLabel = "项目进展",
}: {
  candidateId: string;
  candidateName: string;
  // server 端预加载 (修"加载中" bug)
  initialProjects?: ProjectProgress[];
  id?: string;
  ariaLabel?: string;
}) {
  // initialProjects 默认 [] (老代码 useState([]) + useEffect fetch, 必显示"加载中")
  // 新代码: server 已查好, useState 初始值直接用, useEffect 删掉 (load() 只在"刷新"和"推进/移除"后调)
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectProgress[]>(initialProjects ?? []);
  const [editing, setEditing] = useState<{ pcId: string; projectTitle: string; newStage: string; note: string; outcome: string; outcomeReason: string; onboardDate: string; probationEndDate: string } | null>(null);
  const [saving, setSaving] = useState(false);
  // 2026-12-27: 回退上一步确认 modal (点按钮先弹确认, 不直接发请求)
  const [undoing, setUndoing] = useState<{ pcId: string; projectTitle: string } | null>(null);
  // 移除项目确认 modal (加 [移除项目] 按钮)
  const [removing, setRemoving] = useState<{ pcId: string; projectId: string; projectTitle: string } | null>(null);
  const [removingSaving, setRemovingSaving] = useState(false);
  const [removingError, setRemovingError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/admin/candidates/${candidateId}/project-progress`);
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      const j = await r.json();
      setProjects(j.projects || []);
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  };

  // 删 useEffect 首次加载 (server 已传 initialProjects)
  // load() 只在 "刷新" 按钮和"推进/移除项目"后调用

  const handleAddStage = async () => {
    if (!editing) return;
    const formErr = stageFormError(editing);
    if (formErr) {
      setError(formErr);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // 调 PATCH /api/admin/projects/[id]/candidates/[pcId]/stage
      // 改 ProjectCandidate.stage + append stageHistory
      const r = await fetch(`/api/admin/project-candidate/${editing.pcId}/stage`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: editing.newStage,
          note: editing.note,
          // 2026-12-25: 不再写死 by, 由后端用登录用户 id
          // 2026-12-22: 阶段 + 结局 双层；outcome 传 "" 表示清空
          outcome: editing.outcome,
          outcomeReason: editing.outcome === "" ? "" : editing.outcomeReason,
          // 2026-12-22: 入职/保证期 (仅 hired 时提交)
          ...(editing.newStage === "hired"
            ? {
                ...(editing.onboardDate ? { onboardDate: editing.onboardDate } : {}),
                ...(editing.probationEndDate ? { probationEndDate: editing.probationEndDate } : {}),
              }
            : {}),
        }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      setEditing(null);
      await load();
    } catch (e: any) {
      setError(e?.message || "更新失败");
    } finally {
      setSaving(false);
    }
  };

  // 2026-12-25 「动作即状态」: 办理入职 / 通过保证期 快捷推进
  const handleQuickStage = async (pcId: string, payload: Record<string, any>) => {
    setSaving(true);
    setError(null);
    try {
      const r = await fetch(`/api/admin/project-candidate/${pcId}/stage`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      await load();
    } catch (e: any) {
      setError(e?.message || "操作失败");
    } finally {
      setSaving(false);
    }
  };

  // 2026-12-25: 回退上一步 (POST /api/admin/project-candidate/[id]/stage-undo)
  const handleUndoStage = async (pcId: string) => {
    setSaving(true);
    setError(null);
    try {
      const r = await fetch(`/api/admin/project-candidate/${pcId}/stage-undo`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      await load();
    } catch (e: any) {
      setError(e?.message || "回退失败");
    } finally {
      setSaving(false);
    }
  };

  // 移除项目 (调 DELETE /api/admin/candidates/[id]/projects, body: { projectId })
  // 端点已存在 + 改权限 (requireBusinessUser, advisor/leader/boss 可, admin/finance 排除)
  // 跟维护者"owner 业务角色全可移除" 拍板一致 — 业务角色自己加的项目自己可移除
  const handleRemove = async () => {
    if (!removing) return;
    setRemovingSaving(true);
    setRemovingError(null);
    try {
      const r = await fetch(`/api/admin/candidates/${candidateId}/projects`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: removing.projectId }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      setRemoving(null);
      await load();
    } catch (e: any) {
      setRemovingError(e?.message || "移除失败");
    } finally {
      setRemovingSaving(false);
    }
  };

  return (
    <Section
      id={id}
      ariaLabel={ariaLabel}
      title="项目进展"
      description={`${candidateName} · 按时间轴倒序`}
      actions={
        <Button
          variant="ghost"
          size="sm"
          icon={<Icon name="refresh" size={14} />}
          onClick={load}
          disabled={loading}
        >
          {loading ? "刷新中..." : "刷新项目进展"}
        </Button>
      }
    >
      {error && (
        <div className="pg-notice pg-notice--danger">
          <Icon name="x-circle" size={14} />
          <span>{error}</span>
        </div>
      )}
      {loading ? (
        <div className="pg-muted pg-mt-2">加载中...</div>
      ) : projects.length === 0 ? (
        <EmptyState
          icon={<Icon name="folder" size={24} />}
          title={`${candidateName} 暂未参与任何项目`}
          description='点击顶部"+ 加入项目"按钮开始'
        />
      ) : (
        <div className="pg-stack">
          {projects.map((p) => (
            <Card key={p.id}>
              <CardHeader
                title={p.projectTitle}
                extra={
                  <div className="pg-row">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditing({ pcId: p.id, projectTitle: p.projectTitle, newStage: p.currentStage, note: "", outcome: p.outcome || "", outcomeReason: p.outcomeReason || "", onboardDate: p.onboardDate ? String(p.onboardDate).slice(0, 10) : "", probationEndDate: p.probationEndDate ? String(p.probationEndDate).slice(0, 10) : "" })}
                    >
                      推进阶段
                    </Button>
                    {!["hired", "onJob", "left"].includes(p.currentStage) && (
                      <Button
                        variant="default"
                        size="sm"
                        disabled={saving}
                        onClick={() => setEditing({ pcId: p.id, projectTitle: p.projectTitle, newStage: "hired", note: "办理入职", outcome: "", outcomeReason: "", onboardDate: p.onboardDate ? String(p.onboardDate).slice(0, 10) : "", probationEndDate: p.probationEndDate ? String(p.probationEndDate).slice(0, 10) : "" })}
                      >
                        办理入职
                      </Button>
                    )}
                    {p.currentStage === "hired" && (
                      <Button
                        variant="default"
                        size="sm"
                        disabled={saving}
                        onClick={() => handleQuickStage(p.id, { stage: "onJob", outcome: "passed_probation", note: "通过保证期" })}
                      >
                        通过保证期
                      </Button>
                    )}
                    {p.currentStage === "hired" && (
                      <Button
                        variant="default"
                        size="sm"
                        disabled={saving}
                        onClick={() => setEditing({ pcId: p.id, projectTitle: p.projectTitle, newStage: "left", note: "未通过保证期", outcome: "failed_probation", outcomeReason: "", onboardDate: p.onboardDate ? String(p.onboardDate).slice(0, 10) : "", probationEndDate: p.probationEndDate ? String(p.probationEndDate).slice(0, 10) : "" })}
                      >
                        未通过保证期
                      </Button>
                    )}
                    {p.history.length > 0 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={saving}
                        onClick={() => setUndoing({ pcId: p.id, projectTitle: p.projectTitle })}
                      >
                        回退上一步
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="pg-btn-danger"
                      onClick={() => setRemoving({ pcId: p.id, projectId: p.projectId, projectTitle: p.projectTitle })}
                    >
                      移除项目
                    </Button>
                  </div>
                }
              />
              <CardBody>
                {/* 智能 stage 推进建议 banner (在项目标题之下, 异步加载) */}
                <StageAdviceBanner
                  pcId={p.id}
                  currentStage={p.currentStage}
                  onAccept={async (newStage) => {
                    // 调 PATCH /api/admin/project-candidate/[pcId]/stage 推进
                    // 跟 handleAddStage 同款调用, 不弹 modal 直接推进
                    setSaving(true);
                    setError(null);
                    try {
                      const r = await fetch(`/api/admin/project-candidate/${p.id}/stage`, {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ stage: newStage, note: "小有建议自动接受" }),
                      });
                      if (!r.ok) {
                        const j = await r.json().catch(() => ({}));
                        throw new Error(j.message || `HTTP ${r.status}`);
                      }
                      await load(); // 刷新项目列表
                    } catch (e: any) {
                      setError(e?.message || "推进失败");
                      throw e;
                    } finally {
                      setSaving(false);
                    }
                  }}
                />

                {/* 项目关键信息 */}
                <DescList
                  className="pg-mt-3"
                  columns={3}
                  items={[
                    { label: "客户", value: p.clientName || "—" },
                    {
                      label: "客户标签",
                      value: p.clientTag ? <Tag tone="neutral" size="sm">{p.clientTag}</Tag> : "—",
                    },
                    {
                      label: "当前阶段",
                      value: <Tag tone={stageTone(p.currentStage)} size="sm">{p.currentStageLabel}</Tag>,
                    },
                    {
                      label: "结局",
                      value: p.outcome ? (
                        <span className="pg-row" title={p.outcomeReason || undefined}>
                          <Tag tone={OUTCOME_TONES[p.outcome] || "neutral"} size="sm">
                            {outcomeLabel(p.outcome)}
                          </Tag>
                          {p.outcomeReason && <span className="pg-muted">原因：{p.outcomeReason}</span>}
                        </span>
                      ) : (
                        "—"
                      ),
                    },
                    ...(p.onboardDate
                      ? [
                          {
                            label: "入职日期",
                            value: new Date(p.onboardDate).toLocaleDateString("zh-CN"),
                          },
                        ]
                      : []),
                    ...(p.probationEndDate
                      ? [
                          {
                            label: "保证期至",
                            value: (
                              <span className="pg-row">
                                {new Date(p.probationEndDate).toLocaleDateString("zh-CN")}
                                {new Date(p.probationEndDate).getTime() < Date.now() ? (
                                  <Tag tone="neutral" size="sm">已过保证期</Tag>
                                ) : (
                                  <Tag tone="ok" size="sm">保证期内</Tag>
                                )}
                              </span>
                            ),
                          },
                        ]
                      : []),
                  ]}
                />

                {/* 时间轴 (倒序) */}
                {p.history.length > 0 ? (
                  <div className="pg-timeline pg-mt-4">
                    {p.history.map((h, i) => (
                      <div key={i} className="pg-timeline__item">
                        <span className={`pg-timeline__dot pg-timeline__dot--${stageTone(h.stage)}`} />
                        <div className="pg-timeline__meta">
                          <span className="pg-strong">{h.label}</span>
                          <span className="pg-muted">
                            {new Date(h.at).toLocaleString("zh-CN", { hour12: false })}
                          </span>
                          {h.by && <span className="pg-muted">· {h.by}</span>}
                        </div>
                        {h.note && (
                          <div className="pg-timeline__note">{h.note}</div>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="pg-muted pg-mt-3">暂无时间线记录</div>
                )}
              </CardBody>
            </Card>
          ))}
        </div>
      )}

      {/* 推进 stage modal — createPortal 修 stacking context (.h-fade-up transform 导致 fixed 失效) */}
      {editing && typeof document !== "undefined" && createPortal(
        <div
          className="pg-modal"
          onClick={() => !saving && setEditing(null)}
        >
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">推进阶段 · {editing.projectTitle}</h3>
              <Button variant="ghost" size="sm" onClick={() => !saving && setEditing(null)}>
                关闭
              </Button>
            </div>
            <div className="pg-modal__bd">
              <div className="pg-sub">
                日常请用页面上的办理入职、通过保证期等动作按钮；此处用于纠错或补录
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pg-stage-select">新阶段</label>
                <select
                  id="pg-stage-select"
                  className="ds-field__control"
                  value={editing.newStage}
                  onChange={(e) => setEditing({ ...editing, newStage: e.target.value })}
                  disabled={saving}
                >
                  {Object.entries(STAGE_LABEL).map(([v, l]) => (
                    <option key={v} value={v}>{l}</option>
                  ))}
                </select>
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pg-stage-outcome">结局 (可选)</label>
                <select
                  id="pg-stage-outcome"
                  className="ds-field__control"
                  value={editing.outcome}
                  onChange={(e) => setEditing({ ...editing, outcome: e.target.value })}
                  disabled={saving}
                >
                  <option value="">无结局</option>
                  {OUTCOME_KEYS.map((k) => (
                    <option key={k} value={k}>{OUTCOME_LABELS[k]}</option>
                  ))}
                </select>
              </div>
              {editing.outcome !== "" && (
                <div className="ds-field">
                  <label className="ds-field__label" htmlFor="pg-stage-reason">
                    结局原因{(editing.newStage === "rejected" || editing.outcome === "client_rejected" || editing.outcome === "candidate_declined" || editing.outcome === "failed_probation") ? " (必填)" : " (可选)"}
                  </label>
                  <input
                    id="pg-stage-reason"
                    className="ds-field__control"
                    maxLength={500}
                    placeholder="例: 老板没看上 / 专业不符"
                    value={editing.outcomeReason}
                    onChange={(e) => setEditing({ ...editing, outcomeReason: e.target.value })}
                    disabled={saving}
                  />
                </div>
              )}
              {editing.newStage === "hired" && (
                <>
                  <div className="ds-field">
                    <label className="ds-field__label" htmlFor="pg-onboard-date">入职日期 (可选)</label>
                    <input
                      id="pg-onboard-date"
                      className="ds-field__control"
                      type="date"
                      value={editing.onboardDate}
                      onChange={(e) => setEditing({ ...editing, onboardDate: e.target.value })}
                      disabled={saving}
                    />
                  </div>
                  <div className="ds-field">
                    <label className="ds-field__label" htmlFor="pg-probation-date">保证期结束日 (可选，留空按项目保证期自动算)</label>
                    <input
                      id="pg-probation-date"
                      className="ds-field__control"
                      type="date"
                      value={editing.probationEndDate}
                      onChange={(e) => setEditing({ ...editing, probationEndDate: e.target.value })}
                      disabled={saving}
                    />
                  </div>
                </>
              )}
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pg-stage-note">备注 (可选)</label>
                <input
                  id="pg-stage-note"
                  className="ds-field__control"
                  placeholder="例: 客户面试反馈 / 签 Offer / 入职日期"
                  value={editing.note}
                  onChange={(e) => setEditing({ ...editing, note: e.target.value })}
                  disabled={saving}
                />
              </div>
              {stageFormError(editing) && (
                <div className="pg-notice pg-notice--danger">
                  <Icon name="x-circle" size={14} />
                  <span>{stageFormError(editing)}</span>
                </div>
              )}
              {error && (
                <div className="pg-notice pg-notice--danger">
                  <Icon name="x-circle" size={14} />
                  <span>{error}</span>
                </div>
              )}
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={() => setEditing(null)} disabled={saving}>取消</Button>
              <Button variant="primary" onClick={handleAddStage} disabled={saving || !!stageFormError(editing)} loading={saving}>
                追加时间线
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 回退上一步确认 modal (2026-12-27: 点击不再直接发请求, 先确认再调 stage-undo) */}
      {undoing && typeof document !== "undefined" && createPortal(
        <div
          className="pg-modal"
          onClick={() => !saving && setUndoing(null)}
        >
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">回退上一步</h3>
              <Button variant="ghost" size="sm" onClick={() => !saving && setUndoing(null)}>
                关闭
              </Button>
            </div>
            <div className="pg-modal__bd">
              <div className="pg-sub">
                确定要把项目 <strong>{undoing.projectTitle}</strong> 回退到上一阶段吗?
              </div>
              <div className="pg-note-box">
                只回退阶段，不会删除已录入的面试、Offer 记录（如需清理请另行处理）。
              </div>
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={() => setUndoing(null)} disabled={saving}>取消</Button>
              <Button
                variant="primary"
                onClick={async () => {
                  if (!undoing) return;
                  await handleUndoStage(undoing.pcId);
                  setUndoing(null);
                }}
                disabled={saving}
                loading={saving}
              >
                确认回退
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* 移除项目确认 modal (双确认防误删) */}
      {removing && typeof document !== "undefined" && createPortal(
        <div
          className="pg-modal"
          onClick={() => !removingSaving && setRemoving(null)}
        >
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">移除项目</h3>
              <Button variant="ghost" size="sm" onClick={() => !removingSaving && setRemoving(null)}>
                关闭
              </Button>
            </div>
            <div className="pg-modal__bd">
              <div className="pg-sub">
                确定要把 <strong>{candidateName}</strong> 从项目 <strong>{removing.projectTitle}</strong> 移除吗?
              </div>
              <div className="pg-note-box">
                移除后, 候选人不再关联该项目, 时间线 (stageHistory) 同时删除。
                <br />
                后续可重新加入项目, 但 <strong>历史时间线无法恢复</strong>。
              </div>
              {removingError && (
                <div className="pg-notice pg-notice--danger">
                  <Icon name="x-circle" size={14} />
                  <span>{removingError}</span>
                </div>
              )}
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={() => setRemoving(null)} disabled={removingSaving}>取消</Button>
              <Button
                variant="danger"
                onClick={handleRemove}
                disabled={removingSaving}
                loading={removingSaving}
              >
                确认移除
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </Section>
  );
}

// ============== 候选人偏好 (2026-12-10) ==============
//
// 顾问侧「这个人要什么」的采集口。原料是沟通记录 + 简历要点, AI 只给草稿,
// 顾问勾选采纳后才落库。维度是岗位相关白名单 (不含年龄/性别/婚育/院校出身)。
//
//   GET    /api/advisor/candidates/[id]/preferences         已录列表
//   POST   /api/advisor/candidates/[id]/preference-suggest   提取建议 (只读)
//   POST   /api/advisor/candidates/[id]/preferences          采纳落库 (按维度 upsert)
//   DELETE /api/advisor/candidates/[id]/preferences?dimension=xxx  删除某一条

interface CandidatePreferenceRow {
  id: string;
  dimension: string;
  value: string;
  confidence: number;
  evidence: string | null;
  sourceCommunicationId: string | null;
  source: string;
  label?: string;
}

interface CandidatePreferenceSuggestion {
  dimension: string;
  label: string;
  value: string;
  confidence: number;
  evidence: string | null;
  sourceCommunicationId: string | null;
  source: string;
}

export function CandidatePreferencesSection({
  candidateId,
  initialRows,
  embedded = false,
}: {
  candidateId: string;
  /** 服务端预取的偏好列表 (SSR 直接显示, 不再先显示「加载中...」) */
  initialRows?: CandidatePreferenceRow[];
  /** 嵌入合并后的「求职意向与偏好」卡内, 不再自带外层 ds-card / 一级标题 */
  embedded?: boolean;
}) {
  const [rows, setRows] = useState<CandidatePreferenceRow[]>(initialRows ?? []);
  const [loading, setLoading] = useState(initialRows === undefined);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // 提取建议
  const [suggesting, setSuggesting] = useState(false);
  const [suggestions, setSuggestions] = useState<CandidatePreferenceSuggestion[]>([]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [adopting, setAdopting] = useState(false);
  // 删某一条时按维度占位 (防止重复点)
  const [busyDimension, setBusyDimension] = useState<string | null>(null);

  // 重新拉列表 (采纳/删除之后调)
  const reload = async () => {
    try {
      const r = await fetch(`/api/advisor/candidates/${candidateId}/preferences`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
      setRows(Array.isArray(j.preferences) ? j.preferences : []);
    } catch (e: any) {
      setError(e?.message || "偏好加载失败");
    }
  };

  // 首次加载 (服务端已传 initialRows 时跳过, 直接用 SSR 数据)
  useEffect(() => {
    if (initialRows !== undefined) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch(`/api/advisor/candidates/${candidateId}/preferences`);
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
        if (!cancelled) setRows(Array.isArray(j.preferences) ? j.preferences : []);
      } catch (e: any) {
        if (!cancelled) setError(e?.message || "偏好加载失败");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [candidateId]);

  // 从沟通记录里提取偏好建议 (只读, 不写库)
  const handleExtract = async () => {
    setError(null);
    setNotice(null);
    setSuggestions([]);
    setPicked({});
    setSuggesting(true);
    try {
      const r = await fetch(`/api/advisor/candidates/${candidateId}/preference-suggest`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
      const used = Number(j.usedCommunications) || 0;
      const list: CandidatePreferenceSuggestion[] = Array.isArray(j.suggestions) ? j.suggestions : [];
      setSuggestions(list);
      if (used === 0) {
        setNotice("暂无沟通记录, 无法提取偏好 · 请先与候选人沟通并录入沟通记录");
      } else if (!list.length) {
        setNotice(`已参考 ${used} 条沟通记录, 但没有提取到明确的偏好, 可手动补充`);
      }
    } catch (e: any) {
      setError(e?.message || "偏好提取失败");
    } finally {
      setSuggesting(false);
    }
  };

  // 采纳勾选的建议 → 落库 → 刷新列表
  const handleAdopt = async () => {
    const chosen = suggestions.filter((s) => picked[s.dimension] && s.value);
    if (!chosen.length) {
      setNotice("请先勾选要采纳的建议");
      return;
    }
    setAdopting(true);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/candidates/${candidateId}/preferences`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          preferences: chosen.map((s) => ({
            dimension: s.dimension,
            value: s.value,
            confidence: s.confidence,
            evidence: s.evidence || undefined,
            sourceCommunicationId: s.sourceCommunicationId || undefined,
            source: "ai",
          })),
        }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
      const rejectedCount = Array.isArray(j.rejected) ? j.rejected.length : 0;
      setNotice(
        `已采纳 ${Number(j.written) || chosen.length} 条偏好` +
          (rejectedCount ? `, 另有 ${rejectedCount} 条未通过校验被丢弃` : ""),
      );
      setSuggestions([]);
      setPicked({});
      await reload();
    } catch (e: any) {
      setError(e?.message || "采纳失败");
    } finally {
      setAdopting(false);
    }
  };

  // 删某一条 (按维度删, 后端 deleteMany)
  const handleDelete = async (dimension: string) => {
    setBusyDimension(dimension);
    setError(null);
    try {
      const r = await fetch(
        `/api/advisor/candidates/${candidateId}/preferences?dimension=${encodeURIComponent(dimension)}`,
        { method: "DELETE" },
      );
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
      await reload();
    } catch (e: any) {
      setError(e?.message || "删除失败");
    } finally {
      setBusyDimension(null);
    }
  };

  const header = (
    <div className="dsc-prefs-head">
      <h3 className="dsc-prefs-title">候选人偏好</h3>
      <span className="dsc-prefs-count">
        {rows.length} 项
      </span>
      <span className="dsc-prefs-note">
        来自沟通记录的诉求, 用于判断与岗位是否合拍
      </span>
      <span className="dsc-grow" />
      <Button
        variant="default"
        size="sm"
        icon={<Icon name="sparkles" size={14} />}
        loading={suggesting}
        onClick={handleExtract}
      >
        提取偏好
      </Button>
    </div>
  );

  const body = (
    <>
      {error && (
        <div className="pg-notice pg-notice--danger dsc-notice-mb">
          <Icon name="x-circle" size={14} />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="dsc-mb12">
          <Banner tone="info">{notice}</Banner>
        </div>
      )}

      {loading ? (
        <div className="pg-muted">加载中...</div>
      ) : rows.length === 0 ? (
        <div className="pg-empty-dashed">
          还没有记录候选人偏好 · 可点右侧「提取偏好」从沟通记录里提取, 或手动补充
        </div>
      ) : (
        <div className="pg-stack">
          {rows.map((p) => (
            <div key={p.id || p.dimension} className="pg-item-card">
              <div className="pg-row">
                <span className="pg-strong">{p.label || p.dimension}</span>
                <Tag tone={p.source === "manual" ? "neutral" : "accent"} size="sm">
                  {p.source === "manual" ? "顾问手填" : "AI 建议"}
                </Tag>
                <span className="pg-muted">
                  置信度 {(Number(p.confidence) * 100).toFixed(0)}%
                </span>
                <span className="pg-grow" />
                <Button
                  variant="ghost"
                  size="sm"
                  className="pg-btn-danger"
                  icon={<Icon name="trash" size={13} />}
                  loading={busyDimension === p.dimension}
                  onClick={() => handleDelete(p.dimension)}
                  aria-label={`删除偏好 ${p.label || p.dimension}`}
                >
                  删除
                </Button>
              </div>
              <div className="dsc-pref-value">
                {p.value}
              </div>
              {p.evidence && (
                <div className="pg-muted">依据: {p.evidence}</div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* AI 建议区: 勾选后点「采纳」才落库 */}
      {suggestions.length > 0 && (
        <div className="pg-item-card dsc-suggest-card">
          <div className="pg-row">
            <span className="pg-strong">AI 建议</span>
            <span className="pg-muted">勾选要采纳的项, 确认后落库</span>
            <span className="pg-grow" />
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setSuggestions([]);
                setPicked({});
              }}
              disabled={adopting}
            >
              关闭
            </Button>
            <Button variant="primary" size="sm" loading={adopting} onClick={handleAdopt}>
              采纳
            </Button>
          </div>
          {suggestions.map((s) => (
            <label key={s.dimension} className="pg-check dsc-check">
              <input
                type="checkbox"
                className="pg-check__input"
                checked={Boolean(picked[s.dimension])}
                onChange={(e) => setPicked({ ...picked, [s.dimension]: e.target.checked })}
              />
              <span className="pg-grow">
                <span className="pg-row">
                  <span className="pg-strong">{s.label || s.dimension}</span>
                  <Tag tone={Number(s.confidence) >= 0.6 ? "accent" : "warn"} size="sm">
                    置信度 {(Number(s.confidence) * 100).toFixed(0)}%
                  </Tag>
                </span>
                <span className="dsc-suggest-value">{s.value}</span>
                {s.evidence && <span className="pg-muted">依据: {s.evidence}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
    </>
  );

  if (embedded) {
    return (
      <div className="dsc-embedded">
        {header}
        {body}
      </div>
    );
  }

  return (
    <div className="ds-card h-fade-up dsc-prefs-card">
      <div className="ds-card__bd">
        {header}
        {body}
      </div>
    </div>
  );
}
