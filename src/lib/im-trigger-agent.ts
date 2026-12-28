// AI Hunter · M4-4 飞书 IM 触发 Agent 核心 (2026-08-05 维护者拍板, M4 最后一步)
//
// 范围 (维护者 8/5 16:19 拍板, polling 模式不接 webhook):
//   老板飞书私聊发消息 → LLM 解析意图 (intent + candidate/project) → 查 db 拿 ID
//   → 路由建议 (URL + boss-cli 命令) → 推 P1 卡片给老板私聊
//   简化方案 (Phase 1): M4-4 不内嵌跑 M4-1/M4-2/M4-3 的 4 维 LLM,只生成路由建议
//     - "打招呼 王晓明" → 卡片里给 URL + boss-cli 命令
//     - "跟进 王晓明" → 卡片里给 URL + boss-cli 命令
//     - "寻 高级后端" → 卡片里给 mac wrapper 跑 boss recommend 提示
//   原因: 嵌套 4 维 LLM 耗时 + token 翻倍, Phase 1 老板手动跑 wrapper, Phase 2 再做全自动
//
// 数据流:
//   mac 端 wrapper (老板跑):
//     lark-cli im +chat-messages-list --chat-id <老板私聊>  → 拉最新 1 条老板消息
//     POST lh /api/agent/im-trigger { message, senderOpenId, chatId }
//   lh 端 (本文件):
//     callParseIntentLlm(message)  → 1 个 LLM 解析 intent + candidateName + projectKeyword
//     resolveCandidateAndProject(parsed)  → 查 db 拿 ID (兼容 select 字段 D-58 v1.5)
//     buildRouteCard(parsed, resolved)  → 飞书 P1 卡片 markdown (URL + boss-cli 命令)
//     persistImTriggerAudit(parsed, resolved)  → Communication (type=ai_im_trigger)
//
// 复用 (不修改):
//   - llm.ts: llmChat + safeJsonParse
//   - feishu-notify.ts: notifyProgress (P1 卡片)
//   - prisma User + Candidate + Project + Communication
//
// 实战铁律 (沿用 M4-1/2/3):
//   - 失败不抛, 返 ok: false + error
//   - LLM 解析失败 graceful, 返 unknown intent + 1 句话 reason
//   - 0 emoji 风格
//   - select 字段必须跟 prisma client 兼容 (D-58 v1.5)
//   - 只有 BOSS_OPEN_ID 的消息才接受 (拒绝陌生人消息, 安全)

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { prisma } from "./prisma";
import { llmChat, safeJsonParse } from "./llm";
import { notifyProgress } from "./feishu-notify";
import {
  type ImIntent,
  type ImParsedIntent,
  type ImRouteResult,
  type ImTriggerInput,
  BOSS_OPEN_ID,
  BOSS_CHAT_ID,
} from "./im-trigger-types";

// ============== 常量 ==============

const DEFAULT_MODEL = MINIMAX_MODEL;
const PARSE_LLM_TIMEOUT_MS = 45_000;
const LH_BASE_URL = "http://localhost:3000";
const LH_PUBLIC_URL = "http://203.0.113.10:3000";  // 飞书卡片用, 老板能点

// ============== 1 个 SYSTEM_PROMPT ==============

