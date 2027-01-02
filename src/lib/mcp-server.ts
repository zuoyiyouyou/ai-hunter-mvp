// AI Hunter · MCP Server v0.1 (MCP Server v0.1 — D1 #1-#10 包装 + 4 个写入工具)
// 把 AI Hunter 现有 10 个 AI 工具包装为 MCP tools,
// 让 Cursor / Claude Desktop / MiniMax Code 等 AI 客户端能直接调用
//
// 设计要点:
//   1. 10 个只读 tool 跟 D1 #1-#10 一一对应, 名称 snake_case 统一风格;
//      另有 4 个写入工具 (create_client / create_project / ingest_candidate /
//      add_candidate_to_project, 2026-12-14 补), 见文件末尾「写入工具」段
//   1b. 写入工具一律**以调用者身份**落库 (workspace / owner / createdById 取 session 用户),
//      不做 role 拦截 —— 理由见「写入工具的鉴权取舍」注释
//   2. 直接 import 现有 lib 函数 (不重复实现 LLM 调用逻辑)
//   3. DB 依赖的工具 (score/offer/recommend/post-hire) 在 tool handler 内查 prisma 后调 lib
//   4. 单例 McpServer, SSE transport 由 /api/mcp/route.ts 创建并 connect
//   5. 鉴权: admin only (调用方在 SSE 端点建连时已 requireAdmin)
//
// v0.1 决策: 用 McpServer (高阶 API) + SSEServerTransport (deprecated but 全平台兼容)
//   升级路径: 后续切到 StreamableHTTPServerTransport (单端点 + SSE streaming 模式)

import { parseJsonLoose, parseJsonSafe } from "@/lib/json-safe";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

// ============== D1 #1: JD 解析 ==============
import { parseJdTriple, type ParseJdInput } from "./jd-parser";

// ============== D1 #2: 简历解析 ==============
import {
  parseResumeFromInput,
  type ResumeParseInput,
} from "./resume-parser";

// ============== D1 #3: 智能查重 ==============
import { dedupCandidate, type DedupInput } from "./dedup";

// ============== D1 #4: 推荐理由 ==============
import { generateRecommendations } from "./recommend";
import { prisma } from "./prisma";
// ============== v0.8.50.6: 猎头 SOP 职位分析 ==============
import {
  parseJobBrief,
  isJobBriefEmpty,
  jobBriefFilledCount,
  buildProfileFromJobBrief,
  buildJdParsedFromJobBrief,
  buildProfileRawFromJobBrief,
} from "./job-brief";
import { extractJobBriefFromJd } from "./job-brief-llm";
// 2026-12-17: 面试纪要 AI 评估
import { evaluateInterview } from "./interview-evaluation-llm";
import { normalizeRound } from "./interview-evaluation";
import { parseStringList } from "./ingest-fields";
import { normalizeReviewStatus } from "./review-shared";
import { resolveProjectInitialReview } from "./review";
// 2026-12-22: 阶段/结局/入职更新 (品聘借鉴) 与发票/合同工具
import { isValidOutcome, OUTCOME_KEYS } from "./outcome";
import { applyStageSideEffects } from "./stage-side-effects";

// ============== D1 #5: 5 维评分 ==============
import {
  scoreByProfile5D,
  validateScoreInput,
  DIMENSION_NAMES,
} from "./profile-scorer";

// ============== D1 #6: Offer 决策 ==============
import { adviseOffer, OfferAdvisorError } from "./offer-advisor";

// ============== D1 #7: 面试安排 ==============
import { parseInterviewFromText } from "./interview-scheduler";

// ============== D1 #8: 入职跟进 ==============
import { generateFollowupPlan } from "./post-hire";

// ============== D1 #9: 飞书日历 ==============
import { listCalendarEvents } from "./feishu-calendar";
import { resolveCallerWorkspace } from "./workspace-guard";

// ============== D1 #10: LLM 面板 ==============
import { listLLMProviders, listLLMKeys, getUsageSnapshot } from "./llm-key-manager";

// ============== MCP Server 工厂 ==============
//
// SDK 1.29.0 限制: 单个 McpServer 实例只能 connect 一个 transport
// (stateful mode 下 strict 1:1). 所以每 session 必须新建 McpServer.
// 工具注册函数抽离, 每次 new McpServer 后调用 registerAllTools 注册 14 tool (10 只读 + 4 写入).

/**
 * MCP 调用方身份
 * 2026-12-04 (第二批-b): 由 /api/mcp/route.ts 的 requireAdmin 提供, 沿工具闭包传下去。
 *   之前工具拿不到调用方身份 ⇒ workspace 只能由【工具入参】声明 (resolveWorkspace 的入参优先级最高)
 *   ⇒ 调用方可声明任意 workspaceId 去查别人的数据。
 */
export interface McpSessionUser {
  id: string;
  role: string;
  name?: string;
}

/** 创建 McpServer 实例 + 注册 14 个 tool (10 只读 + 4 写入) */
export function createMcpServer(sessionUser?: McpSessionUser): McpServer {
  const server = new McpServer(
    {
      name: "ai-hunter",
      version: "0.7.0",
    },
    {
      capabilities: {
        tools: {},
      },
    }
  );
  registerAllTools(server, sessionUser);
  return server;
}

// ============== workspace 隔离 (2026-11-29 修交接说明 §11 P0-2) ==============
//
// 问题: 这 10 个 MCP 工具是"外部可调用"的入口 (走 /api/agent/mcp), 但工具内部**直连 prisma**,
// 绕过了 HTTP 路由那层的 workspace 隔离。原来 recommend / score_profile / offer_advisor 拿
// candidateId / projectId 直接 findUnique —— 只要知道 id, 就能读到别的 workspace 的候选人简历
// 与项目 JD。这是一个跨租户读的口子。
//
// 修法: 所有按 id 取数据的查询一律走 findFirst({ where: { id, workspaceId } })。
// workspace 来源优先级: 工具入参 > 环境变量 MCP_WORKSPACE_ID > "ws-default-001"。
//
// 错误文案统一为 "not found in workspace xxx", **不区分**"不存在"与"属于别的 workspace" ——
// 区分开等于给调用方一个探测别处数据是否存在的接口。
// 2026-12-08: 生产真实 workspace id 是 ws-demo-001, 不再写死
const DEFAULT_MCP_WORKSPACE = resolveDefaultWorkspaceIdSync();

export function resolveWorkspace(argWorkspaceId?: string | null): string {
  const w = String(argWorkspaceId || "").trim();
  return w || process.env.MCP_WORKSPACE_ID?.trim() || DEFAULT_MCP_WORKSPACE;
}

/** 按 id 取候选人, 强制带 workspace 过滤 (导出供隔离测试使用) */
export function findCandidateInWorkspace(id: string, workspaceId: string) {
  return prisma.candidate.findFirst({ where: { id, workspaceId } });
}

/** 按 id 取项目, 强制带 workspace 过滤 (导出供隔离测试使用) */
export function findProjectInWorkspace(id: string, workspaceId: string) {
  return prisma.project.findFirst({ where: { id, workspaceId } });
}

/** 按 id 取客户, 强制带 workspace 过滤 (写入工具校验 clientId 用) */
export function findClientInWorkspace(id: string, workspaceId: string) {
  return prisma.client.findFirst({ where: { id, workspaceId } });
}

// ============== 项目级可见范围 (2026-12-31 维护者口径) ==============
//
// 维护者明确的数据边界:
//   1) 候选人数据不限制 —— 全库可读, 整库查重保留 (所以这里**不接** getScopedUserIds);
//   2) 别人的项目: 只有「项目成员」才可读 / 可操作;
//   3) 面试记录跟随项目成员关系;
//   4) admin 例外 (不限)。
//
// 「项目成员」包含三种身份 —— 只看 ProjectMember 会把自己创建 / 主带的项目挡掉,
//   很多项目建的时候并没有写 ProjectMember 行:
//   ownerId === me || mainConsultantId === me || ProjectMember 存在。
export async function canAccessProject(
  sessionUser: McpSessionUser | undefined,
  projectId: string,
  workspaceId: string,
): Promise<boolean> {
  const me = sessionUser?.id;
  if (!me) return false;
  // 2026-12-31: 先确认项目确实在该 workspace, 再谈「admin 例外」。
  //   原实现 admin 直接 return true, 会跳过 workspace 校验 ⇒
  //   声明一个别的 workspace 也能「通过」项目校验（本地实测过）。
  const p = await prisma.project.findFirst({
    where: { id: projectId, workspaceId },
    select: {
      ownerId: true,
      mainConsultantId: true,
      isShared: true,
      members: { where: { userId: me }, select: { id: true }, take: 1 },
    },
  });
  if (!p) return false;
  if (sessionUser?.role === 'admin') return true;
  if (p.ownerId === me) return true;
  if (p.mainConsultantId === me) return true;
  if (p.members?.length ?? 0) return true;
  // 2026-12-31: 与网页 visibleProjectWhere 同口径 —— isShared「共享给全员」也算可见
  return !!p.isShared;
}

/** 校验不通过就抛错 (读 / 写工具同一口径; 文案不区分「不存在」与「无权限」) */
export async function assertProjectAccess(
  sessionUser: McpSessionUser | undefined,
  projectId: string,
  workspaceId: string,
): Promise<void> {
  const ok = await canAccessProject(sessionUser, projectId, workspaceId);
  if (!ok) {
    throw new Error(
      `project_access_denied: 你不是该项目成员（主顾问 / 组员），无权操作 ${projectId}`,
    );
  }
}

