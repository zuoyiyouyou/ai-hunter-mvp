// AI Hunter · 标签模板 ([ xxx ] 空位) 填充
//
// 职责:
//   - 把推荐报告数据填写进上传的「中文标签 + [ xxx ] 空位」Word 模板
//   - 已知事实字段 (客户/职位/姓名/年龄/学历/专业/工作年限/地点/薪酬) 用确定性映射, 保证与报告一致
//   - 其余内容 (推荐理由分项、公司介绍、职责业绩、项目经历、教育经历等) 由 LLM 一次调用按模板上下文填写
//   - LLM 失败时退回确定性字段, 不抛错 (空位保持原文)
//
// 依赖: docx-export 的 LabelSlot 类型 + llm(llmChat/safeJsonParse)

import { llmChat, safeJsonParse } from "@/lib/llm";
import type { LabelSlot } from "@/lib/docx-export";

export interface LabelFillResult {
  values: Record<string, string>;
  filledSlots: number;
  totalSlots: number;
  deterministicOverrides: number;
  source: "llm" | "llm+deterministic" | "deterministic" | "none";
  error?: string;
}

const MAX_SLOT_VALUE_CHARS = 2500;
const MAX_LLM_SLOTS = 24;

function asArray(v: any): any[] {
  return Array.isArray(v) ? v : [];
}

function asStringArray(v: any): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x == null ? "" : x)).filter((s) => s.trim().length > 0);
}

