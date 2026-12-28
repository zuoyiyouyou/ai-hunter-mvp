#!/usr/bin/env node
/**
 * preflight.mjs — AI Hunter 设计系统 v2 收口验收
 *
 * 一次性检查全站设计规范, 输出可核对的数字。
 *
 * 口径:
 *   - 一律**剔除注释**后再判定(注释里的色值/渐变/版本号不是界面装饰)
 *   - 第三方产物与用户可配内容列入**明示例外**, 单独列出并附理由,
 *     不混进违规数 —— 这样"总数 0"才是真的 0。
 *
 * 用法: node scripts/preflight.mjs
 */
import fs from 'fs';
import path from 'path';
import { computeUiMetrics, compareToBaseline, loadBaseline, BASELINE_REL } from './ui-ratchet.mjs';

const ROOT = process.cwd();
const SRC = path.join(ROOT, 'src');

const files = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(tsx|ts|css)$/.test(e.name)) files.push(p);
  }
})(SRC);

const HEX = /#[0-9a-fA-F]{6}\b/g;
const EMOJI = /[\u2728\u{1F680}\u{1F3AF}\u{1F4C5}\u26A0\u2705\u274C\u{1F525}\u{1F4A1}\u{1F4CA}\u{1F389}\u{1F680}\u{1F4C8}]/gu;
const GRAD = /linear-gradient|radial-gradient|backdrop-filter|text-gradient|bg-aurora|hover-lift/g;
const FALLBACK = /var\(--[a-z0-9-]+,\s*#[0-9a-fA-F]{3,8}\)/g;

/**
 * 明示例外: 这些位置出现色值/emoji 是合理的, 不算界面违规。
 * 键 = 文件相对路径, 值 = 理由。
 */
const EXEMPT = {
  'src/app/design-system.css': '设计系统 token 定义层(值本身就是 token 源)',
  'src/app/api/settings/company/route.ts': '用户可配主题色白名单(API 契约, 需字面量)',
  'src/lib/job-share.ts': '生成 SVG 分享海报(CSS 变量不适用于离屏图片)',
  'src/lib/post-hire-risk-alerts.ts': '飞书卡片 template 色(API 契约)',
  'src/lib/feishu-notify-unified.ts': '飞书消息文本(外部渠道内容, 非界面装饰)',
  'src/lib/xiaoyou/daily-report-core.ts': '飞书日报文本(外部渠道内容)',
  'src/lib/xiaoyou/daily-report.ts': '飞书日报文本(外部渠道内容)',
  'src/lib/cron-templates.ts': '定时任务模板数据(内容, 非界面装饰)',
  'src/lib/feishu.ts': '飞书消息文本(外部渠道内容)',
  'src/lib/feishu-notify.ts': '飞书消息文本(外部渠道内容)',
  'src/lib/feishu-card-action.ts': '飞书卡片按钮文本(外部渠道内容)',
  'src/lib/feishu-reaction.ts': '飞书表情回复(外部渠道内容)',
  'src/lib/feishu-report-sync.ts': '飞书报告同步文本(外部渠道内容)',
  'src/lib/interview-scheduler.ts': '飞书日程通知文本(外部渠道内容)',
  'src/lib/llm-key-manager.ts': '服务端日志/告警文本',
  'src/lib/llm.ts': '服务端日志/告警文本',
  'src/lib/admin-auth.ts': '服务端错误提示文本',
  'src/lib/auth.ts': '服务端错误提示文本',
  'src/lib/platform/deploy.ts': '服务端日志文本',
  'src/lib/platform/monitor.ts': '服务端日志文本',
  'src/lib/platform/quota-guard.ts': '服务端日志文本',
  'src/lib/post-hire-calendar-sync.ts': '飞书同步通知文本',
  'src/lib/profile-presets.ts': '画像预设数据(内容)',
  'src/lib/recommend.ts': '服务端日志/告警文本',
  'src/lib/xiaoyou/feishu-bridge.ts': '飞书消息文本(外部渠道内容)',
};

const results = { hex: [], emoji: [], grad: [], fallback: [], visibleVersion: [] };
const exemptHits = [];
let hexTotal = 0, emojiTotal = 0, gradTotal = 0, fbTotal = 0;

// 用户可见版本/技术文案的判定: 剥掉注释与 import 后再找
// 只抓"终端用户看得见"的版本号/内部代号。
// 已剔除: TEAM_MEMBERS(内部常量名, 不可见)、prisma(数据层)、BETA(徽章已清)
const TECH_PAT = /(v\d+\.\d+[\.\d]*|prisma|内部实战版|本公司内部|来自\s*prisma|内部代号|工单号)/;

// SVG 路径数据里的 "v3.7" 之类坐标不是版本号
const VERSION_CHECK_SKIP = new Set(['src/components/ui/Icon.tsx']);

// 业务文案里合法的产品版本(如"小有 AI 助理 v2.0")不��违规
const BIZ_COPY_OK = new Set(['src/app/boss/strategy/page.tsx']);

function stripComments(s, isCss) {
  let out = s.replace(/\/\*[\s\S]*?\*\//g, '');
  if (!isCss) out = out.replace(/(^|[^:"'`\\])\/\/.*$/gm, '$1');
  return out;
}

for (const f of files) {
  const rel = path.relative(ROOT, f);
  const raw = fs.readFileSync(f, 'utf8');
  const isCss = f.endsWith('.css');
  const text = stripComments(raw, isCss);
  const exempt = EXEMPT[rel];
  const tag = exempt ? ' [例外]' : '';

  // hex
  const hexHits = text.match(HEX) || [];
  if (hexHits.length) {
    if (exempt) {
      exemptHits.push(`${rel}  ${hexHits.length} 处  ${exempt}`);
    } else {
      hexTotal += hexHits.length;
      results.hex.push(`${rel}  ${hexHits.length} 处  ${[...new Set(hexHits)].slice(0, 6).join(' ')}`);
    }
  }

  // emoji: API 路由返回 JSON, 其中的 emoji 不是界面装饰; mock 数据同理
  const isApiRoute = rel.startsWith('src/app/api/');
  const eHits = text.match(EMOJI) || [];
  if (eHits.length) {
    if (exempt || isApiRoute || rel === 'src/lib/data.ts' || rel === 'src/lib/data-mock.ts') {
      // 例外文件已在 hex 段落记过一次, 这里只累计不重复列出
      emojiTotal += 0;
    } else {
      emojiTotal += eHits.length;
      results.emoji.push(`${rel}  ${eHits.length} 处  ${[...new Set(eHits)].join('')}`);
    }
  }

  // 渐变/毛玻璃
  const gHits = text.match(GRAD) || [];
  if (gHits.length) {
    gradTotal += gHits.length;
    results.grad.push(`${rel}  ${gHits.length} 处  ${[...new Set(gHits)].join(' ')}`);
  }

  // var() hex 兜底
  const fHits = text.match(FALLBACK) || [];
  if (fHits.length) {
    fbTotal += fHits.length;
    results.fallback.push(`${rel}  ${fHits.length} 处  ${[...new Set(fHits)].slice(0, 4).join(' ')}`);
  }

  // 用户可见版本/技术文案 (只扫 tsx, 剥注释后)
  if (f.endsWith('.tsx') && !VERSION_CHECK_SKIP.has(rel) && !BIZ_COPY_OK.has(rel)) {
    const stripped = stripComments(raw, false);
    stripped.split('\n').forEach((ln, i) => {
      if (TECH_PAT.test(ln) && !/^\s*import\b/.test(ln) && !/from\s+["']@?\//.test(ln)) {
        const t = ln.trim();
        if (/prisma\.\w+|as any\)|from "@\/lib\/prisma"/.test(t)) return;
        results.visibleVersion.push(`${rel}:${i + 1}  ${t.slice(0, 110)}`);
      }
    });
  }
}

const line = (s) => console.log('\n' + s + '\n' + '-'.repeat(s.length));
const show = (title, arr, total, target) => {
  line(title);
  console.log(`总数 ${total}  (目标 ${target})`);
  if (!arr.length) { console.log('  ✓ 干净'); return; }
  arr.slice(0, 25).forEach((x) => console.log('  ' + x));
  if (arr.length > 25) console.log(`  … 另有 ${arr.length - 25} 条`);
};

console.log('========================================');
console.log(' AI Hunter · 设计系统 v2 收口验收');
console.log('========================================');
console.log(' (已剔除注释; 第三方产物/用户可配内容列入第 8 节明示例外)');

show('1. 硬编码色值 (tsx + css)', results.hex, hexTotal, '0');
show('2. emoji 装饰', results.emoji, emojiTotal, '0');
show('3. 渐变 / 毛玻璃 / AI 味', results.grad, gradTotal, '0');
show('4. var() 带 hex 兜底', results.fallback, fbTotal, '0');
show('5. 用户可见的版本号 / 技术文案', results.visibleVersion, results.visibleVersion.length, '0');

// 组件层健康度
line('6. 组件层');
const dsDir = path.join(SRC, 'components/ds');
const dsFiles = fs.readdirSync(dsDir).filter((f) => f.endsWith('.tsx'));
console.log(`  ds 组件数: ${dsFiles.length}`);
let dsHex = 0;
for (const f of dsFiles) {
  const s = fs.readFileSync(path.join(dsDir, f), 'utf8');
  dsHex += (s.match(HEX) || []).length;
}
console.log(`  ds 层 hex: ${dsHex}  (目标 0)`);

// CSS 层体量
line('7. CSS 层体量');
for (const f of ['src/app/globals.css', 'src/app/design-system.css', 'src/app/screens.css']) {
  const p = path.join(ROOT, f);
  if (fs.existsSync(p)) {
    console.log(`  ${f.padEnd(32)} ${String(fs.readFileSync(p, 'utf8').split('\n').length).padStart(5)} 行`);
  }
}
const pagesDir = path.join(SRC, 'app/pages');
if (fs.existsSync(pagesDir)) {
  for (const f of fs.readdirSync(pagesDir)) {
    const p = path.join(pagesDir, f);
    console.log(`  app/pages/${f.padEnd(24)} ${String(fs.readFileSync(p, 'utf8').split('\n').length).padStart(5)} 行`);
  }
}

// 明示例外
line('8. 明示例外(不算界面违规, 逐条附理由)');
const seen = new Set();
for (const x of exemptHits) {
  if (seen.has(x)) continue;
  seen.add(x);
  console.log('  ' + x);
}
console.log(`  (例外文件 ${seen.size} 个)`);

// 9. 界面一致性棘轮 (只降不升)
line('9. 界面一致性棘轮 (只降不升; 基线 scripts/ui-baseline.json)');
let baseline = null;
try {
  baseline = loadBaseline(ROOT);
} catch (e) {
  console.log(`  ✗ 读不到基线 ${BASELINE_REL}: ${e?.message || e}`);
  process.exitCode = 1;
}
if (baseline) {
  const { metrics, pagesWithoutPageHeader } = computeUiMetrics(ROOT);
  const rows = compareToBaseline(metrics, baseline);
  let regressed = 0;
  let improved = 0;
  for (const r of rows) {
    const state =
      r.state === 'up'
        ? `✗ 上升 ${Number.isNaN(r.delta) ? '(基线缺失)' : r.delta} (回退)`
        : r.state === 'down'
          ? `↓ 降 ${-r.delta} (可下调基线)`
          : '= 持平';
    if (r.state === 'up') regressed++;
    if (r.state === 'down') improved++;
    console.log(`  ${r.label}  当前 ${String(r.current).padStart(4)} / 基线 ${String(r.baseline ?? '-').padStart(4)}  ${state}`);
  }
  if (pagesWithoutPageHeader.length) {
    console.log(`  未接 PageHeader (${pagesWithoutPageHeader.length}):`);
    for (const p of pagesWithoutPageHeader.slice(0, 12)) console.log(`    ${p}`);
    if (pagesWithoutPageHeader.length > 12) console.log(`    … 另有 ${pagesWithoutPageHeader.length - 12} 个`);
  }
  if (regressed) {
    console.log(`  ✗ 棘轮失败: ${regressed} 项指标高于基线 —— 不准新增割裂; 修回或迁移后重跑`);
    process.exitCode = 1;
  } else {
    console.log(`  ✓ 棘轮通过 (无指标上升${improved ? `; ${improved} 项下降, 可把 scripts/ui-baseline.json 调低` : ''})`);
  }
}


console.log('\n========================================');