// ============== 写入工具的身份上下文 (2026-12-14) ==============
//
// workspace 隔离对**写入**的要求比只读更硬: 不能出现「A 工作区的调用方把数据写进 B 工作区」
// (只读泄露还能靠权限审计追, 写错租户的数据是脏数据, 事后无法区分哪些是该删的)。
//
// 为什么不直接用 resolveWorkspace(args.workspaceId) 作为写入目标:
//   那个函数的优先级是「入参 > MCP_WORKSPACE_ID > 默认 workspace」, 在只读工具里是历史约定,
//   但写入工具是新的, 沿用它等于把「写进哪个租户」交给调用方声明。
//   实测本机 .env.local 既没配 MCP_WORKSPACE_ID 也没配 DEFAULT_WORKSPACE_ID,
//   默认值会落到 FALLBACK 常量 (ws-default-001) —— 与真实调用方的 workspace 不一致时,
//   写入会静默落到一个没人看的工作区, 比报错更难排查。
//
// 所以写入目标 workspace **只由调用方身份裁定** (resolveCallerWorkspace), 入参 workspaceId
// 降级成一致性校验: 填了就必须等于调用方自己的 workspace, 否则按「not found」口径拒绝
// (不区分「不存在」与「属于别的 workspace」, 避免给它一个探测别处工作区是否存在的接口)。
//
// 调用方身份缺失时 fail-closed: 不猜默认用户, 也不猜默认 workspace。

interface McpWriteContext {
  /** 写入目标 workspace (由调用方身份裁定) */
  workspaceId: string;
  /** 落库归属人 (ownerId / createdById 记调用者) */
  userId: string;
}

async function resolveWriteContext(
  declaredWorkspaceId: string | undefined,
  sessionUser: McpSessionUser | undefined,
): Promise<McpWriteContext> {
  if (!sessionUser?.id) {
    throw new Error(
      "no_session_user: 写入工具必须由已鉴权的调用方执行 (ownerId/createdById 要记调用者)",
    );
  }
  const caller = await resolveCallerWorkspace(sessionUser.id);
  if (!caller.ok) {
    throw new Error(
      `no_session_user: 无法确定调用方工作空间 (${caller.reason}), 拒绝写入`,
    );
  }
  // 「填了就必须等于调用方 workspace」—— 空串也算填了。
  //   库里有 id="" 的测试 workspace (ws guard 用), 若把空串当"未填"放过,
  //   声明空 workspace 就会静默写进调用方 workspace, 这种"看起来成功"的错最难查。
  const hasDeclared = declaredWorkspaceId !== undefined && declaredWorkspaceId !== null;
  const declared = hasDeclared ? String(declaredWorkspaceId).trim() : "";
  if (hasDeclared && declared !== caller.workspaceId) {
    throw new Error(
      `workspace not found in workspace ${caller.workspaceId}: ${declared || "(empty)"}`,
    );
  }
  return { workspaceId: caller.workspaceId, userId: sessionUser.id };
}

/** MCP 工具统一的 JSON 文本返回 */
function jsonResult(payload: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(payload, null, 2),
      },
    ],
  };
}

// ============== 工具注册 ==============

/**
 * 给一个 McpServer 实例注册全部 10 个 AI Hunter tool
 * 每次 new McpServer 后调用一次 (per-session 隔离)
 */
