"use client";

// AI Hunter · 公共人才库 客户端组件
// 嵌入 /advisor/public-pool/page.tsx
// 功能: 候选人列表 + 筛选 (默认收起) + 认领 / 加入项目 + 统计
// 视觉: 设计系统 (PageHeader + StatTile + DataTable + Toolbar)

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  DataTable,
  EmptyState,
  PageHeader,
  StatTile,
  Tag,
  Toolbar,
} from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
// 2026-12-14: 「加入项目」改用共用组件 (与候选人列表页 / 详情页同一套)
import { AddToProjectButton } from "@/components/AddToProjectButton";
// 2026-12-29 品聘借鉴: 鼠标悬浮姓名 → 右侧滑出候选人详情面板
import { CandidatePreviewPanel } from "@/components/CandidatePreviewPanel";
import { ROLE_LABEL, labelOf } from "@/lib/labels";

interface User {
  id: string;
  name: string;
  role: string;
}

interface Candidate {
  id: string;
  name: string;
  currentCompany: string | null;
  currentPosition: string | null;
  currentLevel: string | null;
  location: string | null;
  totalWorkYears: number | null;
  expectedSalary: number | null;
  status: string;
  ownerId: string;
  originalOwnerId: string | null;
  updatedAt: string;
  owner: { id: string; name: string } | null;
  originalOwner: { id: string; name: string } | null;
  claimed: boolean;
}

interface Stats {
  total: number;
  claimedCount: number;
  claimRate: number;
  topOwners: { userId: string; name: string; role: string | null; count: number }[];
  topOriginalOwners: { userId: string; name: string; role: string | null; count: number }[];
  statusDistribution: { status: string; count: number }[];
}

interface Props {
  me: User;
  initialData: {
    candidates: Candidate[];
    userMap: Record<string, { id: string; name: string; role: string | null }>;
  } & Stats;
}

const STATUS_OPTIONS = [
  { value: "", label: "全部状态" },
  { value: "active", label: "在库" },
  { value: "passive", label: "在看机会" },
  { value: "interviewing", label: "面试中" },
  { value: "offered", label: "已发 Offer" },
  { value: "placed", label: "已入职" },
  { value: "archived", label: "归档" },
];

const STATUS_TONE: Record<string, "accent" | "warn" | "info" | "ok" | "neutral"> = {
  active: "accent",
  passive: "warn",
  interviewing: "info",
  offered: "accent",
  placed: "ok",
  archived: "neutral",
};

// 地区筛选项
const REGIONS = ["不限", "上海", "北京", "广州", "苏州", "杭州", "深圳", "成都", "武汉", "其他"];

