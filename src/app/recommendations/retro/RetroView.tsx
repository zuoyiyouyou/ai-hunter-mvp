// AI Hunter · 推荐质量复盘视图 (2026-12-17)
// 路径: /recommendations/retro
// 数据: GET /api/recommendations/retro?projectId=&days=
// 视觉: 设计系统组件 (Card / Banner / Select / Tag / EmptyState / StatTile) +
//       既有 ai-* / ds-* 类; 不用宽表格, 390px 宽度下按卡片/列表换行。

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Select,
  StatTile,
  Tag,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import type {
  ProfileOptimizationStatus,
  RecommendationRetro,
  RetroConfidence,
  RetroMismatchGroup,
} from "@/lib/recommendation-retro";

interface ProjectOption {
  id: string;
  title: string;
}

const DAYS_OPTIONS = [
  { value: "90", label: "近 90 天" },
  { value: "180", label: "近 180 天" },
  { value: "365", label: "近 365 天" },
  { value: "all", label: "全部时间" },
];

const CONFIDENCE_META: Record<RetroConfidence, { label: string; tone: "ok" | "info" | "warn" }> = {
  high: { label: "高", tone: "ok" },
  medium: { label: "中", tone: "info" },
  low: { label: "低", tone: "warn" },
};

const PROFILE_STATUS_META: Record<
  ProfileOptimizationStatus,
  { label: string; tone: "ok" | "neutral" | "danger" | "warn" }
> = {
  effective: { label: "有效项", tone: "ok" },
  ineffective: { label: "无效项", tone: "neutral" },
  negative: { label: "负向项", tone: "danger" },
  insufficient: { label: "样本不足", tone: "warn" },
};

function normalizeDays(v: string | undefined): string {
  if (!v) return "180";
  const s = String(v).trim().toLowerCase();
  if (s === "0" || s === "all") return "all";
  if (s === "90" || s === "180" || s === "365") return s;
  return "180";
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("zh-CN");
}

