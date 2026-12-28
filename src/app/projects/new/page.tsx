"use client";

import { useState, useEffect, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import JobShareModal from "./JobShareModal";

import { Banner, Button, Card, CardBody, CardHeader, Field, PageHeader, Tag } from "@/components/ds";
import type { TagTone } from "@/components/ds";
import { Icon } from "@/components/ui/Icon";
import { CLIENT_TAG_LABEL, labelOf } from "@/lib/labels";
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
  blocksFilledCount,
  hasJobBriefBlocks,
  isBlocksEmpty,
  isSameBlocks,
  type JobBriefBlocks,
} from "@/lib/job-brief-blocks";

// 4 步新建项目 Wizard (v0.7.28 升级: 加 14 OA 字段 + 接 POST API)
// 1. 基本信息 (基础 4 必填 + ▼ 高级 14 选填)
// 2. JD 描述
// 3. 人才画像 (v0.7.28.1 改: 只留自定义, 删预设模板切换)
// 4. 确认发布 + 真实提交 prisma
//
// v0.7.28: 14 高级字段 (OA 47 字段子集) 折叠在 Step 1 底部
// 14 字段分类:
//   客户方 (4): clientContact / address / industry / city / companySize
//   招聘要求 (5): priority / jobFunction / salaryMin / salaryMax / guaranteeMonths / exclusivity
//   商务 (2): feeRate / urgentReason
//   亮点 (1): highlight
//
// v0.7.28.1: 人才画像维护者反馈"不需要预设模板",Step 3 简化为只自定义
//   决策: 预设模板 9 个分类覆盖不到真实岗位, 不如让顾问自然语言直写更准

interface Client {
  id: string;
  name: string;
  tag: string;
  industry?: string | null;
  size?: string | null;
  health?: string;
  city?: string | null;       // 路线 A 加 (Client.address/Project.city 联动, 但 Client.city 也是新建的)
  address?: string | null;    // v0.7.28 加
  invoiceTitle?: string | null; // v0.7.28 加
}

const PRIORITY_OPTIONS = [
  { value: "P0", label: "P0 紧急 (24h 启动)" },
  { value: "P1", label: "P1 正常" },
  { value: "P2", label: "P2 低优" },
];

const INDUSTRY_OPTIONS = [
  "互联网/电商", "金融/银行", "教育", "医疗/医药", "制造业",
  "消费品/零售", "汽车", "地产/建筑", "物流/供应链", "AI/大模型",
  "游戏", "媒体/广告", "能源/环保", "政企/事业单位", "其他",
];

const JOB_FUNCTION_OPTIONS = [
  "技术-前端", "技术-后端", "技术-算法", "技术-数据", "技术-架构",
  "技术-运维/安全", "技术-测试", "技术-产品/项目管理",
  "产品", "设计-UI/UX", "设计-视觉", "运营-用户增长", "运营-内容",
  "运营-活动", "市场-品牌", "市场-公关", "销售-BD", "销售-直销",
  "HR", "财务", "法务", "行政", "战略/投资", "其他",
];

const COMPANY_SIZE_OPTIONS = [
  "1-10 人", "11-50 人", "51-200 人", "201-500 人",
  "501-1000 人", "1001-5000 人", "5000+ 人",
];

const STEP_ITEMS = [
  { num: 1, label: "基本信息" },
  { num: 2, label: "JD 描述" },
  { num: 3, label: "人才画像" },
  { num: 4, label: "确认发布" },
];

