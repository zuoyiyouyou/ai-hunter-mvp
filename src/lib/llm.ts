/**
 * AI Hunter LLM 业务封装层 (v0.8.19 M1.3 重构)
 * 文档: https://api.minimax.chat/v1
 *
 * 关键:
 *   - v0.8.19 M1.3: clientPool / init / refresh / recordUsage / markKeyDead 抽到 src/lib/llm-pool.ts
 *     llm.ts (本文件) + xiaoyou/stream-fn.ts (M1.2 pi-agent-core wrapper) 共享同一份 clientPool
 *   - admin 改 key 后调 refreshLLMClients() 一次, 两边都更新
 *   - 9 个业务函数 (parseJobDescription/parseResume/scoreCandidate/generateInterviewQuestions/
 *     extractTalentProfile/scoreByProfile/generateBackgroundCheck/generateProjectReport)
 *     + 3 个 JSON 工具 (extractJsonObject/safeJsonParse/stripMarkdownCodeBlock 严格模式)
 *
 * 跟 llm-pool.ts 的关系:
 *   - llm-pool.ts: 共享 clientPool + init + refresh + recordUsage + markKeyDead + getUsageSnapshot
 *   - llm.ts (本): 业务封装 (llmChat/llmStream + 9 业务函数 + JSON 工具)
 *   - xiaoyou/stream-fn.ts: pi-agent-core StreamFn wrapper (用同一个 clientPool)
 */

import {
  clientPool,
  ensureInit,
  isFailoverError,
  markEntryDead,
  recordUsageMonth,
  recordUsageDb,
  markKeyDeadAsync,
  refreshLLMClients,
  getUsageSnapshot,
  MODEL,
} from "@/lib/llm-pool";
// M2-4 v0.8.42+: 智能 failover 走 SmartFailover 单例
//   - 选 key: 健康分 (quota_remaining * 0.5 + success_rate * 0.3 + recency * 0.2)
//   - 重试: 429/5xx/network 退避 3 次 (maxRetries=3, baseDelay=500ms, maxDelay=4000ms)
//   - 切 key: 401/403/5xx/network 切下一个 (maxKeySwitches=5)
//   - 熔断: 连续 3 次失败 → 30min 不再用 (success 重置)
//   - 失败兜底: SmartFailoverError 抛给上层
import { smartFailover, DEFAULT_FAILOVER_MODEL } from "@/lib/xiaoyou/smart-failover-singleton";
import type { ActiveKey } from "@/lib/xiaoyou/smart-failover";
// 2026-12-10: 有效模型名按 tier 决定 (主力层用 llm-model.ts 唯一来源, 灾备层用它自己的)
import { effectiveModelName } from "@/lib/llm-tier";

// ============== 内容清理工具 (M3 reasoning 模型特殊处理) ==============

/**
 * 去除 M3 reasoning 模型的 <think>...</think> 标签
 * 保留正文, 丢思考过程 (除非显式要 debug)
 */
export function stripThinkTags(content: string): string {
  if (!content) return content;
  return content.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}

/**
 * 去除 markdown 代码块包裹 (M3 jsonMode 时偶尔会包 ```json ... ```)
 */
export function stripMarkdownCodeBlock(content: string): string {
  if (!content) return content;
  // 匹配 ```json ... ``` 或 ``` ... ```
  const m = content.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (m) return m[1].trim();
  return content;
}

/**
 * 综合清理: think 标签 + markdown 代码块
 */
export function cleanLlmContent(content: string): string {
  let c = stripThinkTags(content);
  c = stripMarkdownCodeBlock(c);
  return c.trim();
}

// ============== 核心 LLM 调用 (failover 包装) ==============

