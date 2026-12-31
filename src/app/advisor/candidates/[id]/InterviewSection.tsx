"use client";

// AI Hunter · 候选人面试 Section
// 嵌入 /advisor/candidates/[id] 页面"完整简历"上方
// 展示候选人所有项目的多轮面试 (初试/复试/终试/HR面), 含面试官反馈+评分+推荐
//
// 风格: 0 emoji, 面试状态用语义色 Tag 标识, 单一强调色 + 中性灰

import { useState } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Button,
  Card,
  CardBody,
  EmptyState,
  Section,
  Tag,
  type TagTone,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

// 推荐结论 → 语义色调 (深字 + 浅底)
const RECOMMENDATION_META: Record<string, { tone: TagTone; label: string }> = {
  "strong-yes": { tone: "ok", label: "强烈推荐" },
  yes: { tone: "ok", label: "推荐" },
  maybe: { tone: "warn", label: "待定" },
  declined: { tone: "warn", label: "候选人放弃" },
  no: { tone: "danger", label: "不推荐" },
  "strong-no": { tone: "danger", label: "强烈不推荐" },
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

// 录结果弹窗用: 面试状态选项
const STATUS_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "scheduled", label: "已约" },
  { value: "completed", label: "已完成" },
  { value: "no-show", label: "未到" },
  { value: "cancelled", label: "已取消" },
];

// 录结果弹窗用: 面试结论选项 (与 RECOMMENDATION_META 一致)
const RECOMMENDATION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "strong-yes", label: "强烈推荐" },
  { value: "yes", label: "推荐" },
  { value: "maybe", label: "待定" },
  { value: "declined", label: "候选人放弃" },
  { value: "no", label: "不推荐" },
  { value: "strong-no", label: "强烈不推荐" },
];

