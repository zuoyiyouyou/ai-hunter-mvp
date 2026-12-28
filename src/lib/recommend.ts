// AI Hunter · 工具 #4: 推荐理由生成 (替代推荐信)
// 规格: 7-ai-tools-spec/v1.0-spec.md §工具 #4 (L180-220)
//
// 设计:
//   - 维度驱动 (不是 LLM 自由发挥), 按客户关注的推荐维度输出
//   - 每个推荐必须有 evidence (简历原文引用, 让顾问验证)
//   - confidence 字段: LLM 自评 0-1, < 0.7 时标 ⚠️ 需顾问审核
//   - tone: formal | casual, language: zh | en
//   - 一次 LLM 调用生成所有维度的推荐 (省 token, 输出更连贯)
//
// 数据流:
//   1) prisma 查 candidate (30 字段已结构化) + project (jdText / profileRaw)
//   2) 组装 LLM prompt: 简历摘要(已结构化) + 客户关注维度 + JD / 画像
//   3) LLM 按维度输出 {dimension, reason(markdown bold), evidence[], confidence, riskFlag?}
//   4) 后处理: 给 < 0.7 的 confidence 加 ⚠️ 标记, 生成 summary + suggestedFollowup
//
// 复用: 复用 src/lib/llm.ts 的 llmChat + safeJsonParse (不修改)
//       复用 prisma client 查 DB
//       不复用 jd-parser (本工具不生成项目元数据)

import { assertWorkspaceByIds } from "@/lib/workspace-guard";
import { llmChat, safeJsonParse } from "@/lib/llm";
import { prisma } from "@/lib/prisma";
import { buildJobBriefContext, parseJobBrief } from "@/lib/job-brief";

// ============== 类型定义 (严格对齐 spec §工具 #4) ==============

export type RecommendTone = "formal" | "casual";
export type RecommendLanguage = "zh" | "en";

/** 调用方身份 (route 层从 cookie 拿, 业务层做 workspace 隔离) */
export interface SessionUser {
  id: string;
  role: string;
  name?: string;
}

export interface RecommendInput {
  candidateId: string;
  projectId: string;
  /** 客户关注的推荐维度, 如 ["创业经历", "技术深度", "管理规模"] */
  dimensions: string[];
  /** 默认 formal */
  tone?: RecommendTone;
  /** 默认 zh */
  language?: RecommendLanguage;
}

export interface RecommendItem {
  /** 维度名 (来自入参 dimensions[i]) */
  dimension: string;
  /** 推荐理由正文, 用 markdown bold 强调关键点 */
  reason: string;
  /** 简历原文引用, 让顾问验证 (至少 1 条) */
  evidence: string[];
  /** LLM 自评 0-1, < 0.7 时 UI 应标 ⚠️ */
  confidence: number;
  /** 风险标注, 如 "履历 gap 2017.06-2017.12, 建议客户问清" */
  riskFlag?: string;
}

export interface RecommendOutput {
  candidate: {
    name: string;
    currentTitle: string;
    currentCompany: string;
    totalYears: number;
  };
  project: {
    title: string;
    client: string;
    urgency: string;
  };
  recommendations: RecommendItem[];
  summary: string;
  suggestedFollowup: string[];
}

// ============== 入参校验 ==============

export class RecommendError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number = 400) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "RecommendError";
  }
}

