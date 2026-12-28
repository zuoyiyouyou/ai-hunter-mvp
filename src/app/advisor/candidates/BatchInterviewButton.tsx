"use client";

// AI Hunter · 批量排面试按钮 (T2.2 飞书做深 - D1 #9 v2.1 升级)
// Client component,挂在 /advisor/candidates 页面,用于"一次给 N 个候选人批量创建飞书日历"
//
// 流程:
//   1) 用户在候选人列表勾选 N 个 (本组件只展示 UI, 不改父级)
//   2) 选时间 (startTime / endTime) + 选项目
//   3) 提交 → POST /api/calendar/batch
//   4) 显示结果 (success/failed/eventId/错误)
//
// 设计:
//   - 浮层 + 模态对话框, 跟现有 AI Hunter UI 风格保持一致
//   - 缺 scope 时返 friendly error (前端展示 actionUrl + steps)
//   - 不依赖任何外部组件库 (零新增依赖)

import { useEffect, useState } from "react";
import { openNativePicker } from "@/lib/datetime-picker";
import { Button } from "@/components/ds";

interface CandidateItem {
  id: string;
  name: string;
  title: string;
  currentCompany: string;
  position?: string;
}

interface ProjectItem {
  id: string;
  title: string;
  client?: string;
}

interface BatchEventResult {
  candidateId: string;
  candidateName: string;
  eventId?: string;
  eventUrl?: string;
  status: "created" | "scope_missing" | "failed" | "skipped";
  error?: string;
  errorMessage?: string;
}

interface BatchResult {
  total: number;
  success: number;
  failed: number;
  events: BatchEventResult[];
  projectId: string;
  projectTitle?: string;
  durationMs: number;
}

interface Props {
  candidates: CandidateItem[];
  projects: ProjectItem[];
}

