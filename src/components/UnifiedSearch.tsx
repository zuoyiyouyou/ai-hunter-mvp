"use client";

// AI Hunter · 顶部统一搜索栏 (S8-d 重构)
// - 单输入框: 删掉 dropdown 内嵌的第二个 input (之前两个 input 绑同一 state, 焦点打架)
// - 显式模式开关: 关键字 / AI 搜索分段切换, 不再用正则猜意图
//   (之前 /以上|大厂|最近|架构师|资深|高级|落地|经验/ 误判——搜"Java 架构师"纯关键词
//    也误走 LLM 通道白等 5-30s)
// - fillSuggestion 直接传 query 调搜索, 不再 setTimeout(50) 赌 state 更新
// - 推荐 query 换 PCB 行业示例 (与当前业务匹配)
// - ⌘K 聚焦, Esc 关闭, 0 emoji
// 说明: v750-* 类名是旧样式层 (globals.css) 的业务类, 由主控统一迁移/下线;
//       本组件只补自己需要的增量样式 (cmp-uni-*), 不改动共享旧层。

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "@/components/ui/Icon";

const SUGGESTED_QUERIES = [
  "惠州 8 年以上 HDI 生产经理, PCB 大厂背景",
  "昆山 5 年以上 压合工艺主管, 最近 7 天活跃",
  "东莞 高多层板 品质经理, 本科以上",
  "深圳 服务器板 制程经理, 有带团队经验",
];