/** 飞书 IM 消息意图解析 */
const SYSTEM_PROMPT_PARSE_INTENT = `你是中国头部猎头公司的资深顾问助理,负责解析老板通过飞书私聊发来的指令,判断应该触发哪个 AI Agent。

输入: 老板发的飞书私聊消息 (1 句话, 简短, 类似微信聊天)

可选意图 (选 1 个最匹配的):
1. **source** (寻源) - 老板想找候选人, 关键词如 "寻"/"找"/"搜"/"挖" 后面跟岗位/项目关键字
   例子: "寻 高级后端 P7", "找北京前端 5 个", "搜 Go 资深工程师"
2. **greet** (打招呼) - 老板想让 AI 给某个候选人写邀约话术, 关键词如 "打招呼"/"邀约"/"约" 后面跟候选人姓名
   例子: "打招呼 王晓明", "约 李雷", "邀约 韩梅梅"
3. **followup** (跟进) - 老板想跟进某个候选人, 关键词如 "跟进"/"回复"/"再推"/"问" 后面跟候选人姓名
   例子: "跟进 王晓明", "回复 李雷", "再推 韩梅梅"
4. **unknown** (无法识别) - 不是以上三类, 或太模糊无法解析

输出 JSON 对象:
{
  "intent": "source" | "greet" | "followup" | "unknown",
  "candidateName": "候选人姓名 (greet/followup 需要, source 为 null)",
  "projectKeyword": "项目名/岗位关键字 (source 需要, greet/followup 为 null)",
  "reason": "1 句话说明怎么解析的, 引用老板原话",
  "confidence": "0-100 整数, 你对这次解析的置信度 (高置信度 ≥ 80: 关键词明确; 中置信度 60-79: 关键词模糊或缺上下文; 低置信度 < 60: 多义或无关键词, 建议人工确认)"
}

严格要求:
- 严格 JSON 对象输出, 不带 markdown 代码块
- candidateName 必须是中文姓名 (2-4 个汉字), 模糊时填 null
- projectKeyword 提取岗位/项目关键字 (如 "高级后端 P7"), source 不需要具体项目名就 null
- reason 必须引用老板原话关键词 (如 "老板说'打招呼 王晓明', 提取候选人为王晓明, 意图为 greet")
- unknown 时 candidateName 和 projectKeyword 都填 null, reason 说明为什么无法识别
- confidence 必填, 不确定时填保守值 (如 50), 不要 100 装自信
`;

// ============== 错误响应 ==============

function errParsed(
  message: string,
  t0: number,
  error: string,
  errMsg: string
): ImParsedIntent {
  return {
    ok: false,
    rawMessage: message,
    intent: "unknown",
    candidateName: null,
    candidateId: null,
    projectKeyword: null,
    projectId: null,
    tier: "P2",
    reason: errMsg,
    model: DEFAULT_MODEL,
    durationMs: Date.now() - t0,
    error,
    message: errMsg,
  };
}

function errRoute(
  intent: ImIntent,
  candidateId: string | null,
  projectId: string | null,
  error: string,
  message: string
): ImRouteResult {
  return {
    ok: false,
    intent,
    routedTo: "none",
    candidateId,
    projectId,
    agentResult: null,
    p1CardMarkdown: null,
    persistId: null,
    error,
    message,
  };
}

// ============== 工具: shell escape ==============

