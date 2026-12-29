"use client";

// AI Hunter · 候选人悬浮预览面板 (2026-12-29, 品聘借鉴)
//
// 品聘里鼠标移到候选人姓名上，不用点击就从右侧滑出这个人的详情面板：
//   - 悬停触发：包住候选人姓名链接；鼠标移入后约 120ms 从右侧滑出面板，触屏不触发。
//   - 常驻不自动关：鼠标移开面板/姓名也不关（与品聘一致），点面板「关闭」或按 Esc 才关。
//   - 切换候选人：悬停另一位候选人时，面板内容直接换成那个人（同一时刻只开一个面板）。
//   - 面板形态：固定右侧、整屏高、默认约 55% 视口宽；左边缘可拖拽调宽。
//   - 内容：顶部姓名/状态/职位；页签「简历概要 / 参与项目 / 沟通记录」；数据来自
//     GET /api/candidates/[id]/hover（精简字段，不含简历原文），按 id 模块级缓存。
//   - 点姓名链接仍是正常跳转详情页；面板底部/头部提供「查看完整详情」入口。
//   - 定位/宽度不写内联 style 字面量：宽度通过 CSS 变量 --ch-width 由拖拽逻辑写入。

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Tag } from "@/components/ds";
import type { TagTone } from "@/components/ds";

export interface CandidatePreviewData {
  id: string;
  name: string;
  gender: string | null;
  age: number | null;
  phone: string | null;
  email: string | null;
  location: string | null;
  currentCompany: string | null;
  currentPosition: string | null;
  currentLevel: string | null;
  currentSalary: number | null;
  expectedSalary: number | null;
  totalWorkYears: number | null;
  status: string | null;
  statusLabel: string | null;
  candidateType: string | null;
  tags: string[];
  skills: string[];
  ownerName: string | null;
  education: { school: string; major: string; degree: string; schoolTier: string } | null;
  work: Array<{ company: string; position: string; period: string; isCurrent: boolean }>;
  projects: Array<{ id: string; title: string; clientName: string; stage: string; stageLabel: string }>;
  communications: Array<{ type: string; typeLabel: string; subject: string; snippet: string; occurredAt: string | null }>;
  lastContact: string | null;
  commCount: number;
  reportCount: number;
}

type TabKey = "resume" | "projects" | "comms";

const OPEN_DELAY_MS = 120;
const MIN_WIDTH = 380;
const MAX_WIDTH = 1100;
const CACHE_LIMIT = 120;
const RESIZE_STEP_EDGE = 80;

const STATUS_TONE: Record<string, TagTone> = {
  active: "ok",
  passive: "info",
  interviewing: "accent",
  offered: "warn",
  placed: "ok",
  archived: "neutral",
};

const cache = new Map<string, CandidatePreviewData>();
const inflight = new Map<string, Promise<CandidatePreviewData | null>>();

/** 同一时刻只开一个面板：记录当前打开面板的关闭函数 */
let activeCloser: (() => void) | null = null;

function loadPreview(id: string): Promise<CandidatePreviewData | null> {
  const hit = cache.get(id);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(id);
  if (pending) return pending;
  const req = fetch(`/api/candidates/${encodeURIComponent(id)}/hover`, { credentials: "same-origin" })
    .then(async (r) => {
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok || !j?.candidate) return null;
      const data = j.candidate as CandidatePreviewData;
      cache.set(id, data);
      if (cache.size > CACHE_LIMIT) {
        const first = cache.keys().next().value;
        if (first) cache.delete(first);
      }
      return data;
    })
    .catch(() => null)
    .finally(() => {
      inflight.delete(id);
    });
  inflight.set(id, req);
  return req;
}