function clampPercent(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function BarRow({
  label,
  right,
  percent,
  danger = false,
  foot,
}: {
  label: string;
  right: string;
  percent: number;
  danger?: boolean;
  foot?: string;
}) {
  return (
    <div className="ai-stack ai-stack--tight retro-bar-row" >
      <div className="retro-bar-head"
      >
        <span className="ai-strong retro-wrap-min" >
          {label}
        </span>
        <span className="ai-sub">{right}</span>
      </div>
      <div className="ai-bar">
        <div
          className={`ai-bar__fill${danger ? " ai-bar__fill--danger" : ""}`}
          style={{ width: `${clampPercent(percent)}%` }}
        />
      </div>
      {foot ? <div className="ai-sub">{foot}</div> : null}
    </div>
  );
}

function MismatchGroupCard({
  title,
  group,
  kind,
}: {
  title: string;
  group: RetroMismatchGroup;
  kind: "positive" | "negative";
}) {
  return (
    <Card>
      <CardHeader
        title={title}
        description={group.note}
        extra={
          <Tag tone={group.sampleSufficient ? "info" : "warn"} size="sm">
            {group.sampleSufficient ? `${group.count} 条` : "样本不足，仅列事实"}
          </Tag>
        }
      />
      <CardBody>
        {group.items.length === 0 ? (
          <div className="ai-sub">暂未发现此类线索</div>
        ) : (
          <div className="ai-stack ai-stack--tight">
            {group.items.map((it, idx) => (
              <div
                key={`${it.candidateId}-${it.projectId}-${idx}`} className="retro-item-card"
              >
                <div className="retro-item-head"
                >
                  <span className="ai-strong retro-wrap-min" >
                    {it.candidateName} · {it.projectTitle || "未关联项目"}
                  </span>
                  <Tag tone={kind === "positive" ? "ok" : "warn"} size="sm">
                    {it.recommendationLabel}
                    {it.overallScore != null ? ` · ${it.overallScore} 分` : ""}
                  </Tag>
                </div>
                {kind === "positive" ? (
                  <div
                    className="ai-sub retro-mt-6-wrap"
                    
                  >
                    客户拒绝原因：{it.rejectReasonLabel || "未填"}
                    {it.rejectNote ? ` · 备注：${it.rejectNote}` : ""}
                  </div>
                ) : (
                  <div className="ai-sub retro-mt-6" >
                    客户推进阶段：{it.clientStage === "offer" ? "Offer" : "约面"}
                    {it.feedbackAt ? ` · 反馈时间 ${formatDay(it.feedbackAt)}` : ""}
                  </div>
                )}
                <div className="ai-sub retro-mt-4" >
                  评估时间：{formatDay(it.evaluationAt)}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardBody>
    </Card>
  );
}

export function RetroView({
  projects,
  initialProjectId,
  initialDays,
}: {
  projects: ProjectOption[];
  initialProjectId: string;
  initialDays: string;
}) {
  const [projectId, setProjectId] = useState(initialProjectId || "");
  const [days, setDays] = useState(normalizeDays(initialDays));
  const [retro, setRetro] = useState<RecommendationRetro | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const projectOptions = useMemo(
    () => [
      { value: "", label: "全部项目" },
      ...projects.map((p) => ({ value: p.id, label: p.title || p.id })),
    ],
    [projects]
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (projectId) qs.set("projectId", projectId);
      qs.set("days", days);
      const res = await fetch(`/api/recommendations/retro?${qs.toString()}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json || json.ok !== true) {
        throw new Error(json?.message || json?.error || `请求失败 (${res.status})`);
      }
      setRetro(json.retro as RecommendationRetro);
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  }, [projectId, days]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const qs = new URLSearchParams();
    if (projectId) qs.set("projectId", projectId);
    qs.set("days", days);
    window.history.replaceState(null, "", `/recommendations/retro?${qs.toString()}`);
  }, [projectId, days]);

  const conf = retro ? CONFIDENCE_META[retro.sample.confidence] : null;

  return (
    <div className="ai-stack">
      {/* 筛选 */}
      <Card>
        <CardBody>
          <div className="retro-filter-grid"
          >
            <Select
              label="项目"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
              options={projectOptions}
            />
            <Select
              label="时间范围"
              value={days}
              onChange={(e) => setDays(e.target.value)}
              options={DAYS_OPTIONS}
            />
          </div>
          {loading && retro ? (
            <div className="ai-sub retro-refreshing" >
              正在刷新...
            </div>
          ) : null}
        </CardBody>
      </Card>

      {error ? (
        <Banner
          tone="danger"
          title="加载失败"
          icon={<Icon name="alert" size={16} />}
          action={
            <Button variant="default" size="sm" onClick={() => load()}>
              重试
            </Button>
          }
        >
          {error}
        </Banner>
      ) : null}

      {loading && !retro && !error ? (
        <Card>
          <CardBody>
            <div className="ai-sub">加载中...</div>
          </CardBody>
        </Card>
      ) : null}

      {retro ? (
        <>
          {/* 样本与置信度 */}
          <Banner
            tone={conf ? conf.tone : "info"}
            title={`样本与置信度：${conf ? conf.label : "低"}`}
            icon={<Icon name="bulb" size={16} />}
          >
            <div className="retro-sample-row"
            >
              <span>
                推荐总数 <b>{retro.sample.total}</b>
              </span>
              <span>
                已有客户反馈 <b>{retro.sample.withFeedback}</b>
              </span>
              <span>
                已面试 <b>{retro.sample.interviewed}</b>
              </span>
              <span>
                可评估 <b>{retro.sample.evaluable}</b>
              </span>
              <span>
                面试评估 <b>{retro.sample.evaluations}</b>
              </span>
            </div>
            <div className="ai-sub retro-mt-4" >
              {retro.sample.confidenceBasis}
            </div>
            {retro.sample.caveats.length > 0 ? (
              <ul className="retro-caveats"
              >
                {retro.sample.caveats.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            ) : null}
          </Banner>

          {retro.sample.total === 0 ? (
            <Card>
              <CardBody>
                <EmptyState
                  icon={<Icon name="inbox" size={24} />}
                  title="暂无推荐记录"
                  description="当前筛选范围内没有推荐数据。可切换项目或时间范围（例如「全部时间」）后再查看复盘。"
                />
              </CardBody>
            </Card>
          ) : (
            <>
              {/* 漏斗 */}
              <Card>
                <CardHeader
                  title="推荐漏斗"
                  description={`每条推荐按最新一条客户反馈与最新状态去重统计 · 基于 ${retro.funnel.total} 条推荐`}
                />
                <CardBody>
                  <div className="ai-stack ai-stack--tight">
                    {retro.funnel.stages.map((s) => (
                      <BarRow
                        key={s.key}
                        label={s.label}
                        right={`${s.count} 条 · 占 ${s.percent}%`}
                        percent={s.percent}
                        foot={`基于 ${s.basedOn} 条推荐`}
                      />
                    ))}
                    <div className="ai-sub">
                      未反馈：{retro.funnel.noFeedback} 条（基于 {retro.funnel.total} 条推荐）
                    </div>
                  </div>
                </CardBody>
              </Card>

              {/* 招对率（结果口径代理指标） */}
              <Card>
                <CardHeader
                  title="招对率（结果口径代理指标）"
                  description={retro.hireQuality.note}
                  extra={
                    <Tag tone={retro.hireQuality.sampleSufficient ? "info" : "warn"} size="sm">
                      {retro.hireQuality.sampleSufficient
                        ? `基于 ${retro.hireQuality.evaluatedCount} 条`
                        : "样本不足，仅列事实"}
                    </Tag>
                  }
                />
                <CardBody>
                  <div className="ai-stack">
                    <div className="retro-grid-150"
                    >
                      <StatTile
                        label={retro.hireQuality.label}
                        value={
                          retro.hireQuality.hireRightRate != null
                            ? `${retro.hireQuality.hireRightRate}%`
                            : "—"
                        }
                        hint={`可评估 ${retro.hireQuality.evaluatedCount} 条 = 已入职 ${retro.hireQuality.hiredCount} + 未入职·明确拒绝 ${retro.hireQuality.rejectedCount}`}
                        tone={retro.hireQuality.sampleSufficient ? "ok" : "neutral"}
                        accent
                      />
                    </div>
                    <div className="retro-tag-row">
                      <Tag tone={retro.hireQuality.hiredCount > 0 ? "ok" : "neutral"} size="sm">
                        已入职（当前在职） {retro.hireQuality.hiredCount}
                      </Tag>
                      <Tag
                        tone={retro.hireQuality.rejectedCount > 0 ? "danger" : "neutral"}
                        size="sm"
                      >
                        未入职·明确拒绝 {retro.hireQuality.rejectedCount}
                      </Tag>
                      <Tag tone={retro.hireQuality.leftCount > 0 ? "warn" : "neutral"} size="sm">
                        离职未归类 {retro.hireQuality.leftCount}
                      </Tag>
                    </div>
                    <div className="ai-sub retro-wrap" >
                      {retro.hireQuality.modeNote}
                    </div>
                    <div className="ai-sub retro-wrap" >
                      {retro.hireQuality.basis}
                    </div>
                    {retro.hireQuality.conclusion ? (
                      <div className="retro-conclusion">
                        {retro.hireQuality.conclusion}
                      </div>
                    ) : null}
                    {retro.hireQuality.caveats.length > 0 ? (
                      <ul
                        className="ai-sub retro-caveats-tight"
                        
                      >
                        {retro.hireQuality.caveats.map((c, i) => (
                          <li key={i}>{c}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </CardBody>
              </Card>

              {/* 拒绝归因 */}
              <Card>
                <CardHeader
                  title="拒绝归因"
                  description={`按最新反馈中的 rejectReason 统计 · 共 ${retro.rejectReasons.totalRejects} 条拒绝（基于 ${retro.rejectReasons.basedOn} 条）`}
                />
                <CardBody>
                  {retro.rejectReasons.items.length === 0 ? (
                    <div className="ai-sub">暂无拒绝反馈</div>
                  ) : (
                    <div className="ai-stack ai-stack--tight">
                      {retro.rejectReasons.items.map((r) => (
                        <BarRow
                          key={r.reason}
                          label={r.label}
                          right={`${r.count} 条 · ${r.percent}%`}
                          percent={r.percent}
                          danger
                          foot={`基于 ${r.basedOn} 条拒绝`}
                        />
                      ))}
                    </div>
                  )}

                  {retro.rejectReasons.recentNotes.length > 0 ? (
                    <div className="retro-recent-notes">
                      <div className="ai-strong retro-recent-title" >
                        最近拒绝备注（最多 {retro.rejectReasons.recentLimit} 条）
                      </div>
                      <div className="ai-stack ai-stack--tight">
                        {retro.rejectReasons.recentNotes.map((n, idx) => (
                          <div
                            key={`${n.recommendationId}-${idx}`} className="retro-item-card"
                          >
                            <div className="retro-item-head"
                            >
                              <span
                                className="ai-strong retro-wrap-min"
                                
                              >
                                {n.candidateName} · {n.projectTitle}
                              </span>
                              <span className="ai-sub">{formatDateTime(n.rejectedAt)}</span>
                            </div>
                            <div className="ai-sub retro-mt-4" >
                              拒绝原因：{n.reasonLabel}
                            </div>
                            <div className="retro-note-text"
                            >
                              {n.note}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </CardBody>
              </Card>

              {/* 面试评估分布 */}
              <Card>
                <CardHeader
                  title="面试评估分布"
                  description={
                    retro.evaluations.hasData
                      ? `共 ${retro.evaluations.total} 条面试评估，其中 ${retro.evaluations.withRecommendation} 条有明确评估结论`
                      : "暂无面试评估数据"
                  }
                />
                <CardBody>
                  {!retro.evaluations.hasData ? (
                    <div className="ai-sub">暂无可统计的面试评估（需先完成面试纪要评估）</div>
                  ) : (
                    <div className="ai-stack">
                      <div className="ai-stack ai-stack--tight">
                        {retro.evaluations.distribution.map((d) => (
                          <BarRow
                            key={d.value}
                            label={d.label}
                            right={`${d.count} 条 · ${d.percent}%`}
                            percent={d.percent}
                            foot={`基于 ${d.basedOn} 条有结论的评估`}
                          />
                        ))}
                      </div>

                      <div>
                        <div className="ai-strong retro-recent-title" >
                          综合分（仅统计有分数的评估）
                        </div>
                        <div className="retro-grid-130"
                        >
                          <StatTile
                            label="均值"
                            value={retro.evaluations.overall.mean ?? "—"}
                            hint={`基于 ${retro.evaluations.overall.count} 条`}
                          />
                          <StatTile
                            label="中位"
                            value={retro.evaluations.overall.median ?? "—"}
                            hint={`基于 ${retro.evaluations.overall.count} 条`}
                          />
                          <StatTile
                            label="区间"
                            value={
                              retro.evaluations.overall.min != null &&
                              retro.evaluations.overall.max != null
                                ? `${retro.evaluations.overall.min}-${retro.evaluations.overall.max}`
                                : "—"
                            }
                            hint={`基于 ${retro.evaluations.overall.count} 条`}
                          />
                        </div>
                      </div>

                      <div>
                        <div className="ai-strong retro-recent-title" >
                          软技能四项均值（只统计非空）
                        </div>
                        <div className="retro-grid-130"
                        >
                          {retro.evaluations.softSkills.map((s) => (
                            <StatTile
                              key={s.field}
                              label={s.label}
                              value={s.mean ?? "—"}
                              hint={`基于 ${s.count} 条非空评分`}
                            />
                          ))}
                        </div>
                        <div className="ai-sub retro-source" >
                          来源：
                          {retro.evaluations.softSkillSource === "evaluation"
                            ? "面试评估结果中的 softScores"
                            : retro.evaluations.softSkillSource === "interviewScore"
                              ? "面试分项评分表（InterviewScore）"
                              : "暂无软技能评分"}
                          {retro.evaluations.softSkillBasedOn > 0
                            ? ` · 基于 ${retro.evaluations.softSkillBasedOn} 条`
                            : ""}
                        </div>
                      </div>
                    </div>
                  )}
                </CardBody>
              </Card>

              {/* 不一致线索 */}
              <MismatchGroupCard
                title="线索一：评估正面但客户拒绝"
                group={retro.mismatches.positiveButRejected}
                kind="positive"
              />
              <MismatchGroupCard
                title="线索二：评估负面但客户推进"
                group={retro.mismatches.negativeButAdvanced}
                kind="negative"
              />

              {/* 硬性条件统计 */}
              <Card>
                <CardHeader
                  title="硬性条件有效性"
                  description={
                    retro.hardRequirementChecks.hasData
                      ? `来自面试评估的 hardChecks 结果 · 共 ${retro.hardRequirementChecks.totalChecks} 次判定（职位分析中配置 ${retro.hardRequirementChecks.configuredCount} 条硬性条件）`
                      : "暂无硬性条件判定数据"
                  }
                />
                <CardBody>
                  {!retro.hardRequirementChecks.hasData ? (
                    <div className="ai-sub">暂无硬性条件判定（面试评估结果里没有 hardChecks）</div>
                  ) : (
                    <div className="ai-stack ai-stack--tight">
                      {retro.hardRequirementChecks.mostFailed ? (
                        <div className="ai-sub retro-wrap" >
                          不通过最多：
                          {retro.hardRequirementChecks.mostFailed.sampleSufficient
                            ? `${retro.hardRequirementChecks.mostFailed.requirement}（不通过 ${retro.hardRequirementChecks.mostFailed.fail} 次）`
                            : `${retro.hardRequirementChecks.mostFailed.requirement}（样本不足，仅列次数）`}
                        </div>
                      ) : null}
                      {retro.hardRequirementChecks.mostUnknown ? (
                        <div className="ai-sub retro-wrap" >
                          待确认最多：
                          {retro.hardRequirementChecks.mostUnknown.sampleSufficient
                            ? `${retro.hardRequirementChecks.mostUnknown.requirement}（未知 ${retro.hardRequirementChecks.mostUnknown.unknown} 次）`
                            : `${retro.hardRequirementChecks.mostUnknown.requirement}（样本不足，仅列次数）`}
                        </div>
                      ) : null}

                      {retro.hardRequirementChecks.items.map((it, idx) => (
                        <div
                          key={`${it.requirement}-${idx}`} className="retro-item-card"
                        >
                          <div className="retro-item-head-center"
                          >
                            <span
                              className="ai-strong retro-wrap-min"
                              
                            >
                              {it.requirement}
                            </span>
                            {it.inJobBrief ? (
                              <Tag tone="neutral" size="sm">
                                来自职位分析
                              </Tag>
                            ) : null}
                          </div>
                          <div className="retro-hard-tags"
                          >
                            <Tag tone={it.pass > 0 ? "ok" : "neutral"} size="sm">
                              通过 {it.pass}
                            </Tag>
                            <Tag tone={it.fail > 0 ? "danger" : "neutral"} size="sm">
                              不通过 {it.fail}
                            </Tag>
                            <Tag tone={it.unknown > 0 ? "warn" : "neutral"} size="sm">
                              未知 {it.unknown}
                            </Tag>
                            <span className="ai-sub">
                              共 {it.total} 次
                              {it.sampleSufficient ? ` · 基于 ${it.total} 次判定` : ` · ${it.note}`}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardBody>
              </Card>

              {/* 画像优化建议 */}
              <Card>
                <CardHeader
                  title="画像优化建议"
                  description={`${retro.profileOptimization.positiveOutcomeDefinition} · 两组样本各 ≥${retro.profileOptimization.minSamplePerGroup} 条才评估`}
                />
                <CardBody>
                  {!retro.profileOptimization.hasData ? (
                    <div className="ai-sub">暂无硬性条件判定数据，无法评估画像条件有效性</div>
                  ) : (
                    <div className="ai-stack ai-stack--tight">
                      {retro.profileOptimization.caveats.length > 0 ? (
                        <div className="ai-note ai-note--warn">
                          <Icon name="alert" size={16} className="ai-note__icon" />
                          <div className="retro-wrap">
                            {retro.profileOptimization.caveats.map((c, i) => (
                              <div key={i}>{c}</div>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {retro.profileOptimization.items.length === 0 ? (
                        <div className="ai-sub">样本不足，暂不输出画像优化结论</div>
                      ) : (
                        retro.profileOptimization.items.map((it, idx) => {
                          const meta = PROFILE_STATUS_META[it.status];
                          return (
                            <div
                              key={`${it.requirement}-${idx}`} className="retro-item-card"
                            >
                              <div className="retro-item-head-center"
                              >
                                <span
                                  className="ai-strong retro-wrap-min"
                                  
                                >
                                  {it.requirement}
                                </span>
                                <Tag tone={meta.tone} size="sm">
                                  {meta.label}
                                </Tag>
                              </div>
                              <div
                                className="ai-sub retro-mt-6-wrap"
                                
                              >
                                {it.basis}
                              </div>
                              {it.note ? (
                                <div
                                  className="ai-sub retro-mt-4-wrap"
                                  
                                >
                                  {it.note}
                                </div>
                              ) : null}
                            </div>
                          );
                        })
                      )}
                    </div>
                  )}
                </CardBody>
              </Card>

              {/* 规则化建议 */}
              <Card>
                <CardHeader
                  title="规则化建议"
                  description="仅在样本达到阈值时触发，每条附触发依据；不替代人工判断"
                />
                <CardBody>
                  {retro.suggestions.length === 0 ? (
                    <div className="ai-sub">当前样本未触发规则化建议（需满足样本阈值）</div>
                  ) : (
                    <div className="ai-stack ai-stack--tight">
                      {retro.suggestions.map((s, idx) => (
                        <Banner
                          key={idx}
                          tone={s.severity === "warn" ? "warn" : "info"}
                          icon={<Icon name={s.severity === "warn" ? "alert" : "bulb"} size={16} />}
                        >
                          <div className="retro-wrap">{s.text}</div>
                          <div className="ai-sub retro-mt-4-wrap" >
                            依据：{s.basis}
                          </div>
                        </Banner>
                      ))}
                    </div>
                  )}
                </CardBody>
              </Card>
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
