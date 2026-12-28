// AI Hunter · CSV / TSV 解析 + 品聘 30 字段表头映射 + 重复简历策略常量 (2026-12-28 品聘借鉴 · 第 7 项)
//
// 为什么单独成模块:
//   - 浏览器端 (Excel 导入中心) 和服务端 (/api/candidates/import) 共用同一份字段口径与策略常量;
//   - CSV 解析是纯函数, 可以直接用 node:test 覆盖带引号/逗号转义/换行等边界情况。
//
// 说明: 项目不引入 xlsx 二进制解析依赖, 导入中心只接收 CSV / TSV 文本
//       (Excel 文件请在 Excel / WPS 中「另存为 → CSV」后上传)。

// ============== 重复简历处理策略 (品聘口径) ==============

/** 三种可选策略: skip=重复不入库(默认) / replace=替换旧简历且原简历存附件 / attach=重复简历存为原简历附件 */
export const DUPLICATE_STRATEGIES = ["skip", "replace", "attach"] as const;
export type DuplicateStrategy = (typeof DUPLICATE_STRATEGIES)[number];

/** 默认策略: 重复简历不入库, 仅跳过并在结果中报告 */
export const DEFAULT_DUPLICATE_STRATEGY: DuplicateStrategy = "skip";

/** 兼容历史去重策略 3 (keep-both 新旧并存): 仅服务端 API 接受, 界面不暴露 */
export const LEGACY_KEEP_BOTH_STRATEGY = "keep-both";
export type NormalizedDuplicateStrategy = DuplicateStrategy | typeof LEGACY_KEEP_BOTH_STRATEGY;

export interface DuplicateStrategyOption {
  value: DuplicateStrategy;
  label: string;
  desc: string;
}

export const DUPLICATE_STRATEGY_OPTIONS: DuplicateStrategyOption[] = [
  {
    value: "skip",
    label: "跳过重复（默认，重复简历不入库）",
    desc: "命中重复的简历不入库，只跳过并在结果里报告（不修改已有候选人）。",
  },
  {
    value: "replace",
    label: "重复简历替换已存在简历（原简历存为附件）",
    desc: "用新简历替换已有候选人的简历内容，原简历原文存为附件并保留在历史里。",
  },
  {
    value: "attach",
    label: "重复简历存为原简历附件（不覆盖正文）",
    desc: "已有候选人的简历正文不动，新简历作为附件挂到原候选人下并写入历史版本。",
  },
];

/**
 * 归一化请求里传来的策略值。
 * - 未知 / 缺省 → 默认 skip (重复不入库)
 * - "keep-both" 保留为兼容现有策略 3 (新旧并存)
 */
export function normalizeDuplicateStrategy(raw: unknown): NormalizedDuplicateStrategy {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "replace" || v === "attach" || v === "skip") return v;
  if (v === LEGACY_KEEP_BOTH_STRATEGY) return LEGACY_KEEP_BOTH_STRATEGY;
  return DEFAULT_DUPLICATE_STRATEGY;
}

// ============== 品聘 30 字段清单 (表头映射口径) ==============

export interface ImportFieldDef {
  /** 发往导入 API 的规范字段名 (对应 Candidate/解析产物字段) */
  key: string;
  /** 品聘式字段中文名 (表头精确匹配) */
  label: string;
  /** 常见别名 (归一后精确匹配) */
  aliases: string[];
}

