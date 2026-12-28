"use client";

// AI Hunter · /pipeline 跨项目 Pipeline (2026-12-27, 品聘 Pipeline 借鉴)
//
// 三个视图 (通过 ?view= 切换, 页内 tab 由服务端 NavTabs 渲染):
//   - list : 我的 Pipeline —— 左侧 11 类个人分类计数 (个人/团队切换) + 筛选 + 行内动作 + 批量淘汰 + 导出 CSV
//   - board: 流程看板 —— 按顾问/按客户切换, 10 列漏斗 (推荐/一面/二面/多面/终试/谈薪/Offer/逾期未入职/入职[保证期中]/过保)
//   - team : 团队漏斗 —— 按顾问一行 × 阶段计数 (对标品聘「Pipeline 业绩预测」)
//
// 规范: 0 emoji; 不硬编码色值; 不新增内联 style={{ (UI 棘轮只降不升)。

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { Banner, Button, DataTable, Tag } from "@/components/ds";
import { CandidateActionMenu } from "@/components/CandidateActionMenu";
import {
  FUNNEL_COLUMNS,
  PIPELINE_CATEGORY_KEYS,
  PIPELINE_CATEGORY_LABEL,
  PIPELINE_STAGE_KEYS,
  PIPELINE_STAGE_LABEL,
  PIPELINE_STAGE_TONE,
  funnelColumnOf,
  isActivePipelineStage,
  normalizePipelineStage,
  pipelineCategoryOf,
  type PipelineCategoryKey,
} from "@/lib/pipeline-stages";
import { OUTCOME_KEYS, OUTCOME_LABELS, OUTCOME_TONES, outcomeLabel } from "@/lib/outcome";
import type { PipelineOverviewData, PipelineOverviewRow } from "@/lib/server/pipeline-overview";

type ViewKey = "list" | "board" | "team";

export function PipelineClient({ data, view }: { data: PipelineOverviewData; view: ViewKey }) {
  const router = useRouter();
  const reload = () => router.refresh();

  if (view === "board") return <FunnelBoard data={data} onChanged={reload} />;
  if (view === "team") return <TeamFunnel data={data} />;
  return <MyPipelineList data={data} onChanged={reload} />;
}

// ============== 小工具 ==============

function fmtDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
}

function clip(s: string | null | undefined, max: number): string {
  const v = String(s || "");
  return v.length > max ? v.slice(0, max) + "…" : v;
}