function registerAllTools(server: McpServer, sessionUser?: McpSessionUser) {
  // 2026-12-31 角色白名单: 按调用方角色只注册有权使用的工具
  //   admin -> 全部 20 个; leader -> 14 个业务工具; 其它角色 -> 空 (端点层也会拦)
  const allow = allowedToolNamesForRole(sessionUser?.role)
  const tool: any = allow
    ? (name: string, ...rest: any[]) => {
        if (!allow.has(name)) return undefined
        return (server.tool as any)(name, ...rest)
      }
    : (server.tool as any).bind(server)

// ---------- D1 #1: parse_jd ----------
tool(
  "parse_jd",
  "解析 JD 文本,返回 3 合 1 结果(项目元数据 + 人才画像 + 搜索关键词) + 猎头 SOP 职位分析草稿 jobBrief。来源: AI Hunter 工具 #1 (POST /api/jd/parse) + POST /api/projects/extract-brief",
  {
    jdText: z.string().min(10).max(8000).describe("JD 完整文本 (10-8000 字)"),
    clientName: z.string().optional().describe("客户名 (可选, 用于生成项目标题)"),
    profileRaw: z.string().optional().describe("人才画像自然语言描述 (与 profilePresetId 互斥)"),
    profilePresetId: z
      .enum([
        "preset-arch-p7",
        "preset-backend-p6",
        "preset-frontend-p5",
        "preset-pm-senior",
        "preset-ux-designer",
        "preset-bd-sales",
        "preset-fresh-grad",
        "preset-mgmt-trainee",
        "preset-ops-manager",
      ])
      .optional()
      .describe("9 预设人才画像 ID 之一 (与 profileRaw 互斥)"),
    includeJobBrief: z
      .boolean()
      .optional()
      .describe("是否顺带提取猎头 SOP 职位分析草稿 jobBrief (默认 true; 会多一次模型调用, 约 +20~50 秒)"),
  },
  async (args) => {
    const input: ParseJdInput = {
      jdText: args.jdText,
      clientName: args.clientName,
      profileRaw: args.profileRaw,
      profilePresetId: args.profilePresetId,
    };
    // v0.8.50.6: 职位分析草稿与 3 合 1 并行提取 (只依赖 jdText); 提取失败不拖垮 parse_jd
    const wantBrief = args.includeJobBrief !== false;
    const [tripleRes, briefRes] = await Promise.allSettled([
      parseJdTriple(input),
      wantBrief
        ? extractJobBriefFromJd({ jdText: args.jdText, clientName: args.clientName })
        : Promise.resolve(null),
    ]);
    if (tripleRes.status === "rejected") throw tripleRes.reason;
    const result = tripleRes.value;
    const brief = briefRes.status === "fulfilled" ? briefRes.value : null;
    const briefError =
      briefRes.status === "rejected"
        ? String((briefRes.reason as any)?.message || briefRes.reason).slice(0, 200)
        : undefined;
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              project: result.project,
              profile: result.profile,
              searchKeywords: result.searchKeywords,
              jobProfile: result.jobProfile,
              jobBrief: brief,
              jobBriefFilled: brief ? jobBriefFilledCount(brief) : 0,
              ...(briefError ? { jobBriefError: briefError } : {}),
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// ---------- D1 #2: parse_resume ----------
tool(
  "parse_resume",
  "解析候选人简历,返回 30 字段结构化数据 (基础/职业/期望/JSON 字段/评估/原始)。来源: AI Hunter 工具 #2 (POST /api/resume/parse)",
  {
    source: z
      .enum(["manual", "platform", "html"])
      .default("manual")
      .describe("简历来源类型 (pdf/docx 需 base64, 这里仅支持文本/manual/platform/html)"),
    content: z.string().min(5).describe("简历文本内容 (≥ 5 字)"),
    sourceUrl: z.string().optional().describe("简历来源 URL (LinkedIn/Boss/个人站)"),
  },
  async (args) => {
    const input: ResumeParseInput = {
      source: args.source,
      content: args.content,
      sourceUrl: args.sourceUrl,
    };
    const result = await parseResumeFromInput(input);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ---------- D1 #3: check_duplicate ----------
tool(
  "check_duplicate",
  "在已驻候选人库查重(精确 name+phone / name+company / LLM 履历段三维)。来源: AI Hunter 工具 #3 (POST /api/extension/check-duplicate)",
  {
    name: z.string().min(1).describe("候选人姓名 (必填)"),
    phone: z.string().optional().describe("手机号 (用于精确匹配)"),
    email: z.string().optional().describe("邮箱 (用于精确匹配)"),
    currentCompany: z.string().optional().describe("当前公司 (用于公司匹配)"),
    currentPosition: z.string().optional().describe("当前职位 (用于上下文)"),
    workExperiences: z
      .array(
        z.object({
          company: z.string(),
          title: z.string().optional(),
          start: z.string().optional(),
          end: z.string().optional(),
          description: z.string().optional(),
        })
      )
      .optional()
      .describe("工作履历 (用于 LLM 模糊匹配, 提升精度)"),
  },
  async (args) => {
    const input: DedupInput = {
      name: args.name,
      phone: args.phone,
      email: args.email,
      currentCompany: args.currentCompany,
      currentPosition: args.currentPosition,
      workExperiences: args.workExperiences,
    };
    // 2026-12-04 (第二批-b): workspace 由服务端按【调用方身份】裁定, 不再由入参/默认值决定。
    //   原实现 dedupCandidate(input) 不传 opts ⇒ dedup.ts 里 workspaceId 的条件展开失效 ⇒ 全库扫,
    //   会把别的 workspace 的候选人姓名/手机/邮箱原样吐给调用方。
    //   fail-closed: 拿不到调用方 workspace 就拒绝, 不猜默认 workspace。
    const callerWs = sessionUser ? await resolveCallerWorkspace(sessionUser.id) : null;
    if (!callerWs?.ok) {
      throw new Error(
        `无法确定调用方工作空间 (${callerWs?.reason || "no_session_user"}), 拒绝查重`,
      );
    }
    const result = await dedupCandidate(input, { workspaceId: callerWs.workspaceId });
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ---------- D1 #4: recommend ----------
tool(
  "recommend",
  "根据候选人和项目 ID,按客户关注维度生成推荐理由(每维有 evidence 简历原文引用 + confidence)。来源: AI Hunter 工具 #4 (POST /api/recommend)",
  {
    candidateId: z.string().min(1).describe("候选人 ID (Candidate.id)"),
    projectId: z.string().min(1).describe("项目 ID (Project.id)"),
    dimensions: z
      .array(z.string().min(1).max(50))
      .min(1)
      .max(10)
      .describe("客户关注的推荐维度 (1-10 个, 如 ['创业经历','技术深度','管理规模'])"),
    tone: z.enum(["formal", "casual"]).default("formal").describe("语气 (formal/casual, 默认 formal)"),
    language: z.enum(["zh", "en"]).default("zh").describe("语言 (zh/en, 默认 zh)"),
  },
  async (args) => {
    // 2026-12-31: 推荐理由要读项目 JD / 职位分析 ⇒ 先校验项目成员身份
    await assertProjectAccess(sessionUser, args.projectId, resolveWorkspace((args as any).workspaceId));
    const result = await generateRecommendations({
      candidateId: args.candidateId,
      projectId: args.projectId,
      dimensions: args.dimensions,
      tone: args.tone,
      language: args.language,
    }, sessionUser);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ---------- D1 #5: score_profile ----------
tool(
  "score_profile",
  "给候选人评分(5 维: skillMatch/experienceMatch/techDepth/education/potential),返综合分 + 推荐级别 + 红绿黄信号 + 硬性条件逐条判定(hardChecks, 任一不满足会强制降级)。来源: AI Hunter 工具 #5 (POST /api/score/profile)",
  {
    candidateId: z.string().min(1).describe("候选人 ID"),
    projectId: z.string().min(1).describe("项目 ID"),
    workspaceId: z.string().optional().describe("workspace ID (不填取 MCP_WORKSPACE_ID 环境变量)"),
  },
  async (args) => {
    // 查 DB (复用 src/app/api/score/profile/route.ts 的 DB 模式)
    const ws = resolveWorkspace((args as any).workspaceId);
    const [candidate, project] = await Promise.all([
      findCandidateInWorkspace(args.candidateId, ws),
      findProjectInWorkspace(args.projectId, ws),
    ]);
    if (!candidate) {
      throw new Error(`candidate not found in workspace ${ws}: ${args.candidateId}`);
    }
    if (!project) {
      throw new Error(`project not found in workspace ${ws}: ${args.projectId}`);
    }
    // 2026-12-31: 项目可见范围 —— 候选人/查重不限制; 别人的项目要求是成员
    await assertProjectAccess(sessionUser, args.projectId, ws);

    // decode 30 字段
    const candidateForScore = {
      id: candidate.id,
      name: candidate.name,
      currentCompany: candidate.currentCompany,
      currentPosition: candidate.currentPosition,
      currentLevel: candidate.currentLevel,
      totalWorkYears: candidate.totalWorkYears,
      expectedSalary: candidate.expectedSalary,
      age: candidate.age,
      gender: candidate.gender,
      location: candidate.location,
      skills: parseStringList(candidate.skills),
      workExperiences: parseJsonSafe(candidate.workExperiences, []),
      education: parseJsonSafe(candidate.education, []),
      projectExperiences: parseJsonSafe(candidate.projectExperiences, []),
      managementExp: parseJsonSafe(candidate.managementExp, null),
      industryExp: parseStringList(candidate.industryExp),
      businessFocus: parseStringList(candidate.businessFocus),
      companyTierHistory: parseStringList(candidate.companyTierHistory),
      softSkillsSignals: parseStringList(candidate.softSkillsSignals),
      potentialSignals: parseStringList(candidate.potentialSignals),
      redFlagSignals: parseStringList(candidate.redFlagSignals),
      rawResumeText: candidate.rawResumeText,
    };
    const projectForScore = {
      id: project.id,
      title: project.title,
      jdText: project.jdText,
      jdParsed: parseJsonSafe(project.jdParsed, null),
      profile: parseJsonSafe(project.profile, null),
      profileRaw: project.profileRaw,
      budget: project.budget,
      // v0.8.50.6: 与 /api/score/profile 的 projectToScore 对齐 —— SOP 职位分析 + 项目基础信息
      //   原来这里没传 jobBrief ⇒ MCP 评分看不到硬性条件, 与网页端分数不一致
      jobBrief:
        typeof (project as any).jobBrief === "string"
          ? parseJsonSafe((project as any).jobBrief, null)
          : (project as any).jobBrief ?? null,
      industry: project.industry ?? null,
      jobFunction: project.jobFunction ?? null,
      city: project.city ?? null,
      salaryMin: project.salaryMin ?? null,
      salaryMax: project.salaryMax ?? null,
      highlight: project.highlight ?? null,
    };

    // 决定 dimensions: 优先 project.profile.dimensions → 兜底 5 维平均
    let dimensions: any[] = [];
    if (
      projectForScore.profile &&
      Array.isArray(projectForScore.profile.dimensions) &&
      projectForScore.profile.dimensions.length > 0
    ) {
      dimensions = projectForScore.profile.dimensions;
    } else {
      dimensions = DIMENSION_NAMES.map((n) => ({
        name: n,
        weight: 0.2,
        required: n === "skillMatch" || n === "experienceMatch",
        description: `默认 ${n} 维度`,
        keywords: [],
      }));
    }

    const validated = validateScoreInput({
      candidateId: args.candidateId,
      projectId: args.projectId,
      dimensions,
      candidate: candidateForScore,
      project: projectForScore,
    });
    const result = await scoreByProfile5D(validated, sessionUser);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ---------- D1 #6: offer_advisor ----------
tool(
  "offer_advisor",
  "Offer 决策辅助,返薪酬 gap/5 个 offer 锚点矩阵/入职概率/议价策略。来源: AI Hunter 工具 #6 (POST /api/offer/advisor)",
  {
    candidateId: z.string().min(1).describe("候选人 ID (必须有 expectedSalary)"),
    projectId: z.string().min(1).describe("项目 ID (必须有 budget)"),
    workspaceId: z.string().optional().describe("workspace ID (不填取 MCP_WORKSPACE_ID 环境变量)"),
    otherOffers: z
      .array(
        z.object({
          company: z.string(),
          position: z.string(),
          baseSalary: z.number().describe("月薪 (元)"),
          totalComp: z.number().optional().describe("年包 (元, 可选)"),
          equity: z.string().optional(),
          startDate: z.string().optional(),
          status: z.enum(["negotiating", "verbal", "signed"]),
        })
      )
      .default([])
      .describe("候选人其他在手 offer (影响 joinProbability)"),
    clientContext: z
      .string()
      .max(500)
      .nullable()
      .optional()
      .describe("客户特殊考虑 (如 '急需 4 月到岗')"),
  },
  async (args) => {
    // 查 DB
    const ws = resolveWorkspace((args as any).workspaceId);
    const [candidate, project] = await Promise.all([
      findCandidateInWorkspace(args.candidateId, ws),
      findProjectInWorkspace(args.projectId, ws),
    ]);
    if (!candidate) {
      throw new Error(`candidate not found in workspace ${ws}: ${args.candidateId}`);
    }
    if (!project) {
      throw new Error(`project not found in workspace ${ws}: ${args.projectId}`);
    }
    // 2026-12-31: 项目可见范围 —— 候选人/查重不限制; 别人的项目要求是成员
    await assertProjectAccess(sessionUser, args.projectId, ws);


    const candidateForAdvisor = {
      id: candidate.id,
      name: candidate.name,
      expectedSalary: candidate.expectedSalary,
      currentLevel: candidate.currentLevel,
      currentCompany: candidate.currentCompany,
      totalWorkYears: candidate.totalWorkYears,
      currentPosition: candidate.currentPosition,
      skills: parseStringList(candidate.skills),
    };
    const projectForAdvisor = {
      id: project.id,
      title: project.title,
      budget: project.budget,
      jdParsed: parseJsonLoose(project.jdParsed),
    };

    try {
      const advice = await adviseOffer({
        candidateId: args.candidateId,
        projectId: args.projectId,
        otherOffers: args.otherOffers || [],
        clientContext: args.clientContext ?? null,
        candidate: candidateForAdvisor,
        project: projectForAdvisor,
      }, sessionUser);
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(advice, null, 2),
          },
        ],
      };
    } catch (e) {
      if (e instanceof OfferAdvisorError) {
        throw new Error(`${e.code}: ${e.message}`);
      }
      throw e;
    }
  }
);

// ---------- D1 #7: schedule_interview ----------
tool(
  "schedule_interview",
  "自然语言解析 + 安排面试(自动提取候选人/项目/时间/形式),可落库到 Communication 表。来源: AI Hunter 工具 #7 (POST /api/interview/schedule)",
  {
    text: z
      .string()
      .min(1)
      .max(2000)
      .describe("自然语言描述, 如 '明天下午 3 点产品经理张三十方会议一面 60 分钟'"),
    defaultCandidateId: z.string().optional().describe("默认候选人 ID (候选人详情页自动带入)"),
    defaultProjectId: z.string().optional().describe("默认项目 ID (项目详情页自动带入)"),
    workspaceId: z.string().optional().describe("workspace ID (跨表查询; 不填取 MCP_WORKSPACE_ID)"),
  },
  async (args) => {
    // projectId 可选: 传了才校验 (给还没进项目的人安排面试属于正常用法)
    if (args.defaultProjectId) {
      await assertProjectAccess(
        sessionUser,
        args.defaultProjectId,
        resolveWorkspace(args.workspaceId),
      );
    }
    const result = await parseInterviewFromText({
      rawText: args.text,
      defaultCandidateId: args.defaultCandidateId,
      defaultProjectId: args.defaultProjectId,
      workspaceId: resolveWorkspace(args.workspaceId),
    }, sessionUser);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ---------- D1 #8: plan_post_hire ----------
tool(
  "plan_post_hire",
  "入职跟进计划(月度 followup 话题 + 风险等级 + 升级触发器),可落库 Communication 表。来源: AI Hunter 工具 #8 (POST /api/post-hire/plan)",
  {
    candidateId: z.string().min(1).describe("候选人 ID"),
    projectId: z.string().min(1).describe("项目 ID"),
    hireDate: z.string().optional().describe("入职日期 ISO 8601 (默认今天)"),
    contractMonths: z.number().int().min(1).max(12).default(3).describe("保证期月数 (1-12, 默认 3)"),
    workspaceId: z.string().optional().describe("workspace ID (不填取 MCP_WORKSPACE_ID)"),
  },
  async (args) => {
    // 2026-12-31: 入职计划读项目信息 ⇒ 校验项目成员身份
    await assertProjectAccess(sessionUser, args.projectId, resolveWorkspace(args.workspaceId));
    const plan = await generateFollowupPlan({
      candidateId: args.candidateId,
      projectId: args.projectId,
      hireDate: args.hireDate,
      contractMonths: args.contractMonths,
      workspaceId: resolveWorkspace(args.workspaceId),
    }, sessionUser);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(plan, null, 2),
        },
      ],
    };
  }
);

// ---------- D1 #9: search_calendar ----------
tool(
  "search_calendar",
  "查飞书日历事件(支持时间区间 + 关键词 + 指定 calendarId)。来源: AI Hunter 工具 #9 (基于 lark-cli calendar +search-event)",
  {
    startTime: z.string().describe("开始时间 ISO 8601, 如 '2025-01-01T00:00:00+08:00'"),
    endTime: z.string().describe("结束时间 ISO 8601"),
    query: z.string().optional().describe("搜索关键词 (可选)"),
    calendarId: z.string().optional().describe("日历 ID (可选, 默认 primary)"),
    pageSize: z.number().int().min(1).max(200).optional().describe("返回事件数上限"),
  },
  async (args) => {
    const result = await listCalendarEvents({
      start: args.startTime,
      end: args.endTime,
      query: args.query,
      calendarId: args.calendarId,
      pageSize: args.pageSize,
    });
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }
);

// ---------- D1 #10: get_llm_config ----------
tool(
  "get_llm_config",
  "查 LLM 配置(provider/model/key 状态 + 用量快照),不返明文 key。来源: AI Hunter 工具 #10 (GET /api/admin/llm/keys)",
  {
    includeInactive: z
      .boolean()
      .default(false)
      .describe("是否包含已禁用 key (默认 false)"),
  },
  async (args) => {
    // 并行查 providers + keys + usage
    const [providers, keys, usage] = await Promise.all([
      listLLMProviders({ includeInactive: args.includeInactive }),
      listLLMKeys({ includeInactive: args.includeInactive }),
      getUsageSnapshot(),
    ]);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify(
            {
              providers: providers.map((p) => ({
                id: p.id,
                name: p.name,
                displayName: p.displayName,
                apiFormat: p.apiFormat,
                isActive: p.isActive,
                models: p.models?.map((m) => ({
                  id: m.id,
                  name: m.name,
                  displayName: m.displayName,
                  isActive: m.isActive,
                  keys: m.keys?.map((k) => ({
                    id: k.id,
                    role: k.role,
                    priority: k.priority,
                    keyHint: k.keyHint,
                    isActive: k.isActive,
                    isDead: k.isDead,
                    deadReason: k.deadReason,
                    quotaMonthlyTokens: k.quotaMonthlyTokens,
                    usedTokens: k.usedTokens,
                    lastUsedAt: k.lastUsedAt,
                    lastErrorAt: k.lastErrorAt,
                  })),
                })),
              })),
              keys: keys.map((k: any) => ({
                id: k.id,
                modelId: k.modelId,
                role: k.role,
                priority: k.priority,
                keyHint: k.keyHint,
                isActive: k.isActive,
                isDead: k.isDead,
              })),
              usage,
            },
            null,
            2
          ),
        },
      ],
    };
  }
);

// ============== 写入工具 (2026-12-14 补) ==============
//
// 背景: 上面 10 个工具全是解析/评分/计划类, 外部 Agent 接进来之后
//   「建客户、建项目、录候选人、把人加进项目」四件事仍只能开 Web UI 点。
//   本段补 4 个写入工具, 不改动上面 10 个工具的行为。
//
// ============== 写入工具的鉴权取舍 (已拍板, 不要再按「admin 不录业务数据」改回去) ==============
//
// 系统有条规矩: admin / finance 不录业务数据 (只能看)。
// 但 /api/mcp 端点本身是 admin-only —— 如果写入工具也遵守那条规矩, 就变成死锁:
//   只有 admin 连得上 MCP, 而 admin 又不许写 ⇒ 这 4 个工具永远不可用。
//
// 所以这里**不做 role 拦截**, 改为「以调用者身份写入」:
//   workspaceId / ownerId / createdById 全部记成 McpSessionUser (端点 requireAdmin 提供的
//   会话用户), 审计上能追到具体是谁写的。谁连上 MCP 谁就是业务数据的录入人。
//
// workspace 隔离仍然硬保证 (见 resolveWriteContext): 目标 workspace 只由调用方身份裁定,
//   入参 workspaceId 只做一致性校验; 按 id 查对象一律带 workspaceId,
//   错误统一 "not found in workspace xxx", 不区分「不存在」与「属于别的 workspace」。

// ---------- 写入 #1: create_client ----------
tool(
  "create_client",
  "建客户: 写 Client 表(health 默认 GOOD, tag 默认 PS)。以调用者身份写入, 落在调用者所在 workspace。",
  {
    name: z.string().min(1).max(120).describe("客户名称 (必填)"),
    tag: z
      .enum(["PS", "KA", "KA2", "FS"])
      .default("PS")
      .describe("客户标签 (PS/KA/KA2/FS, 默认 PS)"),
    industry: z.string().max(80).optional().describe("行业"),
    size: z.string().max(80).optional().describe("团队/公司规模"),
    funding: z.string().max(80).optional().describe("融资阶段"),
    keyContact: z.string().max(120).optional().describe("关键对接人"),
    revenue: z.string().max(80).optional().describe("营收规模"),
    workspaceId: z
      .string()
      .min(1)
      .optional()
      .describe("workspace ID (可选; 只能填调用方自己的, 服务端以调用者身份为准; 空串不接受)"),
  },
  async (args) => {
    const ctx = await resolveWriteContext(args.workspaceId, sessionUser);
    // health 不显式传: schema 里就是 @default("GOOD"), 传常量等于把默认值复制两份
    const created = await prisma.client.create({
      data: {
        workspace: { connect: { id: ctx.workspaceId } },
        name: args.name.trim(),
        tag: args.tag,
        industry: args.industry,
        size: args.size,
        funding: args.funding,
        keyContact: args.keyContact,
        revenue: args.revenue,
      },
    });
    return jsonResult({ ok: true, id: created.id, name: created.name, tag: created.tag });
  }
);

// ---------- 写入 #2: create_project ----------
tool(
  "create_project",
  "建项目: 写 Project 表(ownerId 记调用者, stage 用库默认 sourced)。可带猎头 SOP 职位分析 jobBrief —— 非空时自动合成岗位画像 profile / jdParsed。以调用者身份写入, 落在调用者所在 workspace。",
  {
    title: z.string().min(1).max(200).describe("项目标题 (必填)"),
    clientId: z
      .string()
      .optional()
      .describe("客户 ID (可选; 必须是同一 workspace 的 Client)"),
    jdText: z.string().max(8000).optional().describe("JD 原文"),
    jobFunction: z.string().max(80).optional().describe("职能"),
    industry: z.string().max(80).optional().describe("行业"),
    city: z.string().max(80).optional().describe("工作城市"),
    salaryMin: z.number().min(0).optional().describe("薪资下限 (万元)"),
    salaryMax: z.number().min(0).optional().describe("薪资上限 (万元)"),
    dateNeeded: z
      .string()
      .optional()
      .describe("预计到岗日期 (ISO 日期, 如 2026-01-15; 可选)"),
    jobBrief: z
      .union([z.string(), z.record(z.string(), z.unknown())])
      .optional()
      .describe(
        "猎头 SOP 职位分析 (对象或 JSON 字符串; 字段见 parse_jd 返回的 jobBrief)。非空时服务端据此确定性重算 profile / jdParsed"
      ),
    workspaceId: z
      .string()
      .min(1)
      .optional()
      .describe("workspace ID (可选; 只能填调用方自己的, 服务端以调用者身份为准; 空串不接受)"),
  },
  async (args) => {
    const ctx = await resolveWriteContext(args.workspaceId, sessionUser);

    // clientId 给了就必须是同一 workspace 的客户 (跨租户挂项目 = 数据串味)
    if (args.clientId) {
      const client = await findClientInWorkspace(args.clientId, ctx.workspaceId);
      if (!client) {
        throw new Error(
          `client not found in workspace ${ctx.workspaceId}: ${args.clientId}`,
        );
      }
    }

    // v0.8.50.6: 猎头 SOP 职位分析 —— 与 /api/advisor/projects POST 同口径, 非空时确定性合成 profile/jdParsed
    const brief = args.jobBrief !== undefined ? parseJobBrief(args.jobBrief) : null;
    const hasBrief = !!brief && !isJobBriefEmpty(brief);
    const briefMeta = {
      title: args.title.trim(),
      city: args.city || null,
      industry: args.industry || null,
      salaryMin: typeof args.salaryMin === "number" ? args.salaryMin : null,
      salaryMax: typeof args.salaryMax === "number" ? args.salaryMax : null,
      jdText: args.jdText || null,
    };

    // 2026-12-22 品聘借鉴: 预计到岗日期 (可选)
    let dateNeeded: Date | undefined;
    if (args.dateNeeded) {
      const dn = new Date(args.dateNeeded);
      if (Number.isNaN(dn.getTime())) {
        throw new Error(`dateNeeded 不是合法日期: ${args.dateNeeded}`);
      }
      dateNeeded = dn;
    }

    // stage 不显式传: Project.stage @default("sourced"), 由库决定
    // 2026-12-15: 项目职位审核初始状态 (leader/boss/admin 或无直属上级免审; 否则 pending)
    const initialReview = await resolveProjectInitialReview(ctx.userId);
    const created = await prisma.project.create({
      data: {
        workspace: { connect: { id: ctx.workspaceId } },
        owner: { connect: { id: ctx.userId } },
        // 关系字段只能走 connect, 不能同时写 clientId 标量 (prisma checked/unchecked 输入二选一)
        client: args.clientId ? { connect: { id: args.clientId } } : undefined,
        title: args.title.trim(),
        jdText: args.jdText,
        jobFunction: args.jobFunction,
        industry: args.industry,
        city: args.city,
        salaryMin: args.salaryMin,
        salaryMax: args.salaryMax,
        dateNeeded,
        ...(hasBrief
          ? {
              jobBrief: JSON.stringify(brief),
              profile: JSON.stringify(buildProfileFromJobBrief(briefMeta, brief!)),
              jdParsed: JSON.stringify(buildJdParsedFromJobBrief(briefMeta, brief!)),
              profileRaw: buildProfileRawFromJobBrief(briefMeta, brief!),
            }
          : {}),
        ...initialReview,
      },
    });
    return jsonResult({
      ok: true,
      id: created.id,
      title: created.title,
      clientId: created.clientId,
      stage: created.stage,
      dateNeeded: created.dateNeeded ? created.dateNeeded.toISOString() : null,
      reviewStatus: created.reviewStatus,
      jobBriefFilled: hasBrief ? jobBriefFilledCount(brief!) : 0,
      profileRecalculated: hasBrief,
    });
  }
);

// ---------- 写入 #3: ingest_candidate ----------
tool(
  "ingest_candidate",
  "录候选人: 先按 check_duplicate 的同一套逻辑在调用方 workspace 内查重, 命中则返回 duplicate 不写库; 未命中才建 Candidate(ownerId 记调用者)。以调用者身份写入。",
  {
    name: z.string().min(1).max(80).describe("候选人姓名 (必填)"),
    phone: z.string().max(40).optional().describe("手机号 (查重维度之一)"),
    email: z.string().max(120).optional().describe("邮箱 (查重维度之一)"),
    currentCompany: z.string().max(120).optional().describe("当前公司 (查重维度之一)"),
    currentPosition: z.string().max(120).optional().describe("当前职位"),
    totalWorkYears: z.number().min(0).max(60).optional().describe("总工作年限 (年)"),
    skills: z.array(z.string().min(1)).optional().describe("技能列表 (存为逗号分隔)"),
    rawResumeText: z.string().max(20000).optional().describe("简历原文 (保留溯源)"),
    candidateType: z
      .enum(["resume", "cc", "talent"])
      .optional()
      .describe("人才类型: resume 简历候选人 / cc 无简历候选人 / talent 优质人才 (默认 resume)"),
    workspaceId: z
      .string()
      .min(1)
      .optional()
      .describe("workspace ID (可选; 只能填调用方自己的, 服务端以调用者身份为准; 空串不接受)"),
  },
  async (args) => {
    const ctx = await resolveWriteContext(args.workspaceId, sessionUser);

    // 查重: 复用 check_duplicate 背后的 dedupCandidate (不要另写一套匹配逻辑)
    //   workspace 必传, 否则 dedup.ts 里 workspaceId 条件展开失效 ⇒ 全库扫。
    const dedupInput: DedupInput = {
      name: args.name,
      phone: args.phone,
      email: args.email,
      currentCompany: args.currentCompany,
      currentPosition: args.currentPosition,
    };
    // 没电话也没邮箱时跳过 LLM 履历模糊匹配 (同名不同人误报高, 且每个候选一次 LLM 调用)
    const hasContact = Boolean(args.phone?.trim() || args.email?.trim());
    const dedup = await dedupCandidate(dedupInput, {
      workspaceId: ctx.workspaceId,
      ...(hasContact ? {} : { skipFuzzy: true }),
    });

    // 命中重复不自动合并: 合并会丢信息且不可逆, 让调用方/顾问决定 merge 还是新建
    if (dedup.isDuplicate) {
      return jsonResult({
        ok: false,
        duplicate: true,
        confidence: dedup.confidence,
        message:
          `已存在疑似同一人 (置信度 ${dedup.confidence.toFixed(2)}), 未写库。` +
          `请人工确认是合并到现有档案还是按新人新建。`,
        matched: dedup.matches.map((m) => ({
          candidateId: m.candidateId,
          name: m.name,
          matchFields: m.matchFields,
          confidence: m.confidence,
        })),
      });
    }

    // Candidate 有 8 个 NOT NULL 字符串字段 + workspace/owner 两个外键, 必须全部给值
    // (关系字段只能 connect, 见 src/lib/candidate-importer.ts 同名注释)
    const created = await prisma.candidate.create({
      data: {
        workspace: { connect: { id: ctx.workspaceId } },
        owner: { connect: { id: ctx.userId } },
        name: args.name.trim(),
        phone: args.phone,
        email: args.email,
        currentCompany: args.currentCompany,
        currentPosition: args.currentPosition,
        totalWorkYears: args.totalWorkYears,
        skills: (args.skills || []).join(","),
        languages: "",
        certifications: "",
        industryExp: "",
        companyTierHistory: "",
        businessFocus: "",
        softSkillsSignals: "",
        potentialSignals: "",
        redFlagSignals: "",
        rawResumeText: args.rawResumeText,
        candidateType: args.candidateType || "resume",
      },
    });
    return jsonResult({
      ok: true,
      id: created.id,
      name: created.name,
      workspaceId: created.workspaceId,
      ownerId: created.ownerId,
      candidateType: created.candidateType,
    });
  }
);

// ---------- 写入 #4: add_candidate_to_project ----------
tool(
  "add_candidate_to_project",
  "把候选人加进项目: 写 ProjectCandidate(stage 用库默认 sourced)。已有关联返回 already_in_project, 候选人被有效 Offer 锁定时返回 candidate_in_offer。以调用者身份写入。",
  {
    projectId: z.string().min(1).describe("项目 ID (必须是同一 workspace 的 Project)"),
    candidateId: z.string().min(1).describe("候选人 ID (必须是同一 workspace 的 Candidate)"),
    workspaceId: z
      .string()
      .min(1)
      .optional()
      .describe("workspace ID (可选; 只能填调用方自己的, 服务端以调用者身份为准; 空串不接受)"),
  },
  async (args) => {
    const ctx = await resolveWriteContext(args.workspaceId, sessionUser);

    const [project, candidate] = await Promise.all([
      findProjectInWorkspace(args.projectId, ctx.workspaceId),
      findCandidateInWorkspace(args.candidateId, ctx.workspaceId),
    ]);
    if (!project) {
      throw new Error(
        `project not found in workspace ${ctx.workspaceId}: ${args.projectId}`,
      );
    }
    await assertProjectAccess(sessionUser, args.projectId, ctx.workspaceId);
    if (!candidate) {
      throw new Error(
        `candidate not found in workspace ${ctx.workspaceId}: ${args.candidateId}`,
      );
    }

    // 2026-12-15: 项目职位未通过审核时返回失败结果 (不抛异常, 与该工具已有风格一致)
    if (normalizeReviewStatus((project as any).reviewStatus) !== "approved") {
      return jsonResult({
        ok: false,
        error: "project_not_approved",
        message: `项目「${project.title}」尚未通过审核，审核通过后才能继续操作`,
      });
    }

    // Offer 状态人才锁定 (与 /api/projects/[id]/candidates 的既有判断一致:
    // draft/issued/accepted 视为锁定, 需先关闭 Offer)
    const activeOffer = await prisma.offer.findFirst({
      where: {
        candidateId: args.candidateId,
        workspaceId: ctx.workspaceId,
        status: { in: ["draft", "issued", "accepted"] },
      },
    });
    if (activeOffer) {
      return jsonResult({
        ok: false,
        error: "candidate_in_offer",
        message:
          `候选人「${candidate.name}」已处于 Offer 阶段 (状态: ${activeOffer.status}),` +
          `无法加入新项目。需要先关闭该 Offer 才能加入。`,
        offerId: activeOffer.id,
        offerStatus: activeOffer.status,
        offerProjectId: activeOffer.projectId,
      });
    }

    // 已存在关联: 返回 already_in_project, 不报错 (重复点一次不算失败)
    //   ProjectCandidate 没有 workspaceId 列, 隔离由上面 project + candidate 两道校验保证
    const existing = await prisma.projectCandidate.findFirst({
      where: { projectId: args.projectId, candidateId: args.candidateId },
    });
    if (existing) {
      return jsonResult({
        ok: true,
        action: "already_in_project",
        id: existing.id,
        projectId: args.projectId,
        candidateId: args.candidateId,
      });
    }

    // stage 不显式传: ProjectCandidate.stage @default("sourced")
    try {
      const created = await prisma.projectCandidate.create({
        data: { projectId: args.projectId, candidateId: args.candidateId },
      });
      return jsonResult({
        ok: true,
        action: "created",
        id: created.id,
        projectId: created.projectId,
        projectTitle: project.title,
        candidateId: created.candidateId,
        candidateName: candidate.name,
      });
    } catch (e: any) {
      // 并发下两个调用同时过了 existing 检查 ⇒ 撞 @@unique([projectId, candidateId])
      // 这种不是错误, 按「已在项目中」返回
      if (e?.code === "P2002") {
        const again = await prisma.projectCandidate.findFirst({
          where: { projectId: args.projectId, candidateId: args.candidateId },
        });
        return jsonResult({
          ok: true,
          action: "already_in_project",
          id: again?.id,
          projectId: args.projectId,
          candidateId: args.candidateId,
        });
      }
      throw e;
    }
  }
);

// ---------- 2026-12-17: evaluate_interview (面试纪要 AI 评估) ----------
tool(
  "evaluate_interview",
  "面试纪要评估: 按职位的猎头 SOP 职位分析(jobBrief)逐条对面试纪要 → 硬性条件 pass/fail/unknown + 证据原话、不录用红线命中、岗位能力维度评分、四项软技能建议分(collaboration/resilience/innovation/cultureFit)、下一轮必问。结果落 InterviewEvaluation; 软技能分需顾问在页面确认后才写入 InterviewScore 进画像。",
  {
    candidateId: z.string().min(1).describe("候选人 ID"),
    notes: z.string().min(10).max(20000).describe("面试纪要原文 (只依据纪要评估, 没提到的不猜)"),
    projectId: z.string().min(1).optional().describe("项目 ID (可选; 传了才取职位分析 jobBrief/JD 对照)"),
    round: z.number().int().min(1).max(99).optional().describe("面试轮次, 默认 1"),
    workspaceId: z.string().optional().describe("workspace ID (不填取 MCP_WORKSPACE_ID 环境变量)"),
  },
  async (args) => {
    const ws = resolveWorkspace((args as any).workspaceId);
    const candidate = await findCandidateInWorkspace(args.candidateId, ws);
    if (!candidate) throw new Error(`candidate not found in workspace ${ws}: ${args.candidateId}`);

    let project: any = null;
    if (args.projectId) {
      project = await findProjectInWorkspace(args.projectId, ws);
      if (!project) throw new Error(`project not found in workspace ${ws}: ${args.projectId}`);
      await assertProjectAccess(sessionUser, args.projectId, ws);
    }

    let clientName: string | null = null;
    if (project?.clientId) {
      // 带 workspace 过滤 (MCP 跨租户不变式: 不允许按 id 裸查)
      const c = await prisma.client.findFirst({
        where: { id: project.clientId, workspaceId: ws },
        select: { name: true },
      });
      clientName = c?.name ?? null;
    }

    const round = normalizeRound(args.round);
    const result = await evaluateInterview({
      candidate: {
        name: candidate.name,
        currentCompany: candidate.currentCompany,
        currentPosition: candidate.currentPosition,
        currentLevel: candidate.currentLevel,
        totalWorkYears: candidate.totalWorkYears,
        skills: candidate.skills,
        rawResumeText: candidate.rawResumeText,
      },
      project: project
        ? {
            title: project.title,
            clientName,
            jobBrief: project.jobBrief ? parseJobBrief(project.jobBrief) : null,
            jdText: project.jdText,
          }
        : null,
      round,
      notes: args.notes,
    });

    const created = await (prisma as any).interviewEvaluation.create({
      data: {
        candidateId: args.candidateId,
        projectId: args.projectId ?? null,
        round,
        notes: args.notes,
        result: JSON.stringify(result),
        overallScore: result.overallScore,
        recommendation: result.recommendation,
        createdById: (sessionUser as any)?.id ?? null,
      },
    });

    return jsonResult({ ok: true, evaluationId: created.id, round, evaluation: result });
  }
);


// ============== 2026-12-22: 品聘借鉴新能力对应的 MCP 工具 ==============
//
// 「阶段/结局/入职」「发票流转/业绩分配」「合同查询」这几件事之前只能在 Web UI 做。
// 本段补 5 个 tool (2 只读 + 3 写入), 不改动上面 15 个工具的行为。
// 写入仍走 resolveWriteContext (workspace 只由调用方身份裁定, 入参只做一致性校验)。

const MCP_STAGE_KEYS = [
  "sourced", "recommended", "screened", "interview", "negotiating", "offered", "hired",
  "onJob", "left", "paused", "rejected", "closed",
] as const;

const MCP_OUTCOME_KEYS = ["", ...OUTCOME_KEYS] as const;

function mcpParseIsoDate(v: string | undefined, label: string): Date | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new Error(`${label} 不是合法日期: ${v}`);
  return d;
}

function mcpAddMonths(base: Date, months: number): Date {
  const d = new Date(base.getTime());
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  if (d.getUTCDate() < day) d.setUTCDate(0);
  return d;
}

// ---------- 写入 #6: update_candidate_stage ----------
tool(
  "update_candidate_stage",
  "推进/更新候选人项目阶段: 写 ProjectCandidate.stage + 追加 StageEvent; 可选写结局 outcome/outcomeReason; stage=hired 时写入职日/保证期(缺省入职=now, 保证期=入职+项目 guaranteeMonths 月)并回写候选人当前公司/职位/年薪。以调用者身份写入。",
  {
    candidateId: z.string().min(1).describe("候选人 ID"),
    projectId: z.string().min(1).describe("项目 ID"),
    stage: z
      .enum(MCP_STAGE_KEYS)
      .describe("目标阶段: sourced/recommended/screened/interview/negotiating/offered/hired/onJob/left/paused/rejected/closed"),
    note: z.string().max(500).optional().describe("阶段事件备注 (可选)"),
    outcome: z
      .enum(MCP_OUTCOME_KEYS)
      .optional()
      .describe('结局: client_rejected 客户淘汰 / candidate_declined 候选人拒绝 / passed_waiting_interview 通过等待面试 / other 其他；传 "" 清空；不传不改'),
    outcomeReason: z.string().max(500).optional().describe("结局原因 (outcome 非空时写)"),
    onboardDate: z.string().optional().describe("入职日期 ISO (仅 stage=hired 有效; 缺省 now)"),
    probationEndDate: z.string().optional().describe("保证期结束日 ISO (仅 stage=hired; 缺省=入职+guaranteeMonths 月)"),
    workspaceId: z.string().min(1).optional().describe("workspace ID (可选; 填了必须等于调用方 workspace)"),
  },
  async (args) => {
    const ctx = await resolveWriteContext(args.workspaceId, sessionUser);
    const candidate = await findCandidateInWorkspace(args.candidateId, ctx.workspaceId);
    if (!candidate) throw new Error(`candidate not found in workspace ${ctx.workspaceId}: ${args.candidateId}`);
    const project = await findProjectInWorkspace(args.projectId, ctx.workspaceId);
    if (!project) throw new Error(`project not found in workspace ${ctx.workspaceId}: ${args.projectId}`);
    await assertProjectAccess(sessionUser, args.projectId, ctx.workspaceId);

    const pc = await prisma.projectCandidate.findUnique({
      where: { projectId_candidateId: { projectId: args.projectId, candidateId: args.candidateId } },
    });
    if (!pc) {
      return jsonResult({
        ok: false,
        error: "not_in_project",
        message: `候选人「${candidate.name}」不在项目「${project.title}」中`,
      });
    }

    // 结局 (与 /api/admin/project-candidate/[id]/stage 同口径)
    let outcomeUpdate: Record<string, unknown> | null = null;
    if (args.outcome !== undefined) {
      const raw = args.outcome || "";
      if (raw === "") {
        outcomeUpdate = { outcome: null, outcomeReason: null, outcomeAt: null };
      } else {
        if (!isValidOutcome(raw)) throw new Error(`invalid outcome: ${raw}`);
        const reason = (args.outcomeReason || "").trim().slice(0, 500) || null;
        outcomeUpdate = { outcome: raw, outcomeReason: reason, outcomeAt: new Date() };
      }
    }

    // 入职/保证期
    const onboardGiven = mcpParseIsoDate(args.onboardDate, "onboardDate");
    const probationGiven = mcpParseIsoDate(args.probationEndDate, "probationEndDate");
    let onboardUpdate: Record<string, unknown> | null = null;
    if (args.stage === "hired") {
      const months = Number((project as any).guaranteeMonths) > 0 ? Number((project as any).guaranteeMonths) : 3;
      const onboardDate = onboardGiven || (pc as any).onboardDate || new Date();
      const probationEndDate = probationGiven || (pc as any).probationEndDate || mcpAddMonths(onboardDate, months);
      onboardUpdate = { onboardDate, probationEndDate };
    }

    const fromStage = pc.stage;
    const stageChanged = fromStage !== args.stage;
    if (!stageChanged && !outcomeUpdate && !onboardUpdate) {
      return jsonResult({ ok: true, noop: true, id: pc.id, stage: pc.stage, message: "阶段未变且没有要写入的结局/入职字段" });
    }
    if (!stageChanged && onboardUpdate) {
      // 同 stage=hired 再提一次: 已有日期保留, 不覆盖 (与 Web 路由一致)
      const onlyMissing: Record<string, unknown> = {};
      if ((onboardUpdate as any).onboardDate && !(pc as any).onboardDate) onlyMissing.onboardDate = (onboardUpdate as any).onboardDate;
      if ((onboardUpdate as any).probationEndDate && !(pc as any).probationEndDate) onlyMissing.probationEndDate = (onboardUpdate as any).probationEndDate;
      onboardUpdate = Object.keys(onlyMissing).length ? onlyMissing : null;
      if (!outcomeUpdate && !onboardUpdate) {
        return jsonResult({ ok: true, noop: true, id: pc.id, stage: pc.stage, message: "入职日期已存在, 无变化" });
      }
    }

    const data: Record<string, unknown> = {
      ...(stageChanged ? { stage: args.stage } : {}),
      ...(outcomeUpdate || {}),
      ...(onboardUpdate || {}),
    };

    if (stageChanged) {
      let history: any[] = [];
      try {
        history = (pc as any).stageHistory ? JSON.parse((pc as any).stageHistory) : [];
        if (!Array.isArray(history)) history = [];
      } catch {
        history = [];
      }
      history.push({ stage: args.stage, at: new Date().toISOString(), note: args.note || undefined, by: ctx.userId });
      data.stageHistory = JSON.stringify(history);
    }

    const writes: any[] = [
      prisma.projectCandidate.update({ where: { id: pc.id }, data: data as any }),
    ];
    if (stageChanged) {
      writes.push(
        prisma.projectCandidateStageEvent.create({
          data: {
            projectCandidateId: pc.id,
            fromStage,
            toStage: args.stage,
            note: args.note || null,
            byUserId: ctx.userId,
          },
        })
      );
    }
    const [updated] = await prisma.$transaction(writes);

    if (stageChanged) {
      applyStageSideEffects({
        pcId: pc.id,
        fromStage,
        toStage: args.stage,
        byUserId: ctx.userId,
        prisma,
      }).catch((e) => console.error("[mcp:stage-side-effects]", e));
    }

    // 入职回写候选人 (与 Web 路由同口径): 公司=客户名, 职位=项目 title, 年薪=Offer.salary/10000
    let candidateSynced = false;
    if (args.stage === "hired") {
      try {
        const client = project.clientId
          ? await prisma.client.findFirst({ where: { id: project.clientId, workspaceId: ctx.workspaceId }, select: { name: true } })
          : null;
        const offer = await prisma.offer.findFirst({
          where: { candidateId: args.candidateId, projectId: args.projectId },
          orderBy: { createdAt: "desc" },
          select: { salary: true },
        });
        const sync: Record<string, unknown> = {};
        if (client?.name) sync.currentCompany = client.name;
        if (project.title) sync.currentPosition = project.title;
        if (offer?.salary && Number(offer.salary) > 0) sync.currentSalary = +(Number(offer.salary) / 10000).toFixed(1);
        if (Object.keys(sync).length) {
          await prisma.candidate.update({ where: { id: args.candidateId }, data: sync as any });
          candidateSynced = true;
        }
      } catch (e: any) {
        console.error("[mcp:syncHiredCandidate]", e?.message || e);
      }
    }

    return jsonResult({
      ok: true,
      id: (updated as any).id,
      candidateId: args.candidateId,
      candidateName: candidate.name,
      projectId: args.projectId,
      projectTitle: project.title,
      stage: (updated as any).stage,
      fromStage,
      stageChanged,
      outcome: (updated as any).outcome ?? null,
      outcomeReason: (updated as any).outcomeReason ?? null,
      onboardDate: (updated as any).onboardDate ? new Date((updated as any).onboardDate).toISOString() : null,
      probationEndDate: (updated as any).probationEndDate ? new Date((updated as any).probationEndDate).toISOString() : null,
      candidateSynced,
    });
  }
);

// ---------- 只读 #11: list_invoices ----------
tool(
  "list_invoices",
  "查发票 (只读): 按客户/状态筛, 返回金额、付款方式 kind、发票号、开票/收款日期、实收金额、业绩分配 allocations、关联候选人。",
  {
    clientId: z.string().optional().describe("按客户 ID 过滤 (可选)"),
    status: z.enum(["requested", "issued", "paid", "cancelled"]).optional().describe("按状态过滤 (可选)"),
    limit: z.number().int().min(1).max(200).optional().describe("返回条数上限 (默认 50)"),
    workspaceId: z.string().optional().describe("workspace ID (不填取 MCP_WORKSPACE_ID 环境变量)"),
  },
  async (args) => {
    const ws = resolveWorkspace(args.workspaceId);
    const where: any = { workspaceId: ws };
    if (args.clientId) where.clientId = args.clientId;
    if (args.status) where.status = args.status;
    const invoices = await (prisma as any).invoice.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: args.limit || 50,
      include: {
        client: { select: { id: true, name: true } },
        allocations: true,
        offerLinks: {
          include: { offer: { select: { id: true, candidate: { select: { id: true, name: true } } } } },
        },
      },
    });
    const items = invoices.map((inv: any) => ({
      id: inv.id,
      clientId: inv.clientId,
      clientName: inv.client?.name || null,
      amount: inv.amount,
      taxAmount: inv.taxAmount,
      kind: inv.kind ?? null,
      status: inv.status,
      invoiceNumber: inv.invoiceNumber ?? null,
      requestedAt: inv.requestedAt,
      issuedAt: inv.issuedAt ?? null,
      paidAt: inv.paidAt ?? null,
      paidAmount: inv.paidAmount ?? null,
      dueDate: inv.dueDate ?? null,
      candidates: Array.from(new Set((inv.offerLinks || []).map((l: any) => l?.offer?.candidate?.name).filter(Boolean))),
      allocations: (inv.allocations || []).map((a: any) => ({
        id: a.id, userName: a.userName, percent: a.percent, amount: a.amount, payStep: a.payStep, paidAt: a.paidAt,
      })),
    }));
    return jsonResult({ ok: true, total: items.length, invoices: items });
  }
);

// ---------- 写入 #7: invoice_action ----------
tool(
  "invoice_action",
  "操作发票流转: approve 审批 / issue 开票 (需先审批; 可带 invoiceNumber) / mark-paid 登记收款 (可带 paidAt、paidAmount; 收满→paid, 未收满保持 issued) / cancel 取消。以调用者身份写入。",
  {
    invoiceId: z.string().min(1).describe("发票 ID"),
    action: z.enum(["approve", "issue", "mark-paid", "cancel"]).describe("动作"),
    invoiceNumber: z.string().max(60).optional().describe("发票号 (issue 时可选)"),
    paidAt: z.string().optional().describe("收款日期 ISO (mark-paid 时可选, 缺省 now)"),
    paidAmount: z.number().min(0).optional().describe("实收金额 (mark-paid 时可选, 缺省=发票金额)"),
    note: z.string().max(500).optional().describe("备注 (issue 时可选并入 note)"),
    workspaceId: z.string().min(1).optional().describe("workspace ID (可选; 填了必须等于调用方 workspace)"),
  },
  async (args) => {
    const ctx = await resolveWriteContext(args.workspaceId, sessionUser);
    const inv = await (prisma as any).invoice.findUnique({ where: { id: args.invoiceId } });
    if (!inv || inv.workspaceId !== ctx.workspaceId) {
      throw new Error(`invoice not found in workspace ${ctx.workspaceId}: ${args.invoiceId}`);
    }

    if (args.action === "approve") {
      if (inv.status !== "requested") {
        return jsonResult({ ok: false, error: "invalid_state", message: `当前状态 ${inv.status} 不能审批` });
      }
      const updated = await (prisma as any).invoice.update({
        where: { id: inv.id },
        data: { financeApprovedById: ctx.userId, financeApprovedAt: new Date() },
      });
      return jsonResult({ ok: true, invoice: updated });
    }

    if (args.action === "issue") {
      if (inv.status !== "requested") {
        return jsonResult({ ok: false, error: "invalid_state", message: `当前状态 ${inv.status} 不能开票` });
      }
      if (!inv.financeApprovedAt) {
        return jsonResult({ ok: false, error: "not_approved", message: "发票尚未审批通过，不能开票" });
      }
      const data: Record<string, unknown> = { status: "issued", issuedAt: new Date() };
      if (args.invoiceNumber && args.invoiceNumber.trim()) data.invoiceNumber = args.invoiceNumber.trim().slice(0, 60);
      if (args.note && args.note.trim()) data.note = args.note.trim().slice(0, 500);
      const updated = await (prisma as any).invoice.update({ where: { id: inv.id }, data });
      return jsonResult({ ok: true, invoice: updated });
    }

    if (args.action === "mark-paid") {
      if (inv.status !== "issued") {
        return jsonResult({ ok: false, error: "invalid_state", message: `当前状态 ${inv.status} 不能登记收款` });
      }
      const paidAt = mcpParseIsoDate(args.paidAt, "paidAt") || new Date();
      const paidAmount = args.paidAmount !== undefined ? Number(args.paidAmount) : Number(inv.amount) || 0;
      if (!Number.isFinite(paidAmount) || paidAmount < 0) throw new Error("paidAmount 必须是不小于 0 的数字");
      const fullyPaid = paidAmount >= (Number(inv.amount) || 0) - 0.01;
      const updated = await (prisma as any).invoice.update({
        where: { id: inv.id },
        data: { paidAmount, paidAt, status: fullyPaid ? "paid" : "issued" },
      });
      return jsonResult({ ok: true, invoice: updated, fullyPaid });
    }

    // cancel
    if (!["requested", "issued"].includes(inv.status)) {
      return jsonResult({ ok: false, error: "invalid_state", message: `当前状态 ${inv.status} 不能取消` });
    }
    const updated = await (prisma as any).invoice.update({ where: { id: inv.id }, data: { status: "cancelled" } });
    return jsonResult({ ok: true, invoice: updated });
  }
);

// ---------- 写入 #8: allocate_invoice ----------
tool(
  "allocate_invoice",
  "发票业绩分配: 不传 allocationId → 新增一条分配 (必填 userName, percent/amount 至少一个, 可带 payStep 1/2/3 与 paidAt); 传 allocationId → 给该分配登记发放 (markPaid=true 用当前时间, 或 paidAt 指定日期; paidAt 传空串清空)。以调用者身份写入。",
  {
    invoiceId: z.string().min(1).describe("发票 ID"),
    allocationId: z.string().optional().describe("已有分配 ID (传了 = 登记/清空该分配发放)"),
    userName: z.string().max(60).optional().describe("分配人姓名 (新增分配时必填)"),
    percent: z.number().min(0).max(100).optional().describe("分配比例 % (新增时)"),
    amount: z.number().min(0).optional().describe("分配金额 元 (新增时; 缺省按 percent 算)"),
    payStep: z.number().int().min(1).max(3).optional().describe("分期 1/2/3 (新增时, 默认 1)"),
    paidAt: z.string().optional().describe("发放日期 ISO (新增时可直接给; 或配合 allocationId 更新; \"\" 清空)"),
    markPaid: z.boolean().optional().describe("配合 allocationId: true=标记为已发放(当前时间)"),
    workspaceId: z.string().min(1).optional().describe("workspace ID (可选; 填了必须等于调用方 workspace)"),
  },
  async (args) => {
    const ctx = await resolveWriteContext(args.workspaceId, sessionUser);
    const inv = await (prisma as any).invoice.findUnique({ where: { id: args.invoiceId } });
    if (!inv || inv.workspaceId !== ctx.workspaceId) {
      throw new Error(`invoice not found in workspace ${ctx.workspaceId}: ${args.invoiceId}`);
    }

    if (args.allocationId) {
      const alloc = await (prisma as any).invoiceAllocation.findUnique({ where: { id: args.allocationId } });
      if (!alloc || alloc.invoiceId !== args.invoiceId) {
        return jsonResult({ ok: false, error: "not_found", message: "分配记录不存在或不属于该发票" });
      }
      let data: Record<string, unknown> | null = null;
      if (args.markPaid === true) data = { paidAt: new Date() };
      else if (args.paidAt !== undefined) {
        if (args.paidAt === "") data = { paidAt: null };
        else data = { paidAt: mcpParseIsoDate(args.paidAt, "paidAt") || null };
      }
      if (!data) throw new Error("传 allocationId 时需要 markPaid=true 或 paidAt");
      const updated = await (prisma as any).invoiceAllocation.update({ where: { id: alloc.id }, data });
      return jsonResult({ ok: true, allocation: updated });
    }

    const userName = (args.userName || "").trim().slice(0, 60);
    if (!userName) throw new Error("userName 必填 (新增分配)");
    if (args.percent == null && args.amount == null) throw new Error("percent 或 amount 至少填一个");
    let amount: number | null = args.amount ?? null;
    if (amount == null && args.percent != null) {
      amount = Math.round((Number(inv.amount) || 0) * args.percent) / 100;
    }
    const payStep = args.payStep ?? 1;
    const paidAt = mcpParseIsoDate(args.paidAt, "paidAt") || null;
    const created = await (prisma as any).invoiceAllocation.create({
      data: {
        invoiceId: args.invoiceId,
        userId: ctx.userId,
        userName,
        percent: args.percent ?? null,
        amount,
        payStep,
        paidAt,
      },
    });
    return jsonResult({ ok: true, allocation: created });
  }
);

// ---------- 只读 #12: list_contracts ----------
tool(
  "list_contracts",
  "查合同 (只读): 按客户/状态筛, 返回标题、金额、起止日期、状态、关联项目、创建人、备注。",
  {
    clientId: z.string().optional().describe("按客户 ID 过滤 (可选)"),
    status: z.enum(["draft", "signed", "expired", "cancelled"]).optional().describe("按状态过滤 (可选)"),
    limit: z.number().int().min(1).max(200).optional().describe("返回条数上限 (默认 50)"),
    workspaceId: z.string().optional().describe("workspace ID (不填取 MCP_WORKSPACE_ID 环境变量)"),
  },
  async (args) => {
    const ws = resolveWorkspace(args.workspaceId);
    const where: any = { workspaceId: ws };
    if (args.clientId) where.clientId = args.clientId;
    if (args.status) where.status = args.status;
    const contracts = await (prisma as any).contract.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: args.limit || 50,
      include: {
        client: { select: { id: true, name: true } },
        createdBy: { select: { id: true, name: true } },
      },
    });
    const pjIds = Array.from(new Set(contracts.map((c: any) => c.projectId).filter(Boolean)));
    const pjs = pjIds.length
      ? await (prisma as any).project.findMany({ where: { id: { in: pjIds }, workspaceId: ws }, select: { id: true, title: true } })
      : [];
    const titleById = new Map(pjs.map((x: any) => [x.id, x.title]));
    const items = contracts.map((c: any) => ({
      id: c.id,
      clientId: c.clientId,
      clientName: c.client?.name || null,
      title: c.title,
      amount: c.amount,
      startDate: c.startDate ?? null,
      endDate: c.endDate ?? null,
      status: c.status,
      projectId: c.projectId ?? null,
      projectTitle: c.projectId ? titleById.get(c.projectId) || null : null,
      note: c.note ?? null,
      createdBy: c.createdBy?.name || null,
      createdAt: c.createdAt,
    }));
    return jsonResult({ ok: true, total: items.length, contracts: items });
  }
);

} // end registerAllTools

