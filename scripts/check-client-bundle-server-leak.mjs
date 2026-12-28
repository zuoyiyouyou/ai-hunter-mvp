#!/usr/bin/env node
/**
 * check-client-bundle-server-leak.mjs — 客户端 bundle 服务端依赖泄漏检查
 *
 * 背景(真实事故): /post-hire 是 client 组件, 它 import 了 @/lib/follow-up-scripts,
 * 后者 import ./llm → @/lib/llm-pool → @/lib/prisma。
 * 于是 prisma.ts 被打进浏览器 chunk, 里面那句 eval('require') 在浏览器里抛
 * "ReferenceError: require is not defined" ⇒ React #423 整块重渲染。
 *
 * 本脚本在**构建后**扫描 .next/static/chunks, 找服务端专属符号:
 *   PrismaClient / @prisma/client / node:sqlite / node:fs / eval('require')
 * 命中即说明有 client bundle 引到了服务端代码。
 *
 * 用法: node scripts/check-client-bundle-server-leak.mjs [nextDir]
 *   默认 .next
 */
import fs from 'fs';
import path from 'path';

const ROOT = process.cwd();
const nextDir = process.argv[2] || path.join(ROOT, '.next');
const chunkDir = path.join(nextDir, 'static/chunks');

if (!fs.existsSync(chunkDir)) {
  console.error(`未找到 ${chunkDir} —— 请先 next build`);
  process.exit(1);
}

/** 服务端专属符号 → 泄漏说明 */
const SERVER_ONLY = [
  { pat: /PrismaClient/, label: 'PrismaClient', why: '@/lib/prisma 被拖进客户端 bundle' },
  { pat: /@prisma\/client/, label: '@prisma/client', why: '@prisma/client 被拖进客户端 bundle' },
  { pat: /node:sqlite/, label: 'node:sqlite', why: 'node:sqlite 被拖进客户端 bundle' },
  { pat: /node:fs/, label: 'node:fs', why: 'node:fs 被拖进客户端 bundle' },
  { pat: /node:child_process/, label: 'node:child_process', why: 'node:child_process 被拖进客户端 bundle' },
  { pat: /eval\(["']require["']\)/, label: "eval('require')", why: "prisma.ts 的 eval('require') 出现在客户端 chunk(浏览器会抛 ReferenceError)" },
];

const hits = [];
let scanned = 0;
let totalBytes = 0;

(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { walk(p); continue; }
    if (!/\.(js|mjs)$/.test(e.name)) continue;
    scanned++;
    const txt = fs.readFileSync(p, 'utf8');
    totalBytes += txt.length;
    for (const s of SERVER_ONLY) {
      const m = txt.match(s.pat);
      if (m) {
        const i = m.index ?? 0;
        hits.push({ file: path.relative(ROOT, p), label: s.label, why: s.why, snippet: txt.slice(Math.max(0, i - 80), i + 80).replace(/\s+/g, ' ') });
      }
    }
  }
})(chunkDir);

console.log('=== 客户端 bundle 服务端依赖泄漏检查 ===');
console.log('扫描目录:', path.relative(ROOT, chunkDir));
console.log('JS chunk 数:', scanned, ' 总体积:', (totalBytes / 1024).toFixed(0), 'KB');
console.log('');
if (!hits.length) {
  console.log('✓ 未发现服务端依赖泄漏');
  process.exit(0);
}
console.log(`⚠ 命中 ${hits.length} 处:`);
for (const h of hits) {
  console.log(`  ${h.file}`);
  console.log(`      ${h.label} — ${h.why}`);
  console.log(`      …${h.snippet}…`);
}
process.exit(1);
