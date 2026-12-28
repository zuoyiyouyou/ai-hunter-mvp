// AI Hunter · M4 阶段一: AI 寻源 Agent 类型定义
//
// 复用现成 importer (P1-6 框架):
//   - parseResumeFromInput (LLM 30 字段)
//   - importCandidate (dedup + create)
//   - importCandidatesBatch (并发控制)
//
// 设计:
//   1. **mac 端 CLI 收数据 + lh 端 AI 处理** — lh 没 Chrome 跑不动 Puppeteer
//   2. **JSON 标准化** — 不同平台 (boss / liepin) 输出格式差异, 统一成 RawCandidate
//   3. **同步入库** — 单个候选人完整流程,失败不抛,返 ok: false + error
//   4. **进度可查** — 任务存 in-memory map, 1h TTL, key=jobId (uuid)
//   5. **不重复入库** — importCandidate 自带 dedup (email + phone)
//
// 关联:
//   - email-importer.ts: IMAP 简历邮箱
//   - candidate-importer.ts: 核心 dedup + create
//   - fcg-recommend.ts: 评估候选人 (复用 D-59)

// ============== 平台标准化输入 ==============

/** 平台来源 (boss / liepin) */
export type SourcingPlatform = "boss" | "liepin" | "manual";

/** 标准化候选人 (boss/liepin 通用) */
export interface RawCandidate {
  /** 平台原 ID (boss: encryptId / liepin: resume_id) — 用于去重 */
  platformId: string;
  /** 来源平台 */
  platform: SourcingPlatform;
  /** 候选人姓名 */
  name: string;
  /** 当前职位 */
  currentPosition?: string;
  /** 当前公司 */
  currentCompany?: string;
  /** 工作年限 (数字) */
  totalWorkYears?: number;
  /** 学历 (e.g. "本科"/"硕士") */
  education?: string;
  /** 期望薪资 (字符串,如 "30-50K·15薪") */
  expectedSalary?: string;
  /** 所在城市 */
  city?: string;
  /** 技能 (字符串或数组都行,内部标准化) */
  skills?: string | string[];
  /** 简历原始文本 (给 LLM parseResume 用) */
  rawText?: string;
  /** 简历详情 URL (仅记录,不下载) */
  detailUrl?: string;
  /** 头像 URL (可选) */
  avatarUrl?: string;
  /** 性别 (M/F) */
  gender?: string;
  /** 年龄 */
  age?: number;
}

/** boss-cli 单个候选人输出格式 (实测, 跟 liepin 不同)
 *  boss recommend 输出: 中文表格, 含 | 分割的字段, 不易直接 JSON 化
 *  boss 走 wrapper script 解析成 RawCandidate */
export interface BossCandidateOutput {
  /** boss 加密 ID (e.g. "e7f8a9b0c1d2") */
  encryptId: string;
  /** 姓名 */
  name: string;
  /** 当前职位 (e.g. "高级后端工程师") */
  position: string;
  /** 当前公司 */
  company: string;
  /** 工作年限字符串 (e.g. "5年") */
  workYear: string;
  /** 学历 (e.g. "本科") */
  degree: string;
  /** 薪资字符串 (e.g. "30-50K") */
  salary: string;
  /** 城市 */
  city: string;
  /** 活跃状态 ("在线"/"3日内活跃" 等) */
  activeStatus?: string;
  /** 打招呼状态 (是否已发) */
  greetStatus?: "已打招呼" | "未打招呼" | "已达上限";
  /** 详情页 URL */
  detailUrl?: string;
}

/** liepin-cli 单个候选人输出格式 (来自 --json)
 *  liepin search 返回: { data: { list: [{ resume_id, name, ... }] } } */
export interface LiepinCandidateOutput {
  resume_id: string;
  name: string;
  /** 当前职位 */
  dq?: string;
  /** 期望职位 */
  expectPosition?: string;
  /** 期望薪资 (字符串) */
  expectSalary?: string;
  /** 当前公司 */
  currentCompany?: string;
  /** 工作年限 (e.g. "5年") */
  workYear?: string;
  /** 学历 */
  degree?: string;
  /** 所在城市 */
  city?: string;
  /** 摘要 (含技能) */
  abstract?: string;
  /** 活跃度 */
  active?: string;
  /** 详情页 URL */
  detailUrl?: string;
}