// ============== 角色可见工具白名单 (2026-12-31) ==============
//
// 背景: /api/mcp 原来是 admin only, 工具内部不做 role 拦截 —— 端点一放开就等于全给。
//   现在端点允许 leader 接入, 必须在注册层按角色裁剪, 否则 leader 会直接拿到
//   发票审批 / 业绩分配 / 模型 Key 查询这些不该给他的工具。
//
// 口径:
//   - 财务类 (list_invoices / invoice_action / allocate_invoice / list_contracts)
//     属于财务职责; 界面上 leader 也没有「发票审批」菜单。
//   - 运维类 (get_llm_config) 暴露模型 provider / Key 标识与额度, 属于系统配置。
//   - 飞书日历 (search_calendar) 读公司日历, 且当前缺 calendar scope, 一并留给 admin。
export const LEADER_TOOL_NAMES: ReadonlySet<string> = new Set([
  "parse_jd",
  "parse_resume",
  "check_duplicate",
  "recommend",
  "score_profile",
  "offer_advisor",
  "schedule_interview",
  "plan_post_hire",
  "evaluate_interview",
  "create_client",
  "create_project",
  "ingest_candidate",
  "add_candidate_to_project",
  "update_candidate_stage",
]);

/** 该角色能注册/看到哪些工具; 返回 null 表示不裁剪 (admin) */
export function allowedToolNamesForRole(role?: string | null): ReadonlySet<string> | null {
  const r = String(role || "").trim();
  if (r === "admin") return null;
  if (r === "leader") return LEADER_TOOL_NAMES;
  return new Set<string>();
}