export function validateInput(input: any): RecommendInput {
  if (!input || typeof input !== "object") {
    throw new RecommendError("invalid_input", "请求体必须为 JSON 对象");
  }
  const candidateId = String(input.candidateId || "").trim();
  if (!candidateId) {
    throw new RecommendError("missing_candidate_id", "candidateId 必填", 400);
  }
  const projectId = String(input.projectId || "").trim();
  if (!projectId) {
    throw new RecommendError("missing_project_id", "projectId 必填", 400);
  }
  if (!Array.isArray(input.dimensions) || input.dimensions.length === 0) {
    throw new RecommendError(
      "missing_dimensions",
      "dimensions 必填且为非空数组 (如 ['创业经历', '技术深度', '管理规模'])",
      400
    );
  }
  const dimensions = input.dimensions
    .map((d: any) => String(d || "").trim())
    .filter((d: string) => d.length > 0);
  if (dimensions.length === 0) {
    throw new RecommendError("empty_dimensions", "dimensions 数组中至少 1 个非空字符串", 400);
  }
  if (dimensions.length > 10) {
    throw new RecommendError(
      "too_many_dimensions",
      "dimensions 最多 10 个 (避免 LLM 输出过长)",
      400
    );
  }
  // 每个 dimension 长度限制
  for (const d of dimensions) {
    if (d.length > 50) {
      throw new RecommendError(
        "dimension_too_long",
        `单个 dimension 不能超过 50 字: "${d.slice(0, 50)}..."`,
        400
      );
    }
  }
  const tone: RecommendTone = input.tone === "casual" ? "casual" : "formal";
  const language: RecommendLanguage = input.language === "en" ? "en" : "zh";
  return { candidateId, projectId, dimensions, tone, language };
}

// ============== Prompt ==============

export const SYSTEM_PROMPT_RECOMMEND = `你是一位资深猎头顾问,擅长向客户精准推荐候选人。
请严格按 JSON Schema 输出,不要输出 JSON 之外的任何文字。
所有 evidence 必须是简历原文引用 (直接抄写,不要改写),让顾问能验证。`;

/**
 * LLM 调用 + JSON 解析自动 retry
 * 解决: M3 reasoning 模型偶尔在 reason 字段里输出未转义的英文双引号 " (中文用户常这么写)
 * 解决: M3 长输出时可能被 max_tokens 截断
 *
 * 策略:
 *  1) 首次调用 (temperature=0.35, maxTokens=8000)
 *  2) 解析失败 / 推荐项为空 (M3.1-Flash 的 reasoning 计入 completion, 预算给小了正文会返回 "{}")
 *     时, 重试 1 次, 附加"严格 JSON"提示 + 升 maxTokens 到 12000
 *  3) 仍然失败, 抛错让上层处理
 */
async function llmChatWithJsonRetry(systemPrompt: string, userPrompt: string): Promise<string> {
  const MAX_ATTEMPTS = 2;
  let lastErr: Error | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const extra =
      attempt === 1
        ? ""
        : `\n\n【重试 - 严格 JSON】请严格只输出 JSON。\n特别提醒:\n- reason / evidence / summary / suggestedFollowup 字段值内部**禁止使用英文双引号 ", 必须用 \\\" 转义**, 或换用中文「」 / 反引号 \`\`\`\n- 所有 markdown 加粗用 **xxx** (不要用 "**xxx**")\n- 字符串内的换行用 \\n 转义\n- 输出末尾不要有任何解释文字`;
    const prompt = userPrompt + extra;
    const raw = await llmChat(systemPrompt, prompt, {
      jsonMode: true,
      temperature: 0.35,
      maxTokens: attempt === 1 ? 8000 : 12000,
    });
    try {
      // 试 parse 一次; 除了能解析, 还必须有推荐项 (空对象/空数组视为失败, 触发重试)
      const parsed = safeJsonParse<any>(raw);
      const recs = Array.isArray(parsed?.recommendations) ? parsed.recommendations : [];
      if (recs.length === 0) {
        throw new Error(`解析成功但 recommendations 为空 (raw 长度=${raw.length}, 可能推理吃光 max_tokens)`);
      }
      return raw;
    } catch (e: any) {
      lastErr = e;
      console.warn(
        `[recommend] 输出不可用 (attempt ${attempt}/${MAX_ATTEMPTS}, raw length=${raw.length}): ${e?.message?.slice(0, 200)}`
      );
      if (attempt === MAX_ATTEMPTS) break;
    }
  }
  throw lastErr ?? new Error("[recommend] llmChatWithJsonRetry 全部失败");
}