export const IMPORT_FIELDS: ImportFieldDef[] = [
  { key: "name", label: "姓名", aliases: ["候选人姓名", "名字", "candidate name", "name"] },
  { key: "currentCompany", label: "公司", aliases: ["当前公司", "现公司", "公司名称", "所在公司", "current company", "company"] },
  { key: "currentPosition", label: "职位", aliases: ["当前职位", "现职位", "岗位", "职务", "position", "title"] },
  { key: "email", label: "邮箱", aliases: ["电子邮箱", "邮箱地址", "邮件", "email", "e-mail", "mail"] },
  { key: "phone", label: "手机", aliases: ["手机号", "手机号码", "移动电话", "mobile", "cell"] },
  { key: "birthDate", label: "出生日期", aliases: ["出生年月", "生日", "birthday", "birth"] },
  { key: "location", label: "城市", aliases: ["所在城市", "现居城市", "居住城市", "目前城市", "city"] },
  { key: "totalWorkYears", label: "工作年限", aliases: ["从业年限", "工龄", "年限", "work years", "years"] },
  { key: "industryExp", label: "行业", aliases: ["所在行业", "行业领域", "行业经验", "industry"] },
  { key: "jobFunction", label: "职能", aliases: ["职能类别", "岗位职能", "职能方向", "function"] },
  { key: "education", label: "教育经历", aliases: ["教育背景", "education"] },
  { key: "workExperiences", label: "工作经历", aliases: ["工作履历", "职业经历", "work experience"] },
  { key: "gender", label: "性别", aliases: ["sex", "gender"] },
  { key: "subject", label: "主题", aliases: ["简历主题", "标题", "subject"] },
  { key: "languages", label: "语言能力", aliases: ["语言", "外语能力", "language", "languages"] },
  { key: "currentSalary", label: "目前年薪", aliases: ["当前年薪", "现年薪", "目前薪资", "current salary"] },
  { key: "altPhone", label: "电话", aliases: ["联系电话", "座机", "固定电话", "电话号", "tel", "telephone"] },
  { key: "hukou", label: "户口所在地", aliases: ["户籍所在地", "户籍", "户口", "hukou"] },
  { key: "maritalStatus", label: "婚姻状况", aliases: ["婚姻", "marital status"] },
  { key: "source", label: "简历来源", aliases: ["来源", "渠道", "简历渠道", "source"] },
  { key: "educationDegree", label: "学历", aliases: ["最高学历", "学历水平", "degree"] },
  { key: "trainingExperiences", label: "培训经历", aliases: ["培训", "培训记录", "training"] },
  { key: "department", label: "部门", aliases: ["所在部门", "department"] },
  { key: "expectedSalary", label: "期望工资", aliases: ["期望薪资", "期望年薪", "期望薪酬", "expected salary"] },
  { key: "tags", label: "标签", aliases: ["人才标签", "tags", "tag"] },
  { key: "expectedLocation", label: "期望工作地点", aliases: ["期望城市", "期望地点", "期望工作城市", "expected location"] },
  { key: "remark", label: "备注", aliases: ["备注信息", "说明", "remark", "remarks", "note", "notes"] },
  { key: "school", label: "学校", aliases: ["毕业学校", "毕业院校", "院校", "school"] },
  { key: "qq", label: "QQ", aliases: ["qq号", "qq号码"] },
  { key: "wechat", label: "微信", aliases: ["微信号", "wechat", "weixin"] },
];

export const IMPORT_FIELD_LABELS = IMPORT_FIELDS.map((f) => f.label);

function normalizeHeaderText(s: unknown): string {
  return String(s ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-]+/g, "");
}

const HEADER_LOOKUP: Map<string, ImportFieldDef> = (() => {
  const map = new Map<string, ImportFieldDef>();
  for (const f of IMPORT_FIELDS) {
    map.set(normalizeHeaderText(f.label), f);
    map.set(normalizeHeaderText(f.key), f);
    for (const a of f.aliases) map.set(normalizeHeaderText(a), f);
  }
  return map;
})();

/** 表头文本 → 字段定义 (精确中文名 / 规范 key / 常见别名); 未命中返回 null */
export function matchHeaderField(header: unknown): ImportFieldDef | null {
  const norm = normalizeHeaderText(header);
  if (!norm) return null;
  return HEADER_LOOKUP.get(norm) || null;
}

// ============== CSV / TSV 解析 (纯函数) ==============

/** 依据第一条非空行判断分隔符: 制表符(TSV) / 分号 / 逗号(默认) */
export function detectDelimiter(text: string): string {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  const firstLine = src.split(/\r?\n/).find((l) => l.trim() !== "") || "";
  const counts: Record<string, number> = { "\t": 0, ",": 0, ";": 0 };
  let inQuotes = false;
  for (const ch of firstLine) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch in counts) counts[ch]++;
  }
  if (counts["\t"] > counts[","] && counts["\t"] >= counts[";"]) return "\t";
  if (counts[";"] > counts[","] && counts[";"] > counts["\t"]) return ";";
  return ",";
}

/**
 * 解析 CSV / TSV 文本为二维数组。
 * 支持: 双引号包裹字段、字段内逗号/换行、\"\" 转义为单个引号、BOM、CRLF/LF。
 * 空行会被丢弃。
 */
