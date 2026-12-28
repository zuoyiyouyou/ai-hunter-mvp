// AI Hunter · 工具 T3.3: 定时任务模板市场 (D1 #7 升级版)
// 规格: 13 个场景化模板 (9 通用 + 4 猎头专属)
//
// 设计:
//   - 13 模板硬编码 (不持久化,不新装依赖, 不改 prisma)
//   - 用户"启用"状态存 localStorage (UI 层)
//   - "立即跑" 通过 POST /api/cron-templates/[key]/run 调 LLM 生成内容
//   - 真 cron 调度仍走 D1 #7 scheduler-cron (这里只做"模板市场"层)
//
// 关键约定 (前车之鉴):
//   - llmChat 签名: (systemPrompt, userPrompt, opts)
//   - maxTokens 至少 1500 (M3 是 reasoning model)
//   - API 字段用 ok: true

// ============== 类型 ==============

export type CronTemplateCategory = "general" | "headhunter";

export interface CronTemplate {
  /** 唯一标识 (URL safe) */
  key: string;
  /** 分类: 通用 / 猎头专属 */
  category: CronTemplateCategory;
  /** 中文名 */
  name: string;
  /** 1-2 句描述 (卡片副标题) */
  description: string;
  /** LLM prompt (任务生成内容) */
  prompt: string;
  /** 默认 cron 表达式 */
  schedule: string;
  /** emoji 标识 */
  emoji: string;
  /** 默认启用状态 (UI 默认勾选) */
  enabled: boolean;
  /** 系统内置 (用户不可删, 只能编辑 prompt) */
  builtin: boolean;
}

// ============== 13 个模板 ==============

