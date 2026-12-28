// 评估集原文接回 (2026-11-30 第三十五轮)
//
// 背景: eval-batch 把画像入参缓存成 out/profiles/NN_姓名.json, 原文单独放
// text/NN_姓名.txt, 且**缓存里不含 rawResumeText**(实测 49/49 为空)。
// 所以任何离线体检都必须把原文接回去, 否则抗压/创新/项目可溯源这些
// 读原文的指标会被算成"全体缺失", 体检结论直接失真 (第二十二轮踩过)。
//
// 第三十五轮修的问题: 原来只按「姓名」匹配。
// 但 text 文件名里的姓名是**投递时的文件名**, 未必等于解析出的候选人姓名:
//   14_AI 工程师.txt   ↔ candidate.name = 文杰
//   23_张先生.txt       ↔ candidate.name = 张林余
//   47_唐先生_10年以上.txt ↔ candidate.name = 唐日英
// 这 3 份从此静默接不到原文, 谁也没发现 —— 体检报告只会说"只有 46/49 份有原文",
// 看起来像数据缺失, 实际是匹配规则太窄。
//
// 定版: 序号 (文件名前缀 NN) 是唯一稳定键, 优先用它; 姓名只作兜底。

import fs from "node:fs";
import path from "node:path";

/** 从 NN_xxx.txt / NN_xxx.json 里取序号 "NN" */
export function seqOf(fileName) {
  const m = String(fileName).match(/^(\d+)_/);
  return m ? m[1] : null;
}

/**
 * 建立 text 目录的索引。
 * @returns {{ bySeq: Map<string,string>, byName: Map<string,string> }}
 */
export function indexTextDir(textDir) {
  const bySeq = new Map();
  const byName = new Map();
  if (!textDir || !fs.existsSync(textDir)) return { bySeq, byName };
  for (const f of fs.readdirSync(textDir)) {
    if (!f.endsWith(".txt")) continue;
    const content = fs.readFileSync(path.join(textDir, f), "utf8");
    const seq = seqOf(f);
    if (seq) bySeq.set(seq, content);
    byName.set(f.replace(/^\d+_/, "").replace(/\.txt$/, "").trim(), content);
  }
  return { bySeq, byName };
}

/**
 * 给一份画像入参补上 rawResumeText。
 * @param {object} input 画像入参 (会被就地修改)
 * @param {string} profileFileName out/profiles 下的文件名, 形如 "07_刘宝军.json.json"
 * @param {{bySeq:Map,byName:Map}} index indexTextDir 的返回值
 * @returns {"skip"|"seq"|"name"|"miss"} 命中来源, 便于统计
 */
export function attachRawText(input, profileFileName, index) {
  const c = input?.candidate;
  if (!c) return "skip";
  if (c.rawResumeText && String(c.rawResumeText).trim()) return "skip";
  const seq = seqOf(profileFileName);
  if (seq && index.bySeq.has(seq)) {
    c.rawResumeText = index.bySeq.get(seq);
    return "seq";
  }
  const name = String(c.name || "").trim();
  if (name && index.byName.has(name)) {
    c.rawResumeText = index.byName.get(name);
    return "name";
  }
  return "miss";
}
