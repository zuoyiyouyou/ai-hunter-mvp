// AI Hunter · 项目编辑页 (顾问端)
// 背景: 生产反馈「项目缺少编辑入口」→ 补上表单入口。
// v0.8.50.5 (2026-12-17): 按 FCG 猎头 SOP 完善「职位分析」——
//   原来只有项目名/阶段/预算/费率 + 一段 JD 正文, 太简单导致岗位适配/评分/推荐报告拿不到
//   硬性条件、任职资历、目标公司等关键信息。
//
// 2026-12-17 填写体验优化:
//   顾问反馈 30 个 SOP 字段太多 → 主界面只保留 4 个文本汇总块 (岗位职责 / 岗位要求 / 人才画像 / 备注),
//   点「AI 识别并填入详细字段」拆成结构化 jobBrief; 30 个详细字段折叠进「详细字段（评分用）」核对修改。
//   保存时若四段摘要改过且详细字段没手改 → 自动先解析再保存; 否则直接保存当前详细字段。
//   后端 (PATCH /api/advisor/projects/[id]) 在结构化字段非空时仍确定性重算 profile / jdParsed。
//
// 权限不在这里判断: 保存交给后端 checkProjectEditor 鉴权,
//   403 (无权修改) / 400 / 500 的 message 原样显示给用户。
//
// 视觉: 设计系统 (PageHeader + Card + Field + Banner), 跟 /advisor/clients/[id]/edit 一致。

"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  Banner,
  Button,
  Card,
  CardBody,
  CardHeader,
  Field,
  PageHeader,
} from "@/components/ds";
import { PROJECT_STAGE_LABEL, labelOf } from "@/lib/labels";
import BriefBlocksEditor from "@/components/BriefBlocksEditor";
import JobBriefForm from "@/components/JobBriefForm";
import {
  emptyJobBrief,
  parseJobBrief,
  isJobBriefEmpty,
  jobBriefFilledCount,
  mergeJobBriefKeepFilled,
  type JobBrief,
} from "@/lib/job-brief";
import {
  emptyJobBriefBlocks,
  sanitizeJobBriefBlocks,
  briefToBlocks,
  blocksFilledCount,
  hasJobBriefBlocks,
  isBlocksEmpty,
  isSameBlocks,
  type JobBriefBlocks,
} from "@/lib/job-brief-blocks";

interface ProjectData {
  id: string;
  title: string;
  jdText?: string | null;
  jobBrief?: string | null;
  budget?: number | null;
  feePercent?: number | null;
  stage?: string | null;
  status?: string | null;
  mainConsultantId?: string | null;
  city?: string | null;
  industry?: string | null;
  salaryMin?: number | null;
  salaryMax?: number | null;
  // 2026-12-22 品聘借鉴: 预计到岗日期 (ISO 字符串)
  dateNeeded?: string | null;
  // 2026-12-25 品聘借鉴: 共享给全员可见
  isShared?: boolean;
}

interface UserOption {
  id: string;
  name: string;
  role: string;
}

// 阶段口径跟项目详情页 STAGE_LABEL 一致, 避免两个页面叫法不一样
const STAGE_OPTIONS: { value: string; label: string }[] = [
  { value: "sourced", label: "已寻访" },
  { value: "recommended", label: "已推荐" },
  { value: "screened", label: "已沟通" },
  { value: "interview", label: "面试中" },
  { value: "negotiating", label: "谈薪" },
  { value: "offered", label: "Offer 阶段" },
  { value: "hired", label: "已入职" },
];

// 项目状态口径跟 lib/labels 的 PROJECT_STATUS_LABEL 一致
const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: "active", label: "进行中" },
  { value: "paused", label: "暂停" },
  { value: "completed", label: "已完成" },
  { value: "closed", label: "已关闭" },
  { value: "archived", label: "已归档" },
];

// 主顾问只能是业务角色: finance 不录业务, admin 的主顾问身份走后台调整
const CONSULTANT_ROLES = ["advisor", "leader", "boss"];

const ROLE_LABEL: Record<string, string> = {
  advisor: "顾问",
  leader: "Leader",
  boss: "老板",
  admin: "管理员",
  finance: "财务",
};

