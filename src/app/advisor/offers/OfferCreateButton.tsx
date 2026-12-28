// AI Hunter · 新建 Offer 客户端组件
// 打开弹窗时才拉候选人与项目下拉数据, 避免列表页每行都发请求。
// 弹窗写法沿用 AddToProjectButton: createPortal 到 document.body, 修 stacking context。

"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";

interface CandidateOption {
  id: string;
  name: string;
  currentCompany?: string | null;
}

interface ProjectOption {
  id: string;
  title: string;
  clientName?: string | null;
}

export function OfferCreateButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<CandidateOption[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);

  const [candidateId, setCandidateId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [position, setPosition] = useState("");
  const [salaryWan, setSalaryWan] = useState("");
  const [startDate, setStartDate] = useState("");
  const [expireDate, setExpireDate] = useState("");
  // 2026-12-22 品聘借鉴: 承诺费用 / 费率 / 薪资结构 (可选)
  const [feeYuan, setFeeYuan] = useState("");
  const [feeRate, setFeeRate] = useState("");
  const [salaryStructure, setSalaryStructure] = useState("");
  const [note, setNote] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);

  useEffect(() => setMounted(true), []);

  const openModal = useCallback(async () => {
    setOpen(true);
    setError(null);
    setHint(null);
    setLoadError(null);
    setCandidateId("");
    setProjectId("");
    setPosition("");
    setSalaryWan("");
    setStartDate("");
    setExpireDate("");
    setFeeYuan("");
    setFeeRate("");
    setSalaryStructure("");
    setNote("");
    setLoading(true);
    try {
      const [candRes, projRes] = await Promise.all([
        fetch("/api/advisor/candidates", { credentials: "same-origin" }),
        fetch("/api/advisor/projects?limit=50", { credentials: "same-origin" }),
      ]);
      const [candJson, projJson] = await Promise.all([
        candRes.json().catch(() => null),
        projRes.json().catch(() => null),
      ]);
      const errs: string[] = [];
      if (!candRes.ok || !candJson?.ok) {
        errs.push("候选人列表加载失败");
        setCandidates([]);
      } else {
        setCandidates(
          (Array.isArray(candJson.candidates) ? candJson.candidates : []).map((c: any) => ({
            id: c.id,
            name: c.name,
            currentCompany: c.currentCompany ?? null,
          })),
        );
      }
      if (!projRes.ok || !projJson?.ok) {
        errs.push("项目列表加载失败");
        setProjects([]);
      } else {
        setProjects(
          (Array.isArray(projJson.projects) ? projJson.projects : []).map((p: any) => ({
            id: p.id,
            title: p.title,
            clientName: p.clientName ?? null,
          })),
        );
      }
      if (errs.length > 0) setLoadError(`${errs.join("、")}, 请稍后重试`);
    } catch {
      setLoadError("候选人/项目列表加载失败, 请检查网络");
      setCandidates([]);
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }, []);

  const close = useCallback(() => {
    if (submitting) return;
    setOpen(false);
    setError(null);
    setHint(null);
  }, [submitting]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, submitting, close]);

  const onSelectProject = useCallback(
    (id: string) => {
      setProjectId(id);
      const p = projects.find((x) => x.id === id);
      if (p) setPosition(p.title);
    },
    [projects],
  );

  const salaryNum = Number(salaryWan);
  const salaryValid = salaryWan.trim() !== "" && Number.isFinite(salaryNum) && salaryNum > 0;
  const formIncomplete = !candidateId || !projectId || !position.trim() || !salaryValid;

  const submit = useCallback(async () => {
    if (submitting) return;
    if (!candidateId || !projectId || !position.trim()) {
      setHint("请先选择候选人、项目并填写职位名称");
      return;
    }
    if (!salaryValid) {
      setHint("年薪必须为大于 0 的数字");
      return;
    }
    setHint(null);
    setSubmitting(true);
    setError(null);
    const payload: Record<string, any> = {
      candidateId,
      projectId,
      position: position.trim(),
      salary: Math.round(salaryNum * 10000),
    };
    if (startDate) payload.startDate = startDate;
    if (expireDate) payload.expireDate = expireDate;
    if (feeYuan.trim() !== "" && Number.isFinite(Number(feeYuan))) payload.fee = Number(feeYuan);
    if (feeRate.trim() !== "" && Number.isFinite(Number(feeRate))) payload.feeRate = Number(feeRate);
    if (salaryStructure.trim()) payload.salaryStructure = salaryStructure.trim();
    const trimmedNote = note.trim();
    if (trimmedNote) payload.note = trimmedNote;

    try {
      const r = await fetch("/api/advisor/offers", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        setError(j?.message || `创建失败 (HTTP ${r.status})`);
        return;
      }
      setOpen(false);
      setError(null);
      router.refresh();
    } catch {
      setError("网络异常, 请检查网络后重试");
    } finally {
      setSubmitting(false);
    }
  }, [
    submitting,
    candidateId,
    projectId,
    position,
    salaryValid,
    salaryNum,
    startDate,
    expireDate,
    feeYuan,
    feeRate,
    salaryStructure,
    note,
    router,
  ]);

  return (
    <>
      <Button
        variant="primary"
        size="md"
        onClick={openModal}
        icon={<Icon name="plus" size={16} />}
      >
        新建 Offer
      </Button>

      {open && mounted && createPortal(
        <div className="adv-modal-mask" onClick={close}>
          <div className="adv-modal" onClick={(e) => e.stopPropagation()}>
            <div className="adv-modal__hd">
              <span className="adv-modal__title">新建 Offer</span>
              <Button variant="ghost" size="sm" onClick={close} disabled={submitting}>
                取消
              </Button>
            </div>
            <div className="adv-modal__bd">
              <div className="adv-note">
                创建后默认状态为「草稿」, 可在列表中继续改状态或编辑薪资与备注。
              </div>

              {loading ? (
                <div className="adv-field">
                  <span className="adv-muted">加载候选人/项目...</span>
                </div>
              ) : loadError ? (
                <div role="alert" className="adv-offer-create-err">
                  {loadError}
                </div>
              ) : (
                <>
                  <div className="adv-field">
                    <span className="adv-field__label">
                      候选人<span className="adv-required">*</span>
                    </span>
                    <select
                      className="ds-field__control"
                      value={candidateId}
                      onChange={(e) => setCandidateId(e.target.value)}
                      aria-label="选择候选人"
                    >
                      <option value="">-- 选择候选人 --</option>
                      {candidates.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                          {c.currentCompany ? ` (${c.currentCompany})` : ""}
                        </option>
                      ))}
                    </select>
                    {candidates.length === 0 ? (
                      <span className="adv-muted">暂无可选候选人</span>
                    ) : null}
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">
                      项目<span className="adv-required">*</span>
                    </span>
                    <select
                      className="ds-field__control"
                      value={projectId}
                      onChange={(e) => onSelectProject(e.target.value)}
                      aria-label="选择项目"
                    >
                      <option value="">-- 选择项目 --</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                          {p.clientName ? ` (${p.clientName})` : ""}
                        </option>
                      ))}
                    </select>
                    {projects.length === 0 ? (
                      <span className="adv-muted">暂无可选项目</span>
                    ) : null}
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">
                      职位名称<span className="adv-required">*</span>
                    </span>
                    <input
                      className="ds-field__control"
                      type="text"
                      value={position}
                      onChange={(e) => setPosition(e.target.value)}
                      placeholder="如 技术总监"
                      maxLength={100}
                    />
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">
                      年薪（万元）<span className="adv-required">*</span>
                    </span>
                    <input
                      className="ds-field__control"
                      type="number"
                      min="0"
                      step="0.1"
                      value={salaryWan}
                      onChange={(e) => setSalaryWan(e.target.value)}
                      placeholder="如 48"
                    />
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">预计入职日期</span>
                    <input
                      className="ds-field__control"
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                    />
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">Offer 有效期至</span>
                    <input
                      className="ds-field__control"
                      type="date"
                      value={expireDate}
                      onChange={(e) => setExpireDate(e.target.value)}
                    />
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">承诺费用（元）</span>
                    <input
                      className="ds-field__control"
                      type="number"
                      min="0"
                      step="1"
                      value={feeYuan}
                      onChange={(e) => setFeeYuan(e.target.value)}
                      placeholder="如 34320（选填）"
                    />
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">费率（%）</span>
                    <input
                      className="ds-field__control"
                      type="number"
                      min="0"
                      step="0.1"
                      value={feeRate}
                      onChange={(e) => setFeeRate(e.target.value)}
                      placeholder="如 22（选填）"
                    />
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">薪资结构</span>
                    <input
                      className="ds-field__control"
                      type="text"
                      value={salaryStructure}
                      onChange={(e) => setSalaryStructure(e.target.value)}
                      placeholder="如 8000*18+2000*6（选填）"
                    />
                  </div>

                  <div className="adv-field">
                    <span className="adv-field__label">备注</span>
                    <textarea
                      className="ds-field__control"
                      rows={3}
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      maxLength={500}
                      placeholder="可选, 最多 500 字"
                    />
                  </div>

                  {hint && (
                    <div role="alert" className="adv-offer-create-err">
                      {hint}
                    </div>
                  )}
                  {error && (
                    <div role="alert" className="adv-offer-create-err">
                      {error}
                    </div>
                  )}

                  <div className="adv-row adv-row--end">
                    <Button
                      variant="primary"
                      size="sm"
                      onClick={submit}
                      disabled={formIncomplete || submitting}
                      title={formIncomplete ? "请先填完候选人、项目、职位与年薪" : undefined}
                    >
                      {submitting ? "创建中..." : "创建 Offer"}
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
