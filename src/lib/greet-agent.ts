// AI Hunter · M4-2 打招呼 + 邀约话术 Agent 核心 (2026-08-04 维护者拍板, 方案 C Phase 1)
//
// 范围 (维护者 8/4 18:12 拍板): 只做话术生成, 不真发
//   - LLM 4 维输出: 邀约话术 + boss 招呼话术 + 候选人分级 + boss-cli 命令
//   - 人工编辑能力: 前端 form, 老板可改文案, 改完保存
//   - 飞书 P1 卡片回执 (含 LLM 原文 + 人工编辑版本)
//   - Communication 审计 (type="ai_greet")
//
// 数据流:
//   POST /api/agent/greet
//     → generateGreetAi(input)
//       → 4 个 LLM 调用 (tier + invite + boss + criteria, 部分并行)
//       → buildBossCliCommands(...) 拼 4 个 boss-cli 命令
//       → 写 Communication (type=ai_greet, 含 LLM 原文 + 人工编辑)
//       → 推飞书 P1 卡片 (含 LLM 原文 + 人工编辑 + 1 键确认按钮)
//
// 复用 (不修改):
//   - llm.ts: llmChat + safeJsonParse
//   - feishu-notify.ts: notifyProgress (P1 卡片)
//   - interview-ai.ts: 4 维 LLM 调用模式 + 失败 graceful
//   - prisma Candidate + Project + ProjectCandidate + Communication
//
// 实战铁律:
//   - LLM 慢 (60-120s), maxDuration = 180s
//   - 失败不抛, 返 ok: false + error (caller 处理)
//   - 缺凭证 graceful (空字符串 + null)
//   - 0 emoji (维护者反复要求)
//   - boss-cli 命令 escape 双引号 (`\"` + `\\`)
//   - editedBy != null 表示已编辑, 持久化覆盖原文

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { prisma } from "./prisma";
import { llmChat, safeJsonParse } from "./llm";
import { notifyProgress } from "./feishu-notify";
import {
  type GreetAiInput,
  type GreetAiResult,
  type GreetAuditLog,
  type CandidateTier,
  type BossCliCommand,
  type GreetTemplateJob,
  MAX_BOSS_TEXT_CHARS,
  MAX_INVITE_TEXT_CHARS,
} from "./greet-types";

// ============== 常量 ==============

const DEFAULT_MODEL = MINIMAX_MODEL;
const TIER_LLM_TIMEOUT_MS = 60_000;
const INVITE_LLM_TIMEOUT_MS = 60_000;
const BOSS_LLM_TIMEOUT_MS = 60_000;
const CRITERIA_LLM_TIMEOUT_MS = 45_000;

// ============== 4 个 SYSTEM_PROMPT ==============

/** 候选人分级 (P0/P1/P2) */
const SYSTEM_PROMPT_TIER = `你是中国头部猎头公司的资深顾问助理,负责给候选人做分级 (P0/P1/P2)。

P0: 顶级候选人 (立刻推给客户, 当天联系)
  - 经验: 8 年以上
  - 公司: BAT/TMD/独角兽/外企/知名公司
  - 学历: 985/211/海外名校硕士以上
  - 技能: 跟项目 JD 高度匹配 (3 项以上核心技能命中)
  - 加分: 项目经历/技术深度/管理经验突出

P1: 优质候选人 (1 周内联系)
  - 经验: 5-8 年
  - 公司: 二线互联网/知名传统行业/中型独角兽
  - 学历: 本科以上 (985/211 优先)
  - 技能: 跟项目 JD 中度匹配 (1-2 项核心技能命中)
  - 加分: 项目经历扎实/技术方向一致

P2: 备选候选人 (2 周内联系 或 不联系)
  - 经验: < 5 年 或 经验方向不匹配
  - 公司: 普通公司/创业公司/传统行业
  - 学历: 普通本科/专科
  - 技能: 跟项目 JD 弱匹配 (0 项核心技能命中)
  - 减分: 项目经历浅/技术方向不一致/简历疑点多

输入:
- 候选人简历 (姓名/当前职位/公司/教育/工作年限/技能/项目经验)
- 项目岗位要求 (JD)

输出 JSON 对象:
{
  "tier": "P0" | "P1" | "P2",
  "reason": "1-2 句话说明分级理由, 包含具体证据 (如 "8 年 BAT 后端 + 3 项核心技能命中 + 985 本硕")"
}

严格要求:
- 严格 JSON 对象输出, 不带 markdown 代码块, 不带任何说明文字
- 只返 P0/P1/P2, 不要其他值
- 理由必须含具体数据, 不要空泛形容词
`;