function shanghaiDate(input: any): string {
  const d = input instanceof Date ? input : new Date(input);
  if (isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

const RECOMMENDATION_LABEL_MAP: Record<string, string> = {
  strong_recommend: "强烈推荐",
  recommend: "推荐",
  cautious: "谨慎考虑",
  not_recommend: "不推荐",
};

// ============== 确定性映射 (结构化事实字段) ==============

function cleanText(v: any): string {
  if (v == null) return "";
  return String(v).trim();
}

function numberedList(items: string[]): string {
  const list = (items || []).map((x) => String(x || "").replace(/^[•\-\s]+/, "").trim()).filter(Boolean);
  if (list.length === 0) return "—";
  return list.map((t, i) => `${i + 1}、${t}`).join("\n");
}

function extractAnnualPackage(current: string): string {
  const m = String(current || "").match(/年包\s*[:：]?\s*([^，；;）)]+)/);
  return m ? m[1].trim() : "";
}

/**
 * 按模板结构把报告里的结构化字段确定性填入空位:
 *   - 头部标签: 推荐企业/推荐职位/候选人/姓名/性别/年龄/学历/专业/工作年限/地点/薪酬
 *   - 工作经历: 段落内 3 空位 (时间/公司/职位) 起始新一段; 其后按标签归属本次经历
 *   - 项目经历: 按「项目名称」切分项目段, 后续标签归属该项目
 *   - 教育经历: 每个含空位段落是一行, 2 空位=[学校,专业] / 3=[学校,专业,学位] / 4=[时间,学校,专业,学位]
 *   - 报告无数据源的字段填 "—"; 公司介绍/推荐理由等需要撰写的空位留给 LLM
 */
export function buildDeterministicLabelValues(
  report: any,
  sections: any,
  slots: LabelSlot[],
): Record<string, string> {
  const r = report || {};
  const s = sections || {};
  const b = s.basicInfo || {};
  const salary = s.salary || {};
  const candidateName = cleanText(b.name || r.candidate?.name);
  const clientName = cleanText(r.clientName);
  const jobTitle = cleanText(r.jobTitle);

  const ageText = cleanText(b.age);
  const workYearsText = cleanText(b.workYears);
  const workList = asArray(s.workExperience);
  const projectList = asArray(s.projects);
  const eduList = asArray(s.education);

  const paraSlotCount = new Map<number, number>();
  for (const slot of slots) {
    paraSlotCount.set(slot.paragraphIndex, (paraSlotCount.get(slot.paragraphIndex) || 0) + 1);
  }

  const out: Record<string, string> = {};
  let workBlock = -1;
  let lastWorkPara = -1;
  let projectBlock = -1;
  let lastProjectNamePara = -1;
  let eduRow = -1;
  let lastEduPara = -1;

  for (const slot of slots) {
    const label = String(slot.label || "").replace(/\s+/g, "");
    const hint = String(slot.hint || "");
    const sec = String(slot.section || "").replace(/\s+/g, "");
    const para = String(slot.paragraph || "");
    const paraCount = paraSlotCount.get(slot.paragraphIndex) || 1;

    // ---------- 工作经历 / 工作经验 (含经历分块) ----------
    if (/工作经历/.test(sec)) {
      const isBlockHeaderPara = paraCount >= 2 && !/[：:]/.test(para);
      if (isBlockHeaderPara) {
        if (slot.paragraphIndex !== lastWorkPara) {
          workBlock++;
          lastWorkPara = slot.paragraphIndex;
        }
        const w = workList[workBlock];
        const pick = [w?.period, w?.company, w?.position][slot.indexInParagraph];
        out[slot.id] = cleanText(pick) || "—";
        continue;
      }
      if (workBlock < 0) workBlock = 0;
      const w = workList[workBlock];
      if (label.includes("公司介绍") || label.includes("公司简介")) continue; // LLM 撰写
      if (label.includes("汇报对象")) {
        out[slot.id] = cleanText(w?.reportTo) || "—";
      } else if (label.includes("下属")) {
        out[slot.id] = cleanText(w?.subordinates) || "—";
      } else if (label.includes("工作职责") || label.includes("主要职责")) {
        out[slot.id] = numberedList(asStringArray(w?.responsibilities));
      } else if (label.includes("工作业绩") || label.includes("核心业绩")) {
        out[slot.id] = numberedList(asStringArray(w?.achievements));
      } else if (label.includes("看机会") || label.includes("离职原因")) {
        out[slot.id] = cleanText(w?.reason) || "—";
      } else if (label.includes("工作地点") || label.includes("部门")) {
        out[slot.id] = "—";
      }
      continue;
    }

    // ---------- 项目经历 ----------
    if (/项目经历|项目经验/.test(sec)) {
      if (label.includes("项目名称") || label.includes("项目名")) {
        if (projectBlock < 0 || slot.paragraphIndex !== lastProjectNamePara) {
          projectBlock++;
          lastProjectNamePara = slot.paragraphIndex;
        }
        const p = projectList[projectBlock];
        out[slot.id] = cleanText(p?.name) || "—";
        continue;
      }
      if (projectBlock < 0) projectBlock = 0;
      const p = projectList[projectBlock];
      if (label.includes("项目职务") || label.includes("项目角色") || label.includes("角色")) {
        out[slot.id] = cleanText(p?.role) || "—";
      } else if (label.includes("项目周期") || label.includes("项目时间")) {
        out[slot.id] = cleanText(p?.period) || "—";
      } else if (label.includes("项目描述") || label.includes("项目内容")) {
        out[slot.id] = cleanText(p?.description) || "—";
      } else if (
        label.includes("项目职责") ||
        label.includes("项目业绩") ||
        label.includes("所在公司")
      ) {
        out[slot.id] = "—";
      } else if (hint.includes("荣誉") || hint.includes("证书") || hint.includes("培训")) {
        out[slot.id] = "—";
      }
      continue;
    }

    // ---------- 教育经历 ----------
    if (/教育经历|教育背景/.test(sec)) {
      if (slot.paragraphIndex !== lastEduPara) {
        eduRow++;
        lastEduPara = slot.paragraphIndex;
      }
      const edu = eduList[eduRow];
      const keys =
        paraCount >= 4
          ? ["period", "school", "major", "degree"]
          : paraCount === 3
            ? ["school", "major", "degree"]
            : paraCount === 2
              ? ["school", "major"]
              : ["school"];
      const key = keys[Math.min(slot.indexInParagraph, keys.length - 1)];
      out[slot.id] = cleanText(edu?.[key as keyof typeof edu]) || "—";
      continue;
    }

    // ---------- 头部 / 薪酬 (以及其它常见标签) ----------
    if (hint.includes("年份")) {
      out[slot.id] = "—"; // 出生年份无数据源, 不按年龄推算
      continue;
    }
    if (label.includes("推荐企业")) {
      out[slot.id] = clientName || "—";
    } else if (label.includes("推荐职位")) {
      out[slot.id] = jobTitle || "—";
    } else if (label === "候选人" || label === "姓名") {
      out[slot.id] = candidateName || "—";
    } else if (label === "性别") {
      out[slot.id] = cleanText(b.gender) || "—";
    } else if (label === "年龄" || (label.startsWith("年龄") && !label.includes("年份"))) {
      out[slot.id] = ageText || "—";
    } else if (label === "最高学历" || label === "学历") {
      out[slot.id] = cleanText(b.education) || "—";
    } else if (label === "专业名称" || label === "专业") {
      out[slot.id] = cleanText(b.major) || "—";
    } else if (label === "工作经验" || label === "工作年限") {
      out[slot.id] = workYearsText || "—";
    } else if (label === "目前工作地点" || label === "所在地") {
      out[slot.id] = cleanText(b.location) || "—";
    } else if (label.includes("年包")) {
      out[slot.id] = extractAnnualPackage(cleanText(salary.current)) || "—";
    } else if (label.includes("目前薪酬")) {
      const cur = cleanText(salary.current).replace(/^税前\s*/, "");
      out[slot.id] = cur || "—";
    } else if (label.includes("期望薪酬")) {
      out[slot.id] = cleanText(salary.expected) || "—";
    } else if (
      label.includes("籍贯") ||
      label.includes("婚育") ||
      label.includes("家庭地点") ||
      label.includes("期望工作地点") ||
      label.includes("离职周期") ||
      label.includes("到岗时间")
    ) {
      out[slot.id] = "—";
    }
    // 未命中的 (如 推荐理由 分项 / 公司介绍) 留给 LLM
  }
  return out;
}

// ============== 报告上下文 (给 LLM) ==============

function buildReportContext(report: any, sections: any) {
  const r = report || {};
  const s = sections || {};
  const b = s.basicInfo || {};
  const rec = s.aiRecommendation || {};

  return {
    clientName: r.clientName || "",
    jobTitle: r.jobTitle || "",
    reportDate: shanghaiDate(r.createdAt),
    candidateName: b.name || r.candidate?.name || "",
    recommendation: RECOMMENDATION_LABEL_MAP[String(r.recommendation || "")] || r.recommendation || "",
    overallScore: r.overallScore ?? null,
    matchScore: r.matchScore ?? null,
    basicInfo: {
      name: b.name || "",
      gender: b.gender || "",
      age: b.age ?? null,
      education: b.education || "",
      workYears: b.workYears ?? null,
      major: b.major || "",
      school: b.school || "",
      location: b.location || "",
    },
    selfEvaluation: s.selfEvaluation || "",
    salary: {
      current: s.salary?.current || "",
      expected: s.salary?.expected || "",
    },
    education: asArray(s.education).map((e: any) => ({
      period: e?.period || "",
      school: e?.school || "",
      major: e?.major || "",
      degree: e?.degree || "",
    })),
    workExperience: asArray(s.workExperience).map((w: any) => ({
      period: w?.period || "",
      company: w?.company || "",
      position: w?.position || "",
      reportTo: w?.reportTo || "",
      subordinates: w?.subordinates || "",
      responsibilities: asStringArray(w?.responsibilities),
      achievements: asStringArray(w?.achievements),
      reason: w?.reason || "",
    })),
    projects: asArray(s.projects).map((p: any) => ({
      name: p?.name || "",
      period: p?.period || "",
      role: p?.role || "",
      description: p?.description || "",
    })),
    aiRecommendation: {
      strengths: asStringArray(rec.strengths),
      concerns: asStringArray(rec.concerns),
      keyPoints: asStringArray(rec.keyPoints),
    },
  };
}

/** 把模板段落里的 [ ... ] 换成 {{slotId}} (目标空位) 或已填好的值 (上下文) */
function renderSlotParagraphs(
  slots: LabelSlot[],
  targetIds?: string[],
  prefilled?: Record<string, string>,
): string[] {
  const targetSet =
    Array.isArray(targetIds) && targetIds.length > 0 ? new Set(targetIds) : null;
  const byPara = new Map<number, LabelSlot[]>();
  for (const slot of slots) {
    const list = byPara.get(slot.paragraphIndex);
    if (list) list.push(slot);
    else byPara.set(slot.paragraphIndex, [slot]);
  }
  const paraKeys = [...byPara.keys()].sort((a, b) => a - b);

  // 指定了目标空位时, 只发送: 含目标空位的段落 + 同章节紧邻的上一段 (提供上下文),
  // 避免把整份 62 个空位的模板都塞给模型导致 reasoning 超长
  let selectedKeys = paraKeys;
  if (targetSet) {
    const keep = new Set<number>();
    paraKeys.forEach((key, i) => {
      const list = byPara.get(key)!;
      if (list.some((s) => targetSet.has(s.id))) {
        keep.add(key);
        const prevKey = i > 0 ? paraKeys[i - 1] : null;
        if (prevKey != null) {
          const prevList = byPara.get(prevKey)!;
          if ((prevList[0].section || "") === (list[0].section || "")) keep.add(prevKey);
        }
      }
    });
    selectedKeys = paraKeys.filter((k) => keep.has(k));
  }

  const lines: string[] = [];
  for (const key of selectedKeys) {
    const list = byPara.get(key)!;
    const paragraph = list[0].paragraph;
    let counter = 0;
    const rendered = paragraph.replace(/\[[^\[\]\r\n]{0,120}\]/g, () => {
      const slot = list[counter];
      counter++;
      if (!slot) return "";
      if (!targetSet || targetSet.has(slot.id)) return `{{${slot.id}}}`;
      const v = prefilled ? prefilled[slot.id] : undefined;
      if (typeof v === "string" && v.trim()) return v.replace(/\r?\n/g, " / ");
      return `[ ${slot.hint || "xxx"} ]`;
    });
    const section = list[0].section ? `（章节：${list[0].section}）` : "";
    lines.push(`段落${key}${section}：${rendered}`);
  }
  return lines;
}

const FILL_SYSTEM_PROMPT = `你是资深猎头顾问兼推荐报告撰写专家。你的任务：把候选人推荐报告的数据填入公司 Word 模板的标签空位。

必须遵守：
1. 只输出一个 JSON 对象，不要 Markdown 代码块，不要任何解释文字。
2. JSON 的 key 必须严格等于给定的 slotId，value 是要填入空位的中文纯文本；不要遗漏任何 slotId，不要新增 key。
3. 只能使用报告数据中的事实，不得编造公司、数字、时间或经历；报告数据里没有的字段填 "—"。
4. 模板空位后的固定文字不要重复写进 value（例如模板是 "{{slotId}}有限公司"，value 只写公司名）。
5. 模板含 AI 参考提示词时（如公司介绍要求 150 字），按提示词要求依据报告数据或公开常识撰写精炼文字，不得虚构具体数字。
6. 多项内容或职责业绩用 "1、2、3、" 编号并以 \\n 分行；其余 value 内不要出现方括号 [] 或 {{ }}。\n7. 直接给出 JSON 结果，不要反复推敲：公司介绍约 150 字，推荐理由每项 60-100 字；报告数据没有的字段填 "—"。`;

export function buildFillUserPrompt(
  report: any,
  sections: any,
  slots: LabelSlot[],
  targetIds?: string[],
  prefilled?: Record<string, string>,
): string {
  const ctx = JSON.stringify(buildReportContext(report, sections));
  const paragraphs = renderSlotParagraphs(slots, targetIds, prefilled).join("\n");
  const targets =
    Array.isArray(targetIds) && targetIds.length > 0
      ? slots.filter((s) => targetIds.includes(s.id))
      : slots;
  const targetLines = targets
    .map((s) => {
      const sec = s.section ? `章节：${s.section}；` : "";
      const label = s.label ? `空位前标签：${s.label}；` : "";
      return `- ${s.id}（${sec}${label}空位提示：${s.hint || "无"}）`;
    })
    .join("\n");
  return `请把下面这份候选人推荐报告的内容填入 Word 模板的标签空位。

【报告数据 JSON】
${ctx}

【模板段落（{{slotId}} 为待填空位；空位前后的固定文字属于模板，不要改动）】
${paragraphs}

【本次只需要填写以下 ${targets.length} 个空位（其余空位已由系统填好，不要输出其它 key）】
${targetLines}

【输出】
一个只包含上述 slotId 的 JSON 对象，value 为填入文本。示例：{"p31_0":"某科技有限公司是国内领先的……"}`;
}

/** LLM 失败时的兜底: 剩余需撰写空位用报告已有要点填, 其余填 "—" (避免导出残留 [ xxx ]) */
export function buildProseFallbackValues(
  report: any,
  sections: any,
  slots: LabelSlot[],
): Record<string, string> {
  const rec = sections?.aiRecommendation || {};
  const out: Record<string, string> = {};
  for (const slot of slots) {
    const label = String(slot.label || "").replace(/\s+/g, "");
    if (label.includes("优势")) {
      out[slot.id] = numberedList(asStringArray(rec.strengths));
    } else if (label.includes("经验")) {
      out[slot.id] = numberedList(asStringArray(rec.keyPoints));
    } else {
      out[slot.id] = "—";
    }
  }
  return out;
}

// ============== 主入口 ==============

export async function fillLabelTemplate(
  report: any,
  sections: any,
  slots: LabelSlot[],
): Promise<LabelFillResult> {
  const list = Array.isArray(slots) ? slots : [];
  const values: Record<string, string> = {};

  // 1. 结构化字段确定性映射 (同一份报告取值稳定, 防止 LLM 改写事实)
  const det = buildDeterministicLabelValues(report, sections, list);
  let overrides = 0;
  for (const [id, v] of Object.entries(det)) {
    if (typeof v === "string" && v.trim()) {
      values[id] = v.trim();
      overrides++;
    }
  }

  // 2. 剩余空位 (公司介绍/推荐理由等需撰写的文本) 交给 LLM, 一次调用
  const remaining = list.filter((s) => !values[s.id]).slice(0, MAX_LLM_SLOTS);
  let llmOk = false;
  let error: string | undefined;
  if (remaining.length > 0) {
    try {
      const targetIds = remaining.map((s) => s.id);
      // M3.1-Flash 是 reasoning 模型: reasoning token 也算在 completion 预算里,
      // 预算太小会把 JSON 截断成空串 (实测 3500 打满返回 "{}"), 给足 8000
      const maxTokens = 8000;
      const raw = await llmChat(
        FILL_SYSTEM_PROMPT,
        buildFillUserPrompt(report, sections, list, targetIds, values),
        { temperature: 0.2, jsonMode: true, maxTokens, timeout: 90000 },
      );
      const parsed: any = safeJsonParse(raw);
      const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      for (const id of targetIds) {
        const v = obj[id];
        if (typeof v !== "string" && typeof v !== "number") continue;
        let text = String(v).replace(/\r\n?/g, "\n").trim();
        if (!text) continue;
        if (/^\{\{.*\}\}$/.test(text)) continue;
        if (text.length > MAX_SLOT_VALUE_CHARS) text = text.slice(0, MAX_SLOT_VALUE_CHARS);
        values[id] = text;
        llmOk = true;
      }
    } catch (e: any) {
      error = String(e?.message || e).slice(0, 200);
      console.warn("[label-template-fill] LLM 填充失败, 仅使用确定性字段:", error);
    }
  }

  // 3. 兜底: LLM 失败或漏填的空位也要有值, 不让导出文档残留 [ xxx ]
  const fallback = buildProseFallbackValues(report, sections, list);
  for (const slot of list) {
    if (values[slot.id] && values[slot.id].trim()) continue;
    const fb = fallback[slot.id];
    if (typeof fb === "string" && fb.trim()) values[slot.id] = fb;
  }

  const filledSlots = list.filter(
    (s) => typeof values[s.id] === "string" && values[s.id].trim().length > 0,
  ).length;

  const source: LabelFillResult["source"] = llmOk
    ? overrides > 0
      ? "llm+deterministic"
      : "llm"
    : filledSlots > 0
      ? "deterministic"
      : "none";

  return {
    values,
    filledSlots,
    totalSlots: list.length,
    deterministicOverrides: overrides,
    source,
    ...(error ? { error } : {}),
  };
}
