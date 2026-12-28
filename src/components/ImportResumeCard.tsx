// AI Hunter · 导入简历卡片 (v0.7.16)
// /advisor/candidates 顶部 - 拖拽文本简历 → 解析 (30 字段) → 查重 → 入库
//
// 设计: 0 emoji, 单一靛蓝 + 中性灰, 拖拽区 + 3 阶段展示 (解析 → 查重 → 入库)
//
// 流程:
//  1) 拖拽文本简历 → POST /api/resume/parse source:manual → 30 字段
//  2) 自动调 POST /api/extension/check-duplicate → 显示查重结果
//  3) 点"确认入库" → POST /api/extension/ingest mode:create → 跳转新候选人详情

"use client";

import { useState } from "react";
import { dispatchBatchImport } from "@/lib/batch-import-event";
import { Button } from "@/components/ds";
import {
  IMPORT_DROPZONE_ACTIVE_STYLE,
  IMPORT_DROPZONE_STYLE,
  IMPORT_FILE_BTN_STYLE,
  IMPORT_HELPER_ROW_STYLE,
  IMPORT_HELPER_TEXT_STYLE,
  IMPORT_FOOTER_STYLE,
  IMPORT_HELPER_COPY,
  IMPORT_PANEL_ACTION_STYLE,
  IMPORT_PANEL_HEAD_STYLE,
  IMPORT_PANEL_STYLE,
  IMPORT_PANEL_TITLE_STYLE,
} from "./import-panel-styles";

interface ParsedResume {
  name?: string;
  email?: string;
  phone?: string;
  currentCompany?: string;
  currentPosition?: string;
  currentLevel?: string;
  totalWorkYears?: number;
  expectedSalary?: number;
  location?: string;
  age?: number;
  skills?: string;
  workExperiences?: string;
  education?: string;
  redFlagSignals?: string;
  // 2026-11-29 补齐: 这些字段解析器一直在产出, 但本卡片提交时没有带上,
  // 于是服务端无论如何都拿不到 —— 人才画像需要它们 (项目经历/技术栈/管理经验/行业经验)
  techStack?: string;
  projectExperiences?: string;
  careerTimeline?: string;
  careerGaps?: string;
  languages?: string;
  certifications?: string;
  managementExp?: string;
  industryExp?: string;
  companyTierHistory?: string;
  businessFocus?: string;
  softSkillsSignals?: string;
  potentialSignals?: string;
}

interface DedupResult {
  isDuplicate: boolean;
  reason?: string;
  message?: string;
  candidate?: any;
}

