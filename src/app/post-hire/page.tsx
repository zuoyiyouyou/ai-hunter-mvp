// AI Hunter · 工具 #8 加模块 UI
// /post-hire — 入职跟进 (接真 ProjectCandidate)
//
// 数据源: 从 /api/post-hire/candidates 真 ProjectCandidate (stage=hired/onJob/placed)
// 入职日期: 推断自 ProjectCandidateStageEvent.toStage in (hired/onJob/placed)
// 月数 / 状态: 后端算 (monthsEmployed / status trial|converted|pending)
// 跟进人 / 项目: 后端 join project.owner / project.mainConsultant
//
// 5 大场景话术 (保留):
//   - 关怀维系 (入职 1-2 周) 关心适应
//   - 进展推进 (入职 1 月)   了解工作进展
//   - 临门促成 (入职 2 月)   转正 / 谈薪
//   - 离职挽回 (入职 3 月)   询问职业发展, 留人
//   - 内部推荐 (入职周年)    推荐公司其他岗位 / 同事
//
// 设计: 设计系统 v2 —— PageHeader + Card + Tag 状态 + Button

"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { PageHeader, Card, CardHeader, CardBody, Tag, Button, Banner } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
// 注意: 从 follow-up-scenarios 引(客户端安全), 不要引 follow-up-scripts
// —— 后者会经 llm → llm-pool → prisma 把服务端代码拖进客户端 bundle
import {
  SCENARIO_LABELS,
  SCENARIO_DESCRIPTIONS,
  ALL_SCENARIOS,
  type FollowUpScenario,
} from "@/lib/follow-up-scenarios";

// ============== 类型 ==============

type StatusKey = "试用期中" | "已转正" | "待回访";

interface HiredCandidate {
  pcId: string;
  candidateId: string;
  name: string;
  position: string;
  currentCompany: string;
  title: string;
  location: string;
  yearsExp: number | null;
  stage: string;
  hireDate: string | null;
  daysSinceHire: number;
  monthsEmployed: number;
  status: StatusKey;
  projectId: string;
  projectTitle: string;
  advisor: { id: string; name: string } | null;
  owner: { id: string; name: string } | null;
  lastFeedbackAt: string | null;
  lastFeedbackDays: number | null;
}

// 2026-12-25 预计上班: Offer 已接受未入职
interface UpcomingOffer {
  offerId: string;
  candidateId: string;
  name: string;
  position: string;
  salary: number;
  startDate: string | null;
  projectId: string;
  projectTitle: string;
  // 2026-12-27 优化项 3: 离职办理子状态 + 逾期判定
  resignStatus: string | null;
  overdue: boolean;
  daysToStart: number | null;
}

interface ScriptModal {
  candidate: HiredCandidate;
  scenario: FollowUpScenario;
  scenarioLabel: string;
  monthsEmployed: number;
  script: string;
  model: string;
}

// ============== 工具 ==============

const STATUS_TONE: Record<StatusKey, "accent" | "ok" | "neutral"> = {
  试用期中: "accent",
  已转正: "ok",
  待回访: "neutral",
};

const STAGE_LABEL: Record<string, string> = {
  hired: "已入职",
  onJob: "在职",
  placed: "已入职",
};

function timeAgo(iso: string | null): string {
  if (!iso) return "从未";
  const diff = Date.now() - new Date(iso).getTime();
  const days = Math.floor(diff / 86400000);
  if (days <= 0) return "今日";
  if (days === 1) return "1 天前";
  if (days < 7) return `${days} 天前`;
  if (days < 30) return `${Math.floor(days / 7)} 周前`;
  return `${Math.floor(days / 30)} 月前`;
}