export function PublicPoolClient({ me, initialData }: Props) {
  const [candidates, setCandidates] = useState<Candidate[]>(initialData.candidates);
  const [stats, setStats] = useState<Stats>({
    total: initialData.total,
    claimedCount: initialData.claimedCount,
    claimRate: initialData.claimRate,
    topOwners: initialData.topOwners,
    topOriginalOwners: initialData.topOriginalOwners,
    statusDistribution: initialData.statusDistribution,
  });
  const [loading, setLoading] = useState(false);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 筛选 state
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState("");
  const [minYears, setMinYears] = useState("");
  const [maxYears, setMaxYears] = useState("");
  // 筛选面板默认收起: 首屏只留搜索框 + 筛选入口, 要筛再展开
  const [filterOpen, setFilterOpen] = useState(false);
  const [region, setRegion] = useState("不限");
  const [claimedFilter, setClaimedFilter] = useState<"all" | "claimed" | "unclaimed">("all");
  // 2026-12-11: 原来叫「含我负责的」(includeMine), 但后端实现是"不加任何 owner 过滤",
  //   勾上返回的是**所有人**, 不勾反而把"我负责的"全排掉 ——
  //   维护者批量导入 12 人后打开公共人才库看到「没有符合条件的候选人」。
  //   现在语义反过来: 默认不过滤(自己负责的也在列表里, 行尾标「已是您的」),
  //   勾这个才只看别人负责的。
  const [onlyOthers, setOnlyOthers] = useState(false);
  const [ownerFilter, setOwnerFilter] = useState("");

  const fetchCandidates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (keyword) params.set("keyword", keyword);
      if (status) params.set("status", status);
      if (minYears) params.set("minYears", minYears);
      if (maxYears) params.set("maxYears", maxYears);
      if (ownerFilter) params.set("ownerId", ownerFilter);
      if (onlyOthers) params.set("onlyOthers", "1");
      // 2026-11-29 修 P1-4: 这两个筛选器原来只改本地 state, 不参与查询 ⇒ 点了没反应
      if (region && region !== "不限") params.set("region", region);
      if (claimedFilter !== "all") params.set("claimed", claimedFilter);
      params.set("limit", "50");

      const r = await fetch(`/api/public-pool/candidates?${params}`, { credentials: "same-origin" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.message || j.error || `HTTP ${r.status}`);
      setCandidates(j.candidates);
    } catch (e: any) {
      setError(e?.message || "加载失败");
    } finally {
      setLoading(false);
    }
  }, [keyword, status, minYears, maxYears, ownerFilter, onlyOthers, region, claimedFilter]);

  const fetchStats = useCallback(async () => {
    try {
      const r = await fetch("/api/public-pool/stats", { credentials: "same-origin" });
      const j = await r.json();
      if (j.ok) {
        setStats({
          total: j.totalCandidates,
          claimedCount: j.claimedCandidates,
          claimRate: j.claimRate,
          topOwners: j.topOwners,
          topOriginalOwners: j.topOriginalOwners,
          statusDistribution: j.statusDistribution,
        });
      }
    } catch {}
  }, []);

  // "认领" → "加入项目": 评估合适 → 顾问把候选人加入自己的项目 → ownerId 不变
  //
  // 2026-12-14 (维护者): 「加入项目」改用共用的 AddToProjectButton 组件
  //   (与候选人列表页 / 详情页同一套弹窗与端点), 本文件里原来那套
  //   add-to-project 状态 + modal 已删除 —— 两套并存会让人以为有两个入口。
  //   端点差异见 src/components/AddToProjectButton.tsx 顶部注释。

  useEffect(() => {
    // 2026-12-08 (第三批): fetchStats 原来【从不在 mount 时调用】——
    //   它只在「认领成功 / 加入项目成功」之后才跑 ⇒ 公共池页首屏的统计区块
    //   (total / claimedCount / topOwners / statusDistribution) 永远是 0 或 "-",
    //   直到用户手动操作一次才刷新出数据。挂到 mount 上。
    fetchStats();
  }, [fetchStats]);

  // 一键认领 (把候选人 ownerId 改成自己, 不进项目)
  const handleClaim = async (id: string) => {
    if (claimingId) return;
    setClaimingId(id);
    setError(null);
    try {
      const r = await fetch(`/api/public-pool/candidates/${id}/claim`, {
        method: "POST",
        credentials: "same-origin",
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.message || j.error || `HTTP ${r.status}`);
      await Promise.all([fetchCandidates(), fetchStats()]);
    } catch (e: any) {
      setError(e?.message || "认领失败");
    } finally {
      setClaimingId(null);
    }
  };

  // 初始加载 + 筛选变化时刷新
  useEffect(() => {
    fetchCandidates();
  }, [fetchCandidates]);

  // 当前生效的筛选条件 (工具栏 chips 用)
  const activeFilters = [
    keyword ? { key: "keyword", label: `搜索 ${keyword}`, clear: () => setKeyword("") } : null,
    status
      ? {
          key: "status",
          label: `状态 ${STATUS_OPTIONS.find((o) => o.value === status)?.label || status}`,
          clear: () => setStatus(""),
        }
      : null,
    region !== "不限" ? { key: "region", label: `地区 ${region}`, clear: () => setRegion("不限") } : null,
    claimedFilter !== "all"
      ? {
          key: "claimed",
          label: `认领 ${claimedFilter === "claimed" ? "已认领" : "未认领"}`,
          clear: () => setClaimedFilter("all"),
        }
      : null,
    minYears ? { key: "minYears", label: `最短 ${minYears} 年`, clear: () => setMinYears("") } : null,
    maxYears ? { key: "maxYears", label: `最长 ${maxYears} 年`, clear: () => setMaxYears("") } : null,
    ownerFilter ? { key: "owner", label: `负责人 ${ownerFilter}`, clear: () => setOwnerFilter("") } : null,
    onlyOthers ? { key: "others", label: "只看别人负责的", clear: () => setOnlyOthers(false) } : null,
  ].filter(Boolean) as { key: string; label: string; clear: () => void }[];

  const clearAllFilters = () => {
    setKeyword("");
    setStatus("");
    setRegion("不限");
    setClaimedFilter("all");
    setMinYears("");
    setMaxYears("");
    setOwnerFilter("");
    setOnlyOthers(false);
  };

  const unclaimedCount = Math.max(stats.total - stats.claimedCount, 0);
  const activeCount = stats.statusDistribution.find((s) => s.status === "active")?.count ?? 0;

  return (
    <div className="adv-page">
      <PageHeader
        title="公共人才库"
        description="全员可见的内部人才市场 · 一键认领到您的名下"
        actions={
          <span className="adv-note">
            当前用户: <b>{me.name}</b>
          </span>
        }
      />

      {/* 错误提示 */}
      {error && (
        <div className="adv-mb-4">
          <Banner tone="danger">{error}</Banner>
        </div>
      )}

      {/* 统计卡片 */}
      <div className="adv-grid-4 adv-mb-5">
        <StatTile label="总候选人" value={stats.total} accent />
        <StatTile label="已被认领" value={stats.claimedCount} hint={`认领率 ${stats.claimRate}%`} />
        <StatTile label="待认领" value={unclaimedCount} hint="尚未被认领" />
        <StatTile label="在库" value={activeCount} hint="状态为在库" tone="ok" />
      </div>

      {/* Top 10 认领人 + 状态分布 */}
      <div className="adv-grid-2 adv-mb-5">
        <Card>
          <CardHeader title="Top 10 认领人 (接过谁)" />
          <CardBody>
            {stats.topOwners.length === 0 ? (
              <div className="adv-note">暂无认领记录</div>
            ) : (
              <table className="adv-mini-table">
                <tbody>
                  {stats.topOwners.map((o, i) => (
                    <tr key={o.userId}>
                      <td className="adv-mini-table__rank">{i + 1}</td>
                      <td>{o.name}</td>
                      <td className="adv-sub">{labelOf(ROLE_LABEL, o.role)}</td>
                      <td className="adv-money adv-money--strong">{o.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="状态分布" />
          <CardBody>
            {stats.statusDistribution.length === 0 ? (
              <div className="adv-note">暂无数据</div>
            ) : (
              <table className="adv-mini-table">
                <tbody>
                  {stats.statusDistribution.map((s) => (
                    <tr key={s.status}>
                      <td>{STATUS_OPTIONS.find((o) => o.value === s.status)?.label || s.status}</td>
                      <td className="adv-money adv-money--strong">{s.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardBody>
        </Card>
      </div>

      {/* 工具栏: 搜索 + 筛选入口 + 已选条件 */}
      <Toolbar
        className="adv-mb-3"
        left={
          <>
            <input
              className="ds-field__control adv-toolbar__search"
              type="text"
              placeholder="搜索候选人 (姓名、公司、职位、备注、手机、邮箱)"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              aria-label="搜索候选人"
            />
            <Button
              variant="default"
              onClick={() => setFilterOpen((v) => !v)}
              aria-expanded={filterOpen}
              icon={<Icon name="filter" size={16} />}
            >
              筛选{activeFilters.length > 0 ? ` ${activeFilters.length}` : ""}
            </Button>
            {activeFilters.length > 0 && (
              <>
                <div className="adv-row">
                  {activeFilters.map((f) => (
                    <span key={f.key} className="adv-chip">
                      {f.label}
                      <button
                        className="adv-chip__x"
                        onClick={f.clear}
                        aria-label={`清除筛选 ${f.label}`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <Button variant="ghost" size="sm" onClick={clearAllFilters}>
                  清空
                </Button>
              </>
            )}
          </>
        }
        right={
          <>
            <Link href="/advisor/candidates" className="ds-btn ds-btn--ghost ds-btn--md">
              我的候选人
            </Link>
            <Button
              variant="default"
              onClick={fetchCandidates}
              icon={<Icon name="refresh" size={16} />}
              loading={loading}
            >
              刷新
            </Button>
          </>
        }
      />

      {/* 筛选面板 (默认收起) */}
      {filterOpen && (
        <div className="adv-filter adv-mb-4">
          <div className="adv-filter__row">
            <span className="adv-filter__label">地区</span>
            <div className="adv-pills">
              {REGIONS.map((r) => (
                <button
                  key={r}
                  className={`adv-pill ${region === r ? "adv-pill--active" : ""}`}
                  onClick={() => setRegion(r)}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div className="adv-filter__row">
            <span className="adv-filter__label">认领</span>
            <div className="adv-pills">
              <button
                className={`adv-pill ${claimedFilter === "all" ? "adv-pill--active" : ""}`}
                onClick={() => setClaimedFilter("all")}
              >
                全部
              </button>
              <button
                className={`adv-pill ${claimedFilter === "claimed" ? "adv-pill--active" : ""}`}
                onClick={() => setClaimedFilter("claimed")}
              >
                已认领
              </button>
              <button
                className={`adv-pill ${claimedFilter === "unclaimed" ? "adv-pill--active" : ""}`}
                onClick={() => setClaimedFilter("unclaimed")}
              >
                未认领
              </button>
            </div>
          </div>

          <div className="adv-filter__row">
            <span className="adv-filter__label">状态</span>
            <div className="adv-filter__control adv-filter__control--sm">
              <select
                className="ds-field__control"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                aria-label="按状态筛选"
              >
                {STATUS_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="adv-filter__control adv-filter__control--sm">
              <input
                className="ds-field__control"
                type="number"
                step="0.5"
                placeholder="最小年限"
                value={minYears}
                onChange={(e) => setMinYears(e.target.value)}
                aria-label="最小工作年限"
              />
            </div>
            <div className="adv-filter__control adv-filter__control--sm">
              <input
                className="ds-field__control"
                type="number"
                step="0.5"
                placeholder="最大年限"
                value={maxYears}
                onChange={(e) => setMaxYears(e.target.value)}
                aria-label="最大工作年限"
              />
            </div>
            <div className="adv-filter__control adv-filter__control--md">
              <input
                className="ds-field__control"
                value={ownerFilter}
                onChange={(e) => setOwnerFilter(e.target.value)}
                placeholder="按负责人筛选"
                aria-label="按负责人筛选"
              />
            </div>
            <label className="adv-note adv-row adv-pool-other-label">
              <input
                type="checkbox"
                checked={onlyOthers}
                onChange={(e) => setOnlyOthers(e.target.checked)}
              />
              只看别人负责的
            </label>
          </div>
        </div>
      )}

      {/* 候选人列表 */}
      <Card padded={false}>
        <CardBody>
          {candidates.length === 0 ? (
            <EmptyState title="没有符合条件的候选人" description="换个关键词或放宽筛选条件试试" />
          ) : (
            <DataTable
              flush
              minWidth={960}
              head={
                <>
                  <th className="adv-pool-col-140">姓名</th>
                  <th>公司 / 职位</th>
                  <th className="adv-pool-col-80">年限</th>
                  <th className="adv-pool-col-80">期望</th>
                  <th className="adv-pool-col-110">状态</th>
                  <th className="adv-pool-col-140">当前负责人</th>
                  <th className="adv-pool-col-120">原负责人</th>
                  <th className="adv-pool-col-op">操作</th>
                </>
              }
              footer={`共 ${candidates.length} 个公共候选人`}
            >
              {candidates.map((c) => (
                <tr key={c.id}>
                  <td data-label="姓名">
                    <CandidatePreviewPanel candidateId={c.id} name={c.name}>
                      <Link href={`/advisor/candidates/${c.id}`} className="adv-link">
                        {c.name}
                      </Link>
                    </CandidatePreviewPanel>
                    {c.claimed && (
                      <Tag tone="accent" size="sm">
                        已认领
                      </Tag>
                    )}
                  </td>
                  <td data-label="公司 / 职位">
                    <div className="adv-cell-stack">
                      <span>{c.currentCompany || "-"}</span>
                      <span className="adv-sub">
                        {c.currentPosition || "-"} · {c.currentLevel || "-"}
                      </span>
                    </div>
                  </td>
                  <td data-label="年限">{c.totalWorkYears ? `${c.totalWorkYears}年` : "-"}</td>
                  <td data-label="期望">{c.expectedSalary ? `${c.expectedSalary}万` : "-"}</td>
                  <td data-label="状态">
                    <Tag tone={STATUS_TONE[c.status] || "neutral"} size="sm">
                      {STATUS_OPTIONS.find((o) => o.value === c.status)?.label || c.status}
                    </Tag>
                  </td>
                  <td data-label="当前负责人">
                    {c.owner ? (
                      <span>
                        {c.owner.name} <span className="adv-sub">({c.ownerId})</span>
                      </span>
                    ) : (
                      c.ownerId
                    )}
                  </td>
                  <td data-label="原负责人">
                    {c.originalOwner ? (
                      <span>{c.originalOwner.name}</span>
                    ) : (
                      <span className="adv-muted">—</span>
                    )}
                  </td>
                  <td data-label="操作">
                    {/* 2026-12-14 (维护者): 「以这位为例, 两个页面都没有 加入项目 的按钮」
                        原来整块按钮被写在 `c.ownerId === me.id ? "已是您的" : (...)` 的 else 分支里
                        ⇒ **自己负责的候选人看不到「加入项目」**。
                        毛雨汐 ownerId=u-9=当前登录人, 所以公共人才库里也够不着。

                        改法:
                        · 「认领」只对**别人负责的**人有意义 (把自己变成 owner), 自己负责的不用认领 → 保留原判断
                        · 「加入项目」**无条件显示** —— ownerId 是"谁维护这份档案",
                          与"要不要推荐进项目"是两件事
                        · 端点换用 POST /api/projects/[id]/candidates (实测 admin 身份 200 成功);
                          原来那个 /add-to-project 对 admin 返 403 role_forbidden
                        · 统一用共用的 AddToProjectButton 组件 (与候选人列表页/详情页同一套) */}
                    <div className="adv-cell-actions">
                      {c.ownerId !== me.id && (
                        <Button
                          variant="default"
                          size="sm"
                          onClick={() => handleClaim(c.id)}
                          disabled={claimingId === c.id}
                          title="认领到您的名下 (不进项目)"
                        >
                          {claimingId === c.id ? "认领中" : "认领"}
                        </Button>
                      )}
                      {c.ownerId === me.id && <span className="adv-sub">已是您的</span>}
                      <AddToProjectButton
                        candidateId={c.id}
                        candidateName={c.name}
                        onDone={() => Promise.all([fetchCandidates(), fetchStats()])}
                        variant="primary"
                        size="sm"
                        label="加入项目"
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </CardBody>
      </Card>

      {/* 2026-12-14: 「加入项目」modal 已移到共用组件 AddToProjectButton 里
          (候选人列表页 / 详情页 / 公共人才库三处共用同一套), 这里不再重复一份。 */}
    </div>
  );
}
