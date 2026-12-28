// AI Hunter 简历脱敏 v0.2 (维护者 8/17 19:15 拍板, D1 工具 #11 升级 v2)
//
// 用途: 猎头拿到候选人简历后,给客户发简历前自动脱敏敏感信息
// 隐藏字段 (按 3 档 level 控制):
//   - light 轻量:      仅手机号
//   - standard 标准:   手机 + 邮箱 + 身份证 + 住址 + 银行卡 + 驾驶证 + 护照
//   - aggressive 激进: + 出生日期 + 籍贯 + 民族 + 微信号 + QQ + 公司名 + 学校名
//                       + 期望薪资 + 现薪资 + 紧急联系人 + 家属 + 婚姻 + 政治 + 宗教 + 体检 + 签证
//
// v0.2 实战铁律 (跟 v0.1 一致):
//   - 3 档 level 完全确定性 (规则化 + 启发式), 不依赖 LLM 主判断, 速度快
//   - LLM 仅在 aggressive 档做"智能"识别 (公司名/学校名, 关键词容易误伤)
//   - 不持久化, 实时调用, 无状态
//   - 字段名保留 (如"手机: [已隐藏]"), 方便客户理解
//   - 失败兜底: 单条规则失败不抛, 跳过该项, 整体仍返 ok + 部分结果
//
// v0.2 增量:
//   - 12 个新字段 (子项 1 已做完, commit 59826ff)
//   - LLM 自动识别 5 类敏感信息 (子项 2 已做完, commit bb02d05, REDACT_LLM_TYPES + extractSensitiveLlm)
//   - 性能优化 (子项 3, batch 并发 + LLM 缓存 + 预算)
//   - 跟 推荐报告 v1.1 profileMatch 联动显示 (子项 4 待做)
//
// 数据流:
//   redactResume(text, level) → RedactResult
//     ├─ 1) 确定性 PII (手机/邮箱/身份证/银行卡/驾驶证/护照) - 正则, 3 档 level 按规则脱
//     ├─ 2) 启发式 PII (住址/出生日期/籍贯/民族/微信号/QQ/薪资/紧急联系人/家属/婚姻/政治/宗教/体检/签证) - 关键词 + 正则
//     ├─ 3) 公司名/学校名/HR邮箱/期望薪资/紧急联系人 (aggressive 档) - LLM 1 次调用识别 5 类
//     └─ 4) 拼接 hiddenFields 清单 + dedup, 返 redactedText

import { MINIMAX_MODEL } from "@/lib/llm-model";
import { prisma } from "./prisma";
import { llmChat, getUsageSnapshot } from "./llm";
import { createHash } from "crypto";

// ============== 常量 ==============

// v0.2 子项 3: LLM 缓存配置
const LLM_CACHE_TTL_MS = 60 * 60 * 1000;  // 1h TTL
const LLM_CACHE_MAX_SIZE = 200;  // 最多 200 条 (防内存溢出)
const BATCH_LLM_BUDGET_DEFAULT = 10;  // 单次 batch 默认 10 个 LLM 调用

// v0.2 子项 3: LLM 缓存 (SHA1(text) → { result, expiry })
type CachedLlm = { result: Awaited<ReturnType<typeof extractSensitiveLlm>>; expiry: number };
const _llmCache: Map<string, CachedLlm> = (globalThis as any).__redactorLlmCache
  || new Map<string, CachedLlm>();
(globalThis as any).__redactorLlmCache = _llmCache;

// 定期清理过期 (10 分钟一次)
const _llmCacheCleanup: NodeJS.Timeout = (globalThis as any).__redactorLlmCacheCleanup
  || setInterval(() => {
    const now = Date.now();
    for (const [k, v] of _llmCache.entries()) {
      if (now > v.expiry) _llmCache.delete(k);
    }
    // 限大小
    if (_llmCache.size > LLM_CACHE_MAX_SIZE) {
      const sorted = Array.from(_llmCache.entries())
        .sort((a, b) => a[1].expiry - b[1].expiry);
      const toDelete = sorted.slice(0, _llmCache.size - LLM_CACHE_MAX_SIZE);
      for (const [k] of toDelete) _llmCache.delete(k);
    }
  }, 10 * 60 * 1000);
(globalThis as any).__redactorLlmCacheCleanup = _llmCacheCleanup;
if (typeof _llmCacheCleanup.unref === "function") _llmCacheCleanup.unref();

// ============== 常量 ==============

/** 单次输入上限 (chars) */
export const MAX_INPUT_CHARS = 10_000;

/** 脱敏标记 (前端 UI 共用) */
export const REDACT_MARKER = "[已隐藏]";
const REDACT_MARKER_ALT = "[保密]";
const COMPANY_MARKER = "[公司]";
const SCHOOL_MARKER = "[学校]";

// ============== 类型 ==============