function csvCell(v: unknown): string {
  const s = String(v ?? "");
  if (/[",\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function stageBadge(r: PipelineOverviewRow) {
  return (
    <Tag tone={PIPELINE_STAGE_TONE[r.stage] || "neutral"} size="sm">
      {PIPELINE_STAGE_LABEL[r.stage] || r.stage}
      {r.stage === "interview" && r.latestRound ? ` · 第${r.latestRound}轮` : ""}
    </Tag>
  );
}

// ============== 1) 我的 Pipeline 列表 ==============

function MyPipelineList({ data, onChanged }: { data: PipelineOverviewData; onChanged: () => void }) {
  const personalRows = useMemo(() => data.rows.filter((r) => r.ownerId === data.me.id), [data.rows, data.me.id]);
  const [scope, setScope] = useState<"mine" | "team">(personalRows.length > 0 ? "mine" : "team");
  const [category, setCategory] = useState<PipelineCategoryKey>("all_active");
  const [q, setQ] = useState("");
  const [stageFilter, setStageFilter] = useState("");
  const [ownerFilter, setOwnerFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchOutcome, setBatchOutcome] = useState("");
  const [batchReason, setBatchReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const scopeRows = useMemo(
    () => (scope === "mine" ? personalRows : data.rows),
    [scope, personalRows, data.rows],
  );

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const k of PIPELINE_CATEGORY_KEYS) c[k] = 0;
    for (const r of scopeRows) {
      const cat = pipelineCategoryOf(r);
      if (cat) c[cat] = (c[cat] || 0) + 1;
      if (isActivePipelineStage(r.stage)) c.all_active = (c.all_active || 0) + 1;
    }
    return c;
  }, [scopeRows]);

  const ownerOptions = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of data.rows) if (r.ownerId) m.set(r.ownerId, r.ownerName);
    return Array.from(m, ([id, name]) => ({ id, name }));
  }, [data.rows]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return scopeRows.filter((r) => {
      if (category === "all_active") {
        if (!isActivePipelineStage(r.stage)) return false;
      } else if (pipelineCategoryOf(r) !== category) {
        return false;
      }
      if (stageFilter && r.stage !== stageFilter) return false;
      if (ownerFilter && r.ownerId !== ownerFilter) return false;
      if (kw) {
        const hay = [r.candidateName, r.currentCompany, r.currentPosition, r.projectTitle, r.clientName]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });
  }, [scopeRows, category, stageFilter, ownerFilter, q]);

  const allSelected = filtered.length > 0 && filtered.every((r) => selected.has(r.pcId));
  const toggleOne = (pcId: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(pcId)) next.delete(pcId);
      else next.add(pcId);
      return next;
    });
  };
  const toggleAll = () => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSelected) filtered.forEach((r) => next.delete(r.pcId));
      else filtered.forEach((r) => next.add(r.pcId));
      return next;
    });
  };

  const selectedRows = useMemo(
    () => filtered.filter((r) => selected.has(r.pcId)),
    [filtered, selected],
  );

  const openBatch = () => {
    if (selectedRows.length === 0) {
      setError("请先勾选要淘汰的行");
      return;
    }
    setError(null);
    setBatchOutcome("");
    setBatchReason("");
    setBatchOpen(true);
  };

  const submitBatch = async () => {
    if (busy) return;
    if (!batchOutcome) {
      setError("请选择结局");
      return;
    }
    if (!batchReason.trim()) {
      setError("请填写结局原因");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    let ok = 0;
    const fails: string[] = [];
    for (const r of selectedRows) {
      try {
        const res = await fetch(`/api/admin/project-candidate/${encodeURIComponent(r.pcId)}/stage`, {
          method: "PATCH",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            stage: "rejected",
            outcome: batchOutcome,
            outcomeReason: batchReason.trim(),
            note: `批量淘汰: ${OUTCOME_LABELS[batchOutcome] || batchOutcome}`,
          }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || j?.ok === false) throw new Error(j?.message || j?.error || `HTTP ${res.status}`);
        ok += 1;
      } catch (e: any) {
        fails.push(`${r.candidateName}: ${e?.message || "失败"}`);
      }
    }
    setBusy(false);
    setBatchOpen(false);
    setSelected(new Set());
    if (fails.length) setError(`批量淘汰完成 ${ok} 条，失败 ${fails.length} 条：${fails.slice(0, 3).join("；")}`);
    else setNotice(`已批量淘汰 ${ok} 条`);
    onChanged();
  };

  const exportCsv = () => {
    if (selectedRows.length === 0) {
      setError("请先勾选要导出的行（表头可全选当前筛选结果）");
      return;
    }
    setError(null);
    const header = ["项目", "客户", "姓名", "公司", "职位", "阶段", "结局", "最近联系", "操作时间", "用户"];
    const lines = selectedRows.map((r) =>
      [
        r.projectTitle,
        r.clientName,
        r.candidateName,
        r.currentCompany,
        r.currentPosition,
        PIPELINE_STAGE_LABEL[r.stage] || r.stage,
        r.outcome ? outcomeLabel(r.outcome) : "",
        r.lastCommText || "",
        fmtDateTime(r.updatedAt),
        r.ownerName,
      ]
        .map(csvCell)
        .join(","),
    );
    const csv = "\ufeff" + [header.join(","), ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pipeline-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setNotice(`已导出 ${selectedRows.length} 行 CSV`);
  };

  const batchErr = batchOpen
    ? !batchOutcome
      ? "请选择结局"
      : !batchReason.trim()
        ? "请填写结局原因"
        : null
    : null;

  return (
    <div>
      {error && (
        <div className="adv-mb-3">
          <Banner tone="danger">{error}</Banner>
        </div>
      )}
      {notice && (
        <div className="adv-mb-3">
          <Banner tone="ok">{notice}</Banner>
        </div>
      )}

      <div className="pl-layout">
        <aside className="pl-cats">
          <div className="pl-cat-group">分类范围</div>
          <button
            type="button"
            className={`pl-cat ${scope === "mine" ? "pl-cat--on" : ""}`}
            onClick={() => { setScope("mine"); setSelected(new Set()); }}
          >
            <span>个人分类</span>
            <span className="pl-cat__count">{personalRows.length}</span>
          </button>
          <button
            type="button"
            className={`pl-cat ${scope === "team" ? "pl-cat--on" : ""}`}
            onClick={() => { setScope("team"); setSelected(new Set()); }}
          >
            <span>团队分类</span>
            <span className="pl-cat__count">{data.rows.length}</span>
          </button>

          <div className="pl-cat-group">{scope === "mine" ? "我的漏斗" : "团队漏斗"}</div>
          {PIPELINE_CATEGORY_KEYS.map((k) => (
            <button
              key={k}
              type="button"
              className={`pl-cat ${category === k ? "pl-cat--on" : ""}`}
              onClick={() => { setCategory(k); setSelected(new Set()); }}
            >
              <span>{PIPELINE_CATEGORY_LABEL[k]}</span>
              <span className="pl-cat__count">{counts[k] || 0}</span>
            </button>
          ))}
        </aside>

        <section>
          <div className="pl-toolbar">
            <input
              className="ds-field__control pl-toolbar__grow"
              placeholder="搜索 姓名 / 公司 / 职位 / 项目 / 客户"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
            <select
              className="ds-field__control"
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value)}
              aria-label="按阶段筛选"
            >
              <option value="">全部阶段</option>
              {PIPELINE_STAGE_KEYS.map((k) => (
                <option key={k} value={k}>{PIPELINE_STAGE_LABEL[k]}</option>
              ))}
            </select>
            <select
              className="ds-field__control"
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              aria-label="按顾问筛选"
            >
              <option value="">全部顾问</option>
              {ownerOptions.map((o) => (
                <option key={o.id} value={o.id}>{o.name}</option>
              ))}
            </select>
            <Button
              variant="default"
              size="sm"
              onClick={() => { setQ(""); setStageFilter(""); setOwnerFilter(""); }}
            >
              清空
            </Button>
          </div>

          <div className="pl-panel-actions">
            <span className="pl-stat">共 {filtered.length} 人 · 已选 {selectedRows.length} 人</span>
            <Button variant="default" size="sm" onClick={openBatch} disabled={busy}>批量淘汰</Button>
            <Button variant="default" size="sm" onClick={exportCsv} disabled={busy}>导出 CSV</Button>
          </div>

          <DataTable
            flush
            minWidth={1180}
            head={
              <>
                <th>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    onChange={toggleAll}
                    aria-label="全选当前筛选结果"
                  />
                </th>
                <th>项目</th>
                <th>客户</th>
                <th>姓名</th>
                <th>公司 / 职位</th>
                <th>人才状态</th>
                <th>最近联系记录</th>
                <th>操作时间</th>
                <th>用户</th>
                <th>操作</th>
              </>
            }
            footer={`共 ${filtered.length} 人${scope === "mine" ? "（个人）" : "（团队）"}`}
          >
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={10}>
                  <div className="adv-note adv-pad-4">当前分类下暂无候选人，切换左侧分类或清空筛选试试。</div>
                </td>
              </tr>
            ) : (
              filtered.map((r) => (
                <tr key={r.pcId}>
                  <td data-label="选择">
                    <input
                      type="checkbox"
                      checked={selected.has(r.pcId)}
                      onChange={() => toggleOne(r.pcId)}
                      aria-label={`选择 ${r.candidateName}`}
                    />
                  </td>
                  <td data-label="项目">
                    <Link href={`/advisor/projects/${encodeURIComponent(r.projectId)}/pipeline`} className="adv-link">
                      {clip(r.projectTitle, 18)}
                    </Link>
                    <div className="adv-sub">人选 {r.projectTotal} · 推荐 {r.projectRecommended}</div>
                  </td>
                  <td data-label="客户">{clip(r.clientName, 12)}</td>
                  <td data-label="姓名">
                    <Link href={`/advisor/candidates/${encodeURIComponent(r.candidateId)}`} className="adv-link">
                      {r.candidateName}
                    </Link>
                  </td>
                  <td data-label="公司 / 职位">
                    <div className="adv-cell-stack">
                      <span>{clip(r.currentCompany, 16) || "—"}</span>
                      <span className="adv-sub">{clip(r.currentPosition, 16) || "—"}</span>
                    </div>
                  </td>
                  <td data-label="人才状态">
                    <div className="adv-cell-stack">
                      <span>{stageBadge(r)}</span>
                      {r.outcome && (
                        <span>
                          <Tag tone={OUTCOME_TONES[r.outcome] || "neutral"} size="sm" title={r.outcomeReason || undefined}>
                            {outcomeLabel(r.outcome)}
                          </Tag>
                        </span>
                      )}
                    </div>
                  </td>
                  <td data-label="最近联系记录">
                    {r.lastCommText ? (
                      <>
                        <div title={r.lastCommText}>{clip(r.lastCommText, 22)}</div>
                        <div className="adv-sub">{fmtDateTime(r.lastCommAt)}</div>
                      </>
                    ) : (
                      <span className="adv-sub">—</span>
                    )}
                  </td>
                  <td data-label="操作时间">
                    <span className="adv-sub">{fmtDate(r.updatedAt)}</span>
                  </td>
                  <td data-label="用户">
                    <span className="adv-sub">{r.ownerName}</span>
                  </td>
                  <td data-label="操作">
                    <CandidateActionMenu
                      pcId={r.pcId}
                      candidateId={r.candidateId}
                      projectId={r.projectId}
                      candidateName={r.candidateName}
                      projectTitle={r.projectTitle}
                      stage={r.stage}
                      nextRound={r.nextRound}
                      onChanged={onChanged}
                    />
                  </td>
                </tr>
              ))
            )}
          </DataTable>
        </section>
      </div>

      {batchOpen && typeof document !== "undefined" && createPortal(
        <div className="pg-modal" onClick={() => !busy && setBatchOpen(false)}>
          <div className="pg-modal__panel" onClick={(e) => e.stopPropagation()}>
            <div className="pg-modal__hd">
              <h3 className="pg-modal__title">批量淘汰 · {selectedRows.length} 人</h3>
              <Button variant="ghost" size="sm" onClick={() => !busy && setBatchOpen(false)} disabled={busy}>关闭</Button>
            </div>
            <div className="pg-modal__bd">
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pl-batch-outcome">结局</label>
                <select
                  id="pl-batch-outcome"
                  className="ds-field__control"
                  value={batchOutcome}
                  onChange={(e) => setBatchOutcome(e.target.value)}
                  disabled={busy}
                >
                  <option value="">请选择结局</option>
                  {OUTCOME_KEYS.map((k) => (
                    <option key={k} value={k}>{OUTCOME_LABELS[k]}</option>
                  ))}
                </select>
              </div>
              <div className="ds-field">
                <label className="ds-field__label" htmlFor="pl-batch-reason">结局原因 (必填)</label>
                <input
                  id="pl-batch-reason"
                  className="ds-field__control"
                  maxLength={500}
                  placeholder="例: 客户面试不通过 / 候选人放弃"
                  value={batchReason}
                  onChange={(e) => setBatchReason(e.target.value)}
                  disabled={busy}
                />
              </div>
              {batchErr && (
                <div className="pg-notice pg-notice--danger"><span>{batchErr}</span></div>
              )}
            </div>
            <div className="pg-modal__ft">
              <Button variant="default" onClick={() => setBatchOpen(false)} disabled={busy}>取消</Button>
              <Button variant="danger" onClick={submitBatch} disabled={busy || !!batchErr} loading={busy}>
                确认淘汰 {selectedRows.length} 人
              </Button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

// ============== 2) 流程看板 (跨项目漏斗 10 列) ==============

function FunnelBoard({ data, onChanged }: { data: PipelineOverviewData; onChanged: () => void }) {
  const hasMine = data.rows.some((r) => r.ownerId === data.me.id);
  const [groupBy, setGroupBy] = useState<"advisor" | "client">("advisor");
  const [selectedId, setSelectedId] = useState<string>(hasMine ? data.me.id : "");

  const advisorOptions = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of data.rows) if (r.ownerId) m.set(r.ownerId, r.ownerName);
    return Array.from(m, ([id, name]) => ({ id, name }));
  }, [data.rows]);

  const filtered = useMemo(
    () =>
      data.rows.filter((r) =>
        groupBy === "advisor" ? (!selectedId || r.ownerId === selectedId) : (!selectedId || r.clientId === selectedId),
      ),
    [data.rows, groupBy, selectedId],
  );

  const buckets = useMemo(() => {
    const m: Record<string, PipelineOverviewRow[]> = {};
    for (const c of FUNNEL_COLUMNS) m[c.key] = [];
    let excluded = 0;
    for (const r of filtered) {
      const k = funnelColumnOf({ stage: r.stage, latestRound: r.latestRound, overdueOnboard: r.overdueOnboard });
      if (k) m[k].push(r);
      else excluded += 1;
    }
    return { m, excluded };
  }, [filtered]);

  return (
    <div>
      <div className="pl-board-head">
        <button
          type="button"
          className={`pl-cat pl-cat--chip ${groupBy === "advisor" ? "pl-cat--on" : ""}`}
          onClick={() => { setGroupBy("advisor"); setSelectedId(hasMine ? data.me.id : ""); }}
        >
          按顾问
        </button>
        <button
          type="button"
          className={`pl-cat pl-cat--chip ${groupBy === "client" ? "pl-cat--on" : ""}`}
          onClick={() => { setGroupBy("client"); setSelectedId(""); }}
        >
          按客户
        </button>
        <select
          className="ds-field__control"
          value={selectedId}
          onChange={(e) => setSelectedId(e.target.value)}
          aria-label={groupBy === "advisor" ? "选择顾问" : "选择客户"}
        >
          <option value="">{groupBy === "advisor" ? "全部顾问" : "全部客户"}</option>
          {groupBy === "advisor"
            ? advisorOptions.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)
            : data.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <span className="pl-stat">
          进行中漏斗 {filtered.length - buckets.excluded} 人
          {buckets.excluded > 0 ? ` · 未入列 ${buckets.excluded} 人（未推荐 / 淘汰 / 离职等）` : ""}
        </span>
      </div>

      <div className="adv-pipeline">
        {FUNNEL_COLUMNS.map((c) => {
          const cards = buckets.m[c.key] || [];
          return (
            <div key={c.key} className="adv-pipeline__col">
              <div className="adv-pipeline__head">
                <Tag tone="neutral" size="sm">{c.label}</Tag>
                <span className="adv-pipeline__count">{cards.length}</span>
              </div>
              {cards.length === 0 ? (
                <div className="adv-pipeline__empty">暂无</div>
              ) : (
                cards.map((r) => (
                  <div key={r.pcId} className="adv-pipeline__card">
                    <div className="adv-pipeline__cardtop">
                      <Link href={`/advisor/candidates/${encodeURIComponent(r.candidateId)}`} className="adv-pipeline__name">
                        {r.candidateName}
                      </Link>
                      <CandidateActionMenu
                        pcId={r.pcId}
                        candidateId={r.candidateId}
                        projectId={r.projectId}
                        candidateName={r.candidateName}
                        projectTitle={r.projectTitle}
                        stage={r.stage}
                        nextRound={r.nextRound}
                        onChanged={onChanged}
                      />
                    </div>
                    <div className="adv-pipeline__meta">
                      {clip(r.currentCompany, 16) || "—"}
                      {r.currentPosition ? ` · ${clip(r.currentPosition, 14)}` : ""}
                    </div>
                    <div className="adv-pipeline__meta">
                      {clip(r.projectTitle, 14)}（{clip(r.clientName, 10)}）
                    </div>
                    <div className="adv-pipeline__meta">{stageBadge(r)}</div>
                  </div>
                ))
              )}
            </div>
          );
        })}
      </div>
      <div className="adv-hint adv-mt-3">
        说明: 与品聘「Pipeline流程看板」同口径 —— 推荐 / 一面 / 二面 / 多面 / 终试 / 谈薪 / Offer / 逾期未入职 / 入职[保证期中] / 过保；
        未推荐、淘汰、离职等不入漏斗列。面试轮次取最新一条面试记录（1=一面 2=二面 3=终试 4+/HR面=多面）。
      </div>
    </div>
  );
}