function fmtSalary(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v}W`;
}

function fmtWorkYears(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return `${v} 年`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
}

function fmtLastContact(iso: string | null): string {
  if (!iso) return "暂无沟通记录";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "暂无沟通记录";
  const days = Math.floor((Date.now() - t) / 86400000);
  const dateStr = fmtDate(iso);
  if (days <= 0) return `今天（${dateStr}）`;
  return `${days} 天前（${dateStr}）`;
}

function fmtEdu(edu: CandidatePreviewData["education"]): string {
  if (!edu) return "—";
  const parts = [edu.degree, edu.school].filter(Boolean);
  if (parts.length === 0) return "—";
  return edu.major ? `${parts.join(" · ")}（${edu.major}）` : parts.join(" · ");
}

export function CandidatePreviewPanel({
  candidateId,
  name,
  children,
}: {
  candidateId: string;
  /** 面板数据加载完成前用于 aria-label / 加载失败兜底 */
  name?: string;
  children: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resizeStart = useRef<{ x: number; width: number } | null>(null);

  const [open, setOpen] = useState(false);
  const [data, setData] = useState<CandidatePreviewData | null>(() => cache.get(candidateId) || null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<TabKey>("resume");

  const closeRef = useRef<() => void>(() => {});

  const close = useCallback(() => {
    setOpen(false);
    if (activeCloser === closeRef.current) activeCloser = null;
  }, []);
  closeRef.current = close;

  const doOpen = useCallback(() => {
    // 先关掉别的面板（同一时刻只开一个，悬停另一位候选人即切换）
    if (activeCloser && activeCloser !== closeRef.current) {
      try {
        activeCloser();
      } catch {
        // ignore
      }
    }
    activeCloser = closeRef.current;
    setOpen(true);
    if (cache.has(candidateId)) {
      setData(cache.get(candidateId) || null);
      setFailed(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    loadPreview(candidateId).then((d) => {
      if (d) {
        setData(d);
        setFailed(false);
      } else {
        setFailed(true);
      }
      setLoading(false);
    });
  }, [candidateId]);

  const clearShow = useCallback(() => {
    if (showTimer.current) {
      clearTimeout(showTimer.current);
      showTimer.current = null;
    }
  }, []);

  const scheduleOpen = useCallback(
    (pointerType?: string) => {
      if (pointerType === "touch") return;
      if (showTimer.current) return;
      showTimer.current = setTimeout(() => {
        showTimer.current = null;
        doOpen();
      }, OPEN_DELAY_MS);
    },
    [doOpen],
  );

  // 候选人的 id 变了（列表刷新等情况）：同步已缓存的 data
  useEffect(() => {
    const hit = cache.get(candidateId) || null;
    setData(hit);
    setFailed(false);
    setLoading(false);
  }, [candidateId]);

  // 卸载：清定时器 + 若自己是当前面板则释放占位
  useEffect(() => {
    return () => {
      if (showTimer.current) clearTimeout(showTimer.current);
      if (activeCloser === closeRef.current) activeCloser = null;
    };
  }, []);

  // 打开时：Esc 关闭
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  // 拖拽左边缘调整面板宽度（写 CSS 变量 --ch-width）
  const onResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    if (!panel) return;
    e.preventDefault();
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    resizeStart.current = { x: e.clientX, width: panel.offsetWidth };
  };
  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current;
    const start = resizeStart.current;
    if (!panel || !start) return;
    const maxW = Math.min(window.innerWidth - RESIZE_STEP_EDGE, MAX_WIDTH);
    const w = Math.max(MIN_WIDTH, Math.min(maxW, start.width - (e.clientX - start.x)));
    panel.style.setProperty("--ch-width", `${Math.round(w)}px`);
  };
  const onResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    resizeStart.current = null;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  };

  const label = data?.name || name || "候选人";
  const titleLine = data
    ? [data.currentPosition, data.currentCompany, data.currentLevel].filter(Boolean).join(" · ")
    : "";
  const detailHref = `/advisor/candidates/${encodeURIComponent(candidateId)}`;

  const tabs: Array<{ key: TabKey; label: string; badge?: number }> = data
    ? [
        { key: "resume", label: "简历概要" },
        { key: "projects", label: "参与项目", badge: data.projects.length },
        { key: "comms", label: "沟通记录", badge: data.commCount },
      ]
    : [];

  const panel = open ? (
    createPortal(
      <aside ref={panelRef} className="cand-pv" role="dialog" aria-label={`${label} 详情预览`}>
        <div
          className="cand-pv__resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="拖拽调整面板宽度"
          onPointerDown={onResizeDown}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeUp}
          onPointerCancel={onResizeUp}
        />

        {failed && !data ? (
          <div className="cand-pv__state">
            暂时无法加载预览，
            <a href={detailHref} className="ai-link">
              打开详情页
            </a>
          </div>
        ) : loading && !data ? (
          <div className="cand-pv__state">加载中...</div>
        ) : data ? (
          <>
            <header className="cand-pv__head">
              <div className="cand-pv__head-main">
                <div className="cand-pv__name-row">
                  <span className="cand-pv__name">{data.name}</span>
                  {data.gender || data.age != null ? (
                    <span className="cand-pv__muted">
                      {[data.gender, data.age != null ? `${data.age} 岁` : ""].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                  {data.status ? (
                    <Tag tone={STATUS_TONE[data.status] || "neutral"} size="sm">
                      {data.statusLabel || data.status}
                    </Tag>
                  ) : null}
                </div>
                <div className="cand-pv__title">{titleLine || "—"}</div>
                <div className="cand-pv__meta-row">
                  <span className="cand-pv__muted">编号 {data.id}</span>
                  {data.ownerName ? <span className="cand-pv__muted">拥有者 {data.ownerName}</span> : null}
                  <span className="cand-pv__muted">最近联系 {fmtLastContact(data.lastContact)}</span>
                </div>
              </div>
              <div className="cand-pv__head-actions">
                <a href={detailHref} className="ds-btn ds-btn--default ds-btn--sm">
                  查看完整详情
                </a>
                <button type="button" className="ds-btn ds-btn--default ds-btn--sm" onClick={close}>
                  关闭
                </button>
              </div>
            </header>

            <nav className="cand-pv__tabs" role="tablist" aria-label="候选人详情页签">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  role="tab"
                  aria-selected={tab === t.key}
                  className={`cand-pv__tab${tab === t.key ? " cand-pv__tab--active" : ""}`}
                  onClick={() => setTab(t.key)}
                >
                  {t.label}
                  {typeof t.badge === "number" ? <span className="cand-pv__tab-badge">{t.badge}</span> : null}
                </button>
              ))}
            </nav>

            <div className="cand-pv__body">
              {tab === "resume" ? (
                <>
                  <div className="cand-pv__grid">
                    <div className="cand-pv__cell">
                      <span className="cand-pv__k">工作年限</span>
                      <span className="cand-pv__v">{fmtWorkYears(data.totalWorkYears)}</span>
                    </div>
                    <div className="cand-pv__cell">
                      <span className="cand-pv__k">所在地</span>
                      <span className="cand-pv__v">{data.location || "—"}</span>
                    </div>
                    <div className="cand-pv__cell cand-pv__cell--wide">
                      <span className="cand-pv__k">学历</span>
                      <span className="cand-pv__v">{fmtEdu(data.education)}</span>
                    </div>
                    <div className="cand-pv__cell">
                      <span className="cand-pv__k">当前薪资</span>
                      <span className="cand-pv__v">{fmtSalary(data.currentSalary)}</span>
                    </div>
                    <div className="cand-pv__cell">
                      <span className="cand-pv__k">期望薪资</span>
                      <span className="cand-pv__v">{fmtSalary(data.expectedSalary)}</span>
                    </div>
                    <div className="cand-pv__cell">
                      <span className="cand-pv__k">手机</span>
                      <span className="cand-pv__v">{data.phone || "—"}</span>
                    </div>
                    <div className="cand-pv__cell">
                      <span className="cand-pv__k">邮箱</span>
                      <span className="cand-pv__v">{data.email || "—"}</span>
                    </div>
                  </div>

                  <section className="cand-pv__section">
                    <div className="cand-pv__section-title">工作经历（{data.work.length}）</div>
                    {data.work.length === 0 ? (
                      <div className="cand-pv__empty">暂无工作经历</div>
                    ) : (
                      data.work.map((w, i) => (
                        <div key={i} className="cand-pv__work">
                          <div className="cand-pv__work-main">
                            {w.company}
                            {w.position ? ` · ${w.position}` : ""}
                          </div>
                          {w.period ? <div className="cand-pv__muted">{w.period}</div> : null}
                        </div>
                      ))
                    )}
                  </section>

                  {data.tags.length > 0 || data.skills.length > 0 ? (
                    <section className="cand-pv__section">
                      <div className="cand-pv__section-title">标签 / 技能</div>
                      <div className="cand-pv__chips">
                        {data.tags.map((t, i) => (
                          <Tag key={`tag-${i}`} tone="neutral" size="sm">{t}</Tag>
                        ))}
                        {data.skills.map((s, i) => (
                          <Tag key={`skill-${i}`} tone="info" size="sm">{s}</Tag>
                        ))}
                      </div>
                    </section>
                  ) : null}
                </>
              ) : null}

              {tab === "projects" ? (
                <section className="cand-pv__section">
                  {data.projects.length === 0 ? (
                    <div className="cand-pv__empty">暂无参与项目</div>
                  ) : (
                    data.projects.map((p, i) => (
                      <div key={`${p.id}-${i}`} className="cand-pv__row">
                        <div className="cand-pv__row-main">
                          <div className="cand-pv__work-main">
                            {p.title}
                            {p.clientName ? `（${p.clientName}）` : ""}
                          </div>
                        </div>
                        {p.stageLabel ? (
                          <Tag tone="info" size="sm">
                            {p.stageLabel}
                          </Tag>
                        ) : null}
                      </div>
                    ))
                  )}
                </section>
              ) : null}

              {tab === "comms" ? (
                <section className="cand-pv__section">
                  {data.communications.length === 0 ? (
                    <div className="cand-pv__empty">暂无沟通记录</div>
                  ) : (
                    data.communications.map((m, i) => (
                      <div key={i} className="cand-pv__comm">
                        <div className="cand-pv__comm-head">
                          <Tag tone="neutral" size="sm">{m.typeLabel || m.type || "沟通"}</Tag>
                          <span className="cand-pv__muted">{fmtDate(m.occurredAt)}</span>
                        </div>
                        {m.subject ? <div className="cand-pv__comm-subject">{m.subject}</div> : null}
                        {m.snippet ? <div className="cand-pv__comm-body">{m.snippet}</div> : null}
                      </div>
                    ))
                  )}
                </section>
              ) : null}
            </div>
          </>
        ) : null}
      </aside>,
      document.body,
    )
  ) : null;

  return (
    <span
      className="cand-pv-trigger"
      onPointerEnter={(e) => scheduleOpen(e.pointerType)}
      onPointerLeave={() => clearShow()}
      onFocus={() => {
        clearShow();
        doOpen();
      }}
    >
      {children}
      {panel}
    </span>
  );
}

export default CandidatePreviewPanel;
