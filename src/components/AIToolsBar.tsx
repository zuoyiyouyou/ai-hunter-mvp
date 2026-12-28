// AI Hunter · AI 工具集 实际使用组件
// 工具点"使用" → inline 展开卡片化结果 (不弹 modal + JSON)
// S8-e: 支持 /tools?tool=<key> 深链 (Dashboard 工具卡跳转自动展开)
//
// 设计: 0 emoji, 单一强调色 + 中性灰, 卡片网格, 每个工具有独立 result 渲染模板

"use client";

import { useEffect, useState } from "react";

import { Button, Card, CardBody } from "@/components/ds";
import { parseStringList } from "@/lib/ingest-fields";

// ============== Mock 演示数据 ==============
const MOCK_CANDIDATE_C1 = {
  id: "c-1",
  name: "维护者",
  currentCompany: "蚂蚁集团",
  currentPosition: "P7 资深架构师",
  currentLevel: "P7",
  totalWorkYears: 10,
  expectedSalary: 80,
  location: "北京",
  skills: ["Java", "Python", "Go", "Kubernetes", "Service Mesh", "MySQL", "Redis", "Kafka", "Flink"],
  workExperiences: [
    { company: "蚂蚁集团", title: "P7 资深架构师", start: "2020", end: "至今", desc: "主导支付链路由 0 到 1 升级, 跨机房容灾; 推动 Kubernetes/Service Mesh 落地; 双 11 资金安全 0 故障" },
    { company: "阿里巴巴", title: "P7 高级技术专家", start: "2015", end: "2020", desc: "淘宝订单中台架构师, 支撑双 11 日均 1 亿订单; Service Mesh 在阿里全面落地; 带 15 人团队" },
  ],
  education: [{ school: "清华大学", degree: "本科", major: "计算机科学与技术" }],
  managementExp: { total_years: 8, max_team_size: 15, currently_managing: true },
  rawResumeText: "维护者 10 年大厂架构 蚂蚁 P7 双 11 0 故障 清华 ACM 金牌",
};

const MOCK_PROJECT = {
  id: "proj-demo-001",
  title: "字节跳动·高级架构师 (P7)",
  budget: 100,
  jdText: "字节跳动 高级架构师 P7\n要求:\n- 8 年以上 Java/Go 经验\n- 分布式系统/高并发架构设计\n- 推动 Service Mesh / Kubernetes 落地\n- 带过 10+ 人团队\n- 互联网大厂背景 (字节/阿里/腾讯/百度/美团/京东)\n福利: 16 薪, 期权, 弹性工作",
  jdParsed: { title: "字节跳动·高级架构师", urgency: "high", estimatedDays: 45, feePercent: 25 },
  profileRaw: "P7 高级架构师, 字节大厂背景, 16 薪 + 期权",
  profile: {
    dimensions: [
      { name: "skillMatch", weight: 0.30, required: true, description: "技能匹配", keywords: ["Java", "Go", "Kubernetes", "Service Mesh", "分布式", "高并发"] },
      { name: "experienceMatch", weight: 0.30, required: true, description: "经验匹配", keywords: ["架构师", "8年+", "互联网大厂"] },
      { name: "techDepth", weight: 0.20, required: true, description: "技术深度", keywords: ["架构设计", "0 到 1", "亿级 QPS"] },
      { name: "management", weight: 0.10, required: false, description: "管理能力", keywords: ["团队管理", "10+人"] },
      { name: "cultureFit", weight: 0.10, required: false, description: "文化契合", keywords: ["字节范", "务实", "坦诚清晰"] },
    ],
    mustHave: ["8 年以上 Java/Go", "分布式高并发架构", "10+ 人团队管理", "互联网大厂背景"],
    niceToHave: ["Service Mesh 落地", "Kubernetes", "双 11/618 经验"],
  },
};