function buildUserPrompt(args: {
  candidate: any;
  project: any;
  dimensions: string[];
  tone: RecommendTone;
  language: RecommendLanguage;
}): string {
  const { candidate, project, dimensions, tone, language } = args;
  const toneText = tone === "casual"
    ? "轻松友好 (casual), 像同事推荐"
    : "正式专业 (formal), 顾问对外推荐";
  const langText = language === "en" ? "英文" : "中文";

  return `
请基于候选人简历和岗位需求,按【客户指定的维度】逐个生成推荐理由。

## 输出语言
${langText}

## 推荐语气
${toneText}

## 客户关注的推荐维度 (按顺序输出,不要增减)
${JSON.stringify(dimensions, null, 0)}

## 候选人简历 (已结构化,30 字段)
${JSON.stringify(candidate, null, 2)}

## 岗位职位分析 (猎头 SOP, 优先采信)
${project.jobBriefContext || "(未填写职位分析)"}

## 岗位 JD
${project.jdText || "(未提供)"}

## 人才画像 (项目发布人自定义)
${project.profileRaw || "(未提供)"}

## 项目信息
- 标题: ${project.title}
- 客户: ${project.client?.name || "(未指定)"}
- 紧急度: ${project.urgency || "(未指定)"}

## 输出 JSON Schema (严格对齐,不要有 JSON 外的任何文字)
{
  "recommendations": [
    {
      "dimension": "维度名 (必须与上面 dimensions 数组中的一项完全一致)",
      "reason": "推荐理由正文, 用 **markdown bold** 强调关键点 (如人名/项目/数字/年限), 100-200 字",
      "evidence": ["简历原文引用 1", "简历原文引用 2"],
      "confidence": 0.85,
      "riskFlag": "履历 gap 2017.06-2017.12, 建议客户问清原因"
    }
  ],
  "summary": "一句话总结这位候选人对该项目的核心价值, 50 字以内",
  "suggestedFollowup": ["建议客户问 X", "建议面试重点 Y", "建议背景调查 Z"]
}

## 关键约束
1. **dimension 严格匹配**: 输出数组的 dimension 必须与上方入参 dimensions 一一对应, 不要新增或遗漏
2. **evidence 必须是简历原文**: 直接抄写, 不要改写, 便于顾问去简历里找; 每条 evidence 至少 1 句, 至多 2 句
3. **confidence 自评 0-1**:
   - 0.85+: 简历有强证据 (具体项目/数字/年限)
   - 0.70-0.85: 有相关经验但需要顾问核实
   - 0.50-0.70: 弱匹配, 需顾问审核 (前端会自动标 ⚠️)
   - < 0.50: 几乎不匹配, 仍要返回但标低 confidence
4. **reason 必含 markdown bold**: 至少 1 个 **xxx** 强调关键事实
5. **riskFlag 可选**: 有风险才写 (履历 gap / 频繁跳槽 / 学历不达标 / 行业不对口 等); 对照上方【岗位职位分析】里的硬性要求与不录用红线, 不满足/命中必须写进 riskFlag 并在对应 reason 里点出; 没风险可省略该字段或填 null
6. **summary**: 一句话, 不要分点; 给客户看的"电梯演讲"
7. **suggestedFollowup**: 3-5 条, 给顾问参考怎么跟进
8. **⚠️ JSON 转义严格**: reason / evidence / summary / suggestedFollowup 等所有字符串值, 内部**禁止使用英文双引号 "**, 需要引用请用中文「」 或 反引号 \` 或 中文双引号 \u201c\u201d
`;
}

// ============== Workspace 隔离 (D1 #4 v0.8.23 增量) ==============

/**
 * 检查调用方 user 跟 candidate / project 的 workspace 是否一致
 * - admin 例外 (可跨 workspace, 后台管理)
 * - 其他角色: user.workspaceId 必须 == candidate.workspaceId (或 project.workspaceId)
 * - 跟 src/lib/xiaoyou/tool-wrapper.ts checkWorkspaceIsolation 行为一致
 * - 没传 sessionUser 时跳过 (单测/脚本场景)
 *
 * @throws RecommendError workspace_forbidden (403) | workspace_mismatch (403)
 */
