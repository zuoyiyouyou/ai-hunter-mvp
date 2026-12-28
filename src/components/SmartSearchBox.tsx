// AI Hunter · 智能搜索 实际使用组件
// 替代 modal + JSON 的"开发者调试"形式, 直接 input + 搜索 + 候选人卡片结果
//
// 设计: 0 emoji, 单一强调色 + 中性灰, 大输入框 (自然语言), 结果用卡片列表展示
// 不再需要 modal, 不再显示 JSON 响应

"use client";

import { useState } from "react";

import { Tag } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface Candidate {
  id: string;
  name: string;
  currentCompany?: string;
  currentLevel?: string;
  currentPosition?: string;
  totalWorkYears?: number;
  age?: number;
  location?: string;
  expectedSalary?: number;
  skills?: string[];
  updatedAt?: string;
}

interface ParsedQuery {
  location?: string | null;
  minYears?: number | null;
  maxYears?: number | null;
  minAge?: number | null;
  maxAge?: number | null;
  level?: string | null;
  skills?: string[] | null;
  companies?: string[] | null;
  industries?: string[] | null;
  activeDays?: number | null;
  tags?: string[] | null;
  explanation?: string;
}

const SUGGESTED_QUERIES = [
  "上海 8 年以上 Java 架构师, 大厂背景",
  "北京 30+ P7 后端, 最近 3 天活跃",
  "深圳 6 年 React 高级前端, 微前端经验",
  "杭州 P7 资深, Service Mesh 落地经验",
];