// ============== API 输入 ==============

/** POST /api/agent/source 输入 */
export interface SourcingRequest {
  /** 项目 ID (候选人关联到该项目, 写 ProjectCandidate) */
  projectId: string;
  /** 来源平台 */
  platform: SourcingPlatform;
  /** 标准化候选人数组 (boss wrapper 解析后 / liepin --json 转后) */
  candidates: RawCandidate[];
  /** workspaceId (默认 ws-default-001) */
  workspaceId?: string;
  /** ownerId (默认 u-1) */
  ownerId?: string;
  /** 飞书推送目标 (default 飞书私聊维护者) */
  feishuOpenId?: string;
  /** 2026-09-11 交接优化: 任务 ID (ctx-driven 包装 processSourcingWithCtx 写 agent 事件时关联) */
  jobId?: string;
  /** AI 评估 (走 fcg-recommend) */
  enableEvaluate?: boolean;
}

/** 单个候选人处理结果 */
export interface ProcessedCandidate {
  /** Raw 输入 */
  raw: RawCandidate;
  /** 处理结果 */
  ok: boolean;
  /** 候选人 ID (新建/查重命中) */
  candidateId?: string;
  /** 跳过原因 */
  skipped?: string;
  /** 错误信息 */
  error?: string;
  /** 处理时长 (ms) */
  durationMs: number;
  /** 评估报告 ID (如启用) */
  evaluationId?: string;
  /** 2026-09-11 交接优化: 查重命中时返回已有候选人 ID (candidateId 为新建时才有) */
  duplicateId?: string;
  /** v0.8.50 M4 阶段二: 5 维画像匹配度 (来自 Assessment 5 维评分均值, 0-100, 跟 matchScore 区分) */
  profileMatch?: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 候选人分级 A/B/C/D (基于 profileMatch 综合,寻源阶段无 offer/interview 数据) */
  candidateGrade?: CandidateGrade | null;
}

/** 候选人分级 (4 档)
 *  - A: 立即投入 (profileMatch ≥ 80) — 建议打招呼 Agent 优先 + P1 红卡
 *  - B: 常规投入 (60-79)
 *  - C: 观察池 (40-59)
 *  - D: 暂存 (< 40 或无 profileMatch)
 *  后续阶段 (M4-2/3/4) 可扩展为 profileMatch + offerProbability + interviewStage 三维综合
 */
export interface CandidateGrade {
  /** 分级 A/B/C/D */
  grade: "A" | "B" | "C" | "D";
  /** 综合分 0-100 (M4-1 阶段等同 profileMatch) */
  score: number;
  /** 分级理由 (中文,直接给 P1 卡片用) */
  reason: string;
}

/** 任务总结果 */
export interface SourcingResult {
  ok: boolean;
  jobId: string;
  projectId: string;
  platform: SourcingPlatform;
  total: number;
  imported: number;
  duplicates: number;
  skipped: number;
  failed: number;
  evaluations: number;
  durationMs: number;
  items: ProcessedCandidate[];
  /** 错误 (任务级,如 project not found) */
  error?: string;
}

// ============== 任务进度 (in-memory, 1h TTL) ==============

export type SourcingJobStatus = "pending" | "running" | "done" | "failed";

export interface SourcingJob {
  jobId: string;
  projectId: string;
  platform: SourcingPlatform;
  status: SourcingJobStatus;
  total: number;
  processed: number;
  imported: number;
  duplicates: number;
  skipped: number;
  failed: number;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  /** 当前正在处理的候选人姓名 (UI 实时显示) */
  currentName?: string;
  result?: SourcingResult;
  error?: string;
}

// ============== 错误码 ==============

export type SourcingErrorCode =
  | "missing_projectId"
  | "missing_platform"
  | "missing_candidates"
  | "project_not_found"
  | "invalid_candidate"
  | "internal_error"
  | "rate_limited";  // 防 CLI 频繁调用

export interface SourcingError {
  ok: false;
  error: SourcingErrorCode;
  message: string;
}
