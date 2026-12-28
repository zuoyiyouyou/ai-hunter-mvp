// AI Hunter · 「加入项目」共用客户端组件 (2026-12-14)
//
// 起因 (维护者 12-14): 「以这位为例, 两个页面都没有 加入项目 的按钮」
//
// 实测 (生产) 确认的两个事实:
//   1) 候选人列表页 (/advisor/candidates) 根本没有「操作」列 —— 列表只到「最近联系」。
//   2) 候选人详情页只显示「已加入 0 个项目」这个**数字**, 旁边没有任何可点的入口。
//   3) 公共人才库其实**有**按钮, 但它被写在 `c.ownerId === me.id ? "已是您的" : (...)` 的
//      else 分支里 ⇒ 自己负责的候选人 (ownerId == 当前用户) 看不到「加入项目」。
//      毛雨汐 ownerId=u-9 = 当前登录人, 所以两个页面都够不着。
//
// ⚠️ 端点选择 (实测, 别改错):
//   - POST /api/public-pool/candidates/[id]/add-to-project
//       → 对 admin 角色返 **403 role_forbidden**「admin 角色不能加入候选人到项目」
//         (维护者当前账号 u-9 的 role 就是 admin ⇒ 这个接口对您直接不可用)
//   - POST /api/projects/[id]/candidates  { candidateId }
//       → 实测 **200 created**「已将候选人 毛雨汐 加入项目 总裁办主任」
//         同样做 Offer 阶段锁定 (409 candidate_in_offer) 与"已在项目中"判断。
//   ⇒ 本组件走**后者** (维护者 12-14 拍板: 谁在用都能加)。
//
// 设计:
//   - 项目列表来自 GET /api/advisor/projects?limit=50 (顾问可见的项目)
//   - 成功/失败都给明确提示, 成功后回调 onDone 让调用方刷新 (详情页要更新「已加入 N 个项目」)
//   - 弹窗用 createPortal 挂到 document.body —— 修 stacking context
//     (公共人才库那版就是因此才用 portal, 侧栏/表格的 z-index 会盖住普通 modal)

"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ds";

interface ProjectOption {
  id: string;
  title: string;
  clientName?: string | null;
}

export function AddToProjectButton({
  candidateId,
  candidateName,
  onDone,
  variant = "default",
  size = "sm",
  label = "加入项目",
  title,
  projectId,
  projectTitle,
}: {
  candidateId: string;
  candidateName?: string;
  /** 加入成功后的回调 (父组件用它刷新列表 / 「已加入 N 个项目」计数) */
  onDone?: () => void;
  variant?: "default" | "primary" | "ghost";
  size?: "sm" | "md";
  label?: string;
  title?: string;
  /**
   * 已经确定项目时直接传 (2026-12-14)。
   * 场景: 项目详情页 / 岗位适配排序页 —— 页面上下文里就是这一个项目,
   * 没必要再弹一次项目选择器, 直接「加入」即可。
   * 不传 = 弹窗让用户选项目 (候选人列表 / 公共人才库用的就是这种)。
   */
  projectId?: string;
  projectTitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [mounted, setMounted] = useState(false);
  // 直接加入模式 (projectId 已知) 的成功反馈
  const [justAdded, setJustAdded] = useState(false);

  useEffect(() => setMounted(true), []);

  // 打开弹窗时才拉项目 (别在列表里给每行都发一次请求)
  const openModal = useCallback(async () => {
    setOpen(true);
    setError(null);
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
    if (!selectedProjectId || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(selectedProjectId)}/candidates`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateId }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        // 409 already_in_project / candidate_in_offer 都会带明确的 message
        setError(j?.message || j?.error || `加入失败 (HTTP ${r.status})`);
        return;
      }
      setOpen(false);
      setError(null);
      onDone?.();
    } catch (e: any) {
      setError(e?.message || "加入失败, 请稍后重试");
    } finally {
      setSubmitting(false);
    }
  }, [candidateId, onDone, selectedProjectId, submitting]);

  // ---- 直接加入模式: 项目已定, 点一下就加 ----
  const addDirectly = useCallback(async () => {
    if (!projectId || submitting) return;
    setSubmitting(true);
    setError(null);
    setJustAdded(false);
    try {
      const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/candidates`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ candidateId }),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError(j?.message || j?.error || `加入失败 (HTTP ${r.status})`);
        return;
      }
      setJustAdded(true);
      onDone?.();
    } catch (e: any) {
      setError(e?.message || "加入失败, 请稍后重试");
    } finally {
      setSubmitting(false);
    }
  }, [candidateId, onDone, projectId, submitting]);

  // 项目已定 ⇒ 直接加入, 不弹项目选择器
  if (projectId) {
    return (
      <span className="pg-row uim-atp-row">
        <Button
          variant={justAdded ? "default" : variant}
          size={size}
          onClick={addDirectly}
          disabled={submitting || justAdded}
          title={title || `把${candidateName ? `「${candidateName}」` : "该候选人"}加入${projectTitle ? `项目「${projectTitle}」` : "本项目"}`}
        >
          {submitting ? "加入中..." : justAdded ? "已加入" : label}
        </Button>
        {error && (
          <span className="uim-atp-err">{error}</span>
        )}
      </span>
    );
  }

  return (
    <>
      <Button
        variant={variant}
        size={size}
        onClick={openModal}
        title={title || `把${candidateName ? `「${candidateName}」` : "该候选人"}加入项目`}
      >
        {label}
      </Button>

      {open && mounted && createPortal(
        <div className="adv-modal-mask" onClick={close}>
          <div className="adv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="adv-modal__hd">
              <span className="adv-modal__title">加入项目</span>
              <Button variant="ghost" size="sm" onClick={close} disabled={submitting}>
                取消
              </Button>
            </div>
            <div className="adv-modal__bd">
              <div className="adv-note">
                选择一个项目加入候选人。候选人原负责人不变 (评估合适的候选人直接进入项目流程)。
              </div>
              {loading ? (
                <div className="adv-field">
                  <span className="adv-field__label">项目</span>
                  <span className="adv-muted">加载中...</span>
                </div>
              ) : projects.length === 0 ? (
                <div className="adv-note uim-atp-note-warn">
                  暂无可加入的项目。请先到「我的项目」创建一个项目, 或换一个项目来。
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
                <div className="uim-atp-error-modal">{error}</div>
              )}
              <div className="adv-row adv-row--end">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={submit}
                  disabled={!selectedProjectId || submitting || projects.length === 0}
                >
                  {submitting ? "加入中..." : "确认加入"}
                </Button>
              </div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