/** 调 /api/projects/extract-brief (四段摘要 → 结构化 jobBrief), 返回清洗后的 brief */
async function callExtractBrief(payload: {
  blocks?: JobBriefBlocks;
  jdText?: string;
  projectTitle?: string;
  existing?: Partial<JobBrief>;
}): Promise<JobBrief> {
  const r = await fetch("/api/projects/extract-brief", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.message || j.error || `HTTP ${r.status}`);
  return parseJobBrief(j.brief);
}

export default function EditProjectPage() {
  const router = useRouter();
  const params = useParams<{ id: string }>();
  const id = params?.id;

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [extractNote, setExtractNote] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [project, setProject] = useState<ProjectData | null>(null);
  const [users, setUsers] = useState<UserOption[]>([]);
  // 2026-12-24: 顾问可多选 — consultantIds 为完整顾问列表, 第一位同步到 form.mainConsultantId (主顾问)
  const [consultantIds, setConsultantIds] = useState<string[]>([]);
  // 2026-12-25 品聘借鉴: 共享给全员 (true=所有登录用户可见, false=仅项目成员+admin)
  const [isShared, setIsShared] = useState(false);

  // 表单值全部按字符串存, 提交时再按 API 口径转数字/转 null
  const [form, setForm] = useState({
    title: "",
    jdText: "",
    budget: "",
    feePercent: "",
    stage: "sourced",
    status: "active",
    mainConsultantId: "",
    city: "",
    industry: "",
    salaryMin: "",
    salaryMax: "",
    dateNeeded: "",
  });
  const [brief, setBrief] = useState<JobBrief>(emptyJobBrief());
  // 四段摘要原文 + 回显快照 (用于判断保存时是否需要先自动解析)
  const [blocks, setBlocks] = useState<JobBriefBlocks>(emptyJobBriefBlocks());
  const [blocksSnapshot, setBlocksSnapshot] = useState<JobBriefBlocks>(emptyJobBriefBlocks());
  // 用户是否手动改过详细字段 (JobBriefForm onChange 时置 true)
  const [detailTouched, setDetailTouched] = useState(false);
  // 「详细字段（评分用）」折叠面板: AI 解析完成后自动展开便于核对
  const [detailOpen, setDetailOpen] = useState(false);
  // 「更多设置（选填）」折叠面板: 已有值 (预算/费率/城市/行业/薪资/JD) 时默认展开, 否则折叠
  const [moreOpen, setMoreOpen] = useState(false);

  // 加载: 并行拉项目详情 + 用户列表 (主顾问下拉用)
  useEffect(() => {
    if (!id) return;
    (async () => {
      try {
        const [pRes, uRes, mRes] = await Promise.all([
          fetch(`/api/advisor/projects/${encodeURIComponent(id)}`),
          fetch("/api/admin/users").catch(() => null),
          fetch(`/api/projects/${encodeURIComponent(id)}/members`).catch(() => null),
        ]);
        if (!pRes.ok) {
          const j = await pRes.json().catch(() => ({}));
          throw new Error(j.message || `HTTP ${pRes.status}`);
        }
        const pj = await pRes.json();
        const p: ProjectData = pj.project;
        setProject(p);
        setForm({
          title: p.title || "",
          jdText: p.jdText || "",
          // 空值保持空串, 让输入框显示占位符而不是 "0"
          budget: p.budget == null ? "" : String(p.budget),
          feePercent: p.feePercent == null ? "" : String(p.feePercent),
          stage: p.stage || "sourced",
          status: p.status || "active",
          mainConsultantId: p.mainConsultantId || "",
          city: p.city || "",
          industry: p.industry || "",
          salaryMin: p.salaryMin == null ? "" : String(p.salaryMin),
          salaryMax: p.salaryMax == null ? "" : String(p.salaryMax),
          dateNeeded: p.dateNeeded ? String(p.dateNeeded).slice(0, 10) : "",
        });
        // 2026-12-24: 回显多位顾问 = mainConsultantId + 成员表 role="owner"(主顾问)
        let memberOwnerIds: string[] = [];
        if (mRes && mRes.ok) {
          const mj = await mRes.json().catch(() => ({}));
          memberOwnerIds = (mj.members || [])
            .filter((m: any) => m && m.role === "owner" && m.userId)
            .map((m: any) => String(m.userId));
        }
        setConsultantIds(
          Array.from(new Set([p.mainConsultantId, ...memberOwnerIds].filter(Boolean) as string[]))
        );
        setIsShared(Boolean(p.isShared));
        const loaded = parseJobBrief(p.jobBrief);
        setBrief(loaded);
        // 回显: 有 blocks 原文用它; 否则用结构化字段确定性渲染; 都空就空
        const displayBlocks =
          loaded.blocks && !isBlocksEmpty(loaded.blocks)
            ? sanitizeJobBriefBlocks(loaded.blocks)
            : briefToBlocks(loaded);
        setBlocks(displayBlocks);
        setBlocksSnapshot(sanitizeJobBriefBlocks(displayBlocks));
        setMoreOpen(
          Boolean(
            p.budget != null ||
              p.feePercent != null ||
              (p.city || "").trim() ||
              (p.industry || "").trim() ||
              p.salaryMin != null ||
              p.salaryMax != null ||
              (p.jdText || "").trim()
          )
        );
        if (uRes && uRes.ok) {
          const uj = await uRes.json();
          setUsers(Array.isArray(uj.users) ? uj.users : []);
        }
      } catch (e: any) {
        setError(e?.message || "加载失败");
      } finally {
        setLoading(false);
      }
    })();
  }, [id]);

  // 点「AI 识别并填入详细字段」: 按四段摘要拆成结构化 jobBrief (只产草稿, 不改库)
  // 四段全空时回退到「更多设置」里的 JD 原文 (兼容旧用法)
  const handleExtract = async () => {
    setExtractNote(null);
    const cleanBlocks = sanitizeJobBriefBlocks(blocks);
    const hasBlocks = blocksFilledCount(cleanBlocks) > 0;
    const jdFallback = form.jdText.trim();
    if (!hasBlocks && jdFallback.length < 10) {
      setExtractNote({
        tone: "danger",
        text: "请先填写岗位职责 / 岗位要求 / 人才画像 / 备注 中任意一段（或在「更多设置」粘贴 JD 原文，至少 10 字），再点 AI 识别",
      });
      return;
    }
    setExtracting(true);
    try {
      const incoming = await callExtractBrief({
        ...(hasBlocks ? { blocks: cleanBlocks } : { jdText: jdFallback }),
        projectTitle: form.title.trim() || project?.title || "",
        existing: jobBriefFilledCount(brief) > 0 ? brief : undefined,
      });
      let next: JobBrief;
      let noteText = "";
      if (jobBriefFilledCount(brief) > 0) {
        const replace = window.confirm(
          "详细字段里已有内容。\n确定 = 用本次 AI 识别结果覆盖；取消 = 只填空白字段，保留你已填的内容"
        );
        if (replace) {
          next = { ...incoming, ...(hasBlocks ? { blocks: cleanBlocks } : {}) };
          noteText = `AI 识别完成，已覆盖填充 ${jobBriefFilledCount(next)} 项，请核对后保存`;
        } else {
          const { merged, filledKeys } = mergeJobBriefKeepFilled(brief, incoming);
          next = { ...merged, ...(hasBlocks ? { blocks: cleanBlocks } : {}) };
          noteText = filledKeys.length
            ? `AI 识别完成，只补填了空白的 ${filledKeys.length} 项（${filledKeys.join("、")}），其余保留你已填内容`
            : "AI 识别完成，但所有详细字段都已有内容，没有改动";
        }
      } else {
        next = { ...incoming, ...(hasBlocks ? { blocks: cleanBlocks } : {}) };
        noteText = `AI 识别完成，已填充 ${jobBriefFilledCount(next)} 项，请逐项核对后保存`;
      }
      setBrief(next);
      if (hasBlocks) setBlocksSnapshot(cleanBlocks);
      setDetailTouched(false);
      setDetailOpen(true);
      setExtractNote({ tone: "ok", text: noteText });
    } catch (e: any) {
      setExtractNote({
        tone: "danger",
        text: `AI 识别失败: ${e?.message || "请手动填写"}（可展开下方「详细字段（评分用）」手动填写后保存）`,
      });
    } finally {
      setExtracting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setExtractNote(null);
    const title = form.title.trim();
    if (!title) {
      setError("项目名称必填");
      return;
    }
    // 数字字段留空 = 不动原值。接口里 Number("") 会算成 0,
    // 所以这里干脆不传该字段, 避免把「没填」误写成「0 万」。
    const budgetStr = form.budget.trim();
    const feeStr = form.feePercent.trim();
    if (budgetStr && isNaN(Number(budgetStr))) {
      setError("预算请填数字 (单位: 万)");
      return;
    }
    if (feeStr && isNaN(Number(feeStr))) {
      setError("服务费率请填数字 (单位: %)");
      return;
    }

    setSaving(true);
    try {
      const cleanBlocks = sanitizeJobBriefBlocks(blocks);
      const hasBlocksNow = !isBlocksEmpty(cleanBlocks);
      const blocksDirty = !isSameBlocks(blocks, blocksSnapshot);
      let finalBrief: JobBrief;

      if (blocksDirty && !detailTouched && hasBlocksNow) {
        // 四段摘要改过、详细字段没手改 → 先自动解析一次 (覆盖模式), 成功后才保存
        let incoming: JobBrief;
        try {
          incoming = await callExtractBrief({ blocks: cleanBlocks, projectTitle: title });
        } catch (e: any) {
          setError(
            `AI 自动解析失败: ${e?.message || "服务暂时不可用"}。可展开「详细字段（评分用）」手动填写后再保存。`
          );
          return;
        }
        finalBrief = { ...incoming, blocks: cleanBlocks };
        setBrief(finalBrief);
        setBlocksSnapshot(cleanBlocks);
        setDetailTouched(false);
      } else {
        // 详细字段已手改, 或四段摘要没变化 → 直接保存当前内容 (四段原文随 jobBrief 一并保留)
        finalBrief = { ...brief };
        if (hasBlocksNow) finalBrief.blocks = cleanBlocks;
        else delete finalBrief.blocks;
      }

      const payload: Record<string, unknown> = {
        title,
        jdText: form.jdText.trim() ? form.jdText : null,
        stage: form.stage,
        status: form.status,
        // 2026-12-24: 顾问可多选 — consultantIds 完整列表, mainConsultantId 取第一位 (兼容旧逻辑)
        mainConsultantId: consultantIds[0] || null,
        consultantIds,
        // 2026-12-25 品聘借鉴: 共享给全员
        isShared,
        city: form.city.trim() || null,
        industry: form.industry.trim() || null,
        salaryMin: form.salaryMin.trim() === "" ? null : Number(form.salaryMin),
        salaryMax: form.salaryMax.trim() === "" ? null : Number(form.salaryMax),
        dateNeeded: form.dateNeeded.trim() || null,
        // 职位分析随项目一起保存; 结构化字段非空时服务端会据此重算 profile / jdParsed
        // 只有四段原文 blocks 时也会落库 (供编辑页回显), 不会写成 null
        jobBrief:
          isJobBriefEmpty(finalBrief) && !hasJobBriefBlocks(finalBrief) ? null : finalBrief,
      };
      if (budgetStr) payload.budget = Number(budgetStr);
      if (feeStr) payload.feePercent = Number(feeStr);

      const r = await fetch(`/api/advisor/projects/${encodeURIComponent(id!)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
      alert(j.message || "项目已更新");
      router.push(`/advisor/projects/${encodeURIComponent(id!)}`);
    } catch (e: any) {
      setError(e?.message || "保存失败");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="adv-page adv-page--tight adv-note adv-mt-4">加载中...</div>;
  }

  if (!project) {
    return (
      <div className="adv-page adv-page--tight adv-mt-4">
        <Card>
          <CardBody>
            <div className="adv-note adv-mb-3">{error || "项目不存在或已被删除"}</div>
            <a href="/advisor/projects" className="ds-btn ds-btn--default ds-btn--md">
              返回项目列表
            </a>
          </CardBody>
        </Card>
      </div>
    );
  }

  // 阶段下拉: 库里若是枚举外的值, 也保留成一个选项, 避免一保存就被改掉
  const stageOptions = [...STAGE_OPTIONS];
  if (form.stage && !stageOptions.some((o) => o.value === form.stage)) {
    stageOptions.push({ value: form.stage, label: `${labelOf(PROJECT_STAGE_LABEL, form.stage)} (当前值)` });
  }

  // 主顾问候选: 业务角色 + 当前已指派/已勾选的人 (哪怕角色不在白名单里也要能看到自己)
  const consultantOptions = users.filter(
    (u) =>
      CONSULTANT_ROLES.includes(u.role) ||
      u.id === form.mainConsultantId ||
      consultantIds.includes(u.id)
  );
  const toggleConsultant = (uid: string) => {
    const next = consultantIds.includes(uid)
      ? consultantIds.filter((x) => x !== uid)
      : [...consultantIds, uid];
    setConsultantIds(next);
    setForm((f) => ({ ...f, mainConsultantId: next[0] || "" }));
  };
  const briefCount = jobBriefFilledCount(brief);
  const blocksCount = blocksFilledCount(blocks);

  return (
    <div className="adv-page adv-page--tight">
      <PageHeader
        title="编辑项目"
        description={`岗位摘要 ${blocksCount}/4 段 · 详细字段已填 ${briefCount} 项 · 当前: ${project.title}`}
        breadcrumb={
          <a href={`/advisor/projects/${encodeURIComponent(project.id)}`} className="adv-link">
            ← 返回项目详情
          </a>
        }
      />

      <form onSubmit={handleSubmit}>
        <Card>
          <CardHeader title="基本信息" description="只改你负责的字段即可, 其余保持不动" />
          <CardBody className="adv-form">
            <div className="adv-form-grid">
              <div className="adv-proj-edit-span">
                <Field
                  label={
                    <>
                      项目名称<span className="adv-required">*</span>
                    </>
                  }
                  full
                >
                  <input
                    className="ds-field__control"
                    value={form.title}
                    onChange={(e) => setForm({ ...form, title: e.target.value })}
                    placeholder="例: 蚂蚁集团 · 资深后端工程师"
                    required
                  />
                </Field>
              </div>
              <Field label="阶段">
                <select
                  className="ds-field__control"
                  value={form.stage}
                  onChange={(e) => setForm({ ...form, stage: e.target.value })}
                >
                  {stageOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="项目状态">
                <select
                  className="ds-field__control"
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                >
                  {STATUS_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="顾问（可多选）" hint="可同时选择多位顾问；第一位为主顾问，不选表示暂未指定">
                <div className="adv-pills" role="group" aria-label="选择项目顾问（可多选）">
                  {consultantOptions.length === 0 && (
                    <span className="adv-sub">暂无可选顾问</span>
                  )}
                  {consultantOptions.map((u) => {
                    const active = consultantIds.includes(u.id);
                    return (
                      <button
                        key={u.id}
                        type="button"
                        className={`adv-pill${active ? " adv-pill--active" : ""}`}
                        aria-pressed={active}
                        onClick={() => toggleConsultant(u.id)}
                      >
                        {u.name} · {ROLE_LABEL[u.role] || u.role}
                      </button>
                    );
                  })}
                </div>
                <div className="adv-sub">
                  已选 {consultantIds.length} 位顾问
                  {consultantIds.length > 0
                    ? `：${consultantIds
                        .map((cid) => users.find((u) => u.id === cid)?.name || cid)
                        .join("、")}`
                    : ""}
                </div>
              </Field>
              {/* 2026-12-25 品聘借鉴: 共享给全员开关 */}
              <div className="adv-proj-edit-span">
                <Field label="可见范围" hint="开启后所有登录用户都能看到该项目；关闭则仅项目成员可见">
                  <label className="pg-check">
                    <input
                      type="checkbox"
                      className="pg-check__input"
                      checked={isShared}
                      onChange={(e) => setIsShared(e.target.checked)}
                    />
                    <span>共享给全员</span>
                  </label>
                </Field>
              </div>
            </div>

            <details
              className="adv-mt-3"
              open={moreOpen}
              onToggle={(e) => setMoreOpen((e.currentTarget as HTMLDetailsElement).open)}
            >
              <summary className="adv-proj-edit-summary">更多设置（选填）：预算 / 费率 / 城市 / 行业 / 薪资范围 / JD 原文</summary>
              <div className="adv-form-grid adv-mt-3">
                <Field label="预算 (万)" hint="留空则保持原值">
                  <input
                    className="ds-field__control"
                    type="number"
                    min="0"
                    step="0.1"
                    value={form.budget}
                    onChange={(e) => setForm({ ...form, budget: e.target.value })}
                    placeholder="例: 60"
                  />
                </Field>
                <Field label="服务费率 (%)" hint="留空则保持原值">
                  <input
                    className="ds-field__control"
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={form.feePercent}
                    onChange={(e) => setForm({ ...form, feePercent: e.target.value })}
                    placeholder="例: 20"
                  />
                </Field>
                <Field label="工作城市" hint="用于城市匹配">
                  <input
                    className="ds-field__control"
                    value={form.city}
                    onChange={(e) => setForm({ ...form, city: e.target.value })}
                    placeholder="例: 佛山"
                  />
                </Field>
                <Field label="所属行业">
                  <input
                    className="ds-field__control"
                    value={form.industry}
                    onChange={(e) => setForm({ ...form, industry: e.target.value })}
                    placeholder="例: 制造业 / 门窗建材"
                  />
                </Field>
                <Field label="薪资下限 (万/月)">
                  <input
                    className="ds-field__control"
                    type="number"
                    min="0"
                    step="0.1"
                    value={form.salaryMin}
                    onChange={(e) => setForm({ ...form, salaryMin: e.target.value })}
                    placeholder="例: 3.5"
                  />
                </Field>
                <Field label="薪资上限 (万/月)">
                  <input
                    className="ds-field__control"
                    type="number"
                    min="0"
                    step="0.1"
                    value={form.salaryMax}
                    onChange={(e) => setForm({ ...form, salaryMax: e.target.value })}
                    placeholder="例: 5"
                  />
                </Field>
                <Field label="预计到岗日期">
                  <input
                    className="ds-field__control"
                    type="date"
                    value={form.dateNeeded}
                    onChange={(e) => setForm({ ...form, dateNeeded: e.target.value })}
                  />
                </Field>
                <div className="adv-proj-edit-span">
                  <Field label="JD 原文" full hint="客户原始 JD（选填，供下游与推荐报告引用）">
                    <textarea
                      className="ds-field__control"
                      rows={8}
                      value={form.jdText}
                      onChange={(e) => setForm({ ...form, jdText: e.target.value })}
                      placeholder="粘贴或编辑岗位 JD 正文"
                    />
                  </Field>
                </div>
              </div>
            </details>
          </CardBody>
        </Card>

        <BriefBlocksEditor value={blocks} onChange={setBlocks} />

        <Card>
          <CardHeader
            title="AI 识别并填入详细字段"
            description="按上面四段摘要拆成岗位适配 / 5 维评分 / 推荐报告用的结构化字段，识别结果可以逐项修改"
          />
          <CardBody>
            <div className="adv-row adv-proj-edit-extract-row">
              <Button type="button" variant="default" onClick={handleExtract} loading={extracting}>
                {extracting ? "AI 解析中，约 20-60 秒..." : "AI 识别并填入详细字段"}
              </Button>
              <span className="adv-note">
                识别只产草稿不改库；覆盖前会二次确认，也可以完全跳过、直接展开下方手填。旧版「从 JD 一键提取填充」已合并到这里：四段摘要没填时，可展开「更多设置（选填）」粘贴 JD 原文后用下面的按钮识别。
              </span>
            </div>
            {extractNote && (
              <div className="adv-mt-3">
                <Banner tone={extractNote.tone === "ok" ? "ok" : "danger"}>{extractNote.text}</Banner>
              </div>
            )}
          </CardBody>
        </Card>

        <details
          className="adv-mt-4"
          open={detailOpen}
          onToggle={(e) => setDetailOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary className="adv-proj-edit-summary">
            详细字段（评分用）· 已填 {briefCount} 项
          </summary>
          <div className="adv-mt-3">
            <JobBriefForm
              value={brief}
              onChange={(next) => {
                setBrief(next);
                setDetailTouched(true);
              }}
            />
          </div>
        </details>

        {error && (
          <div className="adv-mt-3">
            <Banner tone="danger">{error}</Banner>
          </div>
        )}

        <Card>
          <CardBody>
            <div className="adv-row adv-row--end">
              <a
                href={`/advisor/projects/${encodeURIComponent(project.id)}`}
                className="ds-btn ds-btn--default ds-btn--md"
              >
                取消
              </a>
              <Button type="submit" variant="primary" loading={saving}>
                保存（摘要 {blocksCount}/4 段 · 详细 {briefCount} 项）
              </Button>
            </div>
          </CardBody>
        </Card>
      </form>
    </div>
  );
}