export interface LLMOptions {
  temperature?: number;
  jsonMode?: boolean;
  maxTokens?: number;
  /**
   * 单次 LLM 请求超时 (毫秒, 2026-11-25 新增)
   * 决策: 默认 90s — 覆盖 p95 (实测 reasoning 模型 30-60s), 又不至于让
   *       SmartFailover 的 3 次重试 × 5 key 切换把请求挂死 (旧行为: SDK 默认
   *       600s, 最坏 600 × 3 × 5 = 9000s, 请求永挂)
   * 传 0 或负数 = 不限 (不推荐, 仅调试用)
   */
  timeout?: number;
  /**
   * 推理过程控制 (2026-11-28)。
   *
   * "disabled" = 告诉模型不要输出思考过程, 实测 MiniMax-M3 的
   * reasoning_tokens 从 ~4000 降到 0, 一次抽取从 60-86s 降到 5-15s。
   *
   * 为什么需要: 结构化抽取是机械任务, 推理不但没必要, 还会把输出预算吃干 ——
   * 实测 9261 字的简历在 max_tokens=16000 下 reasoning 吃掉绝大部分,
   * 正文 JSON 只吐出 788 字符就被截断, 整份解析失败。
   *
   * 注意: 必须作为**顶层参数**传给 SDK。openai-node 6.x 的 extra_body 会被丢弃
   * (实测传了 reasoning 仍然发生), 所以这里显式拼进请求体。
   * 不传 = 保持各模型默认行为(有推理), 不影响其他调用方。
   */
  thinking?: "auto" | "disabled";
}

/**
 * 2026-12-04 (为切 M3.1-Flash 铺路): 哪些模型不接受 thinking.type="disabled"
 *
 * 实测 MiniMax-M3.1-Flash 直接拒绝:
 *   HTTP 400  invalid params, model "MiniMax-M3.1-Flash" requires adaptive thinking;
 *             thinking.type="disabled" (including reasoning.effort=none) is not allowed (2013)
 * M3 接受 (实测 200, 且关推理后 content 是干净 JSON)。
 *
 * 现状: 全仓**零调用方**传 thinking:"disabled" (已 grep 确认), 所以这不是当前故障,
 *   但留着是个坑 —— 切到 M3.1-Flash 后任何新调用方一传就 400。
 *   这里按模型能力分流: 不支持的模型不发该字段 (保持模型默认行为), 绝不 400。
 */
// 2026-12-10: 加 deepseek —— magpie 的 workbuddy/deepseek-v4.1-flash 用的是
//   OpenAI 风格的 reasoning_levels (low/high/max), 不认 MiniMax 特有的
//   thinking:{type:"disabled"} 字段 ⇒ 下发会 400。
const THINKING_DISABLED_UNSUPPORTED = /M3\.1-Flash|M4|deepseek/i;

/** 默认 LLM 单次请求超时 (毫秒) */
export const DEFAULT_LLM_TIMEOUT_MS = 90_000;

/**
 * 通用聊天 (带 multi-key failover)
 * v0.8.19 M1.3 重构: clientPool 从 llm-pool 共享, usage 走 recordUsageDb
 * v0.8.42+ M2-4 改造: client 路由走 SmartFailover.selectKey (quota 选 key / 重试 / 熔断)
 *   - 旧: 1 次失败 → mark dead + 立即切下一个; 无重试无熔断
 *   - 新: classifier (401/403 切; 429 重试同 key 退避; 5xx/network 切+重试) + 熔断 30min
 *   - 向后兼容: 函数签名不变, 9 个业务函数 (parseJobDescription 等) 不用改
 */