export interface Interview {
  id: string;
  projectCandidateId: string;
  projectId?: string;
  projectTitle?: string;
  candidateStage?: string;
  round: number;
  type: string;
  scheduledAt: string;
  durationMin: number;
  location?: string;
  interviewerIds: string[];
  // 2026-12-22 品聘借鉴: 面试官姓名文本 (自由文本, 可能为空)
  interviewerNames?: string | null;
  feedback?: string;
  score?: number;
  recommendation?: string;
  dimensions: Record<string, number>;
  status: string;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function InterviewSection({
  candidateId,
  initialInterviews,
  id = "section-interview",
  ariaLabel = "面试",
}: {
  candidateId: string;
  /** 服务端预取的面试列表 (默认展开, 不再需要先点开才加载) */
  initialInterviews?: Interview[];
  id?: string;
  ariaLabel?: string;
}) {
  const router = useRouter();
  const [list, setList] = useState<Interview[]>(initialInterviews ?? []);
  const [loading, setLoading] = useState(false);
  const loaded = initialInterviews !== undefined;
  const [error, setError] = useState<string | null>(null);

  // 2026-12-25 「录结果」弹窗
  const [editing, setEditing] = useState<Interview | null>(null);
  const [form, setForm] = useState<{ status: string; recommendation: string; score: string; feedback: string }>({
    status: "completed",
    recommendation: "",
    score: "",
    feedback: "",
  });
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  // 2026-12-31: 删除面试 (按钮放每张面试卡片上, 调既有 DELETE 接口)
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const openResultModal = (iv: Interview) => {
    setEditing(iv);
    setForm({
      status: iv.status || "scheduled",
      recommendation: iv.recommendation || "",
      score: iv.score !== undefined && iv.score !== null ? String(iv.score) : "",
      feedback: iv.feedback || "",
    });
    setModalError(null);
  };

  const submitResult = async () => {
    if (!editing) return;
    setSaving(true);
    setModalError(null);
    try {
      const payload: Record<string, any> = {
        status: form.status,
        recommendation: form.recommendation,
        feedback: form.feedback,
      };
      if (form.score.trim() !== "") {
        const n = Number(form.score);
        if (!Number.isFinite(n) || n < 0 || n > 100) {
          throw new Error("评分需为 0-100 的数字");
        }
        payload.score = n;
      }
      const r = await fetch("/api/admin/candidates/" + candidateId + "/interviews/" + editing.id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) throw new Error(j?.message || j?.error || "HTTP " + r.status);
      setEditing(null);
      await fetchList();
      router.refresh();
    } catch (e: any) {
      setModalError(e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  // 2026-12-31: 删除面试记录 (二次确认 → DELETE /api/admin/candidates/[id]/interviews/[ivId])
  //   只删这条面试记录, 不改候选人阶段 / 项目阶段 (接口本身也不动)
  const handleDelete = async (iv: Interview) => {
    const label = `第 ${iv.round} 轮 ${TYPE_LABEL[iv.type] || iv.type}（${formatDate(iv.scheduledAt)}）`;
    if (typeof window !== "undefined" && !window.confirm(`确定删除面试「${label}」？删除后不可恢复。`)) return;
    setDeletingId(iv.id);
    setError(null);
    setNotice(null);
    try {
      const r = await fetch(`/api/admin/candidates/${candidateId}/interviews/${iv.id}`, {
        method: "DELETE",
        credentials: "same-origin",
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) throw new Error(j?.message || j?.error || `HTTP ${r.status}`);
      setList((prev) => prev.filter((x) => x.id !== iv.id));
      setNotice(`已删除面试：${label}`);
      await fetchList();
      router.refresh();
    } catch (e: any) {
      setError(`删除失败: ${e?.message || "未知错误"}`);
    } finally {
      setDeletingId(null);
    }
  };

  const fetchList = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/admin/candidates/${candidateId}/interviews`, { credentials: "same-origin" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.message || `HTTP ${r.status}`);
      setList(j.interviews || []);
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
    <Section
      id={id}
      ariaLabel={ariaLabel}
      title="面试"
      description={loaded && list.length > 0 ? `共 ${list.length} 轮` : undefined}
      actions={
        <div className="ivs-actions">
          <Button
            variant="default"
            size="sm"
            onClick={fetchList}
            disabled={loading}
          >
            {loading ? "刷新中..." : "刷新面试"}
          </Button>
          <Link
            href={`/interview/new?candidateId=${encodeURIComponent(candidateId)}`}
            className="ds-btn ds-btn--primary ds-btn--sm"
          >
            新增面试
          </Link>
        </div>
      }
    >
      {error && (
        <div className="pg-notice pg-notice--danger">
          <Icon name="x-circle" size={14} />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div className="pg-notice pg-notice--ok" role="status">
          <span>{notice}</span>
        </div>
      )}

      {loaded && (
        <Card>
          <CardBody>
            {list.length === 0 ? (
              <EmptyState
                icon={<Icon name="calendar" size={24} />}
                title="暂无面试记录"
                description="候选人需加入项目后才会有面试"
              />
            ) : (
              <div className="pg-stack pg-stack--tight">
                {list.map((iv) => {
                  const recMeta = iv.recommendation ? RECOMMENDATION_META[iv.recommendation] : null;
                  const stMeta = STATUS_META[iv.status] || STATUS_META.scheduled;
                  return (
                    <div key={iv.id} className="pg-iv__item pg-iv__item--card">
                      <div className="pg-iv__hd">
                        <div className="pg-row">
                          <span className="pg-strong">
                            第 {iv.round} 轮 · {TYPE_LABEL[iv.type] || iv.type}
                          </span>
                          <span className="pg-muted">{formatDate(iv.scheduledAt)}</span>
                          {iv.projectTitle && (
                            <Tag tone="neutral" size="sm">{iv.projectTitle}</Tag>
                          )}
                        </div>
                        <div className="pg-row">
                          {iv.score !== undefined && iv.score !== null && (
                            <span className="pg-strong">{iv.score} 分</span>
                          )}
                          {recMeta && (
                            <Tag tone={recMeta.tone} size="sm">{recMeta.label}</Tag>
                          )}
                          <Tag tone={stMeta.tone} size="sm">{stMeta.label}</Tag>
                          <Button variant="default" size="sm" onClick={() => openResultModal(iv)}>
                            录结果
                          </Button>
                          {iv.projectId && (
                            <Link
                              href={"/interview/new?candidateId=" + encodeURIComponent(candidateId) + "&projectId=" + encodeURIComponent(iv.projectId) + "&round=" + (iv.round + 1)}
                              className="ds-btn ds-btn--default ds-btn--sm"
                            >
                              下一轮
                            </Link>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleDelete(iv)}
                            disabled={deletingId === iv.id}
                            title="删除这条面试记录（不可恢复）"
                          >
                            {deletingId === iv.id ? "删除中..." : "删除"}
                          </Button>
                        </div>
                      </div>
                      {iv.feedback && (
                        <div className="pg-sub pg-mt-2">{iv.feedback}</div>
                      )}
                      {iv.interviewerNames && (
                        <div className="pg-muted pg-mt-2">面试官：{iv.interviewerNames}</div>
                      )}
                      {iv.location && (
                        <div className="pg-muted pg-mt-2 pg-icon-text">
                          <Icon name="pin" size={12} />
                          <span>{iv.location}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </CardBody>
        </Card>
      )}
    </Section>

    {/* 2026-12-25 录结果弹窗 (createPortal 挂 body, 沿用 pg-modal) */}
    {editing && typeof document !== "undefined" && createPortal(
      <div className="pg-modal" onClick={() => !saving && setEditing(null)}>
        <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
          <div className="pg-modal__hd">
            <h3 className="pg-modal__title">
              录结果 · 第 {editing.round} 轮 {TYPE_LABEL[editing.type] || editing.type}
            </h3>
            <Button variant="ghost" size="sm" onClick={() => !saving && setEditing(null)}>
              关闭
            </Button>
          </div>
          <div className="pg-modal__bd">
            <div className="ds-field">
              <label className="ds-field__label" htmlFor="iv-status">面试状态</label>
              <select
                id="iv-status"
                className="ds-field__control"
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value })}
                disabled={saving}
              >
                {STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div className="ds-field">
              <label className="ds-field__label" htmlFor="iv-recommendation">面试结论</label>
              <select
                id="iv-recommendation"
                className="ds-field__control"
                value={form.recommendation}
                onChange={(e) => setForm({ ...form, recommendation: e.target.value })}
                disabled={saving}
              >
                <option value="">未填写</option>
                {RECOMMENDATION_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div className="ds-field">
              <label className="ds-field__label" htmlFor="iv-score">评分 (0-100)</label>
              <input
                id="iv-score"
                className="ds-field__control"
                type="number"
                min={0}
                max={100}
                value={form.score}
                onChange={(e) => setForm({ ...form, score: e.target.value })}
                disabled={saving}
              />
            </div>
            <div className="ds-field">
              <label className="ds-field__label" htmlFor="iv-feedback">面试反馈</label>
              <textarea
                id="iv-feedback"
                className="ds-field__control"
                rows={4}
                value={form.feedback}
                onChange={(e) => setForm({ ...form, feedback: e.target.value })}
                disabled={saving}
              />
            </div>
            {modalError && (
              <div className="pg-notice pg-notice--danger">
                <Icon name="x-circle" size={14} />
                <span>{modalError}</span>
              </div>
            )}
          </div>
          <div className="pg-modal__ft">
            <Button variant="default" onClick={() => setEditing(null)} disabled={saving}>取消</Button>
            <Button variant="primary" onClick={submitResult} disabled={saving} loading={saving}>
              保存结果
            </Button>
          </div>
        </div>
      </div>,
      document.body
    )}
    </>
  );
}
