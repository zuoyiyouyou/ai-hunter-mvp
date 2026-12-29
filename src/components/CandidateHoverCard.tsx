"use client";

// AI Hunter · 候选人悬浮预览卡 (2026-12-29, 品聘借鉴)
//
// 品聘里鼠标移到候选人上，不用点击就会浮出这个人的详情；这里做成可复用的悬浮卡：
//   - 包住触发元素（候选人列表的姓名链接等），鼠标停 ~260ms 后从 /api/candidates/[id]/hover
//     拉精简详情，浮层出现在触发元素右侧（放不下时放左侧 / 贴边），卡片可移入滚动、可点击。
//   - 鼠标移开触发元素 / 卡片后 160ms 关闭；按 Esc、页面滚动、窗口缩放时关闭。
//   - 同一候选人结果在模块级缓存（同一会话内再次悬浮不再请求）；触屏（pointerType=touch）不弹。
//   - 卡片 position: fixed，坐标通过 CSS 变量 --ch-top / --ch-left 写入（不用内联 style 字面量）。
//   - 点姓名链接仍是正常跳转详情页。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Tag } from "@/components/ds";
import type { TagTone } from "@/components/ds";
import { CANDIDATE_STATUS_LABEL } from "@/lib/labels";

export interface CandidateHoverData {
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
  candidateType: string | null;
  tags: string[];
  skills: string[];
  ownerName: string | null;
  education: { school: string; major: string; degree: string; schoolTier: string } | null;
  work: Array<{ company: string; position: string; period: string; isCurrent: boolean }>;
  projects: Array<{ id: string; title: string; clientName: string; stage: string; stageLabel: string }>;
  lastContact: string | null;
  commCount: number;
  reportCount: number;
}

const OPEN_DELAY_MS = 260;
const CLOSE_DELAY_MS = 160;
const CACHE_LIMIT = 120;

const STATUS_TONE: Record<string, TagTone> = {
  active: "ok",
  passive: "info",
  interviewing: "accent",
  offered: "warn",
  placed: "ok",
  archived: "neutral",
};

const cache = new Map<string, CandidateHoverData>();
const inflight = new Map<string, Promise<CandidateHoverData | null>>();