export async function llmChat(
  systemPrompt: string,
  userPrompt: string,
  opts: LLMOptions = {}
): Promise<string> {
  const { temperature = 0.3, jsonMode = true, maxTokens = 4000 } = opts;
  const timeoutMs = opts.timeout === 0 ? 0 : (opts.timeout ?? DEFAULT_LLM_TIMEOUT_MS);
  const thinkingOff = opts.thinking === "disabled";

  // v0.8.19 M1.3: 共享 ensureInit (DB 优先 + .env fallback)
  await ensureInit();

  // M2-4 v0.8.42: fn 闭包给 SmartFailover 调 (key = smartFailover 选好的 clientPool entry)
  //   - key.id == entry.keyId || entry.name
  //   - key.client == entry.client (OpenAI 实例, 直接发请求)
  const callFn = async (key: ActiveKey): Promise<string> => {
    const entry = clientPool.find((e) => (e.keyId || e.name) === key.id);
    if (!entry) {
      // 防御性: selectKey 选出的 key 必须在 clientPool 里 (refresh 时机边界)
      const err = new Error(`[LLM] key ${key.id} 不在 clientPool (refresh 边界态)`);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (err as any).status = 500;
      throw err;
    }
    const startTime = Date.now();
    try {
      // 2026-12-10: 有效模型名按 tier 决定 (见 src/lib/llm-tier.ts effectiveModelName)
      //   主力层 (tier 0, 含未标 tier 的 .env 兜底 entry) ⇒ 用 llm-model.ts 的唯一来源 MODEL;
      //   灾备层 (tier 1, 如 magpie) ⇒ 用它自己的模型名。
      //   2026-12-10 事故复盘: 之前直接用 entry.modelName, 结果 DB 里一个陈旧的
      //   模型行 (MiniMax-M3) 把主力层拖去请求旧模型 —— M3 在 json_object 模式下
      //   把 <think> 混进 content, 小 max_tokens 下正文 JSON 被截断 ⇒ 502。
      const effectiveModel = effectiveModelName(entry, MODEL);
      // 2026-11-25: 显式超时兜底 (Promise.race + 计时器)
      //   不依赖 OpenAI SDK 版本的 timeout 行为, 跨版本稳。
      //   超时后抛出的 error 没有 status → isFailoverError 返 false → 走"软错误"
      //   分支 (不标 key dead, 只让 SmartFailover 换下一个 key 试)
      const createPromise = entry.client.chat.completions.create({
        // 2026-12-10: 按 tier 取模型名 —— 池里现在可能有多个供给源/模型
        //   (主力 MiniMax-M3.1-Flash + 灾备 magpie 的 workbuddy/deepseek-v4.1-flash),
        //   主力层用全局 MODEL, 灾备层用它自己的模型名。
        model: effectiveModel,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature,
        max_tokens: maxTokens,
        ...(jsonMode ? { response_format: { type: "json_object" } } : {}),
        // 关推理必须走顶层字段。openai-node 6.x 会把 extra_body 丢掉, 所以这里
        // 直接拼进请求体; TS 类型里没有 thinking, 用 as any 包一层参数对象。
        // 2026-12-10: 能力判断改用 effectiveModel (同一个模型名, 否则判断和请求会打架)
        ...(thinkingOff && !THINKING_DISABLED_UNSUPPORTED.test(effectiveModel) ? { thinking: { type: "disabled" } } : {}),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any);

      const res = timeoutMs > 0
        ? await Promise.race([
            createPromise,
            new Promise<never>((_, reject) => {
              const timer = setTimeout(() => {
                const err = new Error(`[LLM] Key ${entry.name} 请求超时 (${timeoutMs}ms), 中止本次调用`);
                (err as any).code = "ETIMEDOUT";
                reject(err);
              }, timeoutMs);
              // unref: 别让这个计时器吊住 node 进程
              if (typeof timer.unref === "function") timer.unref();
            }),
          ])
        : await createPromise;

      // 成功: 记录用量 (进程内 + DB) + 返 raw (外面做 JSON 解析 fallback)
      const raw = res.choices[0].message.content || "{}";
      recordUsageMonth(entry.name, res.usage);
      recordUsageDb(entry, res.usage, "ok", undefined, startTime, "llmChat");
      return raw;
    } catch (e: any) {
      recordUsageMonth(entry.name, null, true);
      recordUsageDb(entry, null, "error", e?.message?.slice(0, 200), startTime, "llmChat");

      // 硬错误: 立即标 clientPool entry 为 dead (跟下个 liveKeyProvider 过滤对齐)
      // 软错误 (网络): 不标 dead, 留给 SmartFailover 重试/切换
      if (isFailoverError(e)) {
        console.warn(`[LLM] Key ${entry.name} 硬错误 (${e?.status}), mark dead + 委托 SmartFailover 切下一个...`);
        markEntryDead(entry, e);
      } else {
        console.warn(`[LLM] Key ${entry.name} 软错误 (${e?.message?.slice(0, 100)}), 委托 SmartFailover 重试/切换...`);
      }
      throw e; // 让 SmartFailover.classifyError 决策 retry / switch
    }
  };

  // M2-4 v0.8.42: 走 SmartFailover 单例
  //   - maxRetries=3: 单 key 退避重试上限
  //   - maxKeySwitches=5: 跨 key 切换上限 (跟 5 把 key 实战对齐)
  const raw = await smartFailover.executeWithFailover(callFn, {
    model: DEFAULT_FAILOVER_MODEL || MODEL,
    maxRetries: 3,
    maxKeySwitches: 5,
  });

  // v0.8.19 M1.3 行为保留: JSON 解析 fallback (reasoning 模型 <think> 残留时)
  const cleaned = cleanLlmContent(raw);
  if (jsonMode) {
    try {
      JSON.parse(cleaned);
      return cleaned;
    } catch {
      for (const fallback of [
        stripMarkdownCodeBlock(raw),       // 只去 markdown
        raw,                                 // 原始
        stripThinkTags(raw),                 // 只去 think
      ]) {
        try {
          JSON.parse(fallback);
          console.warn(`[LLM] JSON parse fallback 成功 (raw 长度 ${raw.length}, cleaned 长度 ${cleaned.length})`);
          return fallback;
        } catch {}
      }
      // 所有 fallback 失败, 返 cleaned (跟 v0.8.19 一致)
      return cleaned;
    }
  }
  return cleaned;
}

// =================================================================
// 1. JD 解析 Prompt (源自 v10b parse_job_description)
// =================================================================
export const SYSTEM_PROMPT_JD = `你是一位专业的HR技术招聘专家。请严格按 JSON Schema 输出，不要有 JSON 外的任何文字。`;

export async function parseJobDescription(jdText: string) {
  const userPrompt = `
请分析以下岗位JD，提取关键信息并以JSON格式返回。

JD内容：
${jdText}

请提取以下信息并以JSON格式返回：
{
  "title": "岗位名称",
  "skills_required": ["技能1", "技能2"],
  "skills_required_detail": {"技能1": {"level": "required|preferred", "category": "hard|soft"}},
  "experience_years_min": 3,
  "experience_years_max": 5,
  "experience_level": "junior|mid|senior|lead|principal",
  "education_required": "本科|硕士|博士|不限",
  "major_required": ["计算机科学"],
  "tech_stack": {"编程语言": ["Python"], "框架": ["Django"]},
  "implicit_requirements": ["技术热情", "学习能力"],
  "key_responsibilities": ["责任1", "责任2"]
}`;
  return JSON.parse(await llmChat(SYSTEM_PROMPT_JD, userPrompt, { jsonMode: true }));
}

// =================================================================
// 2. 简历解析 Prompt (源自 v10b parse_resume) - 升级到 30 字段
// =================================================================
export const SYSTEM_PROMPT_RESUME = `你是一位专业的简历解析专家。请严格按 JSON Schema 输出。`;

export async function parseResume(resumeText: string) {
  const userPrompt = `
请分析以下简历文本,提取结构化信息并以JSON格式返回。

简历内容(最多 8000 字)：
${resumeText.slice(0, 8000)}

输出 JSON Schema:
{
  "name": "姓名",
  "email": "邮箱",
  "phone": "电话",
  "gender": "男|女|未知",
  "age": 30,
  "location": "城市",
  "current_company": "现公司",
  "current_position": "现职位",
  "current_level": "P7",
  "expected_salary_wan": 50,
  "total_work_years": 5.5,
  "work_experiences": [
    {"company": "公司", "position": "职位", "start_date": "2020-01", "end_date": "2023-06", "duration_months": 41, "description": "...", "achievements": ["..."], "team_size_managed": 3}
  ],
  "project_experiences": [
    {"name": "项目名", "role": "角色", "start_date": "...", "end_date": "...", "tech_stack": ["..."], "description": "...", "achievements": ["..."]}
  ],
  "skills": ["Python", "Java"],
  "tech_stack": {"Python": {"level": "expert|proficient|familiar", "years": 5.0}},
  "education": [
    {"school": "学校", "school_tier": "985|211|普通", "degree": "本科", "major": "专业", "graduation_year": 2020}
  ],
  "career_timeline": [
    {"date": "2020-01", "event": "入职 XX 公司", "type": "join|promotion|leave"}
  ],
  "career_gaps": [
    {"start": "2020-06", "end": "2020-09", "reason": "待推断"}
  ],
  "languages": ["英语 CET-6", "日语 N1"],
  "certifications": ["PMP", "AWS 认证架构师"],
  "management_experience": {"total_years": 2, "max_team_size": 8, "currently_managing": true},
  "industry_experience": ["电商", "SaaS"],
  "company_tier_history": ["大厂", "独角兽"],
  "business_focus": ["toC", "订单履约", "用户增长"],
  "soft_skills_signals": ["逻辑清晰(简历体现)", "跨部门协调(具体项目)"],
  "potential_signals": ["3年连升2级", "主导从0到1项目"],
  "red_flag_signals": ["频繁跳槽(平均 <1年)", "职业空窗期 > 6个月"]
}`;
  return JSON.parse(await llmChat(SYSTEM_PROMPT_RESUME, userPrompt, { jsonMode: true }));
}

// =================================================================
// 3. 5 维评分 Prompt (源自 v10b score_candidate)
// =================================================================
// =================================================================
// 4. 面试题生成 Prompt (源自 v10b generate_interview_questions)
// =================================================================
// =================================================================
// 5. ⭐ 新增: 自然语言人才画像 → 结构化提取 (维护者定制)
// 输入: "男,35岁以内,985/211本科,5-10人团队管理,1-2年管理经验,大厂电商,toC前端,订单履约,头脑灵活,年包50W内,高级PM/产品组长"
// 输出: 结构化画像
// =================================================================
export const SYSTEM_PROMPT_EXTRACT_PROFILE = `你是一位资深猎头顾问。请从"人才画像自然语言描述"中精确提取结构化标准。所有可选字段若文中未提及则填 null。`;

export async function extractTalentProfile(description: string) {
  const userPrompt = `
【人才画像自然语言描述】
${description}

【输出 JSON Schema】
{
  "hard_constraints": {
    "gender": "男|女|不限",
    "age_min": null,
    "age_max": 35,
    "education": ["985", "211", "本科", "硕士", "博士"],
    "salary_max_wan": 50,
    "location": ["北京"]
  },
  "experience": {
    "min_years": null,
    "max_years": null,
    "min_management_years": 1,
    "max_management_years": 2,
    "min_team_size": 5,
    "max_team_size": 10,
    "industries": ["电商"],
    "company_tier": "大厂|中型|独角兽|外企",
    "business_focus": ["toC", "前端", "订单履约", "用户增长"],
    "required_positions": ["产品经理", "产品组长"]
  },
  "traits": {
    "thinking": ["逻辑清晰", "数据驱动"],
    "communication": ["协调能力"],
    "execution": ["解决复杂事务"]
  },
  "level": "高级产品经理|产品组长|P6|P7",
  "key_signals": [
    "5-10 人团队管理经验",
    "大厂电商背景",
    "toC 业务增长方向"
  ],
  "red_flags": [
    "频繁跳槽(平均 < 1 年)"
  ],
  "summary": "一句话总结这个人才画像的精髓"
}`;
  return JSON.parse(await llmChat(SYSTEM_PROMPT_EXTRACT_PROFILE, userPrompt, { jsonMode: true }));
}

// =================================================================
// 6. ⭐ 新增: 按人才画像评分 (维护者定制 v2)
// 输入: 候选人简历 + 提取的结构化画像
// 输出: 硬性命中+软性匹配+自然语言解释
// =================================================================
// =================================================================
// 7. ⭐ 新增: 背景调查报告 (维护者定制)
// =================================================================
// =================================================================
// 8. ⭐ 新增: 项目报告(多候选人对比)
// =================================================================
// =================================================================
// 9. ⭐ 新增: 健壮 JSON 解析 (修复 stripMarkdownCodeBlock 锚定 bug)
// 解决 M3 reasoning 模型输出格式问题:
//   <think>...</think>\n```json\n{...}\n```
// 旧 stripMarkdownCodeBlock 用 `^```...$` 锚定, 当 think 标签 strip 后内容仍以 ``` 包裹但前后有空白时, regex 不匹配
// 新逻辑: 多轮 fallback, 包含宽松提取第一个 {...} 块
// =================================================================

/**
 * 从字符串中提取第一个完整的 JSON 对象 (大括号配对)
 * 适用于 M3 输出被 markdown/think 包裹的情况
 */
export function extractJsonObject(s: string): string | null {
  if (!s) return null;
  // 先做基本清理
  const cleaned = stripThinkTags(s).trim();
  // 尝试匹配最外层 { ... } (贪婪平衡)
  const start = cleaned.indexOf("{");
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let escape = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\") { escape = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return cleaned.slice(start, i + 1);
      }
    }
  }
  return null;
}