export const CRON_TEMPLATES: CronTemplate[] = [
  // ============ 9 通用模板 ============
  {
    key: "daily_briefing",
    category: "general",
    name: "每日早报",
    description: "汇总今日重要行业资讯和热点新闻,筛选 3-5 条最有价值的信息",
    prompt:
      "搜集今日 ({today}) 重要行业资讯和热点新闻,筛选 3-5 条最有价值的信息,每条 100 字以内。最后加一句'今日行动建议'。",
    schedule: "0 8 * * *",
    emoji: "📰",
    enabled: true,
    builtin: true,
  },
  {
    key: "industry_trends",
    category: "general",
    name: "行业趋势追踪",
    description: "搜索最新行业动态和趋势变化,输出简洁的情报简报",
    prompt:
      "追踪本周行业动态和趋势变化,聚焦 [AI 工具 / 招聘 / SaaS] 领域,输出 3-5 条简洁的情报简报。",
    schedule: "0 9 * * 1",
    emoji: "📈",
    enabled: false,
    builtin: true,
  },
  {
    key: "history_today",
    category: "general",
    name: "历史上的今天",
    description: "从科技、商业、文化等领域挑选一件今天发生的历史事件",
    prompt:
      "今天是 {today},介绍一件历史上今天发生的科技/商业/文化事件,150-200 字。",
    schedule: "0 9 * * *",
    emoji: "📜",
    enabled: false,
    builtin: true,
  },
  {
    key: "daily_question",
    category: "general",
    name: "每日一问",
    description: "每天抛出一个有趣的问题,先提问再解答,拓展思维边界",
    prompt: "每天抛出一个有趣的问题(科技/商业/生活),先提问再解答,200-300 字。",
    schedule: "0 10 * * *",
    emoji: "💡",
    enabled: false,
    builtin: true,
  },
  {
    key: "weather_clothes",
    category: "general",
    name: "天气与穿衣建议",
    description: "每天早上查询当地天气,给出穿衣建议和出行注意事项",
    prompt: "查询 [北京] 今日天气,给出穿衣建议和出行注意事项,150 字。",
    schedule: "0 7 * * *",
    emoji: "🌤️",
    enabled: false,
    builtin: true,
  },
  {
    key: "cold_knowledge",
    category: "general",
    name: "今日冷知识",
    description: "每天推送一个有趣、靠谱、适合分享的冷知识",
    prompt: "推送一个有趣、靠谱、适合分享的冷知识,150 字。",
    schedule: "0 12 * * *",
    emoji: "🧊",
    enabled: false,
    builtin: true,
  },
  {
    key: "daily_tips",
    category: "general",
    name: "每日实用小技巧",
    description: "每天给一个生活、效率或沟通上的小技巧,简单但能马上用",
    prompt: "给一个生活、效率或沟通上的小技巧,简单能马上用,100 字。",
    schedule: "0 11 * * *",
    emoji: "✨",
    enabled: false,
    builtin: true,
  },
  {
    key: "health_reminder",
    category: "general",
    name: "健康与饮水提醒",
    description: "工作日定时提醒休息、喝水、站起来活动、保持健康状态",
    prompt: "提醒休息、喝水、站起来活动。每 2 小时一次,30 字以内。",
    schedule: "0 */2 * * 1-5",
    emoji: "💧",
    enabled: false,
    builtin: true,
  },
  {
    key: "business_case",
    category: "general",
    name: "商业案例拆解",
    description: "每天搜索一个有趣的商业案例,拆解其成功逻辑和可借鉴之处",
    prompt:
      "拆解一个有趣的商业案例,300-400 字,聚焦成功逻辑和可借鉴之处。",
    schedule: "0 14 * * *",
    emoji: "💼",
    enabled: false,
    builtin: true,
  },

  // ============ 4 猎头专属模板 ============
  {
    key: "work_recap_today",
    category: "headhunter",
    name: "今日工作回顾",
    description: "整理今日工作要点、进展和待办,输出简洁复盘",
    prompt:
      "你是资深猎头顾问。整理今日工作要点、进展和待办,200-300 字,格式: ## 要点 / ## 进展 / ## 待办。",
    schedule: "0 18 * * 1-5",
    emoji: "📋",
    enabled: false,
    builtin: true,
  },
  {
    key: "work_recap_yesterday",
    category: "headhunter",
    name: "昨日工作回顾",
    description: "整理昨日工作要点和未完成事项,输出简洁复盘",
    prompt: "整理昨日工作要点和未完成事项,150-200 字,简洁明了。",
    schedule: "0 9 * * 1-5",
    emoji: "📝",
    enabled: false,
    builtin: true,
  },
  {
    key: "monthly_insight",
    category: "headhunter",
    name: "每月职业洞察",
    description: "分析上月工作趋势和能力成长,给出下月建议",
    prompt:
      "分析上月工作趋势和能力成长,给出下月 3 条建议,300-400 字。",
    schedule: "0 9 1 * *",
    emoji: "📊",
    enabled: false,
    builtin: true,
  },
  {
    key: "ability_portrait",
    category: "headhunter",
    name: "个人能力画像",
    description: "综合分析个人能力全景图,给出职业发展建议",
    prompt:
      "综合分析个人能力全景图,给出职业发展建议,300-500 字,结构化输出。",
    schedule: "0 9 1 1 *",
    emoji: "👤",
    enabled: false,
    builtin: true,
  },
];

// ============== 查询函数 ==============

/** 按分类查询模板 */
export function getTemplatesByCategory(
  category: CronTemplateCategory
): CronTemplate[] {
  return CRON_TEMPLATES.filter((t) => t.category === category);
}

/** 按 key 查询模板 */
export function getTemplateByKey(key: string): CronTemplate | undefined {
  return CRON_TEMPLATES.find((t) => t.key === key);
}

/** 模板总数 */
export function getTemplateCount(): number {
  return CRON_TEMPLATES.length;
}

/** 替换 prompt 中的占位符 ({today} / {tomorrow} / {weekday}) */
export function renderPrompt(
  template: CronTemplate,
  now: Date = new Date()
): string {
  const today = now.toISOString().slice(0, 10); // YYYY-MM-DD
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const weekday = weekdays[now.getDay()];

  return template.prompt
    .replaceAll("{today}", today)
    .replaceAll("{tomorrow}", tomorrow)
    .replaceAll("{weekday}", weekday);
}

/** 分类统计 */
export function getCategoryStats(): {
  general: number;
  headhunter: number;
  total: number;
} {
  const general = CRON_TEMPLATES.filter((t) => t.category === "general").length;
  const headhunter = CRON_TEMPLATES.filter(
    (t) => t.category === "headhunter"
  ).length;
  return { general, headhunter, total: general + headhunter };
}