/** 邀约话术 (微信端 ≤ 200 字, 0 emoji) */
const SYSTEM_PROMPT_INVITE = `你是中国头部猎头公司的资深顾问助理,负责给候选人写**首次打招呼 + 邀约面试**的微信话术。

你的输出会被顾问直接复制到微信发给候选人,必须专业、温暖、不啰嗦、不像广告。

输入:
- 候选人姓名 (用 "姓" 或 "姓 + 称谓", 例 "张工" / "李女士")
- 候选人当前公司 (信源信任, 可以提到)
- 候选人当前职位 (信源信任, 可以提到)
- 客户公司名 (候选人要面试的公司)
- 岗位名
- 岗位核心要求 (3-5 条, 用于精准匹配表述)
- 候选人分级 (P0/P1/P2, 影响语气: P0 简洁专业, P1 温暖详细, P2 友好简短)

输出 Markdown 格式 (≤ 200 字, 0 emoji):
\`\`\`
您好 <候选人称谓>,

我是 <公司名> 招聘顾问 <顾问姓名 (留 "维护者")>。看到您在 <候选人当前公司> 担任 <当前职位>, 经验方向跟我们 <客户公司> <岗位名> 高度匹配, 想跟您简单聊聊:

<1-2 句话说明岗位亮点 (薪资/团队/业务), 切中候选人背景>

如方便, 麻烦发我一份您最近的简历, 我帮您评估下匹配度, 进一步详细沟通。如目前不考虑也没关系, 打扰您了。

维护者
<客户公司> 招聘团队
\`\`\`

严格要求:
- 中文输出, ≤ 200 字 (含标点)
- 0 emoji (维护者反感 AI 模板风)
- 不要 "亲" "您" 等过度客套 (用 "您" 1 次, 其余用 "你" 或省略)
- 不要 markdown 代码块包裹
- 不要薪资具体数字 (用 "竞争力薪资" 替代)
- 不要公司 logo/品牌
- 候选人分级 P0 走简洁专业 (1 段), P1 走温暖详细 (2 段), P2 走友好简短 (1 段)
- 必须含 "维护者" 署名
- 开头 1 句话, 中间 1 段亮点, 结尾请求简历 + 礼貌
`;

/** Boss 端招呼话术 (≤ 100 字, 0 emoji) — boss-cli greet 用 */
const SYSTEM_PROMPT_BOSS = `你是中国头部猎头公司的资深顾问助理,负责给候选人在 **Boss 直聘** 上写打招呼话术 (≤ 100 字)。

Boss 直聘的招呼话术会被候选人看到, 必须:
- 简明扼要 (boss 移动端显示, ≤ 100 字)
- 信源可信 (提到候选人当前公司/职位)
- 岗位亮点 (1 句, 不夸大)
- 行动号召 (请求简历/约电话)

输入: 同 invite

输出 Markdown 格式 (≤ 100 字, 0 emoji):
\`\`\`
您好 <候选人称谓>, 我是 <公司名> 招聘顾问维护者。关注到您在 <候选人当前公司> 的 <当前职位> 经历, 跟我们 <客户公司> <岗位名> 高度匹配, 方便发一份简历进一步沟通吗?
\`\`\`

严格要求:
- 中文, ≤ 100 字
- 0 emoji
- 1 段到底, 不分多段
- 称呼: "张工" / "李女士" (P0 走 "张工" 称谓, P1/P2 走 "张女士")
- 必含 "招聘顾问维护者" 信源
- 必含 "简历" 行动号召
- 不写薪资/团队/业务
`;