export function UnifiedSearch() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  // S8-d: 显式模式开关, 默认关键字搜索 (快); AI 搜索由用户主动选
  const [aiMode, setAiMode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<any[] | null>(null);
  const [parsed, setParsed] = useState<any | null>(null);
  const [count, setCount] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // ⌘K / Ctrl+K 聚焦, Esc 关闭
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
      } else if (e.key === "Escape") {
        setOpen(false);
        inputRef.current?.blur();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // 点击外部关闭
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  // S8-d: query 直接传参, 不依赖 state 时序
  async function runSearch(query: string) {
    const keyword = query.trim();
    if (!keyword) return;
    if (!aiMode) {
      // 关键字搜索: 跳候选人列表页
      router.push(`/advisor/candidates?q=${encodeURIComponent(keyword)}`);
      setOpen(false);
      return;
    }
    // AI 搜索: 小有解析自然语言意图
    setLoading(true);
    setParsed(null);
    setResults(null);
    setCount(0);
    try {
      const r = await fetch("/api/candidates/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        // 2026-12-10: 去掉 workspaceId —— 服务端自 2026-12-04 起一律用
        // resolveCallerWorkspace(caller.id) 服务端裁定, 忽略 body 里的 workspaceId。
        // 这里原来写死 "ws-default-001" (生产不存在的 id), 属于误导性死参数。
        body: JSON.stringify({ query: keyword }),
      });
      const data = await r.json();
      if (data.ok) {
        setResults(data.candidates || []);
        setParsed(data.parsed || null);
        setCount(data.count || 0);
      } else {
        setParsed({ explanation: data.message || "搜索失败" });
        setResults([]);
      }
    } catch (err: any) {
      setParsed({ explanation: err?.message || "网络错误" });
      setResults([]);
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    runSearch(q);
  }

  const fillSuggestion = (s: string) => {
    setQ(s);
    setAiMode(true);
    setOpen(true);
    runSearch(s); // 直接传 query, 不等 state
  };

  const clearAll = () => {
    setResults(null);
    setParsed(null);
    setQ("");
    inputRef.current?.focus();
  };

  return (
    <div ref={wrapperRef} className="v750-global-search">
      <Icon name="search" size={14} className="v750-search-icon" />
      <input
        ref={inputRef}
        type="text"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => { if (e.key === "Enter") handleSubmit(e); }}
        placeholder={aiMode ? "用自然语言描述要找的人选 ..." : "搜索候选人 / 项目 / 客户 ..."}
        className="v750-search-input"
        aria-label="全局搜索"
      />
      <span className="v750-search-shortcut">⌘ K</span>

      {open && (
        <div className="v750-search-dropdown">
          {/* 模式开关: 关键字 / AI 搜索 (显式, 不再正则猜) */}
          {!loading && !results && (
            <>
              <div className="v750-dropdown-chips cmp-uni-chips">
                <span className="v750-chips-label">模式:</span>
                <button
                  type="button"
                  className={`v750-chip ${!aiMode ? "cmp-uni-chip--on" : ""}`}
                  onClick={() => setAiMode(false)}
                >
                  关键字搜索
                </button>
                <button
                  type="button"
                  className={`v750-chip ${aiMode ? "cmp-uni-chip--on" : ""}`}
                  onClick={() => setAiMode(true)}
                >
                  AI 搜索 (自然语言)
                </button>
              </div>
              {aiMode ? (
                <>
                  <div className="v750-dropdown-title">智能搜索</div>
                  <div className="v750-dropdown-sub">用自然语言查候选人, 小有自动解析意图并过滤 (5-30s), 输入后按 Enter</div>
                  <div className="v750-dropdown-chips">
                    <span className="v750-chips-label">试试:</span>
                    {SUGGESTED_QUERIES.map((s, i) => (
                      <button key={i} type="button" className="v750-chip" onClick={() => fillSuggestion(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="v750-dropdown-title">关键字搜索</div>
                  <div className="v750-dropdown-sub">按姓名 / 公司 / 职位关键字即时跳转候选人列表, 按 Enter 搜索</div>
                </>
              )}
            </>
          )}

          {/* 加载中 */}
          {loading && (
            <div className="v750-dropdown-loading">小有解析中... (5-30s)</div>
          )}

          {/* AI 搜索结果 */}
          {!loading && results && (
            <>
              {parsed?.explanation && (
                <div className="v750-dropdown-parsed">
                  <div className="v750-parsed-label">小有解析的查询意图</div>
                  <div className="v750-parsed-explanation">{parsed.explanation}</div>
                  {parsed && Object.keys(parsed).filter(k => !["explanation"].includes(k) && parsed[k] != null).length > 0 && (
                    <div className="v750-parsed-tags">
                      {parsed.location && <span className="v750-parsed-tag">{parsed.location}</span>}
                      {parsed.minYears != null && <span className="v750-parsed-tag">≥{parsed.minYears} 年</span>}
                      {parsed.minAge != null && <span className="v750-parsed-tag">≥{parsed.minAge} 岁</span>}
                      {parsed.maxAge != null && <span className="v750-parsed-tag">≤{parsed.maxAge} 岁</span>}
                      {parsed.level && <span className="v750-parsed-tag">{parsed.level}</span>}
                      {parsed.skills?.map((s: string, i: number) => <span key={i} className="v750-parsed-tag blue">{s}</span>)}
                      {parsed.companies?.map((c: string, i: number) => (
                        <span key={i} className="v750-parsed-tag">{"公司: " + c}</span>
                      ))}
                      {parsed.activeDays != null && <span className="v750-parsed-tag yellow">近 {parsed.activeDays} 天活跃</span>}
                      {parsed.tags?.map((t: string, i: number) => <span key={i} className="v750-parsed-tag green">{t}</span>)}
                    </div>
                  )}
                </div>
              )}
              <div className="v750-dropdown-result-count">
                匹配 <b>{count}</b> 个候选人
                <button className="v750-btn-link" onClick={clearAll}>× 清空</button>
              </div>
              {results.length > 0 ? (
                <div className="v750-dropdown-results">
                  {results.slice(0, 6).map((c) => (
                    <a key={c.id} href={`/advisor/candidates/${c.id}`} className="v750-result-item">
                      <div className="v750-result-name">{c.name}</div>
                      <div className="v750-result-meta">{c.currentCompany} · {c.currentLevel} · {c.totalWorkYears}年 · {c.location}</div>
                    </a>
                  ))}
                  {results.length > 6 && (
                    <button className="v750-btn-link" onClick={() => router.push(`/advisor/candidates?q=${encodeURIComponent(q)}`)}>
                      查看全部 {results.length} 个 →
                    </button>
                  )}
                </div>
              ) : (
                <div className="v750-dropdown-empty">没有匹配结果 · 试试调整查询条件</div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