function loadHover(id: string): Promise<CandidateHoverData | null> {
  const hit = cache.get(id);
  if (hit) return Promise.resolve(hit);
  const pending = inflight.get(id);
  if (pending) return pending;
  const req = fetch(`/api/candidates/${encodeURIComponent(id)}/hover`, { credentials: "same-origin" })
    .then(async (r) => {
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok || !j?.candidate) return null;
      const data = j.candidate as CandidateHoverData;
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

function fmtLastContact(iso: string | null): string {
  if (!iso) return "暂无沟通记录";
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "暂无沟通记录";
  const days = Math.floor((Date.now() - t) / 86400000);
  const d = new Date(iso);
  const dateStr = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
  if (days <= 0) return `今天（${dateStr}）`;
  return `${days} 天前（${dateStr}）`;
}

function fmtEdu(edu: CandidateHoverData["education"]): string {
  if (!edu) return "—";
  const parts = [edu.degree, edu.school].filter(Boolean);
  if (parts.length === 0) return "—";
  return edu.major ? `${parts.join(" · ")}（${edu.major}）` : parts.join(" · ");
}

export function CandidateHoverCard({
  candidateId,
  name,
  children,
}: {
  candidateId: string;
  /** 卡片未加载完成时用于 aria-label / 加载失败兜底 */
  name?: string;
  children: React.ReactNode;
}) {
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<CandidateHoverData | null>(() => cache.get(candidateId) || null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const clearShow = useCallback(() => {
    if (showTimer.current) {
      clearTimeout(showTimer.current);
      showTimer.current = null;
    }
  }, []);

  const clearHide = useCallback(() => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  const doOpen = useCallback(() => {
    setOpen(true);
    if (cache.has(candidateId)) {
      setData(cache.get(candidateId) || null);
      setFailed(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setFailed(false);
    loadHover(candidateId).then((d) => {
      if (d) {
        setData(d);
        setFailed(false);
      } else {
        setFailed(true);
      }
      setLoading(false);
    });
  }, [candidateId]);

  const scheduleOpen = useCallback(
    (pointerType?: string) => {
      if (pointerType === "touch") return;
      clearHide();
      if (open || showTimer.current) return;
      showTimer.current = setTimeout(() => {
        showTimer.current = null;
        doOpen();
      }, OPEN_DELAY_MS);
    },
    [clearHide, doOpen, open],
  );

  const scheduleClose = useCallback(
    (delay: number = CLOSE_DELAY_MS) => {
      clearShow();
      clearHide();
      hideTimer.current = setTimeout(() => {
        hideTimer.current = null;
        setOpen(false);
      }, delay);
    },
    [clearHide, clearShow],
  );

  // 候选人的 id 变了 (列表刷新等情况): 同步已缓存的 data
  useEffect(() => {
    const hit = cache.get(candidateId) || null;
    setData(hit);
    setFailed(false);
    setLoading(false);
  }, [candidateId]);

  // 卸载清理
  useEffect(() => {
    return () => {
      clearShow();
      clearHide();
    };
  }, [clearHide, clearShow]);

  // 打开时: Esc 关闭 + 滚动关闭 (fixed 定位会跟内容错位)
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        clearShow();
        clearHide();
        setOpen(false);
      }
    };
    const onScroll = () => {
      clearHide();
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, clearHide, clearShow]);

  // 定位: 卡片放触发元素右侧, 放不下换左侧, 贴边夹在视口内; 坐标写 CSS 变量
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const anchor = anchorRef.current;
      const card = cardRef.current;
      if (!anchor || !card) return;
      const rect = anchor.getBoundingClientRect();
      const w = card.offsetWidth || 360;
      const h = card.offsetHeight || 300;
      const gap = 12;
      const margin = 12;
      let left = rect.right + gap;
      if (left + w > window.innerWidth - margin) left = rect.left - w - gap;
      if (left < margin) left = margin;
      if (left + w > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - w - margin);
      let top = rect.top - 6;
      if (top + h > window.innerHeight - margin) top = window.innerHeight - h - margin;
      if (top < margin) top = margin;
      card.style.setProperty("--ch-top", `${Math.round(top)}px`);
      card.style.setProperty("--ch-left", `${Math.round(left)}px`);
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, data, loading, failed]);

  const label = data?.name || name || "候选人";
  const eduLine = data ? fmtEdu(data.education) : "—";
  const titleLine = data
    ? [data.currentPosition, data.currentCompany, data.currentLevel].filter(Boolean).join(" · ")
    : "";

  const card = open ? (
    createPortal(
      <div
        ref={cardRef}
        className="cand-hover-card"
        role="dialog"
        aria-label={`${label} 候选人详情预览`}
        onPointerEnter={() => clearHide()}
        onPointerLeave={(e) => scheduleClose(e.pointerType === "touch" ? 0 : CLOSE_DELAY_MS)}
      >
        {loading && !data ? (
          <div className="cand-hover-card__loading">加载中...</div>
        ) : failed && !data ? (
          <div className="cand-hover-card__loading">
            暂时无法加载预览，
            <a href={`/advisor/candidates/${encodeURIComponent(candidateId)}`} className="ai-link">
              打开详情页
            </a>
          </div>
        ) : data ? (
          <>
            <div className="cand-hover-card__head">
              <div className="cand-hover-card__name-row">
                <span className="cand-hover-card__name">{data.name}</span>
                {(data.gender || data.age != null) ? (
                  <span className="cand-hover-card__muted">
                    {[data.gender, data.age != null ? `${data.age} 岁` : ""].filter(Boolean).join(" · ")}
                  </span>
                ) : null}
                {data.status ? (
                  <Tag tone={STATUS_TONE[data.status] || "neutral"} size="sm">
                    {CANDIDATE_STATUS_LABEL[data.status] || data.status}
                  </Tag>
                ) : null}
              </div>
              <div className="cand-hover-card__title">{titleLine || "—"}</div>
            </div>

            <div className="cand-hover-card__grid">
              <div className="cand-hover-card__cell">
                <span className="cand-hover-card__k">工作年限</span>
                <span className="cand-hover-card__v">{fmtWorkYears(data.totalWorkYears)}</span>
              </div>
              <div className="cand-hover-card__cell">
                <span className="cand-hover-card__k">所在地</span>
                <span className="cand-hover-card__v">{data.location || "—"}</span>
              </div>
              <div className="cand-hover-card__cell cand-hover-card__cell--wide">
                <span className="cand-hover-card__k">学历</span>
                <span className="cand-hover-card__v">{eduLine}</span>
              </div>
              <div className="cand-hover-card__cell">
                <span className="cand-hover-card__k">当前薪资</span>
                <span className="cand-hover-card__v">{fmtSalary(data.currentSalary)}</span>
              </div>
              <div className="cand-hover-card__cell">
                <span className="cand-hover-card__k">期望薪资</span>
                <span className="cand-hover-card__v">{fmtSalary(data.expectedSalary)}</span>
              </div>
            </div>

            {data.work.length > 0 ? (
              <div className="cand-hover-card__section">
                <div className="cand-hover-card__section-title">最近工作</div>
                {data.work.map((w, i) => (
                  <div key={i} className="cand-hover-card__work">
                    <span className="cand-hover-card__work-main">
                      {w.company}
                      {w.position ? ` · ${w.position}` : ""}
                    </span>
                    {w.period ? <span className="cand-hover-card__muted">{w.period}</span> : null}
                  </div>
                ))}
              </div>
            ) : null}

            {data.projects.length > 0 ? (
              <div className="cand-hover-card__section">
                <div className="cand-hover-card__section-title">在跟项目</div>
                {data.projects.map((p) => (
                  <div key={p.id} className="cand-hover-card__work">
                    <span className="cand-hover-card__work-main">
                      {p.title}
                      {p.clientName ? `（${p.clientName}）` : ""}
                    </span>
                    {p.stageLabel ? <span className="cand-hover-card__muted">{p.stageLabel}</span> : null}
                  </div>
                ))}
              </div>
            ) : null}

            {(data.tags.length > 0 || data.skills.length > 0) ? (
              <div className="cand-hover-card__section">
                <div className="cand-hover-card__section-title">标签 / 技能</div>
                <div className="cand-hover-card__chips">
                  {data.tags.slice(0, 8).map((t, i) => (
                    <Tag key={`tag-${i}`} tone="neutral" size="sm">{t}</Tag>
                  ))}
                  {data.skills.map((s, i) => (
                    <Tag key={`skill-${i}`} tone="info" size="sm">{s}</Tag>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="cand-hover-card__foot">
              <span className="cand-hover-card__muted">
                最近联系：{fmtLastContact(data.lastContact)} · 沟通 {data.commCount} 次
                {data.ownerName ? ` · 拥有者 ${data.ownerName}` : ""}
              </span>
              <a
                href={`/advisor/candidates/${encodeURIComponent(candidateId)}`}
                className="ai-link cand-hover-card__more"
                onClick={() => setOpen(false)}
              >
                查看完整详情 →
              </a>
            </div>
          </>
        ) : null}
      </div>,
      document.body,
    )
  ) : null;

  return (
    <span
      ref={anchorRef}
      className="cand-hover-anchor"
      onPointerEnter={(e) => scheduleOpen(e.pointerType)}
      onPointerLeave={(e) => scheduleClose(e.pointerType === "touch" ? 0 : CLOSE_DELAY_MS)}
      onFocus={() => {
        clearShow();
        clearHide();
        doOpen();
      }}
      onBlur={(e) => {
        const next = e.relatedTarget as Node | null;
        if (next && cardRef.current && cardRef.current.contains(next)) return;
        scheduleClose(120);
      }}
    >
      {children}
      {card}
    </span>
  );
}

export default CandidateHoverCard;