export default function BatchInterviewButton({ candidates, projects }: Props) {
  const [open, setOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [projectId, setProjectId] = useState<string>(projects[0]?.id || "");
  const [position, setPosition] = useState<string>("");
  const [location, setLocation] = useState<string>("");
  // 默认时间: 明天 14:00-15:00
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(14, 0, 0, 0);
  const tomorrowEnd = new Date(tomorrow);
  tomorrowEnd.setHours(15, 0, 0, 0);
  const [startTime, setStartTime] = useState<string>(toLocalInput(tomorrow));
  const [endTime, setEndTime] = useState<string>(toLocalInput(tomorrowEnd));
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toLocalInput(d: Date): string {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function toggle(id: string) {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  }

  function selectAll() {
    if (selectedIds.size === candidates.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(candidates.map((c) => c.id)));
    }
  }

  async function handleSubmit() {
    if (selectedIds.size === 0) {
      setError("请至少选择 1 个候选人");
      return;
    }
    if (!projectId) {
      setError("请选择项目");
      return;
    }
    if (!startTime || !endTime) {
      setError("请填写时间");
      return;
    }

    setSubmitting(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch("/api/calendar/batch", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          // 2026-11-26 越权收口: 去掉硬编码 "x-user-id: u-9" — 明文 header 可任意伪造,
          //   服务端改为按 HMAC session token 判定 admin 身份 (浏览器已带 cookie)
        },
        body: JSON.stringify({
          projectId,
          candidateIds: Array.from(selectedIds),
          startTime: new Date(startTime).toISOString(),
          endTime: new Date(endTime).toISOString(),
          position: position || undefined,
          location: location || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || data.error || `HTTP ${res.status}`);
      } else {
        setResult(data);
      }
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setSubmitting(false);
    }
  }

  function handleClose() {
    setOpen(false);
    setResult(null);
    setError(null);
  }

  // Esc 关闭浮层
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  return (
    <>
      <Button
        variant="primary"
        onClick={() => setOpen(true)}
        title="批量排面试"
      >
        批量排面试
      </Button>

      {open && (
        <div
          className="cand-batchiv-mask"
          onClick={handleClose}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="批量排面试"
            className="cand-batchiv-dialog"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="cand-batchiv-hd">
              <h2 className="cand-batchiv-title">批量排面试</h2>
              <button onClick={handleClose} aria-label="关闭" className="cand-batchiv-close">×</button>
            </div>

            <div className="cand-batchiv-desc">
              一次为多位候选人创建飞书日历事件
            </div>

            {!result && (
              <>
                {/* 项目选择 */}
                <div className="cand-batchiv-field">
                  <label className="cand-batchiv-label">
                    项目
                  </label>
                  <select
                    value={projectId}
                    onChange={(e) => setProjectId(e.target.value)}
                    className="cand-batchiv-input cand-batchiv-select"
                  >
                    {projects.length === 0 && <option value="">(暂无项目)</option>}
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title} {p.client ? `(${p.client})` : ""}
                      </option>
                    ))}
                  </select>
                </div>

                {/* 岗位 / 地点 */}
                <div className="cand-batchiv-grid">
                  <div>
                    <label className="cand-batchiv-label">岗位</label>
                    <input
                      type="text"
                      value={position}
                      onChange={(e) => setPosition(e.target.value)}
                      placeholder="如 AI 架构师 P7"
                      className="cand-batchiv-input"
                    />
                  </div>
                  <div>
                    <label className="cand-batchiv-label">地点</label>
                    <input
                      type="text"
                      value={location}
                      onChange={(e) => setLocation(e.target.value)}
                      placeholder="如 视频会议 / 上海办公室"
                      className="cand-batchiv-input"
                    />
                  </div>
                </div>

                {/* 时间 */}
                <div className="cand-batchiv-grid">
                  <div>
                    <label className="cand-batchiv-label">开始时间（点输入框选择）</label>
                    <input
                      type="datetime-local"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="cand-batchiv-input"
                      onClick={(e) => openNativePicker(e.currentTarget)}
                    />
                  </div>
                  <div>
                    <label className="cand-batchiv-label">结束时间（点输入框选择）</label>
                    <input
                      type="datetime-local"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="cand-batchiv-input"
                      onClick={(e) => openNativePicker(e.currentTarget)}
                    />
                  </div>
                </div>

                {/* 候选人选择 */}
                <div className="cand-batchiv-field">
                  <div className="cand-batchiv-cand-hd">
                    <label className="cand-batchiv-cand-count">
                      候选人 ({selectedIds.size} / {candidates.length} 已选)
                    </label>
                    <button
                      type="button"
                      onClick={selectAll}
                      className="cand-batchiv-mini-btn"
                    >
                      {selectedIds.size === candidates.length ? "全不选" : "全选"}
                    </button>
                  </div>
                  <div
                    className="cand-batchiv-list"
                  >
                    {candidates.map((c) => (
                      <label
                        key={c.id}
                        className="cand-batchiv-item"
                        style={{ background: selectedIds.has(c.id) ? "var(--ds-accent-soft)" : "transparent" }}
                      >
                        <input
                          type="checkbox"
                          checked={selectedIds.has(c.id)}
                          onChange={() => toggle(c.id)}
                        />
                        <span className="cand-batchiv-flex">
                          <b>{c.name}</b>
                          <span className="cand-batchiv-sub">
                            {c.title} · {c.currentCompany}
                            {c.position ? ` · ${c.position}` : ""}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                {error && (
                  <div
                    className="cand-batchiv-error"
                  >
                    {error}
                  </div>
                )}

                {/* 操作按钮 */}
                <div className="cand-batchiv-actions">
                  <button
                    onClick={handleClose}
                    className="cand-batchiv-btn-cancel"
                  >
                    取消
                  </button>
                  <Button
                    variant="primary"
                    onClick={handleSubmit}
                    disabled={submitting || selectedIds.size === 0}
                    className="cand-batchiv-btn-submit"
                    style={{
                      opacity: submitting || selectedIds.size === 0 ? 0.5 : 1,
                    }}
                  >
                    {submitting ? "提交中..." : `提交 (${selectedIds.size} 个候选人)`}
                  </Button>
                </div>
              </>
            )}

            {/* 结果展示 */}
            {result && (
              <div>
                <div
                  className="cand-batchiv-result"
                  style={{
                    background: result.success > 0 ? "var(--ds-ok-soft)" : "var(--ds-danger-soft)",
                  }}
                >
                  <div className="cand-batchiv-result-title">
                    {result.success > 0 ? "批量创建完成" : "创建失败"}
                  </div>
                  <div className="cand-batchiv-fs4">
                    项目: <b>{result.projectTitle || result.projectId}</b>
                  </div>
                  <div className="cand-batchiv-result-summary">
                    成功 <b className="cand-batchiv-ok">{result.success}</b> ·{" "}
                    失败 <b className="cand-batchiv-danger">{result.failed}</b> / 总 {result.total}
                  </div>
                </div>

                {result.events.length > 0 && (
                  <div
                    className="cand-batchiv-events"
                  >
                    {result.events.map((e) => {
                      const tone =
                        e.status === "created"
                          ? "var(--ds-ok-ink)"
                          : e.status === "scope_missing"
                          ? "var(--ds-warn-ink)"
                          : "var(--ds-danger-ink)";
                      const label =
                        e.status === "created"
                          ? "已创建"
                          : e.status === "scope_missing"
                          ? "缺 scope"
                          : e.status === "skipped"
                          ? "跳过"
                          : "失败";
                      return (
                        <div
                          key={e.candidateId}
                          className="cand-batchiv-event"
                        >
                          <div className="cand-batchiv-flex">
                            <b>{e.candidateName}</b>
                            {e.eventId && (
                              <span className="cand-batchiv-event-id">
                                {e.eventId}
                              </span>
                            )}
                            {e.errorMessage && (
                              <div className="cand-batchiv-event-err">
                                {e.errorMessage}
                              </div>
                            )}
                          </div>
                          <span className="cand-batchiv-event-status" style={{ color: tone }}>{label}</span>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="cand-batchiv-actions-end">
                  <Button
                    variant="primary"
                    onClick={handleClose}
                    className="cand-batchiv-btn-done"
                  >
                    完成
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