async function checkWorkspaceForCaller(
  sessionUser: SessionUser | undefined,
  candidateWorkspaceId: string,
  projectWorkspaceId: string,
): Promise<void> {
  // 2026-11-26: 收敛到公共守卫 src/lib/workspace-guard.ts
  await assertWorkspaceByIds(
    sessionUser,
    [
      { kind: "candidate", workspaceId: candidateWorkspaceId },
      { kind: "project", workspaceId: projectWorkspaceId },
    ],
    (code, message, status) => new RecommendError(code, message, status),
  );
}

// ============== 主入口 ==============

/**
 * 生成推荐理由 (单次 LLM 调用, 维度驱动)
 * @param input 业务入参 (candidateId / projectId / dimensions / tone / language)
 * @param sessionUser 可选, 调用方身份 (route 层从 cookie 拿, 触发 workspace 隔离)
 * @throws RecommendError 入参不合法 / 候选人不存在 / 项目不存在 / workspace 不匹配
 * @throws Error LLM 调用失败
 */
export async function generateRecommendations(
  input: RecommendInput,
  sessionUser?: SessionUser,
): Promise<RecommendOutput> {
  const v = validateInput(input);

  // ---- 1. 查 DB (并行) ----
  const [candidateRow, projectRow] = await Promise.all([
    prisma.candidate.findUnique({
      where: { id: v.candidateId },
      select: { id: true, workspaceId: true }, // 先只取 workspaceId, 隔离后再 fetch 完整 (省流量)
    }),
    prisma.project.findUnique({
      where: { id: v.projectId },
      select: { id: true, workspaceId: true },
    }),
  ]);
  if (!candidateRow) {
    throw new RecommendError(
      "candidate_not_found",
      `candidateId 找不到对应候选人: ${v.candidateId}`,
      404
    );
  }
  if (!projectRow) {
    throw new RecommendError(
      "project_not_found",
      `projectId 找不到对应项目: ${v.projectId}`,
      404
    );
  }

  // ---- 1.5 Workspace 隔离 (D1 #4 v0.8.23 增量, 跟 tool-wrapper 矩阵一致) ----
  await checkWorkspaceForCaller(
    sessionUser,
    candidateRow.workspaceId,
    projectRow.workspaceId,
  );

  // ---- 1.6 隔离通过后, fetch 完整数据 (candidate + project) ----
  const [candidateFull, projectFull] = await Promise.all([
    prisma.candidate.findUnique({ where: { id: v.candidateId } }),
    prisma.project.findUnique({
      where: { id: v.projectId },
      include: { client: { select: { name: true } } },
    }),
  ]);
  if (!candidateFull || !projectFull) {
    // 理论不会到这里 (上面已查过), 兜底
    throw new RecommendError(
      "internal_error",
      "candidate/project 二次查取失败 (数据竞态)",
      500
    );
  }
  const candidateRowFinal = candidateFull;
  const projectRowFinal = projectFull;

  // ---- 2. 构造 LLM 入参 (精简 30 字段, 去掉 LLM 用不到的 raw text) ----
  const candidateForLlm = {
    name: candidateRowFinal.name,
    email: candidateRowFinal.email,
    phone: candidateRowFinal.phone,
    currentCompany: candidateRowFinal.currentCompany,
    currentPosition: candidateRowFinal.currentPosition,
    currentLevel: candidateRowFinal.currentLevel,
    totalWorkYears: candidateRowFinal.totalWorkYears,
    expectedSalary: candidateRowFinal.expectedSalary,
    location: candidateRowFinal.location,
    skills: parseJsonField(candidateRowFinal.skills, []),
    workExperiences: parseJsonField(candidateRowFinal.workExperiences, []),
    projectExperiences: parseJsonField(candidateRowFinal.projectExperiences, []),
    education: parseJsonField(candidateRowFinal.education, []),
    managementExp: parseJsonField(candidateRowFinal.managementExp, null),
    industryExp: parseJsonField(candidateRowFinal.industryExp, {}),
    companyTierHistory: parseJsonField(candidateRowFinal.companyTierHistory, []),
    businessFocus: parseJsonField(candidateRowFinal.businessFocus, []),
    softSkillsSignals: parseJsonField(candidateRowFinal.softSkillsSignals, []),
    potentialSignals: parseJsonField(candidateRowFinal.potentialSignals, []),
    redFlagSignals: parseJsonField(candidateRowFinal.redFlagSignals, []),
    // 关键: rawResumeText 让 LLM 找 evidence 时有原文可引
    rawResumeText: (candidateRowFinal.rawResumeText || "").slice(0, 6000),
  };

  // v0.8.50.6: 猎头 SOP 职位分析上下文 (硬性条件/必备能力/红线/职责), 网页 /api/recommend 与 MCP recommend 共用
  const brief = parseJobBrief((projectRowFinal as any).jobBrief);
  const jobBriefContext = buildJobBriefContext(brief, {
    title: projectRowFinal.title,
    city: (projectRowFinal as any).city,
    industry: (projectRowFinal as any).industry,
    salaryMin: (projectRowFinal as any).salaryMin,
    salaryMax: (projectRowFinal as any).salaryMax,
    jdText: projectRowFinal.jdText,
  }).slice(0, 4000);

  const projectForLlm = {
    title: projectRowFinal.title,
    client: projectRowFinal.client,
    jdText: (projectRowFinal.jdText || "").slice(0, 3000),
    profileRaw: (projectRowFinal.profileRaw || "").slice(0, 2000),
    jobBriefContext,
    urgency: inferUrgency(projectRowFinal),
  };

  // ---- 3. 调 LLM (带 retry, 解决 M3 在 reason 字段偶尔输出未转义双引号) ----
  const userPrompt = buildUserPrompt({
    candidate: candidateForLlm,
    project: projectForLlm,
    dimensions: v.dimensions,
    tone: v.tone!,
    language: v.language!,
  });
  let parsed: {
    recommendations: RecommendItem[];
    summary: string;
    suggestedFollowup: string[];
  };
  try {
    const raw = await llmChatWithJsonRetry(SYSTEM_PROMPT_RECOMMEND, userPrompt);
    parsed = safeJsonParse(raw);
  } catch (e: any) {
    console.error(`[recommend] LLM 调用/解析双重失败: ${e?.message?.slice(0, 200)}`);
    throw e;
  }

  // ---- 4. 后处理: 校验 + 补默认 ----
  const recommendations = normalizeRecommendations(parsed.recommendations || [], v.dimensions);
  const gotDims = (Array.isArray(parsed.recommendations) ? parsed.recommendations : [])
    .map((r: any) => String(r?.dimension || "").trim())
    .filter(Boolean);
  if (gotDims.length === 0 || gotDims.some((d: string) => !v.dimensions.includes(d))) {
    console.warn(
      `[recommend] 模型返回维度名与入参不一致: expected=${JSON.stringify(v.dimensions)} got=${JSON.stringify(gotDims)}`
    );
  }
  const summary = String(parsed.summary || "").trim() ||
    `${candidateRowFinal.name} 综合匹配${projectRowFinal.title}, 建议优先推进面试。`;
  const suggestedFollowup = Array.isArray(parsed.suggestedFollowup)
    ? parsed.suggestedFollowup.map((s) => String(s).trim()).filter((s) => s.length > 0)
    : [
        "建议客户在面试中重点验证核心项目细节",
        "建议核实履历中关键数字(团队规模/业绩)真实性",
        "建议背景调查候选人最近 1-2 段工作",
      ];

  // ---- 5. 拼装最终输出 ----
  return {
    candidate: {
      name: candidateRowFinal.name || "(未填)",
      currentTitle: candidateRowFinal.currentPosition || "(未填)",
      currentCompany: candidateRowFinal.currentCompany || "(未填)",
      totalYears: Number(candidateRowFinal.totalWorkYears || 0),
    },
    project: {
      title: projectRowFinal.title,
      client: projectRowFinal.client?.name || "(未指定)",
      urgency: projectForLlm.urgency,
    },
    recommendations,
    summary,
    suggestedFollowup,
  };
}