/** 候选人画像提取 (boss-cli greet-templates criteria 用) */
const SYSTEM_PROMPT_CRITERIA = `你是中国头部猎头公司的资深助理,负责从候选人简历 + 项目 JD 提取 **boss-cli greet-templates criteria** 用的候选人画像。

boss-cli greet-templates criteria 命令格式:
\`\`\`
boss greet-templates criteria <岗位关键字> [--age <年龄段>] [--degree <学历>] [--city <城市列表>] [--salary <薪资范围>] [--keywords <技能关键字列表>]
\`\`\`

输入:
- 候选人简历 (含年龄/学历/城市/薪资/技能)
- 项目岗位名 (boss-cli 用的 job 关键字)
- 项目 JD (核心技能要求, 用于 keywords 匹配)

输出 JSON 对象:
{
  "jobKeyword": "<boss-cli positions 里能找到的岗位关键字, 简短 (2-6 字)>",
  "criteria": {
    "age": "<年龄段, 如 '30-40' 或 '25-35', 缺失返 null>",
    "degree": "<学历, 如 '本科' / '硕士' / '大专', 缺失返 null>",
    "city": "<城市列表 (逗号分隔, 如 '北京,上海'), 缺失返 null>",
    "salary": "<薪资范围, 如 '30-50K' 或 '40-60K', 缺失返 null>",
    "keywords": "<技能关键字列表 (逗号分隔, 从候选人技能 + JD 要求提取 3-5 个核心), 缺失返 null>"
  }
}

严格要求:
- 严格 JSON 对象输出, 不带 markdown 代码块
- jobKeyword 必须能在 boss-cli positions 找到, 简短 (2-6 字)
- criteria 字段缺失返 null, 不要瞎编
- keywords 取候选人技能 + JD 要求交集 3-5 个
`;

// ============== 错误响应 ==============

function errResult(
  input: GreetAiInput,
  t0: number,
  error: string,
  message: string
): GreetAiResult {
  return {
    ok: false,
    candidateId: input.candidateId || "",
    projectId: input.projectId || null,
    tier: "P2",
    inviteText: null,
    bossText: null,
    bossCliCommand: null,
    edited: null,
    model: DEFAULT_MODEL,
    promptTokens: 0,
    completionTokens: 0,
    durationMs: Date.now() - t0,
    error,
    message,
  };
}

// ============== 工具: shell escape (双引号包裹) ==============