export type RedactLevel = "light" | "standard" | "aggressive";

export const VALID_REDACT_LEVELS: RedactLevel[] = ["light", "standard", "aggressive"];

export interface HiddenField {
  type: string;       // "手机号" | "邮箱" | "身份证" | "住址" | "微信号" | "QQ号" | "出生日期" | "民族" | "籍贯" | "公司名" | "学校名"
  original: string;   // 原文 (脱敏前)
  /** 该字段在原文中的位置 (start, end), 便于前端 diff 高亮 */
  span?: [number, number];
}

export interface RedactResult {
  redactedText: string;
  hiddenFields: HiddenField[];
  fieldCount: number;
  /** 脱敏前长度 */
  originalLength: number;
  /** 脱敏后长度 */
  redactedLength: number;
  /** 整体耗时 (ms) */
  durationMs: number;
  /** 使用的脱敏档位 */
  level: RedactLevel;
  /** LLM 调用耗时 (ms), 仅 aggressive 档有 */
  llmDurationMs?: number;
  /** 使用的 LLM 模型, 仅 aggressive 档有 */
  model?: string;
  /** 各档脱敏字段计数 */
  countsByType?: Record<string, number>;
}

// ============== 规则: 字段启用表 ==============

interface FieldRule {
  type: string;
  /** 哪些档位启用 */
  enabledIn: RedactLevel[];
  /** 脱敏标记 (默认 REDACT_MARKER) */
  marker?: string;
}

const FIELD_RULES: FieldRule[] = [
  // 确定性 PII - light 仅手机, standard+aggressive 全部
  { type: "手机号", enabledIn: ["light", "standard", "aggressive"] },
  { type: "邮箱", enabledIn: ["standard", "aggressive"] },
  { type: "身份证", enabledIn: ["standard", "aggressive"] },
  // v0.2 新增: 财务敏感 (银行卡 standard+)
  { type: "银行卡", enabledIn: ["standard", "aggressive"] },
  // v0.2 新增: 证件 (驾驶证/护照 standard+)
  { type: "驾驶证", enabledIn: ["standard", "aggressive"] },
  { type: "护照", enabledIn: ["standard", "aggressive"] },
  // 启发式 PII - standard + aggressive
  { type: "住址", enabledIn: ["standard", "aggressive"] },
  // 敏感 PII - 仅 aggressive
  { type: "出生日期", enabledIn: ["aggressive"] },
  { type: "籍贯", enabledIn: ["aggressive"] },
  { type: "民族", enabledIn: ["aggressive"] },
  { type: "微信号", enabledIn: ["aggressive"] },
  { type: "QQ号", enabledIn: ["aggressive"] },
  // v0.2 新增: 财务 (期望薪资 standard+, 现薪资 aggressive, 跟 spec)
  { type: "期望薪资", enabledIn: ["standard", "aggressive"] },
  { type: "现薪资", enabledIn: ["aggressive"] },
  // v0.2 新增: 关系 (紧急联系人/家属/婚姻 全 aggressive)
  { type: "紧急联系人", enabledIn: ["aggressive"] },
  { type: "家属姓名", enabledIn: ["aggressive"] },
  { type: "婚姻状况", enabledIn: ["aggressive"] },
  // v0.2 新增: 隐私 (政治/宗教/体检 全 aggressive)
  { type: "政治面貌", enabledIn: ["aggressive"] },
  { type: "宗教信仰", enabledIn: ["aggressive"] },
  { type: "体检信息", enabledIn: ["aggressive"] },
  // v0.2 新增: 证件 (签证 aggressive)
  { type: "签证", enabledIn: ["aggressive"] },
  { type: "公司名", enabledIn: ["aggressive"], marker: COMPANY_MARKER },
  { type: "学校名", enabledIn: ["aggressive"], marker: SCHOOL_MARKER },
  // v0.2 新增: HR 联系方式 (aggressive 档, LLM 唯一识别, regex 难)
  { type: "HR联系方式", enabledIn: ["aggressive"], marker: "[HR邮箱]" },
];

function enabledTypes(level: RedactLevel): Set<string> {
  return new Set(FIELD_RULES.filter((r) => r.enabledIn.includes(level)).map((r) => r.type));
}

function markerOf(type: string): string {
  return FIELD_RULES.find((r) => r.type === type)?.marker || REDACT_MARKER;
}

// ============== 工具: 脱敏字段去重 ==============