export function SmartSearchBox() {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [parsed, setParsed] = useState<ParsedQuery | null>(null);
  const [count, setCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);

  const search = async (q: string) => {
    if (!q.trim()) return;
    setLoading(true);
    setError(null);
    setSearched(true);
    try {
      const r = await fetch("/api/candidates/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        // 2026-12-10: 去掉 workspaceId —— 服务端一律用 resolveCallerWorkspace(caller.id)
        // 服务端裁定并忽略 body 里的 workspaceId, 这里写死 "ws-default-001" 只是误导。
        body: JSON.stringify({ query: q }),
      });
      const data = await r.json();
      if (data.ok) {
        setCandidates(data.candidates || []);
        setParsed(data.parsed);
        setCount(data.count || 0);
      } else {
        setError(data.message || "搜索失败");
        setCandidates([]);
        setCount(0);
      }
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    search(query);
  };

  const fillSuggestion = (s: string) => {
    setQuery(s);
    search(s);
  };

  // 计算 years ago 用于显示
  const yearsAgo = (date?: string) => {
    if (!date) return "未知";
    const days = Math.floor((Date.now() - new Date(date).getTime()) / (1000 * 60 * 60 * 24));
    if (days < 1) return "今天";
    if (days < 7) return `${days} 天前`;
    if (days < 30) return `${Math.floor(days / 7)} 周前`;
    return `${Math.floor(days / 30)} 月前`;
  };

  return (
    <div className="ds-card cmp-ssb-cardwrap">
      <div className="ds-card__bd">
        <div className="cmp-ssb-head">
          <div>
            <h3 className="cmp-ssb-headtitle">智能搜索</h3>
            <div className="cmp-ssb-headsub">用自然语言查候选人, 小有自动解析意图并过滤</div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="cmp-ssb-form">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="例如: 上海 8 年以上 Java 架构师, 大厂背景, 最近 3 天活跃"
            className="ds-field__control cmp-ssb-input"
            disabled={loading}
            aria-label="智能搜索查询"
          />
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="ds-btn ds-btn--primary cmp-ssb-submit"
          >
            {loading ? "搜索中..." : "搜索"}
          </button>
        </form>

        {!searched && (
          <div className="cmp-ssb-suggest">
            <span className="cmp-ssb-trylabel">试试:</span>
            {SUGGESTED_QUERIES.map((s, i) => (
              <button
                key={i}
                type="button"
                onClick={() => fillSuggestion(s)}
                className="cmp-ssb-chip"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        {error && (
          <div className="ds-banner ds-banner--danger cmp-ssb-banner">
            <div className="ds-banner__body">
              <div className="ds-banner__text">{error}</div>
            </div>
          </div>
        )}

        {searched && !loading && !error && (
          <div className="cmp-ssb-result">
            {/* 解析后的过滤条件 */}
            {parsed && (
              <div className="cmp-ssb-intent">
                <div className="cmp-ssb-intenttitle">小有解析的查询意图</div>
                <div className="cmp-ssb-intenttext">{parsed.explanation}</div>
                <div className="cmp-ssb-chips">
                  {parsed.location && (
                    <Tag tone="accent" size="sm">
                      <Icon name="pin" size={10} />
                      {parsed.location}
                    </Tag>
                  )}
                  {parsed.minYears != null && <Tag tone="neutral" size="sm">≥{parsed.minYears} 年</Tag>}
                  {parsed.minAge != null && <Tag tone="neutral" size="sm">≥{parsed.minAge} 岁</Tag>}
                  {parsed.maxAge != null && <Tag tone="neutral" size="sm">≤{parsed.maxAge} 岁</Tag>}
                  {parsed.level && <Tag tone="neutral" size="sm">{parsed.level}</Tag>}
                  {parsed.skills?.map((s, i) => <Tag key={i} tone="accent" size="sm">{s}</Tag>)}
                  {parsed.companies?.map((c, i) => <Tag key={i} tone="neutral" size="sm">公司: {c}</Tag>)}
                  {parsed.activeDays != null && <Tag tone="warn" size="sm">近 {parsed.activeDays} 天活跃</Tag>}
                  {parsed.tags?.map((t, i) => <Tag key={i} tone="ok" size="sm">{t}</Tag>)}
                </div>
              </div>
            )}

            {/* 结果统计 */}
            <div className="cmp-ssb-count">
              匹配 <b>{count}</b> 个候选人
              {count === 0 && <span className="cmp-ssb-hint">· 试试调整查询条件 (放宽年限/城市)</span>}
            </div>

            {/* 候选人卡片列表 */}
            {candidates.length > 0 && (
              <div className="cmp-ssb-grid">
                {candidates.map((c) => (
                  <a
                    key={c.id}
                    href={`/advisor/candidates/${c.id}`}
                    className="ds-card cmp-ssb-card"
                  >
                    <div className="cmp-ssb-candtop">
                      <div className="cmp-ssb-avatar">
                        {c.name?.[0] || "?"}
                      </div>
                      <div className="cmp-ssb-candmain">
                        <div className="cmp-ssb-candname">{c.name}</div>
                        <div className="cmp-ssb-candmeta">
                          {c.currentCompany} · {c.currentLevel} · {c.totalWorkYears}年
                        </div>
                      </div>
                    </div>
                    <div className="cmp-ssb-pos">{c.currentPosition}</div>
                    <div className="cmp-ssb-tags">
                      {c.location && <Tag tone="neutral" size="sm">{c.location}</Tag>}
                      {c.age && <Tag tone="neutral" size="sm">{c.age}岁</Tag>}
                      {c.expectedSalary && <Tag tone="neutral" size="sm">期望 {c.expectedSalary}W</Tag>}
                    </div>
                    {c.skills && c.skills.length > 0 && (
                      <div className="cmp-ssb-tags cmp-ssb-tags--flush">
                        {c.skills.slice(0, 4).map((s, i) => (
                          <Tag key={i} tone="accent" size="sm">{s}</Tag>
                        ))}
                        {c.skills.length > 4 && (
                          <span className="cmp-ssb-more">+{c.skills.length - 4}</span>
                        )}
                      </div>
                    )}
                    {c.updatedAt && (
                      <div className="cmp-ssb-updated">
                        更新于 {yearsAgo(c.updatedAt)}
                      </div>
                    )}
                  </a>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