export default function NewProjectPage() {
  const router = useRouter();
  const [step, setStep] = useState(1);
  // v0.7.28.1: 删 preset 切换, 人才画像只走自定义 (维护者反馈"不需要预设模板")
  const [customProfileText, setCustomProfileText] = useState("");
  const [extractedProfile, setExtractedProfile] = useState<any>(null);
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);  // v0.7.30.4 新增
  // v0.8.50.5: 猎头 SOP 职位分析 (与编辑页共用同一份表单组件)
  const [jobBrief, setJobBrief] = useState<JobBrief>(emptyJobBrief());
  const [extractingBrief, setExtractingBrief] = useState(false);
  const [briefNote, setBriefNote] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);
  // 2026-12-17: 主界面只填四段摘要 (岗位职责/岗位要求/人才画像/备注), AI 再拆成详细字段
  const [blocks, setBlocks] = useState<JobBriefBlocks>(emptyJobBriefBlocks());
  const [blocksSnapshot, setBlocksSnapshot] = useState<JobBriefBlocks>(emptyJobBriefBlocks());
  const [detailTouched, setDetailTouched] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [published, setPublished] = useState(false);
  const [publishedProjectId, setPublishedProjectId] = useState<string | null>(null);
  const [publishedReviewStatus, setPublishedReviewStatus] = useState<string | null>(null);
  const [jobShareOpen, setJobShareOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // v0.7.28: 高级字段折叠状态 (默认折叠)
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // 客户下拉 (v0.7.27)
  const [clients, setClients] = useState<Client[]>([]);
  const [clientQuery, setClientQuery] = useState("");
  const [clientOpen, setClientOpen] = useState(false);
  const [selectedClient, setSelectedClient] = useState<Client | null>(null);
  const [loadingClients, setLoadingClients] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoadingClients(true);
    fetch("/api/advisor/clients", { credentials: "same-origin" })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data.ok) {
          setClients(data.clients || []);
        } else {
          console.warn("[NewProject] fetch clients failed:", data);
        }
      })
      .catch((e) => console.warn("[NewProject] clients error:", e))
      .finally(() => { if (!cancelled) setLoadingClients(false); });
    return () => { cancelled = true; };
  }, []);

  const filteredClients = useMemo(() => {
    const q = clientQuery.trim().toLowerCase();
    if (!q) return clients;
    return clients.filter((c) => c.name.toLowerCase().includes(q));
  }, [clients, clientQuery]);

  // JD 原文
  const [jdText, setJdText] = useState(
    `岗位: 蚂蚁集团 · 高级产品经理\n薪酬: 50-80W/年包\n地址: 上海徐汇区\n要求: 5 年以上互联网产品经验,大厂电商背景优先,toC 业务,良好的逻辑思维和协调能力,本科 985/211 优先`
  );
  const [projectName, setProjectName] = useState("蚂蚁集团 · 高级产品经理");

  // 基础字段
  const [budget, setBudget] = useState<number | "">("");         // 万
  const [feePercent, setFeePercent] = useState<number | "">("");  // %

  // ===== v0.7.28 高级 14 字段 =====
  const [clientContact, setClientContact] = useState("");
  const [priority, setPriority] = useState("P1");
  const [industry, setIndustry] = useState("");
  const [jobFunction, setJobFunction] = useState("");
  const [city, setCity] = useState("");
  const [address, setAddress] = useState("");
  const [feeRate, setFeeRate] = useState<number | "">("");
  const [guaranteeMonths, setGuaranteeMonths] = useState<number | "">(3);
  const [exclusivity, setExclusivity] = useState(false);
  const [companySize, setCompanySize] = useState("");
  const [urgentReason, setUrgentReason] = useState("");
  const [salaryMin, setSalaryMin] = useState<number | "">("");
  // 2026-12-22 品聘借鉴: 预计到岗日期
  const [dateNeeded, setDateNeeded] = useState("");
  const [salaryMax, setSalaryMax] = useState<number | "">("");
  const [highlight, setHighlight] = useState("");

  // v0.7.30.4: 真调 /api/projects/extract-profile (D1 #1 v2.0 profileJob 7 维度)
  // 之前是 mock 假数据写死"高级产品经理岗画像", 不管 JD 写啥都返同一个, v0.7.30.2 部署维护者截图反馈
  async function tryExtract() {
    setExtracting(true);
    setExtractError(null);
    try {
      const r = await fetch("/api/projects/extract-profile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ jdText: jdText, projectTitle: projectName }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j.message || `HTTP ${r.status}`);
      }
      const j = await r.json();
      if (!j.ok || !j.mapped) {
        throw new Error(j.message || "返 ok=false");
      }
      setExtractedProfile(j.mapped);
    } catch (e: any) {
      const msg = e?.message || "AI 提取失败";
      setExtractError(msg);
      // 兜底: 返空 profile 让用户手动填
      setExtractedProfile({
        hard_constraints: {},
        experience: { industries: [] },
        level: "",
        key_signals: [],
        summary: `提取失败 - ${msg.slice(0, 50)}`,
      });
    } finally {
      setExtracting(false);
    }
  }

  // 调 /api/projects/extract-brief (四段摘要 → 结构化 jobBrief)
  async function callExtractBrief(payload: {
    blocks?: JobBriefBlocks;
    jdText?: string;
    projectTitle?: string;
    existing?: Partial<JobBrief>;
  }): Promise<JobBrief> {
    const r = await fetch("/api/projects/extract-brief", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(payload),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) throw new Error(j.message || j.error || `HTTP ${r.status}`);
    return parseJobBrief(j.brief);
  }

  // 2026-12-17: 按四段摘要拆成结构化 jobBrief 草稿 (四段全空时回退用「JD 描述」里的 JD 原文)
  async function handleExtractBrief() {
    setBriefNote(null);
    const cleanBlocks = sanitizeJobBriefBlocks(blocks);
    const hasBlocks = blocksFilledCount(cleanBlocks) > 0;
    const jdFallback = jdText.trim();
    if (!hasBlocks && jdFallback.length < 10) {
      setBriefNote({ tone: "danger", text: "请先填写岗位职责 / 岗位要求 / 人才画像 / 备注 中任意一段（或在「JD 描述」填写 JD，至少 10 字），再点 AI 识别" });
      return;
    }
    setExtractingBrief(true);
    try {
      const incoming = await callExtractBrief({
        ...(hasBlocks ? { blocks: cleanBlocks } : { jdText: jdFallback }),
        projectTitle: projectName.trim(),
        existing: isJobBriefEmpty(jobBrief) ? undefined : jobBrief,
      });
      let next: JobBrief;
      let noteText = "";
      if (jobBriefFilledCount(jobBrief) > 0) {
        const replace = window.confirm("详细字段里已有内容：确定=覆盖；取消=只填空白字段");
        if (replace) {
          next = { ...incoming, ...(hasBlocks ? { blocks: cleanBlocks } : {}) };
          noteText = `AI 识别完成，已覆盖填充 ${jobBriefFilledCount(next)} 项，请核对`;
        } else {
          const { merged, filledKeys } = mergeJobBriefKeepFilled(jobBrief, incoming);
          next = { ...merged, ...(hasBlocks ? { blocks: cleanBlocks } : {}) };
          noteText = filledKeys.length ? `已补填空白 ${filledKeys.length} 项（${filledKeys.join("、")}）` : "没有空白字段可补";
        }
      } else {
        next = { ...incoming, ...(hasBlocks ? { blocks: cleanBlocks } : {}) };
        noteText = `AI 识别完成，已填充 ${jobBriefFilledCount(next)} 项，请核对`;
      }
      setJobBrief(next);
      if (hasBlocks) setBlocksSnapshot(cleanBlocks);
      setDetailTouched(false);
      setDetailOpen(true);
      setBriefNote({ tone: "ok", text: noteText });
    } catch (e: any) {
      setBriefNote({ tone: "danger", text: `AI 识别失败: ${e?.message || "请手动填写"}` });
    } finally {
      setExtractingBrief(false);
    }
  }

  // v0.7.28: 真提交 prisma
  async function handlePublish() {
    setSubmitting(true);
    setSubmitError(null);
    try {
      // 2026-12-17: 四段摘要改过且详细字段没手改 → 先自动解析 (覆盖模式), 失败中止发布
      const cleanBlocks = sanitizeJobBriefBlocks(blocks);
      const hasBlocksNow = !isBlocksEmpty(cleanBlocks);
      const blocksDirty = !isSameBlocks(blocks, blocksSnapshot);
      let briefForSave: JobBrief = { ...jobBrief };
      if (blocksDirty && !detailTouched && hasBlocksNow) {
        let incoming: JobBrief;
        try {
          incoming = await callExtractBrief({ blocks: cleanBlocks, projectTitle: projectName.trim() });
        } catch (e: any) {
          setSubmitError(
            `AI 自动解析失败: ${e?.message || "服务暂时不可用"}。可展开「详细字段（评分用）」手动填写后再发布。`
          );
          return;
        }
        briefForSave = { ...incoming, blocks: cleanBlocks };
        setJobBrief(briefForSave);
        setBlocksSnapshot(cleanBlocks);
        setDetailTouched(false);
      } else if (hasBlocksNow) {
        briefForSave.blocks = cleanBlocks;
      } else {
        delete briefForSave.blocks;
      }

      const body = {
        title: projectName.trim(),
        clientId: selectedClient?.id || null,
        jdText: jdText || null,
        profileRaw: customProfileText || null,
        profile: extractedProfile ? JSON.stringify(extractedProfile) : null,
        profilePresetId: null, // v0.7.28.1 删
        // v0.8.50.5: SOP 职位分析 (服务端据此确定性重算 profile / jdParsed)
        // 2026-12-17: 只有四段原文 blocks 时也提交 (服务端会落库, 但不重算 profile/jdParsed)
        jobBrief:
          isJobBriefEmpty(briefForSave) && !hasJobBriefBlocks(briefForSave)
            ? undefined
            : briefForSave,
        budget: budget === "" ? null : Number(budget),
        feePercent: feePercent === "" ? null : Number(feePercent),
        // 14 v0.7.28 字段
        clientContact: clientContact || null,
        priority,
        industry: industry || null,
        jobFunction: jobFunction || null,
        city: city || null,
        address: address || null,
        feeRate: feeRate === "" ? null : Number(feeRate),
        guaranteeMonths: guaranteeMonths === "" ? null : Number(guaranteeMonths),
        exclusivity,
        companySize: companySize || null,
        urgentReason: urgentReason || null,
        salaryMin: salaryMin === "" ? null : Number(salaryMin),
        salaryMax: salaryMax === "" ? null : Number(salaryMax),
        dateNeeded: dateNeeded || null,
        highlight: highlight || null,
      };

      const res = await fetch("/api/advisor/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!data.ok) {
        setSubmitError(data.message || data.error || "提交失败");
        return;
      }
      setPublishedProjectId(data.project.id);
      setPublishedReviewStatus(data.project?.reviewStatus ?? null);
      setPublished(true);
    } catch (e: any) {
      setSubmitError(e?.message || String(e));
    } finally {
      setSubmitting(false);
    }
  }

  const priorityTone: TagTone = priority === "P0" ? "warn" : priority === "P2" ? "neutral" : "accent";

  return (
    <div className="pg-page pg-page--narrow">
      {/* 2026-12-19 P0 收口: 自写 h1.pg-page-title → ds PageHeader (与其他页面同 22px 页头) */}
      <PageHeader
        breadcrumb={
          <Link href="/advisor" className="pg-back-link">
            <Icon name="chevron-down" size={12} className="pg-icon-rotate" />
            返回工作台
          </Link>
        }
        title="新建项目"
      />

      {/* 步骤指示器 */}
      <div className="pg-steps pg-mb-4">
        {STEP_ITEMS.map((s, i) => (
          <div
            key={s.num}
            className={`pg-steps__item ${step === s.num ? "pg-steps__item--active" : ""} ${step > s.num ? "pg-steps__item--done" : ""}`}
          >
            <div className="pg-steps__dot">{step > s.num ? <Icon name="check-circle" size={14} /> : s.num}</div>
            <div className="pg-steps__label">{s.label}</div>
            {i < STEP_ITEMS.length - 1 && (
              <div className={`pg-steps__bar ${step > s.num ? "pg-steps__bar--done" : ""}`} />
            )}
          </div>
        ))}
      </div>

      {/* Step 1: 基本信息 (基础 4 + 高级 14 折叠) */}
      {step === 1 && (
        <Card>
          <CardHeader
            title="基本信息"
            description="基础 4 项必填 · 高级 14 项选填"
          />
          <CardBody>
            {/* ===== 基础字段 (4 项) ===== */}
            <Field label="项目名称" required>
              <input
                className="ds-field__control"
                placeholder="例:蚂蚁集团 · 高级架构师"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
              />
            </Field>
            <div className="pg-grid-2 pg-mb-4">
              <Field label="客户名称" required aside={loadingClients ? "加载中..." : undefined}>
                {selectedClient ? (
                  <div className="pg-suggest__picked">
                    <div className="pg-grow">
                      <b>{selectedClient.name}</b>
                      <span className="pg-muted">
                        [{labelOf(CLIENT_TAG_LABEL, selectedClient.tag)}] {selectedClient.industry || ""} {selectedClient.size || ""}
                      </span>
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => { setSelectedClient(null); setClientQuery(""); }}
                    >
                      重选
                    </Button>
                  </div>
                ) : (
                  <div className="pg-suggest">
                    <input
                      className="ds-field__control"
                      placeholder={loadingClients ? "加载中..." : `搜索客户 (${clients.length} 个)`}
                      value={clientQuery}
                      onChange={(e) => { setClientQuery(e.target.value); setClientOpen(true); }}
                      onFocus={() => setClientOpen(true)}
                      onBlur={() => setTimeout(() => setClientOpen(false), 200)}
                    />
                    {clientOpen && filteredClients.length > 0 && (
                      <div className="pg-suggest__list">
                        {filteredClients.map((c) => (
                          <div
                            key={c.id}
                            className="pg-suggest__item"
                            onMouseDown={() => {
                              setSelectedClient(c);
                              setClientQuery("");
                              setClientOpen(false);
                            }}
                          >
                            <b>{c.name}</b>
                            <span className="pg-muted">
                              [{labelOf(CLIENT_TAG_LABEL, c.tag)}] {c.industry || "—"} {c.size ? `· ${c.size}` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                    {clientOpen && clientQuery && filteredClients.length === 0 && (
                      <div className="pg-suggest__empty">
                        没找到 "{clientQuery}" 匹配的客户 — 试试去 <Link href="/advisor/clients/new" className="pg-map__inline-link">新增客户</Link>
                      </div>
                    )}
                  </div>
                )}
              </Field>
              <Field label="预算(年包万)">
                <input
                  className="ds-field__control"
                  type="number"
                  placeholder="50"
                  value={budget}
                  onChange={(e) => setBudget(e.target.value === "" ? "" : Number(e.target.value))}
                />
              </Field>
            </div>
            <div className="pg-grid-2">
              <Field label="服务费(%)">
                <input
                  className="ds-field__control"
                  type="number"
                  placeholder="20"
                  value={feePercent}
                  onChange={(e) => setFeePercent(e.target.value === "" ? "" : Number(e.target.value))}
                />
              </Field>
              <Field label="优先级">
                <select
                  className="ds-field__control"
                  value={priority}
                  onChange={(e) => setPriority(e.target.value)}
                >
                  {PRIORITY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </Field>
            </div>

            {/* ===== v0.7.28 高级 14 字段 折叠区 ===== */}
            <div className="pg-advanced">
              <button
                type="button"
                className="pg-advanced__toggle"
                onClick={() => setAdvancedOpen(!advancedOpen)}
                aria-expanded={advancedOpen}
              >
                <Icon name={advancedOpen ? "chevron-down" : "chevron-right"} size={14} />
                高级字段 (14 选填)
              </button>
              {advancedOpen && (
                <div className="pg-group__panel pg-mt-3">
                  {/* 客户方 (4) */}
                  <FieldGroup title="客户方" icon={<Icon name="building" size={14} />}>
                    <MiniField label="客户联系人" value={clientContact} onChange={setClientContact} placeholder="例:张经理" />
                    <SelectField label="客户行业" value={industry} onChange={setIndustry} options={INDUSTRY_OPTIONS} placeholder="不限" />
                    <MiniField label="工作城市" value={city} onChange={setCity} placeholder="例:上海" />
                    <SelectField label="公司规模" value={companySize} onChange={setCompanySize} options={COMPANY_SIZE_OPTIONS} placeholder="不限" />
                    <MiniField label="工作地址" value={address} onChange={setAddress} placeholder="详细地址 (选填)" fullWidth />
                  </FieldGroup>

                  {/* 招聘要求 (5) */}
                  <FieldGroup title="招聘要求" icon={<Icon name="target" size={14} />}>
                    <SelectField label="职能" value={jobFunction} onChange={setJobFunction} options={JOB_FUNCTION_OPTIONS} placeholder="不限" />
                    <MiniField label="薪资下限(万)" type="number" value={salaryMin} onChange={(v) => setSalaryMin(v === "" ? "" : Number(v))} placeholder="例:30" />
                    <MiniField label="薪资上限(万)" type="number" value={salaryMax} onChange={(v) => setSalaryMax(v === "" ? "" : Number(v))} placeholder="例:60" />
                    <MiniField label="保期(月)" type="number" value={guaranteeMonths} onChange={(v) => setGuaranteeMonths(v === "" ? "" : Number(v))} placeholder="3" />
                    <MiniField label="预计到岗" type="date" value={dateNeeded} onChange={setDateNeeded} placeholder="(选填)" />
                    <CheckField label="是否独家" value={exclusivity} onChange={setExclusivity} text="独家 (客户不找其他猎头)" />
                  </FieldGroup>

                  {/* 商务 (2) */}
                  <FieldGroup title="商务" icon={<Icon name="money" size={14} />}>
                    <MiniField label="报价费率(%)" type="number" value={feeRate} onChange={(v) => setFeeRate(v === "" ? "" : Number(v))} placeholder="例:25" />
                    <MiniField label="紧急原因" value={urgentReason} onChange={setUrgentReason} placeholder="(priority=P0 时必填)" />
                  </FieldGroup>

                  {/* 亮点 (1) */}
                  <FieldGroup title="项目亮点" icon={<Icon name="sparkles" size={14} />}>
                    <MiniField
                      label="项目亮点"
                      value={highlight}
                      onChange={setHighlight}
                      placeholder="例:公司是 985 校友企业,团队扁平,产品已获红杉 B 轮,可谈期权和签字费"
                      fullWidth
                    />
                  </FieldGroup>
                </div>
              )}
            </div>
          </CardBody>
          <div className="pg-modal__ft pg-modal__ft--between">
            <Link href="/advisor" className="pg-btn-link pg-btn-link--ghost">取消</Link>
            <Button variant="primary" onClick={() => setStep(2)}>
              下一步: JD 描述
            </Button>
          </div>
        </Card>
      )}

      {/* Step 2: JD 描述 */}
      {step === 2 && (
        <Card>
          <CardHeader title="JD 描述" />
          <CardBody>
            <Field label="JD 原文" required>
              <textarea
                rows={8}
                className="ds-field__control"
                placeholder="粘贴完整 JD,或用 AI 自动生成..."
                value={jdText}
                onChange={(e) => setJdText(e.target.value)}
              />
            </Field>
            <div className="pg-row pg-mt-3">
              <Button variant="default" size="sm" disabled>
                AI 智能生成 JD
              </Button>
              <span className="pg-muted">
                <Icon name="bulb" size={12} />
                粘贴完整 JD 后,下一步将自动解析
              </span>
            </div>
          </CardBody>
          <div className="pg-modal__ft pg-modal__ft--between">
            <Button variant="ghost" onClick={() => setStep(1)}>上一步</Button>
            <Button variant="primary" onClick={() => setStep(3)}>
              下一步: 人才画像
            </Button>
          </div>
        </Card>
      )}

      {/* Step 3: 人才画像 (v0.7.28.1: 只留自定义, 删预设模板切换) */}
      {step === 3 && (
        <Card>
          <CardHeader
            title="人才画像(决定 AI 评分标准)"
            description="关键 · 决定 AI 怎么评候选人"
          />
          <CardBody>
            <p className="pg-sub pg-mb-3">
              用自然语言描述你要找的人, AI 会帮你提取关键画像 (性别/年龄/学历/经验/管理能力/行业背景等)
            </p>
            <textarea
              rows={8}
              value={customProfileText}
              onChange={(e) => setCustomProfileText(e.target.value)}
              className="ds-field__control"
              placeholder="例:男,35岁以内,985/211本科及以上,有 5-10 人以上团队管理能力,1-2 年管理经验,大厂电商公司背景,toC 端,前端为主,订单履约、用户增长、业务增长方向,头脑灵活,逻辑清晰,有解决和协调复杂性事务能力,年包 50W 内"
            />
            <div className="pg-row pg-mt-3">
              <Button
                variant="default"
                size="sm"
                onClick={tryExtract}
                disabled={!customProfileText.trim() || extracting}
                loading={extracting}
                icon={extracting ? undefined : <Icon name="sparkles" size={14} />}
              >
                {extracting ? "AI 提取中..." : "试运行 AI 提取"}
              </Button>
              <span className="pg-muted">提示:画像越具体, AI 评分越准</span>
            </div>
            {extractedProfile && (
              <div className="pg-note-box pg-mt-3">
                <span className="pg-note-box__label">
                  <Icon name="check-circle" size={14} />
                  AI 提取结果(可微调)
                </span>
                <div className="pg-sub pg-mt-2">{extractedProfile.summary}</div>
                {extractError && (
                  <div className="pg-notice pg-notice--danger pg-mt-2">
                    <Icon name="x-circle" size={14} />
                    <span>{extractError}</span>
                  </div>
                )}
              </div>
            )}

            {/* v0.8.50.5 / 2026-12-17: 猎头 SOP 职位分析 —— 主界面只填四段摘要, 详细字段折叠供核对 */}
            <div className="pg-mt-4">
              <div className="pg-group__title pg-new-brief-title">职位分析（猎头 SOP）</div>
              <div className="pg-muted">
                主界面填下面 4 段摘要即可，AI 会拆成评分用的详细字段（岗位适配 / 5 维评分 / 推荐报告）· 详细字段已填 {jobBriefFilledCount(jobBrief)} 项
              </div>
            </div>
            <div className="pg-mt-3">
              <BriefBlocksEditor value={blocks} onChange={setBlocks} />
            </div>
            <div className="pg-row pg-mt-3 pg-new-brief-actions">
              <Button
                variant="default"
                size="sm"
                type="button"
                onClick={handleExtractBrief}
                loading={extractingBrief}
              >
                {extractingBrief ? "AI 解析中，约 20-60 秒..." : "AI 识别并填入详细字段"}
              </Button>
              <span className="pg-muted">
                识别只产草稿不改库；四段没填时可回退用「JD 描述」里的 JD 原文识别
              </span>
            </div>
            {briefNote && (
              <div className={briefNote.tone === "ok" ? "pg-sub pg-mt-2" : "pg-notice pg-notice--danger pg-mt-2"}>
                {briefNote.text}
              </div>
            )}
            <details
              className="pg-mt-3"
              open={detailOpen}
              onToggle={(e) => setDetailOpen((e.currentTarget as HTMLDetailsElement).open)}
            >
              <summary className="pg-new-brief-summary">
                详细字段（评分用）· 已填 {jobBriefFilledCount(jobBrief)} 项
              </summary>
              <div className="pg-mt-3">
                <JobBriefForm
                  value={jobBrief}
                  onChange={(next) => {
                    setJobBrief(next);
                    setDetailTouched(true);
                  }}
                />
              </div>
            </details>
          </CardBody>
          <div className="pg-modal__ft pg-modal__ft--between">
            <Button variant="ghost" onClick={() => setStep(2)}>上一步</Button>
            <Button
              variant="primary"
              onClick={() => setStep(4)}
              disabled={!extractedProfile && isJobBriefEmpty(jobBrief) && isBlocksEmpty(blocks)}
            >
              下一步: 确认发布
            </Button>
          </div>
        </Card>
      )}

      {/* Step 4: 确认发布 (v0.7.28: 显示 14 高级字段) */}
      {step === 4 && (
        <Card>
          <CardHeader title="确认发布" />
          <CardBody>
            <div className="pg-summary">
              <div className="pg-summary__row">
                <div className="pg-summary__k">项目名称</div>
                <div className="pg-summary__v">{projectName || "(未填)"}</div>
              </div>
              <div className="pg-summary__row">
                <div className="pg-summary__k">客户</div>
                <div className="pg-summary__v">{selectedClient ? `${selectedClient.name} [${labelOf(CLIENT_TAG_LABEL, selectedClient.tag)}]` : "(未选)"}</div>
              </div>
              <div className="pg-summary__row">
                <div className="pg-summary__k">预算</div>
                <div className="pg-summary__v">{budget || "—"} 万/年包 · {feePercent || "—"}% 服务费</div>
              </div>
              <div className="pg-summary__row">
                <div className="pg-summary__k">优先级</div>
                <div className="pg-summary__v">
                  <Tag tone={priorityTone} size="sm">{priority}</Tag>
                </div>
              </div>

              {/* v0.7.28 高级字段摘要 (有填的才显示) */}
              {clientContact && (<div className="pg-summary__row"><div className="pg-summary__k">客户联系人</div><div className="pg-summary__v">{clientContact}</div></div>)}
              {industry && (<div className="pg-summary__row"><div className="pg-summary__k">行业</div><div className="pg-summary__v">{industry}</div></div>)}
              {jobFunction && (<div className="pg-summary__row"><div className="pg-summary__k">职能</div><div className="pg-summary__v">{jobFunction}</div></div>)}
              {city && (<div className="pg-summary__row"><div className="pg-summary__k">工作城市</div><div className="pg-summary__v">{city}</div></div>)}
              {address && (<div className="pg-summary__row"><div className="pg-summary__k">工作地址</div><div className="pg-summary__v">{address}</div></div>)}
              {companySize && (<div className="pg-summary__row"><div className="pg-summary__k">公司规模</div><div className="pg-summary__v">{companySize}</div></div>)}
              {(salaryMin || salaryMax) && (
                <div className="pg-summary__row">
                  <div className="pg-summary__k">薪资范围</div>
                  <div className="pg-summary__v">{salaryMin || "—"} ~ {salaryMax || "—"} 万</div>
                </div>
              )}
              {guaranteeMonths && (<div className="pg-summary__row"><div className="pg-summary__k">保期</div><div className="pg-summary__v">{guaranteeMonths} 个月</div></div>)}
              {exclusivity && (<div className="pg-summary__row"><div className="pg-summary__k">独家</div><div className="pg-summary__v">是 (客户不找其他猎头)</div></div>)}
              {feeRate && (<div className="pg-summary__row"><div className="pg-summary__k">报价费率</div><div className="pg-summary__v">{feeRate}%</div></div>)}
              {urgentReason && (<div className="pg-summary__row"><div className="pg-summary__k">紧急原因</div><div className="pg-summary__v pg-danger-ink">{urgentReason}</div></div>)}
              {highlight && (<div className="pg-summary__row"><div className="pg-summary__k">项目亮点</div><div className="pg-summary__v">{highlight}</div></div>)}

              <div className="pg-summary__row">
                <div className="pg-summary__k">人才画像</div>
                <div className="pg-summary__v">自定义(AI 提取)</div>
              </div>
            </div>

            {submitError && (
              <Banner tone="danger" icon={<Icon name="x-circle" size={16} />} className="pg-mb-4">
                提交失败: {submitError}
              </Banner>
            )}

            <div className="pg-note-box">
              <span className="pg-note-box__label">
                <Icon name="robot" size={14} />
                小有 · 发布后会发生什么
              </span>
              <ul className="pg-note-box__list">
                <li>立即激活 AI 评分: 新候选人入库时, 小有会<strong>按这个画像精准评分</strong></li>
                <li>推送飞书通知: 分配顾问 + AI 评分开始时, 推飞书给相关人</li>
                <li>OKR 跟踪: 本项目计入您的 OKR "成单 1 个 / 50W"</li>
                <li>智能匹配: 历史简历(如有匹配)自动激活并通知您</li>
              </ul>
            </div>
          </CardBody>
          <div className="pg-modal__ft pg-modal__ft--between">
            <Button variant="ghost" onClick={() => setStep(3)}>上一步</Button>
            <div className="pg-row">
              {!published ? (
                <Button
                  variant="primary"
                  onClick={handlePublish}
                  disabled={submitting || !projectName.trim() || !selectedClient}
                  title={!projectName.trim() || !selectedClient ? "项目名称 + 客户必填" : ""}
                >
                  {submitting ? "提交中..." : "确认发布"}
                </Button>
              ) : (
                <>
                  <Button
                    variant="default"
                    onClick={() => router.push(`/advisor/projects/${publishedProjectId}`)}
                    icon={<Icon name="clipboard" size={14} />}
                  >
                    查看项目
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() => setJobShareOpen(true)}
                    icon={<Icon name="link" size={14} />}
                  >
                    生成招聘链接
                  </Button>
                </>
              )}
            </div>
          </div>
        </Card>
      )}

      {/* 招聘链接弹窗 */}
      {jobShareOpen && publishedProjectId && (
        <JobShareModal
          projectId={publishedProjectId}
          jdText={jdText}
          projectName={projectName}
          onClose={() => setJobShareOpen(false)}
        />
      )}

      {/* 发布成功提示 */}
      {published && !jobShareOpen && publishedProjectId && (
        <>
          {publishedReviewStatus === "pending" && (
            <Banner tone="warn" icon={<Icon name="alert" size={16} />} className="pg-mt-4">
              项目职位已提交审核，直属上级审核通过后生效；待审核期间可编辑，但不能加候选人、生成推荐报告或约面试。
            </Banner>
          )}
          <div className="pg-note-box pg-mt-4">
            <span className="pg-note-box__label">
              <Icon name="check-circle" size={14} />
              项目已发布
            </span>
            <ul className="pg-note-box__list">
              <li>项目 <strong>{projectName}</strong> 已激活, AI 评分即刻生效</li>
              <li>顾问 <strong>维护者</strong> 已自动认领, 飞书收到 P1 通知</li>
              <li>点击 <strong>「生成招聘链接」</strong> 可立即生成分享二维码发朋友圈</li>
            </ul>
          </div>
        </>
      )}
    </div>
  );
}

// ============================================
// 辅助组件 (v0.7.28 高级 14 字段用)
// ============================================

function FieldGroup({ title, icon, children }: { title: string; icon?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="pg-group">
      <div className="pg-group__title">
        {icon}
        {title}
      </div>
      <div className="pg-form-grid">
        {children}
      </div>
    </div>
  );
}

function MiniField({ label, value, onChange, placeholder, type = "text", fullWidth = false }: {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  fullWidth?: boolean;
}) {
  return (
    <div className={fullWidth ? "pg-field-full" : undefined}>
      <label className="pg-field-label">{label}</label>
      <input
        className="ds-field__control"
        type={type}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function SelectField({ label, value, onChange, options, placeholder }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: string[];
  placeholder?: string;
}) {
  return (
    <div>
      <label className="pg-field-label">{label}</label>
      <select className="ds-field__control" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{placeholder || "不限"}</option>
        {options.map((o) => (
          <option key={o} value={o}>{o}</option>
        ))}
      </select>
    </div>
  );
}

function CheckField({ label, value, onChange, text }: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
  text: string;
}) {
  return (
    <div>
      <label className="pg-field-label">{label}</label>
      <label className="pg-check">
        <input
          type="checkbox"
          className="pg-check__input"
          checked={value}
          onChange={(e) => onChange(e.target.checked)}
        />
        {text}
      </label>
    </div>
  );
}
