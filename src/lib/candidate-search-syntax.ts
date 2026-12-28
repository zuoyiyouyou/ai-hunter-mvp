// AI Hunter · 候选人布尔全文检索语法 (品聘借鉴 第 1 项 · 2026-12-28)
//
// 语法约定 (对齐品聘「布尔搜索」的顾问直觉, 尽量少记符号):
//   - 空格 = AND:          `java 本科`            → 同时包含 java 与 本科
//   - 逗号 = OR:           `上海,北京`            → 包含上海 或 北京 (中英文逗号都认)
//   - 括号分组:            `(上海,北京) java 本科` → (上海 或 北京) 且 java 且 本科
//   - 优先级: 括号 > AND(空格) > OR(逗号): `a, b c` = a 或 (b 且 c)
//   - 双引号 = 词组:        `"字节跳动"`           → 作为一个整体词匹配 (里面的空格/逗号不当作分隔符)
//   - 大小写不敏感 (统一转小写后 includes 匹配)
//   - 空查询 / 只有分隔符 / 只有空括号 → 匹配全部
//   - 容错: 缺右括号自动补到末尾; 多余的右括号忽略; 空词组忽略
//
// 纯函数模块 (无 React / 无 prisma / 无 IO), 供 CandidatesFilter 客户端与单测直接引用。

/** 编译后的查询 AST 节点 */
export type CandidateQueryNode =
  | { kind: "any" }
  | { kind: "term"; value: string }
  | { kind: "and"; children: CandidateQueryNode[] }
  | { kind: "or"; children: CandidateQueryNode[] };

/** 词法单元 (空格不产生 token: 相邻的 term/group 在语法里天然是 AND) */
type QueryToken =
  | { type: "lparen" }
  | { type: "rparen" }
  | { type: "or" }
  | { type: "term"; value: string };

/** 候选人的可搜索字段值 (字符串/数字/空都可, 空值忽略) */
export type CandidateSearchField = string | number | null | undefined;

/** 把查询串切成词法单元: 括号 / 逗号(OR) / 引号词组 / 普通词 */
export function tokenizeCandidateQuery(input: string): QueryToken[] {
  const tokens: QueryToken[] = [];
  const src = String(input ?? "");
  let i = 0;
  const isSep = (ch: string) => /\s/.test(ch) || ch === "," || ch === "，" || ch === "(" || ch === ")" || ch === "\"";
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "," || ch === "，") {
      tokens.push({ type: "or" });
      i++;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i++;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i++;
      continue;
    }
    if (ch === "\"") {
      // 引号词组: 读到下一个引号 (没有闭合就吃到末尾)
      i++;
      let phrase = "";
      while (i < src.length && src[i] !== "\"") {
        phrase += src[i];
        i++;
      }
      if (i < src.length && src[i] === "\"") i++; // 吃掉右引号
      const v = phrase.trim().toLowerCase();
      if (v) tokens.push({ type: "term", value: v });
      continue;
    }
    // 普通词: 读到下一个分隔符
    let word = "";
    while (i < src.length && !isSep(src[i])) {
      word += src[i];
      i++;
    }
    const v = word.trim().toLowerCase();
    if (v) tokens.push({ type: "term", value: v });
  }
  return tokens;
}

/**
 * 把查询串解析成 AST。
 * 优先级: 括号 > AND (相邻项) > OR (逗号)。解析器对不配对括号宽容处理。
 */
export function parseCandidateQuery(query: string): CandidateQueryNode {
  const tokens = tokenizeCandidateQuery(query);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parsePrimary(): CandidateQueryNode {
    const t = next();
    if (!t) return { kind: "any" };
    if (t.type === "term") return { kind: "term", value: t.value };
    if (t.type === "lparen") {
      const inner = parseOr();
      if (peek()?.type === "rparen") next(); // 有配对就消费; 缺右括号时 parseOr 自然走到末尾
      return inner;
    }
    // 多余的右括号 / 孤立的 OR: 忽略
    return { kind: "any" };
  }

  function parseAnd(): CandidateQueryNode {
    const parts: CandidateQueryNode[] = [];
    while (true) {
      const t = peek();
      if (!t) break;
      if (t.type === "or" || t.type === "rparen") break;
      const node = parsePrimary();
      if (node.kind !== "any") parts.push(node);
    }
    if (parts.length === 0) return { kind: "any" };
    if (parts.length === 1) return parts[0];
    return { kind: "and", children: parts };
  }

  function parseOr(): CandidateQueryNode {
    const parts: CandidateQueryNode[] = [];
    const first = parseAnd();
    if (first.kind !== "any") parts.push(first);
    while (peek()?.type === "or") {
      next();
      const right = parseAnd();
      if (right.kind !== "any") parts.push(right);
    }
    if (parts.length === 0) return { kind: "any" };
    if (parts.length === 1) return parts[0];
    return { kind: "or", children: parts };
  }

  let root = parseOr();
  // 顶层多余 token (主要是多余的右括号 / 连续逗号) 逐个消化, 保证不丢词
  while (pos < tokens.length) {
    const t = next();
    if (t.type === "rparen" || t.type === "or") continue;
    pos--;
    const extra = parseOr();
    if (extra.kind === "any") {
      // 防御: 理论上不会走到, 避免死循环
      pos++;
      continue;
    }
    if (root.kind === "any") root = extra;
    else root = { kind: "and", children: [root, extra] };
  }
  return root;
}

/** 把一组字段拼成一个小写 haystack (用换行分隔, 防止跨字段拼词误命中) */
export function buildCandidateSearchHaystack(fields: CandidateSearchField[]): string {
  const parts: string[] = [];
  for (const f of fields || []) {
    if (f === null || f === undefined) continue;
    const s = String(f).toLowerCase();
    if (s) parts.push(s);
  }
  return parts.join("\n");
}

function evaluateNode(node: CandidateQueryNode, haystack: string): boolean {
  switch (node.kind) {
    case "any":
      return true;
    case "term":
      return haystack.includes(node.value);
    case "and":
      return node.children.every((child) => evaluateNode(child, haystack));
    case "or":
      return node.children.some((child) => evaluateNode(child, haystack));
    default:
      return true;
  }
}

/** 对解析好的 AST 求值: 传入候选人的字段数组, 返回是否命中 */
export function matchesCandidateQueryAst(node: CandidateQueryNode, fields: CandidateSearchField[]): boolean {
  if (!node || node.kind === "any") return true;
  return evaluateNode(node, buildCandidateSearchHaystack(fields));
}

/**
 * 把查询串编译成可复用的匹配器 (列表渲染时只解析一次)。
 * 匹配器签名: (fields: CandidateSearchField[]) => boolean
 */
export function compileCandidateQuery(query: string): (fields: CandidateSearchField[]) => boolean {
  const ast = parseCandidateQuery(query);
  if (ast.kind === "any") return () => true;
  return (fields: CandidateSearchField[]) => matchesCandidateQueryAst(ast, fields);
}

/** 一次性匹配 (测试/零散调用用): 解析 + 求值 */
export function matchesCandidateQuery(query: string, fields: CandidateSearchField[]): boolean {
  return compileCandidateQuery(query)(fields);
}
