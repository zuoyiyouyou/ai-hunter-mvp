/**
 * css-var-integrity.mjs
 *
 * 检查所有 CSS 里的 var(--x) 引用是否都有定义:
 *   - 在任意 CSS 文件的 :root / 其它规则里定义过
 *   - 或在 JS/TS 里通过 style={{ '--x': ... }} 注入
 * 未定义的引用 = 样式静默失效, 是最常见的"看着没样式"根因。
 */
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();

const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(css|tsx|ts)$/.test(e.name)) files.push(p);
  }
})(path.join(ROOT, 'src'));

const defined = new Set();
const used = new Map();   // varName -> [{file, line}]

for (const f of files) {
  let txt = fs.readFileSync(f, 'utf8');
  const rel = path.relative(ROOT, f);
  const scanTxt = f.endsWith('.css') ? txt.replace(/\/\*[\s\S]*?\*\//g, ' ') : txt;
  const lines = txt.split('\n');

  // 定义: --name:
  const defRe = /(--[a-zA-Z0-9-_]+)\s*:/g;
  let m;
  while ((m = defRe.exec(scanTxt)) !== null) defined.add(m[1]);

  // 引用: var(--name[, fallback]) —— 带兜底值的算已定义
  const useRe = /var\(\s*(--[a-zA-Z0-9-_]+)\s*([,)])/g;
  while ((m = useRe.exec(scanTxt)) !== null) {
    const name = m[1];
    const hasFallback = m[2] === ',';
    const line = scanTxt.slice(0, m.index).split('\n').length;
    if (hasFallback) continue;
    if (!used.has(name)) used.set(name, []);
    used.get(name).push({ file: rel, line });
  }
}

// Tailwind / 浏览器内置
const BUILTIN = new Set(['--tw-']);

const missing = [];
for (const [name, hits] of used) {
  if (defined.has(name)) continue;
  if (name.startsWith('--tw-')) continue;
  missing.push({ name, hits });
}

console.log('=== CSS 变量完整性 ===');
console.log('已定义变量数:', defined.size);
console.log('被引用变量数:', used.size);
console.log('未定义(样式会静默失效):', missing.length);
console.log('');
for (const m of missing) {
  console.log(`  ⚠ ${m.name}`);
  m.hits.slice(0, 4).forEach((h) => console.log(`      ${h.file}:${h.line}`));
  if (m.hits.length > 4) console.log(`      ... 共 ${m.hits.length} 处`);
}
process.exit(missing.length > 0 ? 1 : 0);
