// 面试评分入参校验 (纯函数, 不碰 prisma / 不碰 env)
//
// 为什么把校验从 route 里抽出来:
//   1) 画像侧和录入表单都要用同一套"什么算合法一条面试评分"的定义, 分两份必然漂移;
//   2) 纯函数可以脱离 HTTP 直接单测 —— 路由里再校验一遍就成了测不到的死代码。
//   所以这里只做"入参 → 干净值 或 错误信息", 落库/鉴权仍在 route 层。

/** 画像软技能四项对应的字段名 (顺序固定, 前端表单和画像供数都按这个顺序读) */
export const SCORE_FIELDS = ["collaboration", "resilience", "innovation", "cultureFit"] as const;
export type ScoreField = (typeof SCORE_FIELDS)[number];

/** 分数取值域: 0-100 整数, 与画像其他子指标同一量纲 (见 schema 注释) */
export const SCORE_MIN = 0;
export const SCORE_MAX = 100;

/** 提交上来的原始入参 (字段全用 unknown 起点, 因为来自 JSON, 类型不可信) */
export interface InterviewScoreRawInput {
  projectId?: unknown;
  round?: unknown;
  interviewer?: unknown;
  interviewedAt?: unknown;
  collaboration?: unknown;
  resilience?: unknown;
  innovation?: unknown;
  cultureFit?: unknown;
  note?: unknown;
}

/** 校验通过后的干净值 (类型已收紧, 可直接喂给 prisma) */
export interface InterviewScoreCleanInput {
  projectId: string | null;
  round: number;
  interviewer: string | null;
  interviewedAt: Date | null;
  collaboration: number | null;
  resilience: number | null;
  innovation: number | null;
  cultureFit: number | null;
  note: string;
}

export type InterviewScoreValidation =
  | { ok: true; value: InterviewScoreCleanInput }
  | { ok: false; message: string; field?: string };

/**
 * 单个分数归一化。
 *
 * 为什么要容忍 "" 和数字字符串:
 *   HTML number input 清空后 form 序列化出来是空串, 某些外部调用方会传 "85"。
 *   把它们当成 null/数字而不是报错, 是为了让"留空 = 没评这一项"这个语义在
 *   各种客户端下都成立; 但 "85.5" 这种非整数仍然拒绝 —— 半分会破坏
 *   "与画像同一量纲"的前提, 也会让画像分档在边界抖动。
 */
function normalizeScore(
  raw: unknown,
  fieldName: ScoreField
): { ok: true; value: number | null } | { ok: false; message: string; field: ScoreField } {
  // 文案用中文字段名, 因为错误信息最终是给录入表格的面试官看的
  const label = SCORE_FIELD_LABELS[fieldName];

  // 缺省 / null / 空串 一律视为"本轮没评这一项"
  if (raw === undefined || raw === null || raw === "") {
    return { ok: true, value: null };
  }

  let num: number;
  if (typeof raw === "number") {
    num = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return { ok: true, value: null };
    if (!/^-?\d+$/.test(trimmed)) {
      return { ok: false, field: fieldName, message: `${label}必须是 0-100 的整数或留空` };
    }
    num = Number(trimmed);
  } else {
    return { ok: false, field: fieldName, message: `${label}必须是 0-100 的整数或留空` };
  }

  // 必须是整数: 小数会引入画像分档漂移 (理由同上)
  if (!Number.isInteger(num)) {
    return { ok: false, field: fieldName, message: `${label}必须是 0-100 的整数或留空` };
  }
  if (num < SCORE_MIN || num > SCORE_MAX) {
    return { ok: false, field: fieldName, message: `${label}超出范围, 应在 0-100 之间` };
  }
  return { ok: true, value: num };
}

/** 中文标签 (错误信息直接给录入的人看, 不让他对着字段名猜) */
export const SCORE_FIELD_LABELS: Record<ScoreField, string> = {
  collaboration: "协作能力",
  resilience: "抗压能力",
  innovation: "创新潜力",
  cultureFit: "文化契合",
};

/**
 * 校验一条面试评分入参。
 *
 * 规则 (对应产品约束):
 *   1. 四项分数若给, 必须是 0-100 整数; null / 留空表示本轮没评;
 *   2. 至少有一项非空 —— 四项全空的记录对画像毫无贡献, 只会污染"面试过但没数据"
 *      的判断, 因此直接 400 拒掉;
 *   3. 评分依据 note 必填 —— 画像会给这四项标 measured(强度 0.95), 若没有文字理由,
 *      就是在用一个无法追溯的数字冒充高置信度证据。
 */