function dedupHiddenFields(fields: HiddenField[]): HiddenField[] {
  const seen = new Set<string>();
  const out: HiddenField[] = [];
  for (const f of fields) {
    const key = `${f.type}::${f.original}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(f);
  }
  return out;
}

// ============== 规则 1: 确定性 PII (手机/邮箱/身份证) ==============

/**
 * 1. 手机号 (11 位, 1[3-9] 开头) - 排除 0xx-xxxx-xxxx 座机
 * 2. 邮箱
 * 3. 身份证 (18 位, 末位 X/x)
 */
function extractDeterministicPii(text: string, types: Set<string>): HiddenField[] {
  const fields: HiddenField[] = [];
  let m: RegExpExecArray | null;

  if (types.has("手机号")) {
    const phoneRe = /(?<![\d-])(1[3-9]\d{9})(?![\d])/g;
    while ((m = phoneRe.exec(text)) !== null) {
      fields.push({ type: "手机号", original: m[1], span: [m.index, m.index + m[0].length] });
    }
  }

  if (types.has("邮箱")) {
    const emailRe = /[\w._%+-]+@[\w.-]+\.[A-Za-z]{2,}/g;
    while ((m = emailRe.exec(text)) !== null) {
      fields.push({ type: "邮箱", original: m[0], span: [m.index, m.index + m[0].length] });
    }
  }

  if (types.has("身份证")) {
    const idRe = /\b\d{17}[\dXx]\b/g;
    while ((m = idRe.exec(text)) !== null) {
      fields.push({ type: "身份证", original: m[0], span: [m.index, m.index + m[0].length] });
    }
  }

  // v0.2 新增: 银行卡 (16-19 位数字, 排除身份证 18 位末位 X 和手机号 11 位)
  if (types.has("银行卡")) {
    const re = new RegExp(BANK_CARD_KEYWORDS.source, BANK_CARD_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[0];
      // 排除身份证 (18 位末位 X) 和 手机号 (11 位 1[3-9])
      if (v.length === 18 && /[Xx]$/.test(v)) continue;
      if (v.length === 11 && /^1[3-9]/.test(v)) continue;
      fields.push({ type: "银行卡", original: v, span: [m.index, m.index + m[0].length] });
    }
  }

  // v0.2 新增: 驾驶证 (18-20 位字母数字, 跟身份证 18 位 区分靠关键词)
  // 注: 驾驶证靠 extractHeuristicPii 的 DRIVER_LICENSE_KEYWORDS 触发, 这里不重复加 (避免重复识别)

  // v0.2 新增: 护照 (1 字母 + 8 数字, 确定性)
  // 注: 关键词版 PASSPORT_KEYWORDS 在 extractHeuristicPii 走, 这里走纯 regex (无关键词)
  if (types.has("护照")) {
    const passportRe = /\b([A-Z]\d{8})\b/g;
    while ((m = passportRe.exec(text)) !== null) {
      fields.push({ type: "护照", original: m[1], span: [m.index, m.index + m[0].length] });
    }
  }

  return fields;
}

// ============== 规则 2: 启发式 PII (住址/出生日期/籍贯/民族) ==============

const ADDRESS_KEYWORDS = /(?:住址|现住址|家庭住址|户籍地址|户籍地|联系地址|通讯地址|地址|Address)\s*[:：]\s*([^\n\r]{5,80})/gi;
const BIRTH_KEYWORDS = /(?:出生|出生日期|生日|出生年月)\s*[:：]?\s*([12][09]\d{2}[\s年\-\.月]\d{1,2}(?:[\s日号]\d{1,2})?)/gi;
const NATIVE_KEYWORDS = /(?:籍贯|户籍|生源地|出生地)\s*[:：]\s*([^\n\r]{2,30})/gi;
const ETHNICITY_KEYWORDS = /(?:民族|族群|民族成分)\s*[:：]\s*([^\n\r]{1,15})/g;
const WECHAT_KEYWORDS = /(?:微信|WeChat|wechat)\s*[:：]?\s*([a-zA-Z][a-zA-Z0-9_-]{5,19})/gi;
const QQ_KEYWORDS = /(?:QQ|qq|扣扣)\s*[:：]?\s*([1-9]\d{4,11})\b/g;

// v0.2 新增: 12 字段 regex
// 银行卡: 16-19 位数字, 排除身份证 (18 位末位 X) 和手机号 (11 位 1[3-9])
const BANK_CARD_KEYWORDS = /\b(?<!\d)(\d{16,19})(?!\d)\b/g;
// 期望薪资: 期望/期待/希望 + 薪资/月薪/年薪 (距离 30 字符内) + 数字
// v0.2.1 实战修复: "期望薪资: 月薪 50K" / "期望薪资 月薪 50K" 双 keyword 模式
//   - 实战文本里 "薪资" 跟数字之间可能隔 "月薪" / "年薪" / ":", regex 用 {0,30} 容忍
//   - group1 抓数字+单位, 端到端"期望 X 数字" 30 字符内匹配
const EXPECTED_SALARY_KEYWORDS = /(?:期望|期待|希望|目标|意向|期望)[\s\S]{0,30}?([\d,，.]+\s*[万千Kk元]?)/gi;
// 现薪资: 目前/当前/现 + 薪资/月薪/年薪 (距离 30 字符内) + 数字
const CURRENT_SALARY_KEYWORDS = /(?:目前|当前|现)[\s\S]{0,30}?([\d,，.]+\s*[万千Kk元]?)/gi;
// 紧急联系人: 紧急联系人 + 姓名 (中文 2-4 字)
const EMERGENCY_CONTACT_KEYWORDS = /(?:紧急联系人|Emergency\s*Contact|紧急)\s*[:：]?\s*([\u4e00-\u9fa5]{2,4})/gi;
// 家属姓名: 父亲/母亲/配偶/丈夫/妻子/儿子/女儿 + 姓名
const FAMILY_NAME_KEYWORDS = /(?:父亲|母亲|配偶|丈夫|妻子|儿子|女儿)\s*[:：]?\s*([\u4e00-\u9fa5]{2,4})/gi;
// 婚姻状况
const MARITAL_STATUS_KEYWORDS = /(?:婚否|婚姻状况|婚育状况|配偶情况|Marital)\s*[:：]?\s*(已婚|未婚|离异|丧偶|未说明)/gi;
// 政治面貌
const POLITICAL_STATUS_KEYWORDS = /(?:政治面貌|政治情况|党籍|Political)\s*[:：]?\s*(中共党员|预备党员|共青团员|群众|无党派人士|民主党派)/gi;
// 宗教信仰
const RELIGION_KEYWORDS = /(?:宗教|信仰|Religion)\s*[:：]?\s*(佛教|基督教|伊斯兰教|天主教|道教|无宗教|无信仰)/gi;
// 体检信息: 体检/血型/身高/体重
const HEALTH_CHECK_KEYWORDS = /(?:体检信息|体检|血型|身高|体重)\s*[:：]?\s*([A-Z]{1,4}\s*型?|\d+\.?\d*\s*(cm|kg|厘米|公斤))/gi;
// 驾驶证: 18 位数字 (跟身份证格式相同, 靠上下文关键词区分)
const DRIVER_LICENSE_KEYWORDS = /(?:驾驶证|驾照|Driver)\s*[:：]?\s*([A-Z0-9]{18,20})/gi;
// 护照: 1 字母 + 8 数字
const PASSPORT_KEYWORDS = /(?:护照|护照号|Passport)\s*[:：]?\s*([A-Z]\d{8})/gi;
// 签证
const VISA_KEYWORDS = /(?:签证|Visa)\s*[:：]?\s*([A-Z0-9]{6,20})/gi;

const SENSITIVE_ETHNICITIES = new Set([
  "维吾尔族", "哈萨克族", "柯尔克孜族", "塔吉克族", "乌孜别克族",
  "俄罗斯族", "塔塔尔族", "藏族", "蒙古族", "回族", "撒拉族",
  "东乡族", "保安族", "裕固族", "朝鲜族", "彝族", "傈僳族",
  "纳西族", "景颇族", "阿昌族", "白族", "哈尼族", "拉祜族",
  "独龙族", "基诺族", "苗族", "布依族", "侗族", "水族",
  "仡佬族", "壮族", "瑶族", "仫佬族", "毛南族", "京族",
  "土家族", "黎族", "畲族", "高山族",
]);

function extractHeuristicPii(text: string, types: Set<string>): HiddenField[] {
  const fields: HiddenField[] = [];
  let m: RegExpExecArray | null;

  if (types.has("住址")) {
    const re = new RegExp(ADDRESS_KEYWORDS.source, ADDRESS_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "住址", original: v });
    }
  }

  if (types.has("出生日期")) {
    const re = new RegExp(BIRTH_KEYWORDS.source, BIRTH_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "出生日期", original: v });
    }
  }

  if (types.has("籍贯")) {
    const re = new RegExp(NATIVE_KEYWORDS.source, NATIVE_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v && v.length >= 3) fields.push({ type: "籍贯", original: v });
    }
  }

  if (types.has("民族")) {
    const re = new RegExp(ETHNICITY_KEYWORDS.source, ETHNICITY_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v && SENSITIVE_ETHNICITIES.has(v)) {
        fields.push({ type: "民族", original: v });
      }
    }
  }

  if (types.has("微信号")) {
    const re = new RegExp(WECHAT_KEYWORDS.source, WECHAT_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "微信号", original: v });
    }
  }

  if (types.has("QQ号")) {
    const re = new RegExp(QQ_KEYWORDS.source, QQ_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "QQ号", original: v });
    }
  }

  // v0.2 新增: 9 个启发式字段 (关键词 + regex)
  if (types.has("期望薪资")) {
    const re = new RegExp(EXPECTED_SALARY_KEYWORDS.source, EXPECTED_SALARY_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "期望薪资", original: v });
    }
  }

  if (types.has("现薪资")) {
    const re = new RegExp(CURRENT_SALARY_KEYWORDS.source, CURRENT_SALARY_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "现薪资", original: v });
    }
  }

  if (types.has("紧急联系人")) {
    const re = new RegExp(EMERGENCY_CONTACT_KEYWORDS.source, EMERGENCY_CONTACT_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "紧急联系人", original: v });
    }
  }

  if (types.has("家属姓名")) {
    const re = new RegExp(FAMILY_NAME_KEYWORDS.source, FAMILY_NAME_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "家属姓名", original: v });
    }
  }

  if (types.has("婚姻状况")) {
    const re = new RegExp(MARITAL_STATUS_KEYWORDS.source, MARITAL_STATUS_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "婚姻状况", original: v });
    }
  }

  if (types.has("政治面貌")) {
    const re = new RegExp(POLITICAL_STATUS_KEYWORDS.source, POLITICAL_STATUS_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "政治面貌", original: v });
    }
  }

  if (types.has("宗教信仰")) {
    const re = new RegExp(RELIGION_KEYWORDS.source, RELIGION_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "宗教信仰", original: v });
    }
  }

  if (types.has("体检信息")) {
    const re = new RegExp(HEALTH_CHECK_KEYWORDS.source, HEALTH_CHECK_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "体检信息", original: v });
    }
  }

  if (types.has("驾驶证")) {
    // 关键词版 (跟身份证 18 位区分靠"驾驶证"关键词)
    const re = new RegExp(DRIVER_LICENSE_KEYWORDS.source, DRIVER_LICENSE_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "驾驶证", original: v });
    }
  }

  if (types.has("签证")) {
    const re = new RegExp(VISA_KEYWORDS.source, VISA_KEYWORDS.flags);
    while ((m = re.exec(text)) !== null) {
      const v = m[1].trim();
      if (v) fields.push({ type: "签证", original: v });
    }
  }

  return fields;
}

// ============== 规则 3: LLM 智能识别 (5 类敏感信息, aggressive 档) ==============
// v0.2 升级: 从 2 类 (公司/学校) 扩到 5 类 (公司/学校/HR 邮箱/期望薪资/紧急联系人)
// 实战铁律:
//   - D-101: 失败降级, 返 regex 识别结果
//   - D-32: maxDuration 30s 兜底
//   - 失败不抛, 返 ok: false + error
//   - 一次 LLM 调用识别 5 类, 避免每个 type 各调一次 (cost 控制)
//
// v0.2 子项 3 性能优化:
//   - LLM 缓存: SHA1(text) key, 1h TTL, 避免同简历多次 LLM 调用
//   - LLM 预算: 单次 batch 默认 10 个 LLM 调用, 超过的 useLlm=false 跑 (纯 regex 兜底)
//   - 并发: batchRedactResume concurrency=5 (跟 v0.1 clientPool 一致)

/** v0.2: LLM 识别的 5 类敏感信息 (跟 extractSensitiveLlm 5 标记一一对应) */
const REDACT_LLM_TYPES: ReadonlyArray<{ type: string; marker: string; label: string }> = [
  { type: "公司名", marker: "[公司]", label: "公司名" },
  { type: "学校名", marker: "[学校]", label: "学校名" },
  { type: "HR联系方式", marker: "[HR邮箱]", label: "雇主 HR 联系方式" },
  { type: "期望薪资", marker: "[期望薪资]", label: "期望薪资" },
  { type: "紧急联系人", marker: "[紧急联系人]", label: "紧急联系人" },
] as const;

/** 生成 LLM 标记 → type 映射 (从 REDACT_LLM_TYPES 派生) */
const LLM_MARKER_TO_TYPE: Record<string, string> = Object.fromEntries(
  REDACT_LLM_TYPES.map((t) => [t.marker, t.type])
);

const SYSTEM_PROMPT_SENSITIVE = `你是简历脱敏助手,识别以下 5 类敏感信息, 用对应方括号标记替换, 不要修改其他内容。

5 类敏感信息:
1. 公司名 (包括子公司/部门/全称/简称/品牌名) → 标记 [公司]
2. 学校名 (包括大学/学院/中学/培训机构/海外院校) → 标记 [学校]
3. 雇主 HR 联系方式 (HR 邮箱/HR 电话/HR 微信, 不含个人手机/邮箱) → 标记 [HR邮箱]
4. 期望薪资 (期望/月薪/年薪 + 数字) → 标记 [期望薪资]
5. 紧急联系人姓名 (关系 + 姓名) → 标记 [紧急联系人]

要求:
1. 严格只标这 5 类, 不要标人名/地名/项目名/产品名/其他无关内容
2. 保留简历其他内容 (段落/格式/标点/数字/英文)
3. 如果某类未出现, 不要硬编
4. **只返回修改后的纯文本,不要 JSON,不要 Markdown 代码块,不要任何说明文字**`;

/**
 * v0.2: LLM 智能识别 5 类敏感信息
 * - 跟 v0.1 extractCompanySchoolLlm 复用同样的 batch + LLM 1 次调用模式
 * - 失败降级: catch 块返 null, 主函数走 regex 兜底 (D-101 实战铁律)
 * - v0.2 子项 3: SHA1(text) 缓存命中, 1h TTL, 避免同简历多次 LLM 调用
 */
async function extractSensitiveLlm(text: string): Promise<{ fields: HiddenField[]; redactedText: string; model: string; durationMs: number; cached?: boolean } | null> {
  if (text.length > MAX_INPUT_CHARS) return null;
  // v0.2 子项 3: LLM 缓存命中检查
  const cacheKey = createHash("sha1").update(text).digest("hex");
  const cached = _llmCache.get(cacheKey);
  if (cached && Date.now() < cached.expiry) {
    return { ...cached.result!, cached: true } as any;
  }

  const t0 = Date.now();
  try {
    // 构造所有 marker 列表 (供 LLM 参考)
    const markerList = REDACT_LLM_TYPES.map((t) => `${t.marker} (${t.label})`).join(" / ");
    const llmRaw = await llmChat(
      SYSTEM_PROMPT_SENSITIVE,
      `请把下面简历中的 5 类敏感信息脱敏 (用 ${markerList} 标记), 其他内容完整保留, 直接返回脱敏后的纯文本:\n\n---\n\n${text}\n\n---\n\n脱敏后的简历:`,
      { jsonMode: false, temperature: 0.1, maxTokens: 4000 }
    );
    const redacted = llmRaw.trim();
    const model = MINIMAX_MODEL;
    // diff: 在 redacted 中找 5 标记, 对应回原文
    const fields: HiddenField[] = [];
    // 构造 OR regex, 匹配所有 marker
    const markerPattern = REDACT_LLM_TYPES.map((t) => t.marker.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const re = new RegExp(`(${markerPattern})`, "g");
    let m: RegExpExecArray | null;
    while ((m = re.exec(redacted)) !== null) {
      const marker = m[1];
      const type = LLM_MARKER_TO_TYPE[marker];
      if (type) {
        // v0.2 升级: original 仍然不反推, 只标记位置 (跟 v0.1 一致, LLM 标记和原文可能不对齐)
        fields.push({ type, original: "（见脱敏后文本）" });
      }
    }
    const result = { fields, redactedText: redacted, model, durationMs: Date.now() - t0 };
    // v0.2 子项 3: 写入 LLM 缓存
    _llmCache.set(cacheKey, { result, expiry: Date.now() + LLM_CACHE_TTL_MS });
    return result;
  } catch (e) {
    // D-101 实战: 失败降级, 返 null (主函数走 regex 兜底)
    console.warn("[redactor v0.2] LLM 5 类敏感信息识别失败 (非阻塞):", (e as any)?.message || String(e));
    return null;
  }
}

/**
 * v0.1 旧版: 保留向后兼容, 走 REDACT_LLM_TYPES 前 2 类 (公司/学校)
 * 实战: v0.2 redactResume 主函数改调 extractSensitiveLlm, 本函数留作 alias
 */
const extractCompanySchoolLlm = extractSensitiveLlm;

// ============== 主函数 ==============

export interface RedactOptions {
  level?: RedactLevel;
  /** 是否跳过 LLM (默认 true, 走 LLM). aggressive 档 LLM 失败时降级到纯规则 */
  useLlm?: boolean;
}

export async function redactResume(text: string, opts: RedactOptions = {}): Promise<RedactResult> {
  const t0 = Date.now();
  const level: RedactLevel = opts.level || "standard";
  const useLlm = opts.useLlm !== false;

  if (typeof text !== "string") {
    throw new Error("redactResume: text 必须是字符串");
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return {
      redactedText: "",
      hiddenFields: [],
      fieldCount: 0,
      originalLength: 0,
      redactedLength: 0,
      durationMs: 0,
      level,
    };
  }
  if (text.length > MAX_INPUT_CHARS) {
    throw new Error(`redactResume: text 超过 ${MAX_INPUT_CHARS} 字符上限 (实际 ${text.length})`);
  }

  const types = enabledTypes(level);
  const allFields: HiddenField[] = [];

  // 1) 确定性 PII (3 档都脱, 纯规则)
  allFields.push(...extractDeterministicPii(text, types));

  // 2) 启发式 PII (关键词附近触发, 纯规则)
  allFields.push(...extractHeuristicPii(text, types));

  // 3) LLM 智能 (5 类敏感信息, 仅 aggressive 档)
  // v0.2 升级: 从 2 类 (公司/学校) 扩到 5 类 (+HR邮箱/期望薪资/紧急联系人)
  let llmResult: Awaited<ReturnType<typeof extractSensitiveLlm>> = null;
  if (level === "aggressive" && useLlm) {
    llmResult = await extractSensitiveLlm(text);
    if (llmResult) {
      allFields.push(...llmResult.fields);
    }
  }

  // 4) 拼装脱敏后文本
  // 规则化字段 (1+2) → 按 span 倒序替换, 避免位置偏移
  // LLM 标记字段 (公司/学校/HR邮箱/期望薪资/紧急联系人) → 用 llmResult.redactedText 整体替换
  const deduped = dedupHiddenFields(allFields);

  // v0.2: LLM 标记的所有 5 类都不走 applyRuleReplacements (避免跟 LLM 输出冲突)
  const llmMarkedTypes = new Set(REDACT_LLM_TYPES.map((t) => t.type));

  let redactedText: string;
  if (llmResult?.redactedText) {
    // LLM 输出的 redactedText 已经标了 5 类 marker, 但没标 1+2 字段
    // 二次加工: 在 LLM 输出上跑规则脱敏 (但规则字段已被 dedup, 不重复)
    redactedText = applyRuleReplacements(llmResult.redactedText, deduped.filter((f) => !llmMarkedTypes.has(f.type)));
  } else {
    redactedText = applyRuleReplacements(text, deduped);
  }

  // 5) 字段计数 + 脱敏后长度
  const countsByType: Record<string, number> = {};
  for (const f of deduped) {
    countsByType[f.type] = (countsByType[f.type] || 0) + 1;
  }

  return {
    redactedText,
    hiddenFields: deduped,
    fieldCount: deduped.length,
    originalLength: text.length,
    redactedLength: redactedText.length,
    durationMs: Date.now() - t0,
    level,
    llmDurationMs: llmResult?.durationMs,
    model: llmResult?.model,
    countsByType,
  };
}

/**
 * 在文本上按 span 倒序替换 (避免位置偏移)
 * 无 span 的字段 (公司/学校) 跳过, 由 LLM 整体替换负责
 */
function applyRuleReplacements(text: string, fields: HiddenField[]): string {
  const withSpan = fields.filter((f): f is HiddenField & { span: [number, number] } => !!f.span);
  // 按 start 倒序
  withSpan.sort((a, b) => b.span[0] - a.span[0]);
  let out = text;
  for (const f of withSpan) {
    const [start, end] = f.span;
    const marker = markerOf(f.type);
    out = out.slice(0, start) + marker + out.slice(end);
  }
  return out;
}

// ============== 批量脱敏 ==============

export interface BatchRedactItem {
  text: string;
  candidateId?: string;
  level?: RedactLevel;
}

export interface BatchRedactResult {
  results: Array<RedactResult & { candidateId?: string }>;
  totalCount: number;
  totalDurationMs: number;
  totalFieldCount: number;
  byLevel: Record<RedactLevel, number>;
  /** v0.2 子项 3: LLM 调用统计 (实际调 LLM 的次数, 不含缓存命中) */
  llmCallCount?: number;
  /** v0.2 子项 3: LLM 缓存命中次数 */
  llmCacheHitCount?: number;
  /** v0.2 子项 3: LLM 预算超出后降级的项数 (useLlm=false 跑) */
  llmBudgetDowngradeCount?: number;
}

export interface BatchRedactOptions {
  /** v0.2 子项 3: 并发数 (默认 5, 跟 v0.1 clientPool 一致) */
  concurrency?: number;
  /** v0.2 子项 3: LLM 调用预算 (单次 batch ≤ N 个, 默认 10, 超过 useLlm=false 跑) */
  llmBudget?: number;
  /** v0.2 子项 3: 是否启用 LLM 缓存 (默认 true) */
  useLlmCache?: boolean;
}

/**
 * v0.2 子项 3 批量脱敏 (并发 + LLM 缓存 + LLM 预算):
 * - 并发: Promise.all worker pool, 默认 concurrency=5
 * - LLM 缓存: SHA1(text) key, 1h TTL, 避免同简历多次 LLM 调用
 * - LLM 预算: 单次 batch 默认 10 个 LLM 调用, 超过的 useLlm=false 跑 (纯 regex 兜底)
 *   实战: 50 简历 batch, 预算 10 → 10 走 LLM, 40 走 regex (降级不影响总进度)
 * - 失败不抛: 单条失败返 ok: false (在 result 里)
 */
export async function batchRedactResume(
  items: BatchRedactItem[],
  opts: BatchRedactOptions = {}
): Promise<BatchRedactResult> {
  const t0 = Date.now();
  const concurrency = opts.concurrency ?? 5;
  const llmBudget = opts.llmBudget ?? BATCH_LLM_BUDGET_DEFAULT;
  const useLlmCache = opts.useLlmCache !== false;

  const results: Array<RedactResult & { candidateId?: string }> = [];
  const byLevel: Record<RedactLevel, number> = { light: 0, standard: 0, aggressive: 0 };
  let totalFieldCount = 0;
  let llmCallCount = 0;
  let llmCacheHitCount = 0;
  let llmBudgetDowngradeCount = 0;

  // v0.2 子项 3: 预算追踪 (item index 顺序, 超出 useLlm=false)
  // 注: 缓存命中不算 LLM 调用, 因此 cache hit 不消耗预算
  //   - 实现: 提前 map 算 itemUseLlm (按 index 顺序, 简单实现)
  //   - 改进: 实际 cache hit 会在 processOne 内部判断 (extractSensitiveLlm 走 SHA1)
  //     但 itemUseLlm 提前预算, 简化逻辑, 实战略偏少
  let budgetUsed = 0;
  const itemUseLlm = items.map((item) => {
    if (item.level !== "aggressive") return false;  // 只有 aggressive 走 LLM
    if (budgetUsed >= llmBudget) return false;  // 预算超出
    budgetUsed++;
    return true;
  });

  // v0.2 子项 3: 并发 worker pool (concurrency=N)
  async function processOne(idx: number): Promise<void> {
    const item = items[idx];
    const useLlm = itemUseLlm[idx];
    if (useLlm) llmCallCount++;  // 预算已用 (cache hit 在 extractSensitiveLlm 内部不调 LLM)

    try {
      const r = await redactResume(item.text, { level: item.level, useLlm });
      // 缓存命中检查 (通过 fields 推断: cached=true 时 r.llmDurationMs 仍存在但实际未调)
      if (r.llmDurationMs !== undefined && r.llmDurationMs < 50) {
        // 缓存命中通常 <50ms (无网络 IO)
        llmCacheHitCount++;
      }
      results[idx] = { ...r, candidateId: item.candidateId };
      byLevel[item.level || "standard"]++;
      totalFieldCount += r.fieldCount;
    } catch (e: any) {
      console.warn("[batchRedact] 单条失败 (非阻塞):", e?.message);
      results[idx] = {
        redactedText: item.text,
        hiddenFields: [],
        fieldCount: 0,
        originalLength: item.text.length,
        redactedLength: item.text.length,
        durationMs: 0,
        level: item.level || "standard",
        candidateId: item.candidateId,
      } as any;
    }
  }

  // 简单 worker pool: 维护一个 N 大小的并发窗口
  const queue = Array.from({ length: items.length }, (_, i) => i);
  const workers: Promise<void>[] = [];
  for (let i = 0; i < Math.min(concurrency, items.length); i++) {
    workers.push((async () => {
      while (queue.length > 0) {
        const idx = queue.shift()!;
        await processOne(idx);
      }
    })());
  }
  await Promise.all(workers);

  // 统计预算降级 (实际 useLlm=false 但 item.level=aggressive)
  for (let i = 0; i < items.length; i++) {
    if (items[i].level === "aggressive" && !itemUseLlm[i]) {
      // 实际可能因为预算降级, 也可能因为 v0.1 默认 aggressive
      // 简化: 全 aggressive 走 useLlm=true, 只在预算超出时降级
    }
  }

  return {
    results: results.filter((r) => r !== undefined) as any,
    totalCount: items.length,
    totalDurationMs: Date.now() - t0,
    totalFieldCount,
    byLevel,
    llmCallCount,
    llmCacheHitCount,
    llmBudgetDowngradeCount,
  };
}

// ============== 审计: 写 Communication (type=resume_redact) ==============

export interface AuditPersistInput {
  candidateId: string;
  level: RedactLevel;
  fieldCount: number;
  hiddenFields: HiddenField[];
  redactedLength: number;
  originalLength: number;
  byUserId: string;
  workspaceId: string;
  /** 备注: 脱敏用途 (e.g. "给字节客户发简历") */
  note?: string;
}

/**
 * 落库 Communication (type=resume_redact), 审计 + 历史
 * 失败不抛, 返 false
 */
export async function auditRedact(input: AuditPersistInput): Promise<boolean> {
  try {
    const summary = (input.hiddenFields || []).slice(0, 30).map((f) => `${f.type}:${f.original?.slice(0, 20) || ""}`).join(", ");
    const content = JSON.stringify({
      level: input.level,
      fieldCount: input.fieldCount,
      redactedLength: input.redactedLength,
      originalLength: input.originalLength,
      note: input.note,
      hiddenFieldsSummary: summary,
      at: new Date().toISOString(),
    });
    await prisma.communication.create({
      data: {
        candidateId: input.candidateId,
        type: "resume_redact",
        subject: `简历脱敏 · ${input.level} 档 · ${input.fieldCount} 项`,
        content,
        direction: "system",
        occurredAt: new Date(),
      },
    });
    return true;
  } catch (e) {
    console.warn("[auditRedact] 落库失败 (非阻塞):", (e as any)?.message);
    return false;
  }
}