export function ImportResumeCard({
  onImported,
  inline,
  controlledOpen,
  hideLauncher,
  onRequestOpenChange,
}: {
  onImported?: (id: string) => void;
  inline?: boolean;
  /** 受控展开 (导入栏页签切换用); 不传则用组件内部状态 */
  controlledOpen?: boolean;
  /** true = 不渲染收起态按钮 (导入栏自带页签), 只渲染展开卡片 —— 外层用 display 切换保活 */
  hideLauncher?: boolean;
  /** 组件内部要展开/收起时通知外层 */
  onRequestOpenChange?: (open: boolean) => void;
}) {
  const [openState, setOpenState] = useState(false);
  // hideLauncher 时由外层页签控制显隐 (display:none 保活), 卡片始终渲染, 切回不丢已粘贴内容
  const open = hideLauncher ? true : (controlledOpen ?? openState);
  const requestOpen = (v: boolean) => {
    if (controlledOpen === undefined) setOpenState(v);
    onRequestOpenChange?.(v);
  };
  const openPanel = () => {
    setOpenState(true);
    onRequestOpenChange?.(true);
  };
  const [resumeText, setResumeText] = useState("");
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [fileType, setFileType] = useState<"pdf" | "docx" | "manual" | "html" | "platform">("manual");
  const [step, setStep] = useState<"input" | "parsing" | "dedup" | "confirm" | "ingesting" | "done" | "error">("input");
  const [parsed, setParsed] = useState<ParsedResume | null>(null);
  const [dedup, setDedup] = useState<DedupResult | null>(null);
  const [ingestedId, setIngestedId] = useState<string | null>(null);
  const [ingestAction, setIngestAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [timing, setTiming] = useState<{ parse?: number; dedup?: number; ingest?: number }>({});

  // ============== Step 1: 解析简历 ==============
  //   "regex" - 纯 regex (< 1s, 0 LLM)
  //   "ai"    - 纯 LLM (30s, 30 字段全填, 兼容历史)
  //   "auto"  - 先 regex, 置信度 < 0.7 自动 fallback LLM
  const [parseMode, setParseMode] = useState<"regex" | "ai" | "auto">("auto");
  void setParseMode;  // 未来用于 UI 选择器, 暂不暴露
  const [parsePath, setParsePath] = useState<string | null>(null);  // 解析路径 (regex/llm/auto->regex/auto->llm)

  const handleParse = async (modeOverride?: "regex" | "ai" | "auto") => {
    if (!resumeText.trim() && !fileBase64) return;
    const usedMode = modeOverride || parseMode;
    setError(null);
    setStep("parsing");
    const start = Date.now();
    try {
      const body: any = fileBase64
        ? { source: fileType, contentBase64: fileBase64, filename: fileName, mode: usedMode === "ai" ? "llm" : usedMode }
        : { source: "manual", content: resumeText, mode: usedMode === "ai" ? "llm" : usedMode };
      const r = await fetch("/api/resume/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(body),
      });
      const data = await r.json();
      const parseMs = Date.now() - start;
      setTiming((t) => ({ ...t, parse: parseMs }));
      if (!data.ok) {
        // S8-c: 错误文案去内部版本号/技术细节, 只给用户可操作指引
        const errMsg = data.message || data.error || "解析失败, 请检查简历文本后重试";
        setError(errMsg);
        setStep("error");
        return;
      }
      setParsed(data.candidate);
      setParsePath(data.parsePath || null);
      // 自动调查重
      await runDedup(data.candidate, parseMs);
    } catch (e: any) {
      setError(e?.message || "网络错误");
      setStep("error");
    }
  };

  // ============== Step 2: 查重 ==============
  const runDedup = async (c: ParsedResume, parseMs?: number) => {
    if (!c.name) {
      setError("简历缺少姓名, 无法查重");
      setStep("error");
      return;
    }
    setStep("dedup");
    const start = Date.now();
    try {
      const r = await fetch("/api/extension/check-duplicate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          name: c.name,
          email: c.email,
          phone: c.phone,
          currentCompany: c.currentCompany,
        }),
      });
      const data = await r.json();
      setTiming((t) => ({ ...t, dedup: Date.now() - start, parse: parseMs || t.parse }));
      setDedup(data);
      setStep("confirm");
    } catch (e: any) {
      setError(e?.message || "查重失败");
      setStep("error");
    }
  };

  // ============== Step 3: 入库 (v0.7.18 加 dedupStrategy) ==============
  const handleIngest = async (strategy: "create" | "skip" | "replace" | "keep-both" | "keep-history-only" = "create") => {
    if (!parsed) return;
    setStep("ingesting");
    setError(null);
    const start = Date.now();
    try {
      const skillsArr = parsed.skills ? parsed.skills.split(",").map((s) => s.trim()).filter(Boolean) : [];
      // 去掉 rawResumeText 再透传: 服务端会用 rawText 或自己的序列化结果,
      // 一起传会让"原文"里嵌套一份 JSON, 既浪费又影响项目名溯源匹配。
      const { rawResumeText: _rawDrop, ...parsedForIngest } = parsed as ParsedResume & {
        rawResumeText?: string;
      };
      const workExpArr = parsed.workExperiences ? JSON.parse(parsed.workExperiences) : [];
      const r = await fetch("/api/extension/ingest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          // 命中重复时用 ingest-batch + dedupStrategy; 不重复时直接 create
          mode: dedup?.isDuplicate ? "ingest-batch" : "create",
          dedupStrategy: dedup?.isDuplicate ? strategy : undefined,
          candidate: {
            // 先整体透传解析结果, 再覆盖本卡片单独处理过的几项。
            // 原来这里是逐字段挑, 挑漏的字段在服务端永远拿不到 —— 项目经历就是这样丢的。
            // rawResumeText 单独排除: 服务端会用下面的 rawText 或它自己的序列化结果,
            // 把它一起透传会让"原文"里嵌套一份 JSON, 既浪费又影响项目名溯源匹配。
            ...parsedForIngest,
            name: parsed.name,
            email: parsed.email,
            phone: parsed.phone,
            location: parsed.location,
            currentCompany: parsed.currentCompany,
            currentPosition: parsed.currentPosition,
            currentLevel: parsed.currentLevel,
            expectedSalary: parsed.expectedSalary,
            age: parsed.age,
            years: parsed.totalWorkYears,
            skills: skillsArr,
            workExperiences: workExpArr,
            source: fileType === "manual" ? "manual" : fileType,
            rawText: resumeText || `[${fileType.toUpperCase()} 文件: ${fileName || "未命名"}]`,
          },
        }),
      });
      const data = await r.json();
      setTiming((t) => ({ ...t, ingest: Date.now() - start }));
      if (data.ok) {
        // 兼容两种 action 格式
        const id = data.id || data.results?.[0]?.candidateId;
        setIngestedId(id);
        setStep("done");
        // 显示具体动作
        const dedupAction = data.results?.[0]?.dedupAction;
        if (dedupAction) {
          setIngestAction(dedupAction);
        }
        // 入库成功: 新建 / 新旧并存 / 存为附件 / 替换都会改候选人数据, 通知外层刷新列表;
        // 「跳过」不产生新人选也不改库, 无需刷新。
        if (id && dedupAction !== "skipped") onImported?.(id);
      } else {
        setError(data.message || data.error || "入库失败");
        setStep("error");
      }
    } catch (e: any) {
      setError(e?.message || "网络错误");
      setStep("error");
    }
  };

  // ============== 拖拽/文件处理 ==============
  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    // 2026-12-18: 拖进来多份 → 转交批量导入卡片 (旧版只取 files[0], 其余静默丢掉)
    const droppedFiles = Array.from(e.dataTransfer.files || []);
    if (droppedFiles.length > 1) {
      dispatchBatchImport(droppedFiles);
      return;
    }
    // 优先文件
    const file = droppedFiles[0];
    if (file) {
      await loadFile(file);
      return;
    }
    const text = e.dataTransfer.getData("text/plain");
    if (text) {
      setResumeText(text);
      setFileBase64(null);
      setFileName(null);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = () => setDragOver(false);

  // 文件选择 (v0.7.17 新增: PDF/DOCX/HTML 支持)
  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    // 2026-12-18: 多选了多份 → 转交批量导入卡片, 不再只吃第一份
    if (files.length > 1) {
      dispatchBatchImport(files);
      return;
    }
    if (files[0]) await loadFile(files[0]);
  };

  // 2026-12-11 (维护者): 「人选简历很多都是 Word 和 PDF, 这不能录入很麻烦」
  //   → 不再拦 PDF/Word。统一走 POST /api/resume/extract:
  //     服务端按类型抽纯文本 (PDF→pdf-parse / DOCX→mammoth / HTML→剥标签 / TXT→直读),
  //     **只抽文本不跑 LLM** —— 抽出来的文本先回显到文本框, 顾问能看能改,
  //     确认后再点"快速解析+查重" (这样拖一次文件只烧一轮 LLM, 不是三轮)。
  const loadFile = async (file: File) => {
    const ext = file.name.toLowerCase().split(".").pop() || "";
    const okExt = ["pdf", "docx", "doc", "html", "htm", "txt", "md"];
    if (!okExt.includes(ext)) {
      setError(`不支持的文件格式 .${ext}。支持 PDF(文字版) / Word(.docx) / HTML / TXT。`);
      return;
    }
    if (file.size > 9 * 1024 * 1024) {
      setError(`文件太大 (${(file.size / 1024 / 1024).toFixed(1)}MB), 限制 9MB`);
      return;
    }
    setError(null);
    setStep("parsing");
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await fetch("/api/resume/extract", {
        method: "POST",
        body: fd,
        credentials: "same-origin",
      });
      const data = await r.json().catch(() => null);
      if (!r.ok || !data?.ok) {
        setError(data?.message || `文件读取失败 (http ${r.status})`);
        setStep("error");
        return;
      }
      // 抽出的文本填进文本框 (顾问可先看/改); 不再走 base64 通道
      setResumeText(data.text || "");
      setFileBase64(null);
      setFileName(null);
      setFileType("manual");
      setParsed(null);
      setDedup(null);
      setError(null);
      setStep("input");
    } catch (e: any) {
      setError(`文件读取失败: ${String(e?.message || e).slice(0, 120)}`);
      setStep("error");
    }
  };

  const reset = () => {
    setResumeText("");
    setFileBase64(null);
    setFileName(null);
    setFileType("manual");
    setParsed(null);
    setDedup(null);
    setIngestedId(null);
    setError(null);
    setStep("input");
    setTiming({});
    setParsePath(null);  // v0.7.20
  };

  // ============== 渲染 ==============
  if (!open) {
    return (
      <div style={{ marginBottom: inline ? 0 : 16 }}>
        {/* v2 (2026-11-26): 原来是一个 18px 字、56px 高的大金按钮, 独占首屏一整行,
            把候选人表格挤到折叠线以下。降级成常规尺寸按钮, 主次分明:
            页面主行动是"看数据", "录入简历"是次级入口。
            v3 (2026-12-11): 副标题由"拖文件 / 粘贴文本"改成"单份" ——
            原来这句只讲单份怎么操作, 旁边的"批量导入简历"就被理解成"还是一次一份"。
            两条路必须自己说明自己。
            v4 (2026-12-11): 改成**带边框的卡片式入口**, 维护者要求"框再醒目一些"。 */}
        {/* 2026-12-14: 全局按钮类写死了 height:32px / white-space:nowrap,
           而这里是"图标 + 两行文字"的卡片式入口 —— 内容比 32px 高,
           结果文字溢出按钮盒子上沿 5px, **边框正好横穿标题和副标题**
           (维护者 12-14 截图里那两条蓝线就是这个边框, 不是标注笔迹)。
           办法: 覆盖掉固定高度, 让按钮按内容长高; 并允许换行, 窄屏不再顶破。 */}
        <Button
          onClick={openPanel}
          variant="default"
          className="uim-irc-launcher"
        >
          <span className="uim-irc-launch-icon">+</span>
          <span className="uim-irc-launch-body">
            <span className="uim-irc-launch-title">录入简历</span>
            <span className="uim-irc-launch-sub">单份 · 拖文件或粘贴文本</span>
          </span>
        </Button>
      </div>
    );
  }

  return (
    <div style={{ ...IMPORT_PANEL_STYLE, marginBottom: inline ? 0 : 20, width: inline ? "100%" : undefined }}>
      <div style={IMPORT_PANEL_HEAD_STYLE}>
        <h3 style={IMPORT_PANEL_TITLE_STYLE}>录入简历</h3>
        <div className="uim-irc-panel-actions">
          {(resumeText.trim() || fileBase64) && (
            <Button variant="ghost" size="sm" style={IMPORT_PANEL_ACTION_STYLE} onClick={reset}>
              清空
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            style={IMPORT_PANEL_ACTION_STYLE}
            onClick={() => requestOpen(false)}
          >
            收起
          </Button>
        </div>
      </div>

      {/* Step 1: 输入文本 / 上传文件 */}
      {step === "input" && (
        <div>
          <div
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            style={{ ...IMPORT_DROPZONE_STYLE, ...(dragOver ? IMPORT_DROPZONE_ACTIVE_STYLE : null) }}
          >
            {fileName ? (
              <div className="uim-irc-filerow">
                <div className="uim-irc-filelabel">
                  <b>{fileName}</b> <span className="uim-irc-muted">({fileType.toUpperCase()})</span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => { setFileBase64(null); setFileName(null); setFileType("manual"); }}
                  className="uim-irc-btn-sm"
                >
                  移除
                </Button>
              </div>
            ) : (
              // 与批量面板拖拽区同高: flex:1 填满 minHeight 132 的拖拽区, 不允许拖拽把手撑高整栏
              <textarea
                value={resumeText}
                onChange={(e) => setResumeText(e.target.value)}
                placeholder="拖简历文本到这里, 或粘贴 姓名/手机/邮箱/工作经历..."
                className="uim-irc-textarea"
              />
            )}
          </div>
          <div style={IMPORT_HELPER_ROW_STYLE}>
            <div style={IMPORT_HELPER_TEXT_STYLE}>
              {fileName
                ? `已选择 · 大小 ${(fileBase64!.length * 0.75 / 1024).toFixed(0)}KB`
                : IMPORT_HELPER_COPY}
            </div>
            <label
              className="ds-btn ds-btn--default ds-btn--sm"
              style={IMPORT_FILE_BTN_STYLE}
            >
              选文件（可多选）
              <input
                type="file"
                multiple
                accept=".pdf,.docx,.doc,.html,.htm,.txt,.md"
                onChange={handleFileSelect}
                className="uim-irc-hidden-input"
              />
            </label>
          </div>
          {/* v0.7.20: 双按钮 - 快速解析 (regex, < 1s) + AI 增强 (LLM, 30s);
              底部动作栏与批量面板同高 (IMPORT_FOOTER_STYLE), 切页签整栏不跳 */}
          <div style={IMPORT_FOOTER_STYLE}>
            <Button
              variant="primary"
              onClick={() => handleParse("auto")}
              disabled={!resumeText.trim() && !fileBase64}
              className="uim-irc-btn-md"
              title="先 regex 解析 (< 1s), 置信度低自动 fallback LLM"
            >
              快速解析 + 查重
            </Button>
            <Button
              variant="ghost"
              onClick={() => handleParse("ai")}
              disabled={!resumeText.trim() && !fileBase64}
              className="uim-irc-btn-md"
              title="强制走 LLM (30s), 30 字段全填"
            >
              AI 增强
            </Button>
          </div>
        </div>
      )}

      {/* Step 2/3: 解析中 / 查重中 */}
      {(step === "parsing" || step === "dedup") && (
        <div className="uim-irc-statusbox">
          <div className="uim-irc-status-title uim-irc-status-title--mb">
            {step === "parsing"
              ? parseMode === "regex"
                ? "解析中 (纯 regex, < 1s)..."
                : parseMode === "ai"
                  ? "解析中 (LLM 5-30s)..."
                  : "解析中 (regex 优先, 低置信度自动 fallback LLM)..."
              : "查重中..."}
          </div>
          <div className="uim-irc-status-sub">
            {timing.parse && `${timing.parse}ms 已用`}
          </div>
        </div>
      )}

      {/* Step 4: 确认入库 */}
      {step === "confirm" && parsed && (
        <div>
          {/* 查重结果 */}
          {dedup && (
            <div className="uim-irc-dedupbox" style={{ background: dedup.isDuplicate ? "var(--danger-soft)" : "var(--success-soft)" }}>
              {dedup.isDuplicate ? (
                <div>
                  <div className="uim-irc-dedup-title">
                    查重命中 · {dedup.reason}
                  </div>
                  {dedup.message && <div className="uim-irc-status-sub">{dedup.message}</div>}
                  {dedup.candidate && (
                    <div className="uim-irc-dedup-cand">
                      库内已有: <b>{dedup.candidate.name}</b> ({dedup.candidate.currentCompany})
                    </div>
                  )}
                </div>
              ) : (
                <div className="uim-irc-dedup-ok">
                  ✓ 无重复 · 可放心入库
                </div>
              )}
            </div>
          )}

          {/* 解析结果预览 */}
          <div className="uim-irc-previewbox">
            <div className="uim-irc-preview-title">解析结果预览 (30 字段中关键字段):</div>
            <div className="uim-irc-preview-grid">
              <Field label="姓名" value={parsed.name} />
              <Field label="当前公司" value={parsed.currentCompany} />
              <Field label="当前职位" value={parsed.currentPosition} />
              <Field label="职级" value={parsed.currentLevel} />
              <Field label="年限" value={parsed.totalWorkYears} />
              <Field label="年龄" value={parsed.age} />
              <Field label="邮箱" value={parsed.email} />
              <Field label="手机" value={parsed.phone} />
              <Field label="城市" value={parsed.location} />
              <Field label="期望薪资" value={parsed.expectedSalary ? `${parsed.expectedSalary}W` : null} />
            </div>
            {parsed.skills && (
              <div className="uim-irc-skills">
                <div className="uim-irc-skills-label">技能:</div>
                <div className="uim-irc-skills-list">
                  {parsed.skills.split(",").slice(0, 10).map((s, i) => (
                    <span key={i} className="h-tag h-tag-blue uim-irc-skill-tag">{s.trim()}</span>
                  ))}
                </div>
              </div>
            )}
            {parsed.redFlagSignals && parsed.redFlagSignals !== "[]" && (
              <div className="uim-irc-redflag">
                {JSON.parse(parsed.redFlagSignals).slice(0, 2).join("; ")}
              </div>
            )}
          </div>

          {/* 时长 + 解析路径 (v0.7.20 新增) */}
          <div className="uim-irc-timingrow">
            <span>解析 {timing.parse}ms + 查重 {timing.dedup}ms</span>
            {parsePath && (
              <span style={{ color: parsePath.includes("regex") ? "var(--success)" : "var(--primary)" }}>
                路径: {parsePath === "regex" && "纯 regex (< 1s, 0 LLM)"}
                {parsePath === "llm" && "纯 LLM (30s, 30 字段全填)"}
                {parsePath === "auto->regex" && "regex (auto, 置信度足够)"}
                {parsePath === "auto->llm" && "regex → LLM (auto, 置信度低 fallback)"}
              </span>
            )}
          </div>

          <div className="uim-irc-actionrow">
            {dedup?.isDuplicate ? (
              // 命中重复: 3 选项
              <>
                <Button
                  variant="default"
                  onClick={() => handleIngest("skip")}
                  className="uim-irc-btn-md"
                  title="命中重复, 跳过不导入"
                >
                  跳过 (不入库)
                </Button>
                <Button
                  variant="default"
                  onClick={() => handleIngest("keep-history-only")}
                  className="uim-irc-btn-md"
                  title="命中重复, 把新简历作为附件存到旧 candidate 的 rawResumeHistory"
                >
                  存为附件
                </Button>
                <Button
                  variant="primary"
                  onClick={() => handleIngest("keep-both")}
                  className="uim-irc-btn-md"
                  title="命中重复, 新旧并存, 都入库"
                >
                  新旧并存
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                onClick={() => handleIngest("create")}
                className="uim-irc-btn-md"
              >
                确认入库
              </Button>
            )}
            <Button variant="default" onClick={reset} className="uim-irc-btn-md">重新录入</Button>
          </div>
        </div>
      )}

      {/* Step 5: 入库中 */}
      {step === "ingesting" && (
        <div className="uim-irc-statusbox">
          <div className="uim-irc-status-title">入库中...</div>
        </div>
      )}

      {/* Step 6: 完成 */}
      {step === "done" && ingestedId && (
        <div className="uim-irc-donebox">
          <div className="uim-irc-done-title">
            ✓ {ingestAction === "kept-history-only" ? "存为附件成功" : ingestAction === "kept-both" ? "新旧并存成功" : ingestAction === "skipped" ? "已跳过" : "入库成功"}
          </div>
          <div className="uim-irc-done-sub">
            候选人 ID: {ingestedId} · 耗时 {timing.ingest}ms
            {ingestAction && ` · 动作: ${ingestAction}`}
          </div>
          <div className="uim-irc-done-actions">
            <a
              href={`/advisor/candidates/${ingestedId}`}
              className="ds-btn ds-btn--primary ds-btn--md uim-irc-link-btn"
            >
              查看候选人详情
            </a>
            <Button variant="default" onClick={reset} className="uim-irc-btn-md">
              继续录入下一份
            </Button>
          </div>
        </div>
      )}

      {/* 错误 */}
      {step === "error" && error && (
        <div className="uim-irc-errorbox">
          {error}
          <Button variant="ghost" size="sm" onClick={reset} className="uim-irc-retry-btn">重试</Button>
        </div>
      )}
    </div>
  );
}

function Field({ label, value }: { label: string; value: any }) {
  return (
    <div>
      <span className="uim-irc-muted">{label}: </span>
      <span style={{ color: value ? "var(--ds-text-1)" : "var(--ds-text-3)" }}>{value || "—"}</span>
    </div>
  );
}