export function validateInterviewScoreInput(raw: InterviewScoreRawInput): InterviewScoreValidation {
  const scores = {} as Record<ScoreField, number | null>;
  for (const field of SCORE_FIELDS) {
    const r = normalizeScore(raw[field], field);
    if (!r.ok) return { ok: false, message: r.message, field: r.field };
    scores[field] = r.value;
  }

  // 全空 → 没有任何证据价值
  if (SCORE_FIELDS.every((f) => scores[f] === null)) {
    return {
      ok: false,
      message: "至少需要填写一项评分 (协作能力 / 抗压能力 / 创新潜力 / 文化契合)",
      field: "scores",
    };
  }

  // 轮次: 允许缺省 (默认第 1 轮), 但不允许 0 / 负数 / 小数 —— 轮次会用于排序和"取最近一轮"
  let round = 1;
  if (raw.round !== undefined && raw.round !== null && raw.round !== "") {
    const n = typeof raw.round === "string" && /^\d+$/.test(raw.round.trim()) ? Number(raw.round.trim()) : raw.round;
    if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
      return { ok: false, field: "round", message: "轮次必须是不小于 1 的整数" };
    }
    round = n;
  }

  // 面试时间: 模糊接受 (空 = 用 now), 但给了就必须是合法时间, 否则排序会静默错乱
  let interviewedAt: Date | null = null;
  if (raw.interviewedAt !== undefined && raw.interviewedAt !== null && raw.interviewedAt !== "") {
    if (typeof raw.interviewedAt !== "string" && typeof raw.interviewedAt !== "number") {
      return { ok: false, field: "interviewedAt", message: "面试时间格式不合法" };
    }
    const d = new Date(raw.interviewedAt as string | number);
    if (Number.isNaN(d.getTime())) {
      return { ok: false, field: "interviewedAt", message: "面试时间格式不合法 (建议传 ISO 字符串)" };
    }
    interviewedAt = d;
  }

  // 面试官: 纯文本, 限长防止把整段聊天记录塞进来
  const interviewer = typeof raw.interviewer === "string" && raw.interviewer.trim() !== ""
    ? raw.interviewer.trim().slice(0, 100)
    : null;

  // 岗位/项目: 只做形态校验, 存在性交给 route 层 (这里不该碰 DB)
  const projectId = typeof raw.projectId === "string" && raw.projectId.trim() !== ""
    ? raw.projectId.trim()
    : null;

  const note = typeof raw.note === "string" ? raw.note.trim() : "";
  if (!note) {
    return { ok: false, field: "note", message: "评分依据 (note) 必填, 用于说明打分理由" };
  }
  if (note.length > 2000) {
    return { ok: false, field: "note", message: "评分依据过长 (最多 2000 字)" };
  }

  return {
    ok: true,
    value: {
      projectId,
      round,
      interviewer,
      interviewedAt,
      collaboration: scores.collaboration,
      resilience: scores.resilience,
      innovation: scores.innovation,
      cultureFit: scores.cultureFit,
      note,
    },
  };
}

/** 四项里实际有值的项 (画像只对非空项采信为 measured 证据) */
export function filledScoreFields(scores: Partial<Record<ScoreField, number | null>>): ScoreField[] {
  return SCORE_FIELDS.filter((f) => typeof scores[f] === "number");
}

/**
 * 同一轮重复提交怎么处理 (第三十七轮)。
 *
 * 为什么这是纯函数、为什么放这里:
 *   它是**产品策略**而不是 HTTP 细节 —— 一人一轮只留一条, 但默认不覆盖。
 *   策略写成纯函数才能被单测钉住 (起 server 测一次 409 只能证明"某个路径返回了 409")。
 *
 * 三种结果:
 *   create   没有同轮记录 → 新建
 *   conflict 有同轮记录且没要求覆盖 → 409, 让用户确认
 *   overwrite 有同轮记录且明确要求覆盖 → 更新原记录
 */
export type DuplicateRoundDecision =
  | { action: "create" }
  | { action: "conflict"; message: string }
  | { action: "overwrite"; id: string };

export function decideOnDuplicateRound(
  existing: { id: string; interviewer?: string | null } | null,
  round: number,
  overwrite: boolean
): DuplicateRoundDecision {
  if (!existing) return { action: "create" };
  if (overwrite) return { action: "overwrite", id: existing.id };
  const who = existing.interviewer ? ` (面试官 ${existing.interviewer})` : "";
  return {
    action: "conflict",
    message: `第 ${round} 轮已有一条评分${who}, 如需修改请确认覆盖`,
  };
}