export function parseTable(text: string, delimiter?: string): string[][] {
  const src = String(text ?? "").replace(/^\uFEFF/, "");
  const delim = delimiter || detectDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === "") {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export interface ColumnMatch {
  index: number;
  /** CSV 里的原始表头文本 */
  header: string;
  /** 命中的规范字段 key / 中文名; 未命中为 null */
  fieldKey: string | null;
  fieldLabel: string | null;
  /** 同一个字段被多列命中时, 仅第一列生效, 其余标 ignored */
  ignored?: boolean;
}

export interface ColumnMatchResult {
  columns: ColumnMatch[];
  matchedKeys: string[];
  matchedLabels: string[];
  unmatchedHeaders: string[];
  /** 30 字段里没有被任何表头命中的字段名 */
  missingLabels: string[];
  /** 是否命中了「姓名」列 */
  hasNameColumn: boolean;
}

/** 把表头行按品聘 30 字段 (精确 + 别名) 做映射 */
export function matchColumns(headers: string[]): ColumnMatchResult {
  const seen = new Set<string>();
  const columns: ColumnMatch[] = headers.map((header, index) => {
    const field = matchHeaderField(header);
    if (!field) {
      return { index, header: String(header ?? "").trim(), fieldKey: null, fieldLabel: null };
    }
    if (seen.has(field.key)) {
      return {
        index,
        header: String(header ?? "").trim(),
        fieldKey: field.key,
        fieldLabel: field.label,
        ignored: true,
      };
    }
    seen.add(field.key);
    return {
      index,
      header: String(header ?? "").trim(),
      fieldKey: field.key,
      fieldLabel: field.label,
    };
  });
  const matchedKeys = columns.filter((c) => c.fieldKey && !c.ignored).map((c) => c.fieldKey as string);
  const matchedLabels = IMPORT_FIELDS.filter((f) => seen.has(f.key)).map((f) => f.label);
  const unmatchedHeaders = columns.filter((c) => !c.fieldKey).map((c) => c.header);
  const missingLabels = IMPORT_FIELDS.filter((f) => !seen.has(f.key)).map((f) => f.label);
  return {
    columns,
    matchedKeys,
    matchedLabels,
    unmatchedHeaders,
    missingLabels,
    hasNameColumn: seen.has("name"),
  };
}

export interface MappedCandidateRow {
  /** 原始数据行在 CSV 中的行号 (表头为第 1 行, 数据从 2 开始) */
  rowNumber: number;
  values: Record<string, string>;
}

export interface TableToCandidatesResult extends ColumnMatchResult {
  headers: string[];
  rows: MappedCandidateRow[];
  totalRows: number;
}

/**
 * 整表解析: 第一行为表头, 其余为数据行。
 * 只保留命中字段列的非空值 (按规范 key 存); 未命中列被忽略。
 */
export function tableToCandidates(table: string[][]): TableToCandidatesResult {
  const headers = (table[0] || []).map((h) => String(h ?? "").trim());
  const match = matchColumns(headers);
  const rows: MappedCandidateRow[] = [];
  for (let r = 1; r < table.length; r++) {
    const cells = table[r] || [];
    const values: Record<string, string> = {};
    for (const col of match.columns) {
      if (!col.fieldKey || col.ignored) continue;
      const v = String(cells[col.index] ?? "").trim();
      if (v !== "") values[col.fieldKey] = v;
    }
    if (Object.keys(values).length === 0) continue;
    rows.push({ rowNumber: r + 1, values });
  }
  return {
    ...match,
    headers,
    rows,
    totalRows: rows.length,
  };
}

/**
 * 把任意行对象 (键可能是中文表头 / 别名 / 规范 key) 归一成规范字段对象。
 * 未识别的键原样保留, 这样批量简历解析出来的扩展字段 (skills / projectExperiences 等)
 * 也能直接走同一个导入 API。
 */
export function normalizeImportRow(raw: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, val] of Object.entries(raw)) {
    if (val === null || val === undefined) continue;
    const field = matchHeaderField(k);
    const key = field ? field.key : String(k).trim();
    if (!key) continue;
    if (out[key] !== undefined) continue; // 先出现的列优先
    if (typeof val === "object") {
      try {
        out[key] = JSON.stringify(val);
      } catch {
        out[key] = String(val);
      }
    } else {
      const s = String(val).trim();
      if (s !== "") out[key] = s;
    }
  }
  return out;
}
