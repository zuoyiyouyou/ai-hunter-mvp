// Candidate 列发现 (2026-11-30 第十五轮)
//
// 起因: `scripts/audit-field-formats.mjs` 的字段清单是**手工维护的 16 列**。
// 第十二轮靠它抓出 7 条真问题, 但那份清单本身有个隐患:
// **schema 加了新列, 清单不会自动跟着加** —— 下一次字段形态问题就会漏掉, 而且没人会知道。
// (同类问题在第九轮出现过: 入库字段清单存在两份, 互相漂移, 漏了 5 个字段。)
//
// 这轮把"列从哪来"改成从 schema 解析, 用一条最小规则判"未登记":
//   凡是 schema 里的 String 列, 若不在人工维护的普查表里, 却在库中存了 JSON 数组/对象,
//   就报出来 —— 说明有人把它当结构化字段在用, 而普查表不知道。
//
// 只报"存了 JSON"的未登记列, 是因为纯文本列 (name/email/rawResumeText) 存文本是正常的,
// 全量报会淹没真问题 (第十二轮的教训: null 计入问题后报告全是噪声)。

/**
 * 从 schema.prisma 文本里解析某个 model 的 String 列。
 * @returns {{ name: string, optional: boolean, array: boolean, raw: string }[]}
 */
export function parseModelStringColumns(schemaText, model = "Candidate") {
  const lines = String(schemaText).split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^\\s*model\\s+${model}\\s*\\{`).test(l));
  if (start < 0) return [];
  const out = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\}\s*$/.test(line)) break; // model 结束
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("@@")) continue;
    // 形如: `  skills          String   // 用 PG 数组`
    const m = trimmed.match(/^(\w+)\s+(String)(\[\])?(\?)?(\s|$)/);
    if (!m) continue;
    // 行内注释往往写明了这一列的意图 (如 tags 的 "JSON 数组"), 后面用它判"声明为结构化却存了文本"
    const comment = (trimmed.split("//")[1] || "").trim();
    out.push({ name: m[1], optional: m[4] === "?", array: !!m[3], comment, raw: trimmed });
  }
  return out;
}

/**
 * 找出"schema 里有、普查表里没登记、但库里确实存了 JSON"的列。
 *
 * @param {{name:string}[]} columns  parseModelStringColumns 的结果
 * @param {string[]} registered      普查表已登记的列名
 * @param {Record<string, unknown>[]} rows  候选人原始行
 * @param {(raw: unknown) => string} classify  与普查脚本同一套形态判定
 */
export function unregisteredJsonColumns(columns, registered, rows, classify) {
  const known = new Set(registered);
  const seen = new Set(rows.flatMap((r) => Object.keys(r)));
  const found = [];
  for (const c of columns) {
    if (known.has(c.name)) continue;
    if (!seen.has(c.name)) continue; // 库里没这列 (schema 更新但未迁移)
    const buckets = {};
    let sample = "";
    for (const r of rows) {
      const k = classify(r[c.name]);
      if (k === "null" || k === "empty") continue;
      buckets[k] = (buckets[k] || 0) + 1;
      if (!sample && (k === "json_array" || k === "json_object")) sample = String(r[c.name]).slice(0, 70);
    }
    const jsonRows = (buckets.json_array || 0) + (buckets.json_object || 0);
    if (jsonRows > 0) found.push({ col: c.name, jsonRows, forms: buckets, sample });
  }
  return found;
}

/** schema 里有、但库表里没有的列 (说明数据库没迁移到最新 schema) */
export function columnsMissingInDb(columns, rows) {
  if (!rows.length) return [];
  const seen = new Set(Object.keys(rows[0]));
  return columns.filter((c) => !seen.has(c.name)).map((c) => c.name);
}

/**
 * schema 注释声明了"JSON / 数组 / 对象", 但库里实际是自由文本、且没有一行是 JSON 的未登记列。
 *
 * 这条规则来自一个真实发现: `tags` 的注释写着 `JSON 数组 ["985","BAT"]`,
 * 但库里 4 行都是 `"P7/架构师"` 这种斜杠串。它在普查表里没登记, 于是既不在"形态超假设"里,
 * 也不在"存了 JSON 的未登记列"里 —— 两种规则都漏掉它。
 * 而读者按 JSON.parse 解的人, 会把它静默读成 []。
 */
export function unregisteredDeclaredColumns(columns, registered, rows, classify) {
  const known = new Set(registered);
  const out = [];
  if (!rows.length) return out;
  for (const c of columns) {
    if (known.has(c.name)) continue;
    if (!c.comment || !/JSON|数组|对象/.test(c.comment)) continue;
    if (!(c.name in rows[0])) continue;
    let textRows = 0;
    let jsonRows = 0;
    for (const r of rows) {
      const k = classify(r[c.name]);
      if (k === "text") textRows++;
      else if (k === "json_array" || k === "json_object") jsonRows++;
    }
    if (textRows > 0 && jsonRows === 0) out.push({ col: c.name, textRows, comment: c.comment });
  }
  return out;
}