// ============== 工具元信息 (调试/监控用) ==============

/** 列所有已注册 tool 的 name + description */
export function listRegisteredTools(role?: string | null): Array<{ name: string; description: string }> {
  // 用一个临时 server 拿 _registeredTools (SDK 私有结构, 仅 debug 用)
  // 注: 不调 transport 不连 mcpServer, 不创建 session
  // 2026-12-31: 传 role 时只返回该角色可见的工具 (与真正注册口径一致);
  //   不传 role 表示「调试看全量」, 按 admin 口径列出, 避免调试入口漏新工具。
  //   HTTP 的 ?info=1 始终传真实 role, 不受这个默认值影响。
  const effectiveRole = role && String(role).trim() ? String(role).trim() : "admin";
  const tempServer = createMcpServer({ id: "list-registered-tools", role: effectiveRole });
  const internal: any = (tempServer as any)._registeredTools;
  if (!internal || typeof internal !== "object") return [];
  return Object.entries(internal).map(([name, t]: [string, any]) => ({
    name,
    description: t?.description || "",
  }));
}

// ============== Transport Pool (per-session 隔离) ==============
//
// 设计: 每个 client session 一个 transport + 一个 mcpServer 实例
//   - 为什么不用单例 transport?
//     SDK 1.29.0 在 stateless mode 下明确拒绝跨请求重用 transport
//     (Err: "Stateless transport cannot be reused across requests")
//     stateful mode 下单 transport 也对"新 client (新 sessionId) 再 initialize" 报
//     "Server already initialized" — 因为 transport 内部对每个 session 只允许 init 一次
//   - 解决: pool. 每次 /api/mcp 收到 initialize 时, 新建 transport + connect mcpServer
//     后续带 sessionId 的请求按 sessionId 路由到对应 transport.
//
// 注: 14 个 tool 都是 stateless (调 lib 函数 / 直接查 DB), 共享 mcpServer 类
//     (工具注册一次), 但每个 session 是独立 transport 实例.

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { randomUUID } from "node:crypto";
import { resolveDefaultWorkspaceIdSync } from "@/lib/workspace-default";