// ============== 6 工具 (智能搜索已并入 UnifiedSearch, 智能查重独立成 DedupToolCard) ==============
// 顺序: 智能查重(独立) → 简历解析 → 智能推荐 → 智能面试 → offer决策 → 入职跟进 → JD解析
const TOOLS = [
  {
    key: "resume",
    name: "简历解析",
    desc: "30 字段结构化抽取",
    endpoint: "/api/resume/parse",
    sampleInput: () => ({
      source: "manual",
      content: MOCK_CANDIDATE_C1.rawResumeText,
    }),
  },
  {
    key: "recommend",
    name: "智能推荐",
    desc: "3 维评分 + 推荐理由",
    endpoint: "/api/recommend",
    sampleInput: () => ({
      candidateId: "c-1",
      projectId: "proj-demo-001",
      dimensions: ["技术深度", "管理能力", "文化契合"],
    }),
  },
  {
    key: "interview",
    name: "智能面试",
    desc: "5-8 道面试题 + 追问链",
    endpoint: "/api/interview/simulate",
    sampleInput: () => ({
      jd: MOCK_PROJECT.jdText,
      resume: MOCK_CANDIDATE_C1.rawResumeText,
    }),
  },
  {
    key: "offer",
    name: "Offer 决策",
    desc: "Gap 分析 + 矩阵 + 策略",
    endpoint: "/api/offer-decision",
    sampleInput: () => ({
      candidateId: "c-1",
      projectId: "proj-demo-001",
      proposedSalary: 80,
      currency: "CNY",
    }),
  },
  {
    key: "posthire",
    name: "入职跟进",
    desc: "3 月回访计划 + 风险升级",
    endpoint: "/api/post-hire/plan",
    sampleInput: () => ({
      projectId: "proj-demo-001",
      candidateId: "c-1",
      hireDate: "2026-08-01",
    }),
  },
  {
    key: "jd",
    name: "JD 解析",
    desc: "3 合 1 解析 + 画像 + 匹配",
    endpoint: "/api/jd/parse",
    sampleInput: () => ({
      jdText: MOCK_PROJECT.jdText,
    }),
  },
] as const;

interface ToolResult {
  loading: boolean;
  result?: any;
  error?: string;
  endpoint?: string;
  durationMs?: number;
}

export function AIToolsBar() {
  // 每个工具独立 state: { [key]: ToolResult }
  const [results, setResults] = useState<Record<string, ToolResult>>({});

  const runTool = async (key: string) => {
    const tool = TOOLS.find((t) => t.key === key);
    if (!tool) return;
    setResults((prev) => ({ ...prev, [key]: { loading: true } }));
    const start = Date.now();
    try {
      const r = await fetch(tool.endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify(tool.sampleInput()),
      });
      const text = await r.text();
      let data;
      try { data = JSON.parse(text); } catch { data = { error: "invalid_response", raw: text.slice(0, 200) }; }
      const ms = Date.now() - start;
      setResults((prev) => ({ ...prev, [key]: { loading: false, result: { status: r.status, ok: r.ok, body: data }, endpoint: tool.endpoint, durationMs: ms } }));
    } catch (e: any) {
      setResults((prev) => ({ ...prev, [key]: { loading: false, error: e?.message || "网络错误" } }));
    }
  };

  // S8-e: 支持 Dashboard 工具卡深链 /tools?tool=<key> —— 滚动到工具区并自动展开对应工具
  useEffect(() => {
    if (typeof window === "undefined") return;
    const raw = new URLSearchParams(window.location.search).get("tool");
    if (!raw) return;
    const alias: Record<string, string> = { "post-hire": "posthire" };
    const k = alias[raw] ?? raw;
    document.getElementById("tools")?.scrollIntoView({ behavior: "smooth", block: "start" });
    if (TOOLS.some((t) => t.key === k)) runTool(k);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Card id="tools" className="cmp-tools">
      <CardBody>
        <div className="cmp-tools__head">
          <div>
            <h3 className="cmp-tools__title">AI 工具集</h3>
            <p className="cmp-tools__desc">智能查重支持拖简历文本 (自动提取姓名/手机/邮箱) · 其他工具点「使用」用示例数据调用真实模型</p>
          </div>
          <a href="/tools" className="cmp-tools__link">独立页 →</a>
        </div>
        <div className="cmp-tools__grid">
          {/* 智能查重 - 独立拖拽卡片 (维护者 11:44 反馈) */}
          <DedupToolCard />
          {TOOLS.map((t) => (
            <ToolCard
              key={t.key}
              tool={t}
              state={results[t.key]}
              onRun={() => runTool(t.key)}
            />
          ))}
        </div>
      </CardBody>
    </Card>
  );
}

