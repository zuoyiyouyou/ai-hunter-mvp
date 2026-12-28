// AI Hunter · 我的项目 列表 + 状态分类筛选 + 每行关注切换 (2026-12-28, 品聘借鉴)
// 左侧分类 (品聘式): 全部 / 我关注的 / 进展中 / 已Offer待上岗 / 上岗保证期中 / 成功 / 暂停 / 失败
// 口径定义见 ./project-status-categories.ts
// 规范: 设计系统组件 + 现有工具类, 无内联 style, 无硬编码色值

"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Banner, Button, Card, EmptyState, Tag, type TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { normalizeReviewStatus, reviewStatusLabel, reviewStatusTone } from "@/lib/review-shared";
import {
  PROJECT_STATUS_CATEGORY_KEYS,
  PROJECT_STATUS_CATEGORY_LABEL,
  classifyProjectStatus,
  matchesProjectCategory,
  type ProjectStatusCategoryKey,
} from "./project-status-categories";

export interface ProjectListItem {
  id: string;
  title: string;
  clientName: string;
  clientTag: string | null;
  stage: string;
  stageLabel: string;
  status: string;
  statusLabel: string;
  favorite: boolean;
  category: Exclude<ProjectStatusCategoryKey, "all" | "favorite">;
  stalledDays: number;
  budget: number | null;
  feePercent: number | null;
  candidatesTotal: number;
  recommendedCount: number;
  interviewedCount: number;
  offeredCount: number;
  hiredCount: number;
  reviewStatus: string;
  reviewNote: string | null;
  canReview: boolean;
  updatedAt: string | null;
}

const STAGE_TONE: Record<string, TagTone> = {
  sourced: "info",
  sourcing: "info",
  screened: "info",
  recommended: "info",
  interview: "warn",
  interviewing: "warn",
  interviewed: "warn",
  negotiating: "accent",
  offered: "accent",
  offer: "accent",
  hired: "ok",
  onJob: "ok",
  paused: "neutral",
  rejected: "neutral",
  closed: "neutral",
  left: "neutral",
};

const CATEGORY_TONE: Record<string, TagTone> = {
  active: "info",
  offer_pending: "warn",
  guarantee: "accent",
  success: "ok",
  paused: "neutral",
  failed: "danger",
};

/** 分类口径提示 (与 project-status-categories.ts 注释同源, 让顾问一眼看懂筛选含义) */
const CATEGORY_HINT: Record<ProjectStatusCategoryKey, string> = {
  all: "全部可见项目, 按更新时间倒序",
  favorite: "我关注的项目 (点每行「关注」加入/移出)",
  active: "项目进行中, 尚未进入 Offer 待上岗 / 上岗保证期",
  offer_pending: "有 Offer 已接受/已开票且入职日未到、尚未入职的人选",
  guarantee: "有人选已入职且保证期尚未结束",
  success: "项目状态为已完成",
  paused: "项目状态为暂停",
  failed: "项目状态为已关闭 / 已归档 / 失败",
};

