"use client";

// AI Hunter · 候选人列表「批量加入项目」 (2026-12-14)
//
// 外部 Agent 12-14 反馈: 「候选人列表批量操作里也没有『加入项目』」。
// 之前只有逐行的「加入项目」按钮 —— 勾选 10 个人就得点 10 次。
//
// 实现: 弹窗选一个项目 → 逐个调 POST /api/projects/[id]/candidates。
// 没有批量端点 (仓库里确认过), 但逐个调足够快 (每次几十毫秒), 且能逐条报成功/失败。
//
// ⚠️ 两种「没加成」必须分开归类 (2026-12-14 核对源码后修正):
//   - `already_in_project` → **HTTP 200 + ok:true + action:"already_in_project"**
//     (不是 409!) ⇒ 已在项目中, 属于正常跳过, 不算错。
//   - `candidate_in_offer` → **HTTP 409**, 该候选人被别的项目的 Offer 锁住
//     ⇒ 这是**真没加成**, 要如实报出来, 让顾问知道去关掉那个 Offer。
//   我最初把两者都按 409 处理, 会把 Offer 锁定误报成「已在项目中」, 已修正。

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";

interface ProjectOption {
  id: string;
  title: string;
  clientName?: string | null;
}

export function BatchAddToProjectButton({
  candidateIds,
  size = "sm",
}: {
  candidateIds: string[];
  size?: "sm" | "md";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ added: number; skipped: number; failed: string[] } | null>(null);

  useEffect(() => setMounted(true), []);

  const openModal = useCallback(async () => {
    setOpen(true);
    setError(null);
    setResult(null);
    setSelectedProjectId("");
    setLoading(true);
    try {
      const r = await fetch("/api/advisor/projects?limit=50", { credentials: "same-origin" });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError("项目列表加载失败, 请稍后重试");
        setProjects([]);
      } else {
        setProjects(
          (j.projects || []).map((p: any) => ({
            id: p.id,
            title: p.title,
            clientName: p.clientName ?? null,
          })),
        );
      }
    } catch {
      setError("项目列表加载失败, 请检查网络");
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const close = useCallback(() => {
    if (submitting) return;
    setOpen(false);
    setError(null);
  }, [submitting]);

  const submit = useCallback(async () => {
    if (!selectedProjectId || submitting || candidateIds.length === 0) return;
    setSubmitting(true);
    setError(null);
    const failed: string[] = [];
    let added = 0;
    let skipped = 0;
    try {
      for (const candidateId of candidateIds) {
        try {
          const r = await fetch(`/api/projects/${encodeURIComponent(selectedProjectId)}/candidates`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ candidateId }),
          });
          const j = await r.json().catch(() => null);
          if (r.ok && j?.ok) {
            if (j.action === "already_in_project") {
              // 200 + ok:true + action=already_in_project ⇒ 正常跳过
              skipped += 1;
            } else {
              added += 1;
            }
          } else if (r.status === 409) {
            // Offer 锁定 (candidate_in_offer) ⇒ 真没加成, 带上后端说明
            failed.push(j?.message || j?.error || "该候选人被其他项目的 Offer 锁定");
          } else {
            failed.push(j?.message || j?.error || `HTTP ${r.status}`);
          }
        } catch (e: any) {
          failed.push(e?.message || "网络错误");
        }
      }
      setResult({ added, skipped, failed });
      if (added > 0) router.refresh();
    } finally {
      setSubmitting(false);
    }
  }, [candidateIds, router, selectedProjectId, submitting]);

  return (
    <>
      <Button
        variant="default"
        size={size}
        onClick={openModal}
        disabled={candidateIds.length === 0}
        aria-label="批量加入项目"
      >
        加入项目
      </Button>

      {open && mounted && createPortal(
        <div className="adv-modal-mask" onClick={close}>
          <div className="adv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="adv-modal__hd">
              <span className="adv-modal__title">批量加入项目</span>
              <Button variant="ghost" size="sm" onClick={close} disabled={submitting}>
                取消
              </Button>
            </div>
            <div className="adv-modal__bd">
              <div className="adv-note">
                已选 <b>{candidateIds.length}</b> 位候选人, 选一个项目一次性加进去。
                候选人原负责人不变。
              </div>

              {loading ? (
                <div className="adv-field">
                  <span className="adv-field__label">项目</span>
                  <span className="adv-muted">加载中...</span>
                </div>
              ) : projects.length === 0 ? (
                <div className="adv-note uim-batp-note-warn">
                  暂无可加入的项目。请先到「我的项目」创建一个项目。
                </div>
              ) : (
                <div className="adv-field">
                  <span className="adv-field__label">项目</span>
                  <select
                    className="ds-field__control"
                    value={selectedProjectId}
                    onChange={(e) => setSelectedProjectId(e.target.value)}
                    aria-label="选择要加入的项目"
                  >
                    <option value="">-- 选择项目 --</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                        {p.clientName ? ` (${p.clientName})` : ""}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {error && (
                <div className="uim-batp-err">{error}</div>
              )}

              {result && (
                <div className="uim-batp-result">
                  已加入 <b>{result.added}</b> 人
                  {result.skipped > 0 && <>，已在项目中跳过 <b>{result.skipped}</b> 人</>}
                  {result.failed.length > 0 && (
                    <>
                      ，失败 <b className="uim-batp-danger">{result.failed.length}</b> 人
                      <div className="uim-batp-failed">
                        {result.failed.slice(0, 3).join("；")}
                        {result.failed.length > 3 ? ` …等 ${result.failed.length} 条` : ""}
                      </div>
                    </>
                  )}
                </div>
              )}

              <div className="adv-row adv-row--end">
                {result ? (
                  <Button variant="primary" size="sm" onClick={close}>
                    完成
                  </Button>
                ) : (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={submit}
                    disabled={!selectedProjectId || submitting || projects.length === 0}
                  >
                    {submitting ? "加入中..." : `确认加入 ${candidateIds.length} 人`}
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