// ============== 3) 团队漏斗统计表 ==============

const TEAM_COLS: { key: string; label: string }[] = [
  { key: "unrecommended", label: "未推荐" },
  { key: "recommended", label: "推荐" },
  { key: "interview_1", label: "一面" },
  { key: "interview_2", label: "二面" },
  { key: "interview_multi", label: "多面" },
  { key: "interview_final", label: "终试" },
  { key: "negotiating", label: "谈薪" },
  { key: "offered", label: "Offer" },
  { key: "overdue_onboard", label: "逾期未入职" },
  { key: "hired", label: "入职保证期中" },
  { key: "onJob", label: "过保" },
  { key: "failed_probation", label: "未过保" },
  { key: "rejected", label: "淘汰" },
];

function TeamFunnel({ data }: { data: PipelineOverviewData }) {
  const rows = useMemo(() => {
    const map = new Map<string, { ownerId: string; ownerName: string; counts: Record<string, number>; total: number }>();
    for (const r of data.rows) {
      const key = r.ownerId || "—";
      let rec = map.get(key);
      if (!rec) {
        rec = { ownerId: key, ownerName: r.ownerName, counts: {}, total: 0 };
        map.set(key, rec);
      }
      rec.total += 1;
      const bump = (k: string) => { rec!.counts[k] = (rec!.counts[k] || 0) + 1; };
      const stage = normalizePipelineStage(r.stage);
      if (stage === "sourced") bump("unrecommended");
      const f = funnelColumnOf({ stage: r.stage, latestRound: r.latestRound, overdueOnboard: r.overdueOnboard });
      if (f) bump(f);
      const cat = pipelineCategoryOf(r);
      if (cat === "failed_probation") bump("failed_probation");
      if (stage === "rejected") bump("rejected");
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total);
  }, [data.rows]);

  const totals = useMemo(() => {
    const t: Record<string, number> = {};
    let total = 0;
    for (const r of rows) {
      total += r.total;
      for (const c of TEAM_COLS) t[c.key] = (t[c.key] || 0) + (r.counts[c.key] || 0);
    }
    return { t, total };
  }, [rows]);

  return (
    <div>
      <div className="adv-note adv-mb-3">
        按顾问一行 × 阶段计数（对标品聘「Pipeline 业绩预测」）。范围: {data.scopeAll ? "全站" : "本人及下级链"}；
        未推荐 = 已寻访未推荐；推荐列 = 已推荐/已沟通；其余按漏斗列归集。
      </div>
      <DataTable
        flush
        minWidth={1180}
        head={
          <>
            <th>顾问</th>
            {TEAM_COLS.map((c) => (
              <th key={c.key}>{c.label}</th>
            ))}
            <th>合计</th>
          </>
        }
        footer={`共 ${rows.length} 位顾问 · ${totals.total} 条候选人记录`}
      >
        {rows.length === 0 ? (
          <tr>
            <td colSpan={TEAM_COLS.length + 2}>
              <div className="adv-note adv-pad-4">暂无候选人数据</div>
            </td>
          </tr>
        ) : (
          <>
            {rows.map((r) => (
              <tr key={r.ownerId}>
                <td data-label="顾问">{r.ownerName}</td>
                {TEAM_COLS.map((c) => (
                  <td key={c.key} data-label={c.label}>{r.counts[c.key] || 0}</td>
                ))}
                <td data-label="合计"><strong>{r.total}</strong></td>
              </tr>
            ))}
            <tr>
              <td data-label="顾问"><strong>合计</strong></td>
              {TEAM_COLS.map((c) => (
                <td key={c.key} data-label={c.label}><strong>{totals.t[c.key] || 0}</strong></td>
              ))}
              <td data-label="合计"><strong>{totals.total}</strong></td>
            </tr>
          </>
        )}
      </DataTable>
    </div>
  );
}