function shellEscape(s: string): string {
  return s.replace(/[\\"$`]/g, "\\$&").replace(/\n/g, " ");
}

// ============== 工具: 1 个 LLM 调用 ==============

async function callParseIntentLlm(message: string): Promise<{
  intent: ImIntent;
  candidateName: string | null;
  projectKeyword: string | null;
  reason: string;
  /** v0.8.50 M4 阶段三 子项 2: 意图置信度 0-100 (低置信度 < 60 建议人工确认) */
  confidence: number | null;
}> {
  const userPrompt = `老板飞书消息: "${message}"`;

  const raw = await llmChat(SYSTEM_PROMPT_PARSE_INTENT, userPrompt, {
    temperature: 0.2,
    jsonMode: true,
  });
  const parsed = safeJsonParse<{
    intent: ImIntent;
    candidateName: string | null;
    projectKeyword: string | null;
    reason: string;
    confidence?: number;
  }>(raw);

  // 校验 intent
  const validIntents: ImIntent[] = ["source", "greet", "followup", "unknown"];
  const intent: ImIntent = parsed?.intent && validIntents.includes(parsed.intent)
    ? parsed.intent
    : "unknown";

  // 4.6 步 M4 阶段三 子项 2: 意图置信度 (LLM 输出 0-100, 失败降级 0)
  let confidence: number | null = null;
  if (typeof parsed?.confidence === "number" && !Number.isNaN(parsed.confidence)) {
    confidence = Math.max(0, Math.min(100, Math.round(parsed.confidence)));
  }

  return {
    intent,
    candidateName: parsed?.candidateName?.trim() || null,
    projectKeyword: parsed?.projectKeyword?.trim() || null,
    reason: parsed?.reason || "LLM 未返解析理由",
    confidence,
  };
}

// ============== 工具: 查 db 找候选人/项目 (D-58 v1.5 兼容 select 字段) ==============

async function resolveCandidateAndProject(
  candidateName: string | null,
  projectKeyword: string | null
): Promise<{
  candidate: { id: string; name: string; currentCompany: string | null; currentPosition: string | null } | null;
  project: { id: string; title: string } | null;
}> {
  let candidate: { id: string; name: string; currentCompany: string | null; currentPosition: string | null } | null = null;
  let project: { id: string; title: string } | null = null;

  // 1. 查候选人 (按 name 模糊匹配, select 兼容字段)
  if (candidateName) {
    try {
      const candidates = await prisma.candidate.findMany({
        where: { name: { contains: candidateName } },
        select: {
          id: true,
          name: true,
          currentCompany: true,
          currentPosition: true,
        },
        take: 5,  // 取前 5 个, 老板从 P1 卡片里选
      });
      if (candidates.length > 0) {
        // 精确匹配优先
        const exact = candidates.find((c) => c.name === candidateName);
        candidate = (exact || candidates[0]) as typeof candidate;
      }
    } catch (e: any) {
      console.warn("[im-trigger-agent] candidate query failed:", e?.message);
    }
  }

  // 2. 查项目 (按 title 模糊匹配, select 兼容字段)
  if (projectKeyword) {
    try {
      const projects = await prisma.project.findMany({
        where: { title: { contains: projectKeyword } },
        select: {
          id: true,
          title: true,
        },
        take: 5,
      });
      if (projects.length > 0) {
        const exact = projects.find((p) => p.title === projectKeyword);
        project = (exact || projects[0]) as typeof project;
      }
    } catch (e: any) {
      console.warn("[im-trigger-agent] project query failed:", e?.message);
    }
  }

  return { candidate, project };
}

// ============== 工具: 拼 boss-cli 命令 + 路由 URL ==============

function buildRouteSuggestion(
  parsed: ImParsedIntent,
  candidate: { id: string; name: string; currentCompany?: string | null; currentPosition?: string | null } | null,
  project: { id: string; title: string } | null,
  matchSignals: { profileMatch: number | null; offerProbability: number | null; interviewStage: string | null; intentConfidence: number | null }
): {
  routedTo: "source-agent" | "greet-agent" | "followup-agent" | "none";
  candidateId: string | null;
  projectId: string | null;
  p1CardMarkdown: string;
  bossCliCommand: string | null;
} {
  const { intent } = parsed;
  const profileMatchLine = typeof matchSignals.profileMatch === "number"
    ? `\n**M4 阶段二画像匹配度**: A profileMatch=${matchSignals.profileMatch} 分 (≥70 高度匹配, <50 不匹配)`
    : "";
  const interviewStageLine = matchSignals.interviewStage
    ? `\n**M4 阶段二面试阶段**: B interviewStage=${matchSignals.interviewStage}`
    : "";
  const offerProbabilityLine = typeof matchSignals.offerProbability === "number"
    ? ` | B offerProbability=${(matchSignals.offerProbability * 100).toFixed(0)}% (≥60% 催面试, <30% 探索)`
    : "";
  // 4.6 步 M4 阶段三 子项 2: 意图置信度 (低置信度 < 60 时建议人工确认)
  const confidence = typeof parsed.intentConfidence === "number" ? parsed.intentConfidence : null;
  const lowConfidence = confidence !== null && confidence < 60;
  const confidenceLine = confidence !== null
    ? `\n**M4 阶段三意图置信度**: C intentConfidence=${confidence}/100${lowConfidence ? " — **低置信度, 建议人工确认** (避免误路由)" : ""}`
    : "";

  if (intent === "source") {
    // source 需要 mac 端跑 boss recommend, lh 端只能提示
    const escapedProject = project?.title ? shellEscape(project.title) : "<项目关键字>";
    const bossCliCommand = project
      ? `boss recommend --job "${escapedProject}" --natural | tee /tmp/boss-recommend.txt`
      : `boss recommend --natural | tee /tmp/boss-recommend.txt`;
    const projectHint = project ? `\n**已匹配项目**: ${project.title} (id=${project.id})` : "";
    const p1CardMarkdown = `老板, 您发的是**寻源**指令。${projectHint}${confidenceLine}

下一步 (mac 端跑):
\`\`\`
${bossCliCommand}
\`\`\`
然后 wrapper 把输出 POST 到 lh 端: \`boss-source.sh --project <projectId>\`

或者打开 lh 端手动操作: ${LH_PUBLIC_URL}/projects${project ? `/${project.id}/kanban` : ""}`;
    return {
      routedTo: "source-agent",
      candidateId: null,
      projectId: project?.id || null,
      p1CardMarkdown,
      bossCliCommand,
    };
  }

  if (intent === "greet") {
    if (!candidate) {
      const p1CardMarkdown = `老板, 您发的是**打招呼**指令, 但没找到匹配的候选人。\n\n原始消息: ${parsed.rawMessage}\n请确认候选人姓名, 或者在 lh 端手动选: ${LH_PUBLIC_URL}/candidates`;
      return {
        routedTo: "greet-agent",
        candidateId: null,
        projectId: null,
        p1CardMarkdown,
        bossCliCommand: null,
      };
    }
    const escapedName = shellEscape(candidate.name);
    const bossCliCommand = `boss-greet.sh --candidate ${candidate.id}`;
    const p1CardMarkdown = `老板, 您发的是**打招呼**指令。\n\n**已匹配候选人**: ${candidate.name} (id=${candidate.id})${project ? `\n**关联项目**: ${project.title}` : ""}${profileMatchLine}${interviewStageLine}${offerProbabilityLine}${confidenceLine}\n\n下一步:\n1. 打开编辑页 (生成 4 维 LLM + 人工编辑):\n   ${LH_PUBLIC_URL}/candidates/${candidate.id}/greet\n2. mac 端跑 wrapper (默认 dry-run):\n\`\`\`\n${bossCliCommand}\n\`\`\`\n3. 确认文案后加 \`--confirm\` 真发`;
    return {
      routedTo: "greet-agent",
      candidateId: candidate.id,
      projectId: project?.id || null,
      p1CardMarkdown,
      bossCliCommand,
    };
  }

  if (intent === "followup") {
    if (!candidate) {
      const p1CardMarkdown = `老板, 您发的是**跟进**指令, 但没找到匹配的候选人。\n\n原始消息: ${parsed.rawMessage}\n请确认候选人姓名, 或者在 lh 端手动选: ${LH_PUBLIC_URL}/candidates`;
      return {
        routedTo: "followup-agent",
        candidateId: null,
        projectId: null,
        p1CardMarkdown,
        bossCliCommand: null,
      };
    }
    const escapedName = shellEscape(candidate.name);
    const bossCliCommand = `boss-followup.sh --candidate ${candidate.id}`;
    const p1CardMarkdown = `老板, 您发的是**跟进**指令。\n\n**已匹配候选人**: ${candidate.name} (id=${candidate.id})${project ? `\n**关联项目**: ${project.title}` : ""}${profileMatchLine}${interviewStageLine}${offerProbabilityLine}${confidenceLine}\n\n下一步:\n1. 打开编辑页 (生成 4 维 LLM + 人工编辑):\n   ${LH_PUBLIC_URL}/candidates/${candidate.id}/followup\n2. mac 端跑 wrapper (默认 dry-run):\n\`\`\`\n${bossCliCommand}\n\`\`\`\n3. 确认文案后加 \`--confirm\` 真发`;
    return {
      routedTo: "followup-agent",
      candidateId: candidate.id,
      projectId: project?.id || null,
      p1CardMarkdown,
      bossCliCommand,
    };
  }

  // unknown
  const p1CardMarkdown = `老板, 这条飞书消息我没能识别出明确意图。\n\n**原始消息**: ${parsed.rawMessage}\n\n**尝试解析**: ${parsed.reason}${confidenceLine}\n\n可选指令:\n- "打招呼 <姓名>" → 触发 M4-2 AI 打招呼 + 邀约话术\n- "跟进 <姓名>" → 触发 M4-3 AI 自动跟进\n- "寻 <岗位关键字>" → 触发 M4-1 寻源 (mac 端跑 boss recommend)`;
  return {
    routedTo: "none",
    candidateId: null,
    projectId: null,
    p1CardMarkdown,
    bossCliCommand: null,
  };
}

// ============== 工具: 持久化 Communication 审计 ==============

async function persistImTriggerAudit(
  input: ImTriggerInput,
  parsed: ImParsedIntent,
  routed: {
    routedTo: "source-agent" | "greet-agent" | "followup-agent" | "none";
    candidateId: string | null;
    projectId: string | null;
    bossCliCommand: string | null;
  }
): Promise<string | null> {
  try {
    const content = JSON.stringify({
      rawMessage: input.message,
      senderOpenId: input.senderOpenId,
      chatId: input.chatId,
      source: input.source || "feishu_im",
      parsed: {
        intent: parsed.intent,
        candidateName: parsed.candidateName,
        projectKeyword: parsed.projectKeyword,
        reason: parsed.reason,
        intentConfidence: parsed.intentConfidence,  // v0.8.50 M4 阶段三 子项 2
        model: parsed.model,
        durationMs: parsed.durationMs,
      },
      routed: {
        routedTo: routed.routedTo,
        candidateId: routed.candidateId,
        projectId: routed.projectId,
        bossCliCommand: routed.bossCliCommand,
      },
    });
    const created = await prisma.communication.create({
      data: {
        candidateId: routed.candidateId,  // 路由到的候选人 (source 阶段可能 null, prisma 要求 String? 允许)
        type: "ai_im_trigger",
        subject: `M4-4 飞书 IM 触发 ${parsed.intent} → ${routed.routedTo} (${input.source || "feishu_im"})`,
        content,
        occurredAt: new Date(),
        direction: "internal",
      },
    });
    return created.id;
  } catch (e: any) {
    console.warn("[im-trigger-agent] persist failed:", e?.message);
    return null;
  }
}

// ============== 主函数: processImTrigger ==============

/**
 * 飞书 IM 触发主流程:
 *   1. 安全校验 (只接受 BOSS_OPEN_ID 的消息)
 *   2. LLM 解析意图 (1 个 LLM 调用)
 *   3. 查 db 找候选人/项目 ID
 *   4. 生成路由建议 (URL + boss-cli 命令)
 *   5. 写 Communication 审计
 *   6. 推飞书 P1 卡片
 *
 * 失败不抛, 返 ok: false + error
 */
export async function processImTrigger(input: ImTriggerInput): Promise<ImRouteResult> {
  const t0 = Date.now();

  // 1. 校验入参
  if (!input.message || !input.message.trim()) {
    return errRoute("unknown", null, null, "missing_message", "message 必填");
  }
  if (!input.senderOpenId) {
    return errRoute("unknown", null, null, "missing_senderOpenId", "senderOpenId 必填");
  }

  // 2. 安全校验: 只接受 BOSS_OPEN_ID 的消息
  if (input.senderOpenId !== BOSS_OPEN_ID) {
    console.warn(`[im-trigger-agent] 拒绝非老板消息: senderOpenId=${input.senderOpenId}`);
    return errRoute("unknown", null, null, "unauthorized", "只接受老板飞书私聊指令");
  }

  // 3. LLM 解析意图
  let parsed: ImParsedIntent;
  try {
    const llmResult = await callParseIntentLlm(input.message);
    parsed = {
      ok: true,
      rawMessage: input.message,
      intent: llmResult.intent,
      candidateName: llmResult.candidateName,
      candidateId: null,
      projectKeyword: llmResult.projectKeyword,
      projectId: null,
      tier: "P2",
      reason: llmResult.reason,
      intentConfidence: llmResult.confidence,  // v0.8.50 M4 阶段三 子项 2
      model: DEFAULT_MODEL,
      durationMs: Date.now() - t0,
    };
  } catch (e: any) {
    parsed = errParsed(
      input.message,
      t0,
      "llm_failed",
      `意图解析 LLM 失败: ${e?.message?.slice(0, 200) || String(e)}`
    );
    // 解析失败也要推 P1 卡片 (老板看到 LLM 挂掉)
    const errCard = `老板, 飞书消息意图解析失败 (LLM 挂了)。\n\n原始消息: ${input.message}\n错误: ${parsed.error}`;
    notifyProgress({
      title: "M4-4 飞书 IM 触发失败 (LLM)",
      status: "block",
      summary: `老板飞书消息 "${input.message.slice(0, 30)}..." 解析失败`,
      bullets: [parsed.error || "未知错误"],
      nextSteps: ["检查 lh 端 llm.ts 状态", "手动到 lh 端选候选人操作"],
      url: LH_PUBLIC_URL,
    }).catch(() => {});
    return {
      ok: false,
      intent: "unknown",
      routedTo: "none",
      candidateId: null,
      projectId: null,
      agentResult: null,
      p1CardMarkdown: errCard,
      persistId: null,
      error: parsed.error,
      message: parsed.message,
    };
  }

  // 4. 查 db 找候选人/项目
  const { candidate, project } = await resolveCandidateAndProject(
    parsed.candidateName,
    parsed.projectKeyword
  );
  parsed.candidateId = candidate?.id || null;
  parsed.projectId = project?.id || null;

  // 4.5 v0.8.50 M4 阶段二: 拉 3 维度匹配信号 (profileMatch + interviewStage + offerProbability)
  //     失败不抛, 返 null (跟 M4-1/M4-2/M4-3 一致)
  //     im-trigger 是路由层, 不调 LLM, 3 维度只展示给老板看 (P1 卡片 + ImRouteResult)
  const matchSignals: { profileMatch: number | null; offerProbability: number | null; interviewStage: string | null; intentConfidence: number | null } = {
    profileMatch: null,
    offerProbability: null,
    interviewStage: null,
    intentConfidence: parsed.intentConfidence ?? null,  // v0.8.50 M4 阶段三 子项 2
  };
  if (candidate) {
    try {
      const { fetchAssessmentProfileMatch, fetchInterviewStage, predictOfferProbability } = await import("./fcg-recommend");
      const { prisma: prismaDirect } = await import("./prisma");
      matchSignals.profileMatch = await fetchAssessmentProfileMatch(candidate.id, project?.id);
      matchSignals.interviewStage = await fetchInterviewStage(candidate.id, project?.id);
      // offerProbability 需 stage + assessment 5 维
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
          totalWorkYears: undefined,
          skills: undefined,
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
        stage: matchSignals.interviewStage,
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
        `[im-trigger-agent] matchSignals: ${candidate.name} profileMatch=${matchSignals.profileMatch} interviewStage=${matchSignals.interviewStage} offerProbability=${matchSignals.offerProbability} offerModel=${offerResult?.model || "n/a"}`
      );
    } catch (e: any) {
      console.warn("[im-trigger-agent] fetchAssessmentProfileMatch / fetchInterviewStage / predictOfferProbability failed:", e?.message?.slice(0, 200) || e);
    }
  }

  // 5. 生成路由建议
  const routed = buildRouteSuggestion(parsed, candidate, project, matchSignals);

  // 6. 写 Communication 审计
  const persistId = await persistImTriggerAudit(input, parsed, routed);

  // 7. 推飞书 P1 卡片 (fire-and-forget, 关键!)
  notifyProgress({
    title: `M4-4 飞书触发 ${parsed.intent} → ${candidate?.name || project?.title || "无匹配"}`,
    status: parsed.intent === "unknown" ? "block" : "done",
    summary: `老板飞书消息 "${input.message.slice(0, 50)}" 解析为 ${parsed.intent}, 路由到 ${routed.routedTo}。耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s`,
    bullets: [
      `原始消息: ${input.message}`,
      `LLM 解析: ${parsed.reason}`,
      `候选人匹配: ${candidate ? `${candidate.name} (${candidate.currentCompany || "?"} ${candidate.currentPosition || "?"})` : "无"}`,
      `项目匹配: ${project ? project.title : "无"}`,
      `路由: ${routed.routedTo}`,
      `boss-cli 命令: ${routed.bossCliCommand ? routed.bossCliCommand.slice(0, 80) + (routed.bossCliCommand.length > 80 ? "..." : "") : "无"}`,
    ],
    nextSteps: routed.candidateId
      ? [
          `打开编辑页: /candidates/${routed.candidateId}/${parsed.intent === "greet" ? "greet" : "followup"}`,
          `mac 端跑 wrapper: ${routed.bossCliCommand}`,
        ]
      : [`原始消息: ${input.message}`, parsed.reason],
    url: routed.candidateId
      ? `${LH_PUBLIC_URL}/candidates/${routed.candidateId}/${parsed.intent === "greet" ? "greet" : parsed.intent === "followup" ? "followup" : ""}`
      : LH_PUBLIC_URL,
  }).catch((e: any) => {
    console.warn("[im-trigger-agent] feishu notify failed:", e?.message);
  });

  return {
    ok: parsed.intent !== "unknown" && (routed.candidateId !== null || routed.routedTo === "source-agent"),
    intent: parsed.intent,
    routedTo: routed.routedTo,
    candidateId: routed.candidateId,
    projectId: routed.projectId,
    agentResult: {
      parsed: {
        intent: parsed.intent,
        candidateName: parsed.candidateName,
        projectKeyword: parsed.projectKeyword,
        reason: parsed.reason,
      },
      resolved: {
        candidate,
        project,
      },
      bossCliCommand: routed.bossCliCommand,
      matchSignals: {
        profileMatch: matchSignals.profileMatch,
        interviewStage: matchSignals.interviewStage,
        offerProbability: matchSignals.offerProbability,
      },
    },
    p1CardMarkdown: routed.p1CardMarkdown,
    persistId,
    profileMatch: matchSignals.profileMatch,
    offerProbability: matchSignals.offerProbability,
    intentConfidence: parsed.intentConfidence,  // v0.8.50 M4 阶段三 子项 2
  };
}