export function ProjectsBoard({ projects }: { projects: ProjectListItem[] }) {
  const [items, setItems] = useState<ProjectListItem[]>(projects);
  const [category, setCategory] = useState<ProjectStatusCategoryKey>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setItems(projects);
  }, [projects]);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    const now = new Date();
    for (const k of PROJECT_STATUS_CATEGORY_KEYS) {
      if (k === "all") c[k] = items.length;
      else if (k === "favorite") c[k] = items.filter((p) => p.favorite).length;
      else c[k] = items.filter((p) => classifyProjectStatus(p, now) === k).length;
    }
    return c;
  }, [items]);

  const filtered = useMemo(() => {
    const now = new Date();
    return items.filter((p) => matchesProjectCategory(p, category, now));
  }, [items, category]);

  const toggleFavorite = async (projectId: string) => {
    const target = items.find((p) => p.id === projectId);
    if (!target) return;
    setBusyId(projectId);
    setError(null);
    try {
      const r = await fetch(`/api/advisor/projects/${encodeURIComponent(projectId)}/favorite`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ favorite: !target.favorite }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      const j = await r.json();
      const next = Boolean(j.favorite);
      setItems((prev) => prev.map((p) => (p.id === projectId ? { ...p, favorite: next } : p)));
    } catch (e: any) {
      setError(e?.message || "关注操作失败");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="pl-layout">
      <aside className="pl-cats">
        <div className="pl-cat-group">项目状态分类</div>
        {PROJECT_STATUS_CATEGORY_KEYS.map((k) => (
          <button
            key={k}
            type="button"
            className={`pl-cat ${category === k ? "pl-cat--on" : ""}`}
            onClick={() => setCategory(k)}
            aria-pressed={category === k}
          >
            <span>{PROJECT_STATUS_CATEGORY_LABEL[k]}</span>
            <span className="pl-cat__count">{counts[k] || 0}</span>
          </button>
        ))}
      </aside>

      <div className="ai-stack ai-stack--tight">
        <div className="ai-row ai-row--between">
          <span className="ai-muted">
            {PROJECT_STATUS_CATEGORY_LABEL[category]} · {filtered.length} 个项目
          </span>
          <span className="ai-muted">{CATEGORY_HINT[category]}</span>
        </div>

        {error && (
          <Banner tone="danger" icon={<Icon name="alert" size={16} />}>
            {error}
          </Banner>
        )}

        {filtered.length === 0 ? (
          <EmptyState
            icon={<Icon name="folder" size={24} />}
            title={category === "favorite" ? "还没有关注的项目" : "该分类下暂无项目"}
            description={CATEGORY_HINT[category]}
            action={
              category === "favorite" ? (
                <Button variant="default" size="sm" onClick={() => setCategory("all")}>
                  查看全部项目
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="cmp-proj-grid">
            {filtered.map((p) => {
              const stale = p.stalledDays > 7;
              return (
                <Card key={p.id} className="cmp-proj-card" hoverable>
                  <Link href={`/advisor/projects/${encodeURIComponent(p.id)}`} className="cmp-proj-link">
                    <div className="cmp-proj-top">
                      <div className="cmp-proj-titlebox">
                        <div className="cmp-proj-title">{p.title}</div>
                        <div className="cmp-proj-client">
                          {p.clientName}
                          {p.clientTag && (
                            <Tag tone="info" size="sm" className="cmp-proj-clienttag">
                              {p.clientTag}
                            </Tag>
                          )}
                        </div>
                      </div>
                      <div className="uim-mps-tags">
                        {p.favorite && (
                          <Tag tone="accent" size="sm">
                            已关注
                          </Tag>
                        )}
                        {normalizeReviewStatus(p.reviewStatus) !== "approved" && (
                          <Tag tone={reviewStatusTone(p.reviewStatus)} size="sm">
                            {reviewStatusLabel(p.reviewStatus)}
                          </Tag>
                        )}
                        <Tag tone={CATEGORY_TONE[p.category] || "neutral"} size="sm">
                          {PROJECT_STATUS_CATEGORY_LABEL[p.category]}
                        </Tag>
                        <Tag tone={STAGE_TONE[p.stage] || "neutral"} size="sm" className="cmp-proj-stagetag">
                          {p.stageLabel}
                        </Tag>
                      </div>
                    </div>
                  </Link>

                  <div className="cmp-proj-metrics">
                    <Link
                      href={`/advisor/candidates?projectId=${encodeURIComponent(p.id)}`}
                      className="cmp-proj-metric"
                      title="查看本项目候选人"
                    >
                      候选人 <b>{p.candidatesTotal}</b>
                    </Link>
                    <div className="cmp-proj-metric" title="推荐及之后阶段人数">
                      推荐 <b>{p.recommendedCount}</b>
                    </div>
                    <div className="cmp-proj-metric" title="进入面试及之后阶段人数">
                      面试 <b>{p.interviewedCount}</b>
                    </div>
                    <div className="cmp-proj-metric">
                      Offer <b>{p.offeredCount}</b>
                    </div>
                    <div className="cmp-proj-metric cmp-proj-metric--ok">
                      入职 <b>{p.hiredCount}</b>
                    </div>
                    <Link
                      href={`/advisor/projects/${encodeURIComponent(p.id)}/pipeline`}
                      className="cmp-proj-metric"
                      title="打开 Pipeline 看板"
                    >
                      看板
                    </Link>
                    {p.budget ? <div className="cmp-proj-budget">¥{p.budget}W</div> : null}
                    <Link
                      href={`/advisor/projects/${encodeURIComponent(p.id)}/edit`}
                      className="cmp-proj-metric cmp-proj-metric--edit"
                      title="编辑项目信息"
                    >
                      编辑
                    </Link>
                    {p.canReview && (
                      <Link
                        href={`/advisor/projects/${encodeURIComponent(p.id)}`}
                        className="cmp-proj-metric"
                        title="前往项目详情审核职位"
                      >
                        去审核
                      </Link>
                    )}
                    <Button
                      variant={p.favorite ? "primary" : "ghost"}
                      size="sm"
                      onClick={() => toggleFavorite(p.id)}
                      loading={busyId === p.id}
                      title={p.favorite ? "取消关注" : "加入我关注的项目"}
                    >
                      {p.favorite ? "已关注" : "关注"}
                    </Button>
                  </div>

                  {stale && <div className="cmp-proj-stale">已停滞 {p.stalledDays} 天, 建议推进</div>}
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