// ============== 工具函数 ==============

/** 安全解析 JSON 字符串字段 (SQLite 兼容) */
function parseJsonField<T = any>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

/** 推断项目紧急度 (从 stage / jdParsed / 默认值) */
function inferUrgency(project: any): string {
  // 优先从 jdParsed (LLM 解析结果) 取
  if (project.jdParsed) {
    try {
      const parsed = JSON.parse(project.jdParsed);
      if (parsed.urgency) return String(parsed.urgency);
    } catch {
      // ignore
    }
  }
  // 默认 medium
  return "medium";
}

/**
 * 校验 LLM 返回的 recommendations, 修正/补默认
 * - 缺失的 dimension 自动补一个 low-confidence 兜底
 * - confidence 强制 0-1 范围
 * - evidence 至少 1 条 (空数组补占位)
 * - 按入参 dimensions 顺序排序
 */
function normalizeRecommendations(
  raw: RecommendItem[],
  expectedDimensions: string[]
): RecommendItem[] {
  const map = new Map<string, RecommendItem>();
  /** 去空格/标点的宽松 key, 应对模型偶发改写维度名 (如 "岗位匹配度：" vs "岗位匹配度") */
  const looseKey = (s: string) => s.replace(/[\s"'“”‘’：:（）()【】\[\]]/g, "").toLowerCase();
  const looseMap = new Map<string, RecommendItem>();
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const dim = String(r.dimension || "").trim();
    if (!dim) continue;
    // confidence clamp
    let conf = Number(r.confidence);
    if (!Number.isFinite(conf)) conf = 0.5;
    conf = Math.max(0, Math.min(1, conf));
    // evidence 兜底
    let evidence: string[] = [];
    if (Array.isArray(r.evidence)) {
      evidence = r.evidence
        .map((e) => String(e || "").trim())
        .filter((e) => e.length > 0)
        .slice(0, 4);
    }
    if (evidence.length === 0) {
      evidence = ["(LLM 未提供原文引用, 建议人工核实)"];
      conf = Math.min(conf, 0.6);
    }
    const item: RecommendItem = {
      dimension: dim,
      reason: String(r.reason || "").trim() || "(未生成推荐理由)",
      evidence,
      confidence: Number(conf.toFixed(2)),
    };
    if (r.riskFlag && String(r.riskFlag).trim()) {
      item.riskFlag = String(r.riskFlag).trim();
    }
    map.set(dim, item);
    if (!looseMap.has(looseKey(dim))) looseMap.set(looseKey(dim), item);
  }
  // 按入参 dimensions 顺序输出, 缺失的补兜底
  const result: RecommendItem[] = [];
  for (const dim of expectedDimensions) {
    const item = map.get(dim) || looseMap.get(looseKey(dim));
    if (item) {
      result.push({ ...item, dimension: dim });
    } else {
      result.push({
        dimension: dim,
        reason: `**暂无明确匹配** —— 简历未体现与"${dim}"直接相关的内容, 建议面试中重点考察。`,
        evidence: ["(LLM 未针对此维度生成原文引用)"],
        confidence: 0.3,
        riskFlag: "需顾问人工补充证据",
      });
    }
  }
  return result;
}

// ============== 复制格式生成 (供 /api/recommend/copy 使用) ==============

/**
 * 生成三种格式的复制文本
 * @param recommendation 推荐输出 (完整)
 * @param format single_dimension | full | feishu
 * @param dimension 仅 single_dimension 时必填
 */
export function formatRecommendation(
  rec: RecommendOutput,
  format: "single_dimension" | "full" | "feishu",
  dimension?: string
): string {
  if (format === "single_dimension") {
    if (!dimension) {
      throw new RecommendError("missing_dimension", "single_dimension 格式必须指定 dimension", 400);
    }
    const item = rec.recommendations.find((r) => r.dimension === dimension);
    if (!item) {
      throw new RecommendError(
        "dimension_not_found",
        `recommendations 中找不到 dimension: ${dimension}`,
        404
      );
    }
    return formatSingleDimension(rec, item);
  }
  if (format === "full") {
    return formatFull(rec);
  }
  if (format === "feishu") {
    return formatFeishu(rec);
  }
  throw new RecommendError("invalid_format", `format 必须是 single_dimension | full | feishu, 实际: ${format}`, 400);
}

/** 单维度: 适合微信/邮件正文 */
function formatSingleDimension(rec: RecommendOutput, item: RecommendItem): string {
  const lines: string[] = [];
  lines.push(`**${item.dimension}**`);
  lines.push("");
  lines.push(item.reason);
  if (item.evidence.length) {
    lines.push("");
    lines.push("> 简历原文:");
    for (const e of item.evidence) {
      lines.push(`> ${e}`);
    }
  }
  if (item.riskFlag) {
    lines.push("");
    lines.push(`⚠️ **风险提示**: ${item.riskFlag}`);
  }
  return lines.join("\n");
}

/** 完整: 适合邮件/飞书长消息 */
function formatFull(rec: RecommendOutput): string {
  const lines: string[] = [];
  lines.push(`# 推荐: ${rec.candidate.name} → ${rec.project.title}`);
  lines.push("");
  lines.push(
    `**${rec.candidate.name}** · ${rec.candidate.currentTitle} @ ${rec.candidate.currentCompany} · ${rec.candidate.totalYears} 年经验`
  );
  lines.push("");
  lines.push(`## 一句话总结`);
  lines.push(rec.summary);
  lines.push("");
  lines.push(`## 分维度推荐`);
  for (const item of rec.recommendations) {
    lines.push("");
    lines.push(`### ${item.dimension} (置信度 ${Math.round(item.confidence * 100)}%${item.confidence < 0.7 ? " ⚠️" : ""})`);
    lines.push(item.reason);
    if (item.evidence.length) {
      lines.push("");
      lines.push("**简历原文**:");
      for (const e of item.evidence) {
        lines.push(`- ${e}`);
      }
    }
    if (item.riskFlag) {
      lines.push("");
      lines.push(`⚠️ **风险提示**: ${item.riskFlag}`);
    }
  }
  if (rec.suggestedFollowup.length) {
    lines.push("");
    lines.push(`## 后续建议`);
    for (const s of rec.suggestedFollowup) {
      lines.push(`- ${s}`);
    }
  }
  return lines.join("\n");
}

/** 飞书富文本: post 格式 (lark_md), 适合发飞书卡片 */
function formatFeishu(rec: RecommendOutput): string {
  const lines: string[] = [];
  lines.push(`**推荐**: <font color="blue">${rec.candidate.name}</font> → ${rec.project.title}`);
  lines.push("");
  lines.push(
    `**${rec.candidate.name}** · ${rec.candidate.currentTitle} @ ${rec.candidate.currentCompany} · ${rec.candidate.totalYears} 年`
  );
  lines.push("");
  lines.push(`📌 **一句话总结**: ${rec.summary}`);
  lines.push("");
  for (const item of rec.recommendations) {
    lines.push(
      `**${item.dimension}** (置信度 ${Math.round(item.confidence * 100)}%${item.confidence < 0.7 ? " ⚠️" : ""})`
    );
    lines.push(item.reason);
    if (item.evidence.length) {
      lines.push("");
      for (const e of item.evidence) {
        lines.push(`> ${e}`);
      }
    }
    if (item.riskFlag) {
      lines.push("");
      lines.push(`<font color="red">⚠️ ${item.riskFlag}</font>`);
    }
    lines.push("");
  }
  if (rec.suggestedFollowup.length) {
    lines.push(`**📋 后续建议**`);
    for (const s of rec.suggestedFollowup) {
      lines.push(`- ${s}`);
    }
  }
  return lines.join("\n");
}