function formatLocalDate(iso: string | null): string {
  if (!iso) return "待定";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "待定";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function formatSalaryWan(salary: number | null | undefined): string {
  if (!Number.isFinite(salary as number) || (salary as number) <= 0) return "—";
  const wan = ((salary as number) / 10000).toFixed(1).replace(/\.0$/, "");
  return `${wan} 万`;
}

// ============== 页面 ==============

export default function PostHirePage() {
  const [hiredCandidates, setHiredCandidates] = useState<HiredCandidate[]>([]);
  // 预计上班 (Offer 已接受未入职)
  const [upcoming, setUpcoming] = useState<UpcomingOffer[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [counts, setCounts] = useState({ total: 0, trial: 0, converted: 0, pending: 0 });

  // 话术弹窗 state
  const [modal, setModal] = useState<ScriptModal | null>(null);
  const [loading, setLoading] = useState<FollowUpScenario | null>(null); // 哪个按钮在 loading
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // 拉真数据
  const fetchCandidates = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const res = await fetch("/api/post-hire/candidates");
      const j = await res.json();
      if (!res.ok || !j.ok) throw new Error(j.message || j.error || `HTTP ${res.status}`);
      setHiredCandidates(j.items || []);
      setCounts(j.byStatus || { total: j.items?.length || 0, trial: 0, converted: 0, pending: 0 });
      setUpcoming(j.upcoming || []);
    } catch (e: any) {
      setListError(e.message || "未知错误");
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    fetchCandidates();
  }, [fetchCandidates]);

  // 调 API 生成话术
  async function handleGenerate(c: HiredCandidate, scenario: FollowUpScenario) {
    setError(null);
    setLoading(scenario);
    try {
      const res = await fetch("/api/post-hire/script", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidateId: c.candidateId,
          candidateName: c.name,
          position: c.position,
          monthsEmployed: c.monthsEmployed,
          status: c.status,
          scenario,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.message || data.error || "生成失败");
      }
      setModal({
        candidate: c,
        scenario,
        scenarioLabel: data.scenarioLabel,
        monthsEmployed: c.monthsEmployed,
        script: data.script,
        model: data.model,
      });
    } catch (e: any) {
      setError(e.message || "未知错误");
    } finally {
      setLoading(null);
    }
  }

  // 一键复制
  async function handleCopy() {
    if (!modal) return;
    try {
      await navigator.clipboard.writeText(modal.script);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = modal.script;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  }

  // 2026-12-27 优化项 3: 逾期未入职计数
  const overdueCount = upcoming.filter((u) => u.overdue).length;

  return (
    <div>
      <PageHeader
        title="入职跟进 · 话术生成"
        description={`${counts.total} 位已入职候选人 · 试用 ${counts.trial} · 已转正 ${counts.converted} · 待回访 ${counts.pending} · 5 大场景一键生成`}
        actions={
          <>
            <Link href="/post-hire/summary" className="ds-btn ds-btn--default ds-btn--sm">
              入职后汇总
            </Link>
            <Tag tone="accent">数据实时同步</Tag>
            <Button variant="default" onClick={fetchCandidates} disabled={loadingList} icon={<Icon name="refresh" size={16} />}>
              {loadingList ? "刷新中..." : "刷新"}
            </Button>
          </>
        }
      />

      <div className="ai-stack">
        {/* 预计上班人员 (Offer 已接受未入职) */}
        <Card>
          <CardHeader
            title="预计上班人员（Offer 已接受未入职）"
            extra={
              <>
                {overdueCount > 0 ? (
                  <Tag tone="danger" size="sm">逾期 {overdueCount} 人</Tag>
                ) : null}
                <Tag tone="accent" size="sm">{upcoming.length} 人</Tag>
              </>
            }
          />
          <CardBody>
            {upcoming.length === 0 ? (
              <div className="ai-muted">暂无</div>
            ) : (
              <div className="ai-stack">
                {upcoming.map((u) => {
                  const overdueDays =
                    u.overdue && u.startDate
                      ? Math.max(1, Math.floor((Date.now() - new Date(u.startDate).getTime()) / 86400000))
                      : 0;
                  return (
                    <div key={u.offerId} className="ai-hire">
                      <div className="ai-hire__body">
                        <div className="ai-hire__name">
                          <h2 className="ai-hire__title">{u.name || "-"}</h2>
                          <Tag tone="accent" size="sm">预计 {formatLocalDate(u.startDate)} 上班</Tag>
                          {u.overdue ? (
                            <>
                              <Tag tone="danger" size="sm">逾期未入职</Tag>
                              <Tag tone="danger" size="sm">已逾期 {overdueDays} 天</Tag>
                            </>
                          ) : null}
                          {u.resignStatus === "resigning" ? (
                            <Tag tone="info" size="sm">离职办理中</Tag>
                          ) : null}
                          {u.resignStatus === "done" ? (
                            <Tag tone="ok" size="sm">已离职</Tag>
                          ) : null}
                        </div>
                        <div className="ai-hire__meta">
                          职位: {u.position || "-"} · 年薪: {formatSalaryWan(u.salary)}
                        </div>
                        <div className="ai-hire__sub">项目: {u.projectTitle || "-"}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </CardBody>
        </Card>

        {/* 场景说明卡 */}
        <Card>
          <CardHeader title="5 大场景速查" />
          <CardBody>
            <div className="ai-scenarios">
              {ALL_SCENARIOS.map((s) => (
                <div key={s} className="ai-scenario">
                  <div className="ai-scenario__title">{SCENARIO_LABELS[s]}</div>
                  <div className="ai-scenario__desc">{SCENARIO_DESCRIPTIONS[s]}</div>
                </div>
              ))}
            </div>
          </CardBody>
        </Card>

        {/* 错误条 */}
        {(error || listError) && (
          <Banner tone="danger" title={listError ? "列表加载失败" : "生成失败"}>
            {listError ? listError : error}
          </Banner>
        )}

        {/* 候选人列表 */}
        {hiredCandidates.length === 0 ? (
          <Card>
            <CardBody>
              <div className="ai-muted recruit-empty" >
                {loadingList ? "加载中..." : "暂无已入职候选人 (在项目里标记为已入职后会出现在这里)"}
              </div>
            </CardBody>
          </Card>
        ) : (
          <div className="ai-stack">
            {hiredCandidates.map((c) => {
              const initials = c.name?.slice(0, 1) || "?";
              return (
                <Card key={c.pcId}>
                  <div className="ai-hire">
                    {/* 头像 */}
                    <div className="ai-avatar">{initials}</div>

                    {/* 候选人信息 */}
                    <div className="ai-hire__body">
                      <div className="ai-hire__name">
                        <h2 className="ai-hire__title">{c.name}</h2>
                        <Tag tone="ok" size="sm">{STAGE_LABEL[c.stage] || c.stage}</Tag>
                        <Tag tone={STATUS_TONE[c.status]} size="sm">{c.status}</Tag>
                        <Tag size="sm">入职 {c.monthsEmployed} 月</Tag>
                        {c.lastFeedbackDays !== null && c.lastFeedbackDays >= 30 && (
                          <Tag tone="warn" size="sm">超 30 天无反馈</Tag>
                        )}
                      </div>
                      <div className="ai-hire__meta">
                        {c.position} · {c.currentCompany} · {c.title}
                      </div>
                      <div className="ai-hire__sub">
                        项目: {c.projectTitle} · 顾问: {c.advisor?.name || "-"} · 负责人: {c.owner?.name || "-"} · 最近反馈:{" "}
                        {timeAgo(c.lastFeedbackAt)}
                      </div>
                    </div>
                  </div>

                  {/* 5 大场景按钮区 */}
                  <div className="ai-hire__actions">
                    <div className="recruit-actions-hd">
                      一键生成跟进话术
                    </div>
                    <div className="ai-row">
                      {ALL_SCENARIOS.map((s) => (
                        <Button
                          key={s}
                          variant="default"
                          size="sm"
                          disabled={loading === s}
                          onClick={() => handleGenerate(c, s)}
                          title={SCENARIO_DESCRIPTIONS[s]}
                        >
                          {loading === s ? "生成中..." : SCENARIO_LABELS[s]}
                        </Button>
                      ))}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
      </div>

      {/* 话术弹窗 */}
      {modal && (
        <div className="ai-modal" onClick={() => setModal(null)}>
          <div className="ai-modal__box" onClick={(e) => e.stopPropagation()}>
            <div className="ai-modal__hd">
              <div>
                <h3 className="ai-modal__title">{modal.scenarioLabel}</h3>
                <div className="ai-modal__sub">
                  收件人: {modal.candidate.name} · {modal.candidate.position} · 入职 {modal.monthsEmployed} 月
                </div>
              </div>
              <Button variant="default" size="sm" onClick={() => setModal(null)}>
                关闭
              </Button>
            </div>
            <div className="ai-modal__bd">
              <div className="ai-script">{modal.script}</div>

              <div className="ai-sub recruit-modal-note" >
                场景: {SCENARIO_DESCRIPTIONS[modal.scenario]}
              </div>

              <div className="ai-row recruit-actions" >
                <Button variant="default" onClick={() => setModal(null)}>
                  关闭
                </Button>
                <Button variant="primary" onClick={handleCopy} icon={<Icon name="clipboard" size={16} />}>
                  {copied ? "已复制" : "复制话术"}
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
