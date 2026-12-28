// AI Hunter · 项目汇总组件
// /advisor 工作台"项目汇总"区块: 顾问参与的项目 + 数字化的进展情况
// 设计: 单一强调色 + 语义色 (深字浅底), 响应式 4/2/1 列
// 进度算法: 5 段 (sourced 10% / screened 30% / interview 50% / offered 75% / hired 100%)

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Banner, Button, Card, CardBody, CardHeader, EmptyState, Tag, type TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { normalizeReviewStatus, reviewStatusLabel, reviewStatusTone } from "@/lib/review-shared";

const STAGE_LABEL: Record<string, string> = {
  sourced: "已寻访",
  screened: "已沟通",
  interview: "面试中",
  offered: "Offer 阶段",
  hired: "已入职",
  onJob: "在职",
  paused: "暂停",
  rejected: "已淘汰",
  closed: "已关闭",
  left: "离职",
};

// 阶段 → 语义色调: 一律"深字 + 浅底", 不再直接用后端下发的色值
const STAGE_TONE: Record<string, TagTone> = {
  sourced: "info",
  screened: "info",
  interview: "warn",
  offered: "accent",
  hired: "ok",
  onJob: "ok",
  paused: "neutral",
  rejected: "neutral",
  closed: "neutral",
  left: "neutral",
};

interface Project {
  id: string;
  title: string;
  stage: string;
  stageLabel: string;
  /** 后端下发的阶段色 (历史字段), 前端不再直接用它上色, 统一走 STAGE_TONE */
  stageColor: string;
  status: string;
  clientName: string;
  clientTag?: string;
  budget?: number;
  feePercent?: number;
  stalledDays: number;
  candidates: { total: number; byStage: Record<string, number> };
  metrics: { offered: number; hired: number; recommended?: number; interviewed?: number };
  progress: number;
  reviewStatus?: string;
  reviewNote?: string | null;
  canReview?: boolean;
  createdAt: string;
  updatedAt: string;
}

export function MyProjectsSummary() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/advisor/projects");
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

  useEffect(() => { load(); }, []);

  // 5 段进度 (用于渲染进度条)
  const STAGES = ["sourced", "screened", "interview", "offered", "hired"];

  return (
    <Card className="cmp-proj-panel" id="projects">
      <CardHeader
        title="项目汇总"
        description={
          loading ? "加载中..." : error ? `加载失败: ${error}` : `${projects.length} 个项目 · 按更新时间倒序`
        }
        extra={
          <div className="cmp-proj-actions">
            <Button variant="ghost" size="sm" onClick={load} disabled={loading}>
              刷新
            </Button>
            <Link href="/projects/new" className="ds-btn ds-btn--default ds-btn--sm">
              新建项目
            </Link>
          </div>
        }
      />

      <CardBody>
        {error && (
          <Banner tone="danger" icon={<Icon name="alert" size={16} />} className="cmp-proj-banner">
            {error}
          </Banner>
        )}

        {!loading && !error && projects.length === 0 && (
          <EmptyState
            icon={<Icon name="folder" size={24} />}
            title="暂无参与项目"
            action={
              <Link href="/projects/new" className="ds-btn ds-btn--primary ds-btn--sm">
                创建第一个项目
              </Link>
            }
          />
        )}

        {!loading && projects.length > 0 && (
          <div className="cmp-proj-grid">
            {projects.map((p) => {
              const stale = p.stalledDays > 7;
              return (
                <Card key={p.id} className="cmp-proj-card" hoverable>
                  {/* 标题 + 客户 tag (标题整区跳项目详情, 不再跳 candidates 过滤页) */}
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
                        {normalizeReviewStatus(p.reviewStatus) !== "approved" && (
                          <Tag tone={reviewStatusTone(p.reviewStatus)} size="sm" className="cmp-proj-reviewtag">
                            {reviewStatusLabel(p.reviewStatus)}
                          </Tag>
                        )}
                        <Tag tone={STAGE_TONE[p.stage] || "neutral"} size="sm" className="cmp-proj-stagetag">
                          {p.stageLabel}
                        </Tag>
                      </div>
                    </div>

                    {/* 5 段进度条 */}
                    <div className="cmp-proj-progress">
                      <div className="cmp-proj-bar">
                        <div className="cmp-proj-barfill" style={{ width: `${p.progress}%` }} />
                      </div>
                      <div className="cmp-proj-stages">
                        {STAGES.map((s) => (
                          <div key={s} className={`cmp-proj-stage ${s === p.stage ? "cmp-proj-stage--on" : ""}`}>
                            {STAGE_LABEL[s]}
                          </div>
                        ))}
                      </div>
                    </div>
                  </Link>

                  {/* 数字指标 (候选人 chip 单独跳 candidates 过滤页) */}
                  <div className="cmp-proj-metrics">
                    <Link
                      href={`/advisor/candidates?projectId=${encodeURIComponent(p.id)}`}
                      className="cmp-proj-metric"
                      title="查看本项目候选人"
                    >
                      候选人 <b>{p.candidates.total}</b>
                    </Link>
                    <div className="cmp-proj-metric" title="推荐及之后阶段人数">
                      推荐 <b>{p.metrics.recommended ?? 0}</b>
                    </div>
                    <div className="cmp-proj-metric" title="进入面试及之后阶段人数">
                      面试 <b>{p.metrics.interviewed ?? 0}</b>
                    </div>
                    <div className="cmp-proj-metric">
                      Offer <b>{p.metrics.offered}</b>
                    </div>
                    <div className="cmp-proj-metric cmp-proj-metric--ok">
                      入职 <b>{p.metrics.hired}</b>
                    </div>
                    <Link
                      href={`/advisor/projects/${encodeURIComponent(p.id)}/pipeline`}
                      className="cmp-proj-metric"
                      title="打开 Pipeline 看板"
                    >
                      看板
                    </Link>
                    {p.budget && <div className="cmp-proj-budget">¥{p.budget}W</div>}
                    {/* 2026-12-14 (维护者): 「项目缺少编辑入口」
                        卡片上直接给编辑入口, 不用先进详情页。
                        注意必须放在 </Link> 之外 —— 嵌在 Link 里会产生嵌套交互元素。 */}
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
                  </div>

                  {stale && (
                    <div className="cmp-proj-stale">
                      已停滞 {p.stalledDays} 天, 建议推进
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        )}
      </CardBody>
    </Card>
  );
}
