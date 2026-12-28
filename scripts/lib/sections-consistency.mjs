// 简历段落一致性判定 (2026-11-30 第二十一轮)
//
// 背景: 候选人的经历有两份存储 ——
//   ① Candidate 主表上的 JSON 字符串 (workExperiences / projectExperiences / education), 老口径
//   ② 三张子表 (WorkExperience / ProjectExperience / Education), 新口径, 画像只读这里
//
// 两条写入路径: 自动导入 (ingest / candidate-importer) 会双写; 手工编辑只写子表。
// 写入失败在导入链路里是**只告警不抛** (候选人已入库, 不该回滚), 于是可能出现
// "主表 JSON 有内容、子表 0 行" 这种状态 —— 画像读子表, 看到的就是"这人没有工作经历"。
//
// 判定原则: 不做猜测, 只比对两份存储的条数与内容是否存在。
//   raw-only     主表有、子表空      → 该重建子表 (不需要重新调 LLM, JSON 里有结构)
//   count-mismatch 两边条数不同      → 需要人工看哪份更新
//   table-only   子表有、主表空      → 正常 (v0.7.36 起手工编辑只写子表)
//   ok           两边都有且条数一致
//   empty        两边都没有

/** 把主表上的 JSON 字符串解析成数组长度; 解析不出来返回 -1 (表示"有内容但读不懂") */
export function rawCount(v) {
  if (v === null || v === undefined) return 0;
  // 已经是数组/对象时直接数, 不要走 String() —— String([{...}]) 会变成 "[object Object]"
  if (Array.isArray(v)) return v.length;
  const s = String(v).trim();
  if (!s || s === "[]" || s === "{}" || s === "null") return 0;
  try {
    const arr = JSON.parse(s);
    if (Array.isArray(arr)) return arr.length;
    if (arr && typeof arr === "object") return Object.keys(arr).length;
    return 0;
  } catch {
    // 自由文本形态 (如 "2015-2019 某公司 工程师") —— 有内容但无法计数
    return -1;
  }
}

const STATE_TEXT = {
  "raw-only": "主表有内容但子表为空 —— 画像会当此人没有这段经历",
  "count-mismatch": "主表与子表条数不一致 —— 两份存储有一份过期",
  "table-only": "只有子表有数据 (手工编辑口径, 正常)",
  ok: "一致",
  empty: "两边都空",
};

/**
 * @param {{rawWork:any, rawProject:any, rawEdu:any}} raw 主表三列原值
 * @param {{works:number, projects:number, educations:number}} tables 子表行数
 */
export function classifyConsistency(raw, tables) {
  const pairs = [
    { key: "work", label: "工作经历", rawN: rawCount(raw.rawWork), tblN: tables.works },
    { key: "project", label: "项目经历", rawN: rawCount(raw.rawProject), tblN: tables.projects },
    { key: "edu", label: "教育经历", rawN: rawCount(raw.rawEdu), tblN: tables.educations },
  ];

  const rawOnly = pairs.filter((p) => p.rawN > 0 && p.tblN === 0);
  const mismatch = pairs.filter((p) => p.rawN > 0 && p.tblN > 0 && p.rawN !== p.tblN);
  const tableOnly = pairs.filter((p) => p.rawN === 0 && p.tblN > 0);
  const unreadable = pairs.filter((p) => p.rawN === -1 && p.tblN === 0);

  const anyData = pairs.some((p) => p.rawN > 0 || p.rawN === -1 || p.tblN > 0);
  let state;
  if (!anyData) state = "empty";
  else if (rawOnly.length > 0 || unreadable.length > 0) state = "raw-only";
  else if (mismatch.length > 0) state = "count-mismatch";
  else if (tableOnly.length > 0) state = "table-only";
  else state = "ok";

  return {
    state,
    text: STATE_TEXT[state],
    pairs,
    // 可重建的两类都算: 结构化 JSON (rawN>0) + 自由文本 (rawN===-1)。
    //
    // 自由文本必须收进来 —— 教育侧有 educationFromFreeText 兜底解析
    // (库里真实存在 education="清华大学 本科" 这种早期手工录入形态),
    // 若把它排除在 fixable 之外, 这类候选人就永远补不上教育子表,
    // 而画像的「学历层次」「院校层次」会一直判"数据不足"。
    // 工作/项目侧没有自由文本兜底, 传进去映射出 0 行, 是无害的空转。
    fixable: [...rawOnly, ...unreadable].map((p) => p.key),
    unreadable: unreadable.map((p) => p.key),
    mismatch: mismatch.map((p) => p.key),
  };
}

/** 需要人/脚本处理的严重状态 */
export function needsAction(state) {
  return state === "raw-only" || state === "count-mismatch";
}