/** shell 双引号字符串 escape: 双引号 + 反斜杠 + $ + ` */
function shellEscape(s: string): string {
  return s.replace(/[\\"$`]/g, "\\$&").replace(/\n/g, " ");
}

// ============== 工具: 生成 boss-cli 命令 ==============

/** 拼 4 个 boss-cli 命令 (greet-templates set + criteria + dry-run + send) */
export function buildBossCliCommands(
  jobKeyword: string,
  bossText: string,
  criteria: GreetTemplateJob["criteria"]
): BossCliCommand {
  const safeJob = jobKeyword.replace(/\s+/g, "").toLowerCase().slice(0, 10);
  const escapedText = shellEscape(bossText);

  // 1. set 话术 (会覆盖已有)
  const setParts = [
    "boss",
    "greet-templates",
    "set",
    safeJob,
    `--text "${escapedText}"`,
  ];
  if (criteria.age) setParts.push(`--age ${criteria.age}`);
  if (criteria.degree) setParts.push(`--degree ${criteria.degree}`);
  if (criteria.city) setParts.push(`--city ${criteria.city}`);
  if (criteria.salary) setParts.push(`--salary ${criteria.salary}`);
  if (criteria.keywords) setParts.push(`--keywords ${criteria.keywords}`);
  const setCommand = setParts.join(" ");

  // 2. criteria (单独命令, set 已合并, 这里返备份)
  const critParts = ["boss", "greet-templates", "criteria", safeJob];
  if (criteria.age) critParts.push(`--age ${criteria.age}`);
  if (criteria.degree) critParts.push(`--degree ${criteria.degree}`);
  if (criteria.city) critParts.push(`--city ${criteria.city}`);
  if (criteria.salary) critParts.push(`--salary ${criteria.salary}`);
  if (criteria.keywords) critParts.push(`--keywords ${criteria.keywords}`);
  const criteriaCommand = critParts.join(" ");

  // 3. dry-run (老板预览, 不真发)
  // 注: boss greet <姓名> --dry-run, 但需要姓名, 我们用占位符 <候选人姓名>
  const dryRunCommand = `boss greet <候选人姓名> --job ${safeJob} --dry-run`;

  // 4. send (老板 1 键真发)
  const sendCommand = `boss greet <候选人姓名> --job ${safeJob}`;

  return { setCommand, criteriaCommand, dryRunCommand, sendCommand };
}

// ============== 工具: 持久化 Communication 审计 ==============

async function persistGreetAudit(
  log: GreetAuditLog,
  candidateId: string
): Promise<string | null> {
  try {
    const content = JSON.stringify(log);
    const created = await prisma.communication.create({
      data: {
        candidateId,
        type: "ai_greet",
        subject: `M4-2 AI 打招呼 ${log.llmTier} → ${log.editedJobKeyword || log.editedJobKeyword || "manual"} (${log.source})`,
        content,
        occurredAt: new Date(),
        direction: "internal",
      },
    });
    return created.id;
  } catch (e: any) {
    console.warn("[greet-agent] persist failed:", e?.message);
    return null;
  }
}

// ============== 工具: 4 个 LLM 调用 (顺序, 简洁) ==============

/** v0.8.50 M4 阶段二 + 阶段三 子项 2: 3 维度匹配信号 (profileMatch + offerProbability + resignationRisk)
 *  注入到 4 个 LLM user prompt, 让 LLM 文案根据匹配度调整 */
type MatchSignals = {
  profileMatch: number | null;
  offerProbability: number | null;
  /** v0.8.50 M4 阶段三 子项 2: 离职风险 0-1 (算法版 v1, v0.4 升级 LLM 版) */
  resignationRisk: number | null;
  /** 离职风险档位 low/medium/high/extreme */
  resignationRiskLevel: "low" | "medium" | "high" | "extreme" | null;
};

/** 构造 3 维度信号行 (4 个 LLM userPrompt 末尾 append) */
function matchSignalsBlock(s: MatchSignals): string {
  const pm = typeof s.profileMatch === "number" ? `${s.profileMatch} 分` : "未知 (无 Assessment)";
  const op = typeof s.offerProbability === "number" ? `${(s.offerProbability * 100).toFixed(0)}%` : "未知 (LLM 未预测)";
  const rr = typeof s.resignationRisk === "number" ? `${(s.resignationRisk * 100).toFixed(0)}%` : "未知 (无 tenure/industry/age)";
  const rl = s.resignationRiskLevel || "未知";
  return `\n\nM4 阶段二+三画像匹配度信号 (客观数据, 跟简历主观分开评估):
- A 画像匹配度 profileMatch: ${pm} (0-100, 来自 Assessment 5 维评分均值, ≥70 高度匹配, < 50 不匹配)
- B Offer 概率 offerProbability: ${op} (0-1, LLM 预测, ≥ 60% 推, < 30% 不推)
- C 离职风险 resignationRisk: ${rr} (0-1, 算法版 v1: tenure 0-6月=0.8 / 6-18月=0.4 / 18-36月=0.6 / 36+月=0.5, 互联网+0.1/金融-0.1, age 25-30+0.1/35+-0.1)
- C 离职风险档位: ${rl} (extreme ≥ 0.7 / high 0.55-0.7 / medium 0.4-0.55 / low < 0.4)`;
}

async function callTierLlm(
  candidate: any,
  project: any,
  matchSignals: MatchSignals
): Promise<{ tier: CandidateTier; reason: string; promptTokens: number; completionTokens: number }> {
  const userPrompt = `候选人简历:
${JSON.stringify({
  name: candidate.name,
  currentCompany: candidate.currentCompany,
  currentPosition: candidate.currentPosition,
  education: candidate.education,
  totalWorkYears: candidate.totalWorkYears,
  skills: candidate.skills,
  currentSalary: candidate.currentSalary,
  expectedSalary: candidate.expectedSalary,
}, null, 2)}

项目岗位 (${project ? project.title : "未关联项目"}):
${project ? JSON.stringify({
  title: project.title,
  clientName: undefined,
  description: undefined,
  jdText: project.jdText,
}, null, 2) : "无项目信息, 走保守 P1 分级"}${matchSignalsBlock(matchSignals)}

分级建议: profileMatch ≥ 70 倾向 P0, 50-69 P1, < 50 P2。`;

  const raw = await llmChat(SYSTEM_PROMPT_TIER, userPrompt, { temperature: 0.2, jsonMode: true });
  const parsed = safeJsonParse<{ tier: CandidateTier; reason: string }>(raw);
  return {
    tier: (parsed?.tier && ["P0", "P1", "P2"].includes(parsed.tier) ? parsed.tier : "P2") as CandidateTier,
    reason: parsed?.reason || "LLM 未返分级理由",
    promptTokens: 0,
    completionTokens: 0,
  };
}

async function callInviteLlm(
  candidate: any,
  project: any,
  tier: CandidateTier,
  matchSignals: MatchSignals
): Promise<{ text: string }> {
  const userPrompt = `候选人:
- 姓名: ${candidate.name}
- 当前公司: ${candidate.currentCompany || "未知"}
- 当前职位: ${candidate.currentPosition || "未知"}
- 分级: ${tier}

项目:
- 客户公司: ${project?.title || "客户公司"}
- 岗位名: ${project?.title || "岗位"}
- JD 核心要求: ${(project?.jdText || "").slice(0, 500)}${matchSignalsBlock(matchSignals)}

文案策略: profileMatch ≥ 70 突出匹配度 (技术栈/项目经验直接命中), < 50 模糊化 (只讲方向不点名技能)。`;

  const raw = await llmChat(SYSTEM_PROMPT_INVITE, userPrompt, { temperature: 0.5, jsonMode: false });
  return { text: (raw || "").trim().slice(0, MAX_INVITE_TEXT_CHARS) };
}

async function callBossLlm(
  candidate: any,
  project: any,
  tier: CandidateTier,
  matchSignals: MatchSignals
): Promise<{ text: string }> {
  const userPrompt = `候选人:
- 姓名: ${candidate.name}
- 当前公司: ${candidate.currentCompany || "未知"}
- 当前职位: ${candidate.currentPosition || "未知"}
- 分级: ${tier}

项目:
- 客户公司: ${project?.title || "客户公司"}
- 岗位名: ${project?.title || "岗位"}${matchSignalsBlock(matchSignals)}

文案策略: offerProbability ≥ 60% 用更激进 hook (面试时间/薪资直说), < 30% 用探索式开场。`;

  const raw = await llmChat(SYSTEM_PROMPT_BOSS, userPrompt, { temperature: 0.4, jsonMode: false });
  return { text: (raw || "").trim().slice(0, MAX_BOSS_TEXT_CHARS) };
}

async function callCriteriaLlm(
  candidate: any,
  project: any,
  matchSignals: MatchSignals
): Promise<{ jobKeyword: string; criteria: GreetTemplateJob["criteria"] }> {
  const userPrompt = `候选人:
${JSON.stringify({
  name: candidate.name,
  age: candidate.age,
  education: candidate.education,
  location: candidate.location,
  currentSalary: candidate.currentSalary,
  expectedSalary: candidate.expectedSalary,
  skills: candidate.skills,
}, null, 2)}

项目:
${JSON.stringify({
  title: project?.title || "未知岗位",
  description: "",
  jdText: project?.jdText || "",
}, null, 2)}${matchSignalsBlock(matchSignals)}

画像策略: profileMatch < 50 的候选人, criteria keywords 放宽 (避免硬卡), age/salary 区间拉宽。`;

  const raw = await llmChat(SYSTEM_PROMPT_CRITERIA, userPrompt, { temperature: 0.2, jsonMode: true });
  const parsed = safeJsonParse<{ jobKeyword: string; criteria: GreetTemplateJob["criteria"] }>(raw);
  return {
    jobKeyword: parsed?.jobKeyword || project?.title?.split(/[\s·]/)[0] || "default",
    criteria: {
      age: parsed?.criteria?.age || undefined,
      degree: parsed?.criteria?.degree || undefined,
      city: parsed?.criteria?.city || undefined,
      salary: parsed?.criteria?.salary || undefined,
      keywords: parsed?.criteria?.keywords || undefined,
    },
  };
}

// ============== 主函数: generateGreetAi ==============

/**
 * 4 维 AI 输出 (tier + invite + boss + criteria) + 拼 boss-cli 命令
 * - 4 个 LLM 顺序调用 (避免 LLM 并发争抢 clientPool)
 * - 失败不抛, 返 ok: false + error
 * - 写 Communication 审计 (type=ai_greet)
 * - 推飞书 P1 卡片 (含 LLM 原文 + 1 键确认)
 */
export async function generateGreetAi(input: GreetAiInput): Promise<GreetAiResult> {
  const t0 = Date.now();

  // 1. 校验入参
  if (!input.candidateId) {
    return errResult(input, t0, "missing_candidateId", "candidateId 必填");
  }

  // 2. 查候选人
  const candidate = await prisma.candidate.findUnique({
    where: { id: input.candidateId },
    select: {
      id: true,
      name: true,
      currentCompany: true,
      currentPosition: true,
      education: true,
      totalWorkYears: true,
      skills: true,
      age: true,
      location: true,
      currentSalary: true,
      expectedSalary: true,
      workspaceId: true,
    },
  }).catch(() => null);
  if (!candidate) {
    return errResult(input, t0, "candidate_not_found", `候选人 ${input.candidateId} 不存在`);
  }

  // 3. 查项目 (可选)
  // 注: Project schema 没 description 字段 (跟 clientName 同坑), 只取 id+title+jobsFields
  const project: {
    id: string;
    title: string;
    jdText: string | null;
  } | null = input.projectId
    ? await prisma.project.findUnique({
      where: { id: input.projectId },
      select: {
        id: true,
        title: true,
        jdText: true,
      },
    }).catch((e: any) => {
      console.error(`[greet-agent DEBUG] project.findUnique ERROR:`, e?.message);
      return null;
    })
    : null;
  if (input.projectId && !project) {
    return errResult(input, t0, "project_not_found", `项目 ${input.projectId} 不存在`);
  }

  // 4.5 v0.8.50 M4 阶段二: 拉 2 维度匹配信号 (profileMatch 客观 + offerProbability LLM 1 次)
  //     失败不抛, 返 null (跟 M4-1 寻源 4.5 步一致, 不阻塞 4 个主 LLM 调用)
  //     实测 LLM 调用成本翻倍, maxDuration 180s 兜底
  // 4.6) v0.8.50 M4 阶段三 子项 2: 离职风险 (算法版 v1, 0 LLM 调用, 纯函数)
  //     跟 offerProbability 0-1 风格一致, 4 档 extreme/high/medium/low
  //     失败降级: 缺 tenure/industry/age → 0.5 (中性), 不阻塞 4 个主 LLM 调用
  //     v0.4 后续升级 LLM 版 (跟 M4-2 子项 2 + M4-3 子项 2 + M4-4 子项 2 联动)
  const matchSignals: MatchSignals = { profileMatch: null, offerProbability: null, resignationRisk: null, resignationRiskLevel: null };
  try {
    const { fetchAssessmentProfileMatch, predictOfferProbability } = await import("./fcg-recommend");
    const { prisma: prismaDirect } = await import("./prisma");
    // profileMatch 拉 Assessment 5 维评分均值
    matchSignals.profileMatch = await fetchAssessmentProfileMatch(candidate.id, project?.id);
    // offerProbability 需要 ProjectCandidate.stage + assessment 5 维, 不存在时返 null
    const pc = project
      ? await prismaDirect.projectCandidate.findFirst({
          where: { candidateId: candidate.id, projectId: project.id },
          select: { stage: true },
        }).catch(() => null)
      : null;
    const assessment = project
      ? await prismaDirect.assessment.findFirst({
          where: { candidateId: candidate.id, projectId: project.id },
          orderBy: { createdAt: "desc" },
          select: {
            skillMatchScore: true,
            experienceMatchScore: true,
            techDepthScore: true,
            educationScore: true,
            potentialScore: true,
          },
        }).catch(() => null)
      : null;
    const offerResult = await predictOfferProbability({
      candidate: {
        name: candidate.name,
        currentCompany: candidate.currentCompany,
        currentPosition: candidate.currentPosition,
        currentLevel: undefined,
        totalWorkYears: candidate.totalWorkYears,
        skills: candidate.skills,
        expectedSalary: undefined,
      },
      project: project ? {
        title: project.title,
        clientName: undefined,
        industry: undefined,
        jobFunction: undefined,
        salaryMin: undefined,
        salaryMax: undefined,
        priority: undefined,
      } : null,
      stage: pc?.stage || null,
      assessment: assessment ? {
        skillMatchScore: assessment.skillMatchScore,
        experienceMatchScore: assessment.experienceMatchScore,
        techDepthScore: assessment.techDepthScore,
        educationScore: assessment.educationScore,
        potentialScore: assessment.potentialScore,
      } : null,
    });
    matchSignals.offerProbability = offerResult?.probability ?? null;
    console.log(
      `[greet-agent] matchSignals: ${candidate.name} profileMatch=${matchSignals.profileMatch} offerProbability=${matchSignals.offerProbability} stage=${pc?.stage || "n/a"} offerModel=${offerResult?.model || "n/a"}`
    );
  } catch (e: any) {
    console.warn("[greet-agent] fetchAssessmentProfileMatch / predictOfferProbability failed:", e?.message?.slice(0, 200) || e);
  }

  // 4.6 v0.8.50 M4 阶段三 子项 2: 离职风险 (算法版 v1, 0 LLM, 纯函数)
  //     实战铁律: 算法版快速, v0.4 升级 LLM 版 (跟 M4-2 offerProbability 联动)
  try {
    const { calculateResignationRisk } = await import("./resignation-risk");
    // 简化版: tenureMonths 暂用 0 (暂无数据源), industry 暂用 undefined, age 暂用 candidate.totalWorkYears 推算 (粗略)
    // v0.4 实装: 从 candidate.customFields / resume 解析 hireDate 拿真实 tenureMonths
    const rr = calculateResignationRisk({
      tenureMonths: null,  // 暂无数据源, 失败降级 → 0.5 中性
      industry: undefined,  // 暂无数据源
      age: candidate.totalWorkYears != null ? Math.min(60, 22 + candidate.totalWorkYears) : null,  // 粗略推算 age = 22 + 工龄 (假设 22 岁毕业)
    });
    matchSignals.resignationRisk = rr.risk;
    matchSignals.resignationRiskLevel = rr.level;
    console.log(
      `[greet-agent] resignationRisk: ${candidate.name} risk=${rr.risk} level=${rr.level} reason=${rr.reason.slice(0, 100)}`
    );
  } catch (e: any) {
    console.warn("[greet-agent] calculateResignationRisk failed:", e?.message?.slice(0, 200) || e);
  }

  // 5. 4 个 LLM 顺序调用 (避免 clientPool 抢占, 跟 interview-ai 一致)
  let tierResult: { tier: CandidateTier; reason: string; promptTokens: number; completionTokens: number };
  let inviteResult: { text: string };
  let bossResult: { text: string };
  let criteriaResult: { jobKeyword: string; criteria: GreetTemplateJob["criteria"] };

  try {
    tierResult = await callTierLlm(candidate, project, matchSignals);
  } catch (e: any) {
    return errResult(input, t0, "llm_failed", `tier LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`);
  }
  try {
    inviteResult = await callInviteLlm(candidate, project, tierResult.tier, matchSignals);
  } catch (e: any) {
    return errResult(input, t0, "llm_failed", `invite LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`);
  }
  try {
    bossResult = await callBossLlm(candidate, project, tierResult.tier, matchSignals);
  } catch (e: any) {
    return errResult(input, t0, "llm_failed", `boss LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`);
  }
  try {
    criteriaResult = await callCriteriaLlm(candidate, project, matchSignals);
  } catch (e: any) {
    return errResult(input, t0, "llm_failed", `criteria LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`);
  }

  // 5. 拼 boss-cli 命令
  const cmds = buildBossCliCommands(criteriaResult.jobKeyword, bossResult.text, criteriaResult.criteria);

  // 6. 写 Communication 审计 + 推 P1 卡片
  const auditLog: GreetAuditLog = {
    candidateId: candidate.id,
    projectId: project?.id || null,
    llmInviteText: inviteResult.text,
    llmBossText: bossResult.text,
    llmTier: tierResult.tier,
    llmBossCliCommand: cmds.setCommand,
    editedInviteText: input.editedInviteText || null,
    editedBossText: input.editedBossText || null,
    editedJobKeyword: input.editedJobKeyword || null,
    editedCriteria: input.editedCriteria || null,
    editedBy: input.editorId || null,
    source: input.source || "manual",
    promptTokens: 0,  // 简化: 不分别记录
    completionTokens: 0,
    durationMs: Date.now() - t0,
    profileMatch: matchSignals.profileMatch,
    offerProbability: matchSignals.offerProbability,
    resignationRisk: matchSignals.resignationRisk,
    resignationRiskLevel: matchSignals.resignationRiskLevel,
  };
  const persistId = await persistGreetAudit(auditLog, candidate.id);

  // 7. 推 P1 卡片 (fire-and-forget, 失败不阻塞)
  notifyProgress({
    title: `M4-2 AI 打招呼 ${tierResult.tier} → ${candidate.name}`,
    status: "done",
    summary: `${tierResult.tier} 级候选人, 已生成 4 维 AI 输出。微信版 ${inviteResult.text.length} 字, Boss 版 ${bossResult.text.length} 字, 岗位关键字 ${criteriaResult.jobKeyword}。耗时 ${(auditLog.durationMs / 1000).toFixed(1)}s`,
    bullets: [
      `候选人: ${candidate.name} (${candidate.currentCompany || "?"} ${candidate.currentPosition || "?"})`,
      `分级: ${tierResult.tier} — ${tierResult.reason}`,
      `项目: ${project?.title || "未关联"}`,
      `岗位关键字: ${criteriaResult.jobKeyword}`,
      `M4 阶段二画像匹配度: A profileMatch=${matchSignals.profileMatch ?? "n/a"} | B offerProbability=${matchSignals.offerProbability != null ? (matchSignals.offerProbability * 100).toFixed(0) + "%" : "n/a"}`,
      `M4 阶段三离职风险: C resignationRisk=${matchSignals.resignationRisk != null ? (matchSignals.resignationRisk * 100).toFixed(0) + "%" : "n/a"} (${matchSignals.resignationRiskLevel || "n/a"}, 算法版 v1, v0.4 升级 LLM)`,
      `boss-cli set 命令: ${cmds.setCommand.slice(0, 80)}${cmds.setCommand.length > 80 ? "..." : ""}`,
    ],
    nextSteps: [
      `打开编辑页: /candidates/${candidate.id}/greet`,
      `复制 set 命令到 mac 终端跑 (老板手动)`,
      `P2 #7 看板触发: 候选人 stage=sourced 加"打招呼"按钮`,
    ],
    url: `https://aihunter.example.com/candidates/${candidate.id}/greet`,
  }).catch((e: any) => {
    console.warn("[greet-agent] feishu notify failed:", e?.message);
  });

  return {
    ok: true,
    candidateId: candidate.id,
    projectId: project?.id || null,
    tier: tierResult.tier,
    inviteText: inviteResult.text,
    bossText: bossResult.text,
    bossCliCommand: cmds.setCommand,
    edited: input.editorId ? {
      jobKeyword: input.editedJobKeyword || criteriaResult.jobKeyword,
      bossText: input.editedBossText || bossResult.text,
      inviteText: input.editedInviteText || inviteResult.text,
      criteria: input.editedCriteria || criteriaResult.criteria,
      editedBy: input.editorId,
      editedAt: new Date().toISOString(),
    } : null,
    model: DEFAULT_MODEL,
    promptTokens: 0,
    completionTokens: 0,
    durationMs: auditLog.durationMs,
    persistId,
    profileMatch: matchSignals.profileMatch,
    offerProbability: matchSignals.offerProbability,
    resignationRisk: matchSignals.resignationRisk,
    resignationRiskLevel: matchSignals.resignationRiskLevel,
  };
}