// ============== DedupToolCard 组件 (智能查重 - 拖拽文本简历 + 自动 regex 提取 + 调 API) ==============
function DedupToolCard() {
  const [resumeText, setResumeText] = useState("");
  const [extracted, setExtracted] = useState<{ name?: string; email?: string; phone?: string; currentCompany?: string }>({});
  const [result, setResult] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState(false);

  // 从简历文本中 regex 提取姓名/手机/邮箱/公司
  const extractInfo = (text: string) => {
    const phoneMatch = text.match(/1[3-9]\d{9}/);
    const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
    // 姓名: 简历前 50 字符里第一个中文姓名 (2-4 字)
    const firstLine = text.split("\n").find((l) => l.trim()) || "";
    const nameMatch = firstLine.match(/^([\u4e00-\u9fa5]{2,4})/);
    // 公司: 找"当前/现/"某公司"/在某工作"模式
    const companyPatterns = [
      /现任?\s*([\u4e00-\u9fa5A-Za-z0-9·.\-]{2,30}(?:公司|集团|科技|网络|银行|证券))/,
      /现就?职于\s*([\u4e00-\u9fa5A-Za-z0-9·.\-]{2,30})/,
      /供职于\s*([\u4e00-\u9fa5A-Za-z0-9·.\-]{2,30})/,
    ];
    let company: string | undefined;
    for (const p of companyPatterns) {
      const m = text.match(p);
      if (m) { company = m[1]; break; }
    }
    return {
      name: nameMatch?.[1],
      email: emailMatch?.[0],
      phone: phoneMatch?.[0],
      currentCompany: company,
    };
  };

  const handleTextChange = (text: string) => {
    setResumeText(text);
    if (text.trim()) {
      setExtracted(extractInfo(text));
    } else {
      setExtracted({});
    }
    setResult(null);
    setError(null);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const text = e.dataTransfer.getData("text/plain");
    if (text) {
      handleTextChange(text);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = () => setDragOver(false);

  const runDedup = async () => {
    if (!extracted.name) {
      setError("请输入简历文本 (需包含姓名)");
      return;
    }
    setLoading(true);
    setError(null);
    const start = Date.now();
    try {
      const r = await fetch("/api/extension/check-duplicate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          name: extracted.name,
          email: extracted.email,
          phone: extracted.phone,
          currentCompany: extracted.currentCompany,
        }),
      });
      const data = await r.json();
      setDurationMs(Date.now() - start);
      if (r.ok) {
        setResult(data);
      } else {
        setError(data.message || data.error || "查重失败");
      }
    } catch (e: any) {
      setError(e?.message || "网络错误");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card className="cmp-tools__card">
      <CardBody>
        <div>
          <div className="cmp-tools__name">智能查重</div>
          <div className="cmp-tools__hint">拖简历文本进去, 自动提取姓名/手机/邮箱查重</div>
        </div>

        {/* 拖拽区 + textarea */}
        <div
          onDrop={handleDrop}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          className={`cmp-tools__drop ${dragOver ? "cmp-tools__drop--over" : ""}`}
        >
          <textarea
            value={resumeText}
            onChange={(e) => handleTextChange(e.target.value)}
            placeholder="拖简历文本到这里, 或粘贴姓名/手机/邮箱..."
            rows={3}
            className="cmp-tools__textarea"
          />
        </div>

        {/* 自动提取的信息 */}
        {(extracted.name || extracted.email || extracted.phone || extracted.currentCompany) && (
          <div className="cmp-tools__extracted">
            {extracted.name && <span className="uim-ai-extracted-item"><b>{extracted.name}</b></span>}
            {extracted.phone && <span className="uim-ai-extracted-item">{extracted.phone}</span>}
            {extracted.email && <span className="uim-ai-extracted-item">{extracted.email}</span>}
            {extracted.currentCompany && <span>{extracted.currentCompany}</span>}
          </div>
        )}

        <Button
          variant="primary"
          size="sm"
          onClick={runDedup}
          disabled={loading || !extracted.name}
          loading={loading}
        >
          {loading ? "查重中..." : "查重"}
        </Button>

        {/* 错误 */}
        {error && (
          <div className="ds-banner ds-banner--danger">
            <div className="ds-banner__body">
              <div className="ds-banner__text">{error}</div>
            </div>
          </div>
        )}

        {/* 结果 */}
        {durationMs != null && result && (
          <div>
            <div className="cmp-tools__note uim-ai-note-mb4">
              耗时 {durationMs}ms
            </div>
            {result.isDuplicate ? (
              <div>
                <div className="ds-banner ds-banner--danger">
                  <div className="ds-banner__body">
                    <div className="ds-banner__text">重复候选人 · {result.reason}</div>
                  </div>
                </div>
                {result.message && (
                  <div className="cmp-tools__note uim-ai-note-mb4">{result.message}</div>
                )}
                {result.candidate && (
                  <div className="cmp-tools__row">
                    <div className="uim-ai-cand-name">{result.candidate.name}</div>
                    <div className="uim-ai-muted-fs1">
                      {result.candidate.currentCompany} · {result.candidate.currentPosition}
                    </div>
                    {result.candidate.email && <div className="uim-ai-muted-fs1">{result.candidate.email}</div>}
                    {result.candidate.phone && <div className="uim-ai-muted-fs1">{result.candidate.phone}</div>}
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div className="ds-banner ds-banner--ok">
                  <div className="ds-banner__body">
                    <div className="ds-banner__text">无重复 · 可放心录入</div>
                  </div>
                </div>
                {result.message && <div className="cmp-tools__note">{result.message}</div>}
              </div>
            )}
          </div>
        )}
      </CardBody>
    </Card>
  );
}

// ============== ToolCard 组件 (结果 inline 展开) ==============
function ToolCard({ tool, state, onRun }: { tool: any; state?: ToolResult; onRun: () => void }) {
  return (
    <Card className="cmp-tools__card">
      <CardBody>
        <div>
          <div className="cmp-tools__name">{tool.name}</div>
          <div className="cmp-tools__hint">{tool.desc}</div>
        </div>
        <Button
          variant="primary"
          size="sm"
          onClick={onRun}
          disabled={state?.loading}
          loading={state?.loading}
        >
          {state?.loading ? "调用中..." : "使用"}
        </Button>
        {state && !state.loading && state.result && (
          <ToolResultView key={tool.key} toolKey={tool.key} result={state.result.body} status={state.result.status} durationMs={state.durationMs} />
        )}
        {state?.loading && (
          <div className="cmp-tools__note uim-ai-note-center">
            正在调用 (5-90s)...
          </div>
        )}
        {state?.error && (
          <div className="ds-banner ds-banner--danger">
            <div className="ds-banner__body">
              <div className="ds-banner__text">{state.error}</div>
            </div>
          </div>
        )}
      </CardBody>
    </Card>
  );
}

// ============== ToolResultView 通用结果渲染 (各工具 schema 适配) ==============
function ToolResultView({ toolKey, result, status, durationMs }: { toolKey: string; result: any; status: number; durationMs?: number }) {
  if (!result || (status && status >= 400)) {
    return (
      <div className="ds-banner ds-banner--danger">
        <div className="ds-banner__body">
          <div className="ds-banner__text">
            调用失败 (HTTP {status}): {result?.message || result?.error || "未知错误"}
          </div>
        </div>
      </div>
    );
  }

  // 顶部时间标签
  const timeTag = durationMs ? (
    <div className="cmp-tools__note uim-ai-note-mb6">
      调用耗时 {durationMs}ms
    </div>
  ) : null;

  switch (toolKey) {
    case "dedup":
      const dup = result;
      return (
        <div>
          {timeTag}
          {dup.isDuplicate ? (
            <div>
              <div className="ds-banner ds-banner--danger">
                <div className="ds-banner__body">
                  <div className="ds-banner__text">重复候选人 · {dup.reason}</div>
                </div>
              </div>
              {dup.message && (
                <div className="cmp-tools__note uim-ai-note-mb4">{dup.message}</div>
              )}
              {dup.candidate && (
                <div className="cmp-tools__row">
                  <div className="uim-ai-cand-name">{dup.candidate.name}</div>
                  <div className="uim-ai-muted-fs1">
                    {dup.candidate.currentCompany} · {dup.candidate.currentPosition}
                  </div>
                  {dup.candidate.email && <div className="uim-ai-muted-fs1">{dup.candidate.email}</div>}
                  {dup.candidate.phone && <div className="uim-ai-muted-fs1">{dup.candidate.phone}</div>}
                </div>
              )}
            </div>
          ) : (
            <div>
              <div className="ds-banner ds-banner--ok">
                <div className="ds-banner__body">
                  <div className="ds-banner__text">无重复 · 可放心录入</div>
                </div>
              </div>
              {dup.message && <div className="cmp-tools__note">{dup.message}</div>}
            </div>
          )}
        </div>
      );

    case "resume":
      const c = result.candidate;
      return (
        <div>
          {timeTag}
          <div className="uim-ai-fs2-text1">
            <div className="uim-ai-strong-mb4">{c.name} {c.currentLevel && <span className="ds-tag ds-tag--sm">{c.currentLevel}</span>}</div>
            <div className="uim-ai-muted-mb4">{c.currentCompany} · {c.totalWorkYears}年</div>
            {parseStringList(c.skills).length > 0 && <div className="uim-ai-mb4">
              <span className="uim-ai-muted">技能: </span>
              {parseStringList(c.skills).slice(0, 5).map((s: string, i: number) => (
                <span key={i} className="ds-tag ds-tag--accent ds-tag--sm uim-ai-tag-mr2">{s}</span>
              ))}
            </div>}
            {c.redFlagSignals && c.redFlagSignals !== "[]" && c.redFlagSignals !== "" && (
              <div className="uim-ai-redflag">
                {JSON.parse(c.redFlagSignals).slice(0, 2).join("; ")}
              </div>
            )}
          </div>
        </div>
      );

    case "recommend":
      const recs = result.recommendations || [];
      return (
        <div>
          {timeTag}
          <div className="uim-ai-fs2-text2-mb6">
            {result.candidate?.name} → {result.project?.title}
          </div>
          {recs.slice(0, 3).map((r: any, i: number) => (
            <div key={i} className="cmp-tools__row cmp-tools__row--accent">
              <div className="uim-ai-fs1-strong-mb2">{r.dimension}</div>
              <div className="uim-ai-fs1-lh">{r.reason?.slice(0, 120)}...</div>
            </div>
          ))}
          {result.summary && (
            <div className="cmp-tools__note uim-ai-note-mt4-italic">{result.summary?.slice(0, 100)}</div>
          )}
        </div>
      );

    case "interview":
      const sim = result.simulation || {};
      return (
        <div>
          {timeTag}
          {sim.questions && sim.questions.length > 0 ? (
            <div>
              <div className="cmp-tools__note uim-ai-note-mb4">{sim.questions.length} 道面试题:</div>
              {sim.questions.slice(0, 3).map((q: any, i: number) => (
                <div key={i} className="cmp-tools__row">
                  <b>{i + 1}. [{q.category}/{q.difficulty}]</b> {q.question?.slice(0, 60)}...
                </div>
              ))}
            </div>
          ) : (
            <div className="cmp-tools__note">本次没有生成面试题, 可稍后重试</div>
          )}
        </div>
      );

    case "offer":
      const advice = result.advice || {};
      const ev = advice.evaluation || {};
      const sa = advice.salaryAdvice || {};
      return (
        <div>
          {timeTag}
          <div className="uim-ai-fs3-strong-mb4" style={{ color: ev.verdict === "fair" ? "var(--ds-ok-ink)" : ev.verdict === "low" ? "var(--ds-danger-ink)" : "var(--ds-warn-ink)" }}>
            {ev.verdict === "fair" ? "公平报价" : ev.verdict === "low" ? "报价偏低" : "报价偏高"}
          </div>
          <div className="uim-ai-fs1-text2-mb4">
            原 {advice.proposedSalary || "-"}万 → 反报 {sa.counterOffer || "-"}万 ({sa.range?.min}-{sa.range?.max}万)
          </div>
          {ev.summary && (
            <div className="uim-ai-fs1-text3-lh">{ev.summary?.slice(0, 120)}</div>
          )}
        </div>
      );

    case "posthire":
      const plan = result.plan?.followupPlan || [];
      return (
        <div>
          {timeTag}
          <div className="cmp-tools__note uim-ai-note-mb4">{plan.length} 月回访计划:</div>
          {plan.slice(0, 3).map((m: any, i: number) => (
            <div key={i} className="cmp-tools__row">
              <b>第 {m.month} 月</b> · 风险: <span style={{ color: m.riskLevel === "high" ? "var(--ds-danger-ink)" : m.riskLevel === "medium" ? "var(--ds-warn-ink)" : "var(--ds-ok-ink)" }}>{m.riskLevel}</span>
              <div className="uim-ai-muted-mt2">{(m.topics || []).slice(0, 3).join("、")}</div>
            </div>
          ))}
        </div>
      );

    case "jd":
      const p = result.project || {};
      const prof = result.profile || {};
      return (
        <div>
          {timeTag}
          <div className="uim-ai-fs3-strong-mb4">{p.title}</div>
          <div className="uim-ai-fs1-text3-mb4">
            紧急度 <b style={{ color: p.urgency === "high" ? "var(--ds-danger-ink)" : p.urgency === "medium" ? "var(--ds-warn-ink)" : "var(--ds-ok-ink)" }}>{p.urgency}</b> · 预计 {p.estimatedDays} 天 · 费率 {p.feePercent}%
          </div>
          {prof.dimensions && prof.dimensions.length > 0 && (
            <div className="uim-ai-fs1-text1">
              {prof.dimensions.slice(0, 2).map((d: any, i: number) => (
                <div key={i} className="uim-ai-mb2">
                  <b>{d.name}</b> ({Math.round(d.weight * 100)}%): {d.description}
                </div>
              ))}
            </div>
          )}
        </div>
      );

    default:
      // 通用降级渲染
      return (
        <div>
          {timeTag}
          <pre className="cmp-tools__pre">
            {JSON.stringify(result, null, 2).slice(0, 600)}
          </pre>
        </div>
      );
  }
}