/**
 * 健壮 JSON 解析 - 兜底多轮 fallback
 * 输入: LLM 原始输出
 * 输出: 解析后的对象
 * 抛出: 当所有 fallback 失败时
 */
/**
 * 2026-09-11 交接优化: 带 fallback 的变体
 *   原调用方 (interview-ai / email-draft) 传了第 2 参数 fallback, 被 1 参签名忽略,
 *   且空/非法输入直接 throw — 改用本函数保证 fallback 语义
 */
export function safeJsonParseOr<T = any>(s: string, fallback: T): T {
  try {
    return safeJsonParse<T>(s);
  } catch {
    return fallback;
  }
}

export function safeJsonParse<T = any>(s: string): T {
  if (!s || typeof s !== "string") {
    throw new Error("safeJsonParse: 输入为空或非字符串");
  }
  const candidates: string[] = [];

  // 1. cleanLlmContent (stripThinkTags + stripMarkdownCodeBlock 严格模式)
  candidates.push(cleanLlmContent(s));

  // 2. stripMarkdownCodeBlock 严格模式单独尝试
  candidates.push(stripMarkdownCodeBlock(s));

  // 3. stripThinkTags 单独尝试
  candidates.push(stripThinkTags(s).trim());

  // 4. 原始
  candidates.push(s.trim());

  // 5-?. 宽松提取第一个 { ... } 块 (对上面所有 cleaned 版本)
  const extras: string[] = [];
  for (const c of candidates) {
    const ex = extractJsonObject(c);
    if (ex) extras.push(ex);
  }

  const allTries = [...candidates, ...extras];

  for (const t of allTries) {
    try {
      return JSON.parse(t) as T;
    } catch {
      // continue
    }
  }

  // 所有尝试失败 - 抛出包含上下文的错误
  const preview = s.length > 200 ? s.slice(0, 200) + "..." : s;
  // 调试: 输出 raw + 每个 candidate 的解析失败原因
  if (process.env.NODE_ENV === "development") {
    console.error(`[safeJsonParse] raw 长度=${s.length}, 全部 ${allTries.length} 个候选失败`);
    for (let i = 0; i < allTries.length; i++) {
      const t = allTries[i];
      try { JSON.parse(t); } catch (e: any) {
        console.error(`  [${i}] len=${t.length} fail: ${e?.message?.slice(0, 80)}`);
      }
    }
    console.error(`  raw preview: ${JSON.stringify(s.slice(0, 300))}`);
  }
  throw new Error(
    `safeJsonParse: 所有 fallback 均失败. raw 长度=${s.length}, preview=${JSON.stringify(preview)}`
  );
}

// ============== Re-export 给上层 (兼容老 import) ==============
// llm-pool 抽出去后, 老代码可能还在 import { refreshLLMClients, getUsageSnapshot } from "@/lib/llm"
// 兼容: re-export 出去
export { refreshLLMClients, getUsageSnapshot } from "@/lib/llm-pool";
