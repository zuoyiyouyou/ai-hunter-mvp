"use client";

// AI Hunter · 项目详情页「加入候选人」选择器 (2026-12-14)
//
// 外部 Agent 12-14 反馈: 项目详情页「从公共人才库或我的候选人加入」**只是两个链接**,
// 点过去还要自己找人、回来再操作 —— 「这一步目前卡住, 没打通」。
//
// 这里给一个**当场就能做完**的入口:
//   搜索 → 列出候选人 → 点「加入」→ 直接进本项目 → 列表自动刷新。
//
// 为什么用 POST /api/candidates/search 而不是 GET /api/advisor/candidates:
//   - /api/advisor/candidates 是**按角色 scope** 过滤的 (advisor 只能拿到自己名下项目里的候选人),
//     而「评估合适的候选人直接进项目」需要的是**工作空间全量**;
//   - /api/candidates/search 按 workspace 隔离并返回全量候选人, 且支持自然语言
//     (「北京的后端」「Java 8 年」), 是现成的搜索入口。
//   它内部走 LLM 解析查询 ⇒ 只在用户点「搜索」时调一次, 不做逐字符实时搜索。
//
// ⚠️ 刷新方式 (2026-12-14 实测踩坑):
//   项目详情页 page.tsx 是 **client component**, 数据在 `useEffect(() => load(), [projectId])` 里拉。
//   这种结构下 router.refresh() **不会重跑 useEffect** —— 实测点「加入」拿到 200、
//   服务端关联数从 0 变 2, 但页面「项目候选人 (N 人)」还是 0, 必须手动 reload。
//   所以这里不靠 router.refresh(), 而是让父组件把 load() 传进来 (onChanged) 直接调。

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ds";
import { AddToProjectButton } from "@/components/AddToProjectButton";

interface SearchHit {
  id: string;
  name?: string | null;
  currentCompany?: string | null;
  currentPosition?: string | null;
  totalWorkYears?: number | null;
}

export function AddCandidatePicker({
  projectId,
  projectTitle,
  onChanged,
}: {
  projectId: string;
  projectTitle?: string;
  /** 加入成功后调用, 让父组件重拉项目候选人列表 (父组件是 client component, router.refresh 无效) */
  onChanged?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  useEffect(() => setMounted(true), []);

  const close = useCallback(() => {
    setOpen(false);
    setError(null);
  }, []);

  const doSearch = useCallback(async () => {
    setSearching(true);
    setError(null);
    try {
      const r = await fetch("/api/candidates/search", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError(j?.message || j?.error || `搜索失败 (HTTP ${r.status})`);
        setHits(null);
        return;
      }
      setHits(j.candidates || []);
      if (!(j.candidates || []).length) {
        setError("没搜到匹配的候选人。换个关键词试试, 或用姓名/公司名。");
      }
    } catch (e: any) {
      setError(e?.message || "搜索失败, 请检查网络");
      setHits(null);
    } finally {
      setSearching(false);
    }
  }, [query]);

  const handleDone = useCallback(() => {
    // 加入成功 → 让父组件重拉项目候选人列表 (父组件是 client component, router.refresh 无效)
    onChanged?.();
  }, [onChanged]);

  return (
    <>
      <Button
        variant="primary"
        size="md"
        onClick={() => {
          setOpen(true);
          setHits(null);
          setError(null);
        }}
      >
        加入候选人
      </Button>

      {open && mounted && createPortal(
        <div className="adv-modal-mask" onClick={close}>
          <div className="adv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="adv-modal__hd">
              <span className="adv-modal__title">
                加入候选人{projectTitle ? ` · ${projectTitle}` : ""}
              </span>
              <Button variant="ghost" size="sm" onClick={close}>
                关闭
              </Button>
            </div>
            <div className="adv-modal__bd">
              <div className="adv-note">
                搜到人后点「加入」直接进本项目。可以按姓名、公司、职位搜, 也支持自然语言
                (例如「北京的后端」「Java 8 年」)。
              </div>

              <div className="adv-field">
                <span className="adv-field__label">搜索候选人</span>
                <div className="pg-row adv-picker-row">
                  <input
                    className="ds-field__control"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !searching) doSearch();
                    }}
                    placeholder="姓名 / 公司 / 职位"
                    aria-label="搜索候选人"
                  />
                  <Button variant="primary" size="sm" onClick={doSearch} disabled={searching || !query.trim()}>
                    {searching ? "搜索中..." : "搜索"}
                  </Button>
                </div>
              </div>

              {error && (
                <div className="adv-picker-err">{error}</div>
              )}

              {hits && hits.length > 0 && (
                <div className="adv-picker-hits">
                  <table className="ds-table__table adv-picker-table">
                    <thead>
                      <tr>
                        <th>候选人</th>
                        <th className="adv-picker-col-op">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {hits.map((h) => (
                        <tr key={h.id}>
                          <td>
                            <div>{h.name || "未命名"}</div>
                            <div className="adv-sub">
                              {[h.currentPosition, h.currentCompany, h.totalWorkYears ? `${h.totalWorkYears} 年` : null]
                                .filter(Boolean)
                                .join(" · ") || "—"}
                            </div>
                          </td>
                          <td>
                            <AddToProjectButton
                              candidateId={h.id}
                              candidateName={h.name || undefined}
                              projectId={projectId}
                              projectTitle={projectTitle}
                              onDone={handleDone}
                              variant="default"
                              size="sm"
                              label="加入"
                            />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