declare global {
  // eslint-disable-next-line no-var
  var __aiHunterMcpTransportPool: Map<string, WebStandardStreamableHTTPServerTransport> | undefined;
}

/**
 * transport → 创建时绑定的调用方身份 (2026-12-04)
 *   用 transport 对象当 key, 避免额外维护 sessionId 映射。
 */
const transportUsers = new Map<WebStandardStreamableHTTPServerTransport, McpSessionUser>();

function getPool(): Map<string, WebStandardStreamableHTTPServerTransport> {
  if (!globalThis.__aiHunterMcpTransportPool) {
    globalThis.__aiHunterMcpTransportPool = new Map();
  }
  return globalThis.__aiHunterMcpTransportPool;
}

/**
 * 创建新 transport + 配套 mcpServer (每个 client 第一次 initialize 时调用)
 */
function createTransportAndServer(sessionUser?: McpSessionUser): WebStandardStreamableHTTPServerTransport {
  const server = createMcpServer(sessionUser);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (sessionId) => {
      getPool().set(sessionId, transport);
      if (sessionUser) transportUsers.set(transport, sessionUser);
      console.log(`[mcp] session initialized: ${sessionId} (pool size: ${getPool().size})`);
    },
    onsessionclosed: (sessionId) => {
      getPool().delete(sessionId);
      console.log(`[mcp] session closed: ${sessionId} (pool size: ${getPool().size})`);
    },
  });
  // 1 mcpServer : 1 transport 配对
  server.connect(transport).catch((e) => {
    console.error("[mcp] connect transport failed:", e);
  });
  return transport;
}

/**
 * 给 /api/mcp/route.ts 用 — 取得或创建 transport
 * @param sessionId 客户端发来的 mcp-session-id header (可选). 有则复用, 无则新建.
 */
export function getOrCreateMcpTransport(
  sessionId: string | null,
  sessionUser?: McpSessionUser
): WebStandardStreamableHTTPServerTransport {
  const pool = getPool();
  if (sessionId && pool.has(sessionId)) {
    const transport = pool.get(sessionId)!;
    // 2026-12-04: 工具闭包里绑定的是创建时的 sessionUser。
    //   同一个 sessionId 换了调用方 ⇒ 不能复用, 否则会用旧身份做 workspace 裁定。
    const bound = transportUsers.get(transport);
    if (!sessionUser || !bound || bound.id === sessionUser.id) return transport;
    console.warn(`[mcp] session ${sessionId} 调用方变更 (${bound.id} → ${sessionUser.id}), 新建 transport`);
  }
  // 新 client (无 sessionId / session 不在池中 / 调用方变更) — 走新建路径
  return createTransportAndServer(sessionUser);
}

/** 调试: 看当前 pool size */
export function getMcpPoolSize(): number {
  return getPool().size;
}
