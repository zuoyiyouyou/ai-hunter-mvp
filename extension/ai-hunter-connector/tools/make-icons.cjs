#!/usr/bin/env node
// AI Hunter Connector · 图标生成 (2026-12-10)
// 目标: 工具栏图标与**登录页 logo 方块同源** (品牌蓝 #2563eb 底 + 白色双三角),
//       并加一层柔和投影, 在扩展列表白底上"浮起来" (对比 iTab 的质感)。
// 三版: A 蓝纯色 / B 蓝渐变 / C 浅米底墨黑标
// 输出: icons/icon.svg (采用版) + icons/icon{16,32,48,128}.png

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const OUT = path.join(__dirname, "..", "icons"); // 图标输出到扩展根的 icons/ (不是 tools/)
const EDGE = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";

const LOGO = `
    <g transform="translate(12.8 12.8) scale(1.6)">
      <path d="M11 13 L32 32 L11 51 Z" fill="#ffffff"/>
      <path d="M53 13 L32 32 L53 51 Z" fill="none" stroke="#ffffff" stroke-width="8" stroke-linejoin="round"/>
    </g>`;

// 阴影: 蓝底用偏蓝的深色 (看不出来), 黑底必须用**中性黑** ——
// 否则 #0f172a 在黑底边缘会显出一圈蓝紫边 (看着像发光, 不像投影)。
const shadowDef = (color = "#0f172a", opacity = 0.30) => `
    <filter id="soft" x="-35%" y="-35%" width="170%" height="170%">
      <feDropShadow dx="0" dy="2.5" stdDeviation="3" flood-color="${color}" flood-opacity="${opacity}"/>
    </filter>`;
const SHADOW = shadowDef();

const VARIANTS = {
  // A: 品牌蓝纯色 + 投影
  A: `
    <defs>${SHADOW}</defs>
    <rect x="10" y="8" width="108" height="108" rx="26" fill="#2563eb" filter="url(#soft)"/>
    ${LOGO}`,
  // B: 品牌蓝渐变 (上浅下深) + 投影 —— 更接近 iTab 的层次
  B: `
    <defs>${SHADOW}
      <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#3b82f6"/>
        <stop offset="1" stop-color="#1d4ed8"/>
      </linearGradient>
    </defs>
    <rect x="10" y="8" width="108" height="108" rx="26" fill="url(#bg)" filter="url(#soft)"/>
    ${LOGO}`,
  // D: 黑底 + 投影 (2026-12-10 维护者拍板: 黑底可以, 加上阴影更有质感)
  D: `
    <defs>${shadowDef("#000000", 0.38)}
      <linearGradient id="bgd" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#292524"/>
        <stop offset="1" stop-color="#1c1917"/>
      </linearGradient>
    </defs>
    <rect x="10" y="8" width="108" height="108" rx="26" fill="url(#bgd)" filter="url(#soft)"/>
    ${LOGO}`,
  // C: 浅米底 + 墨黑标 (克制版)
  C: `
    <defs>${SHADOW}</defs>
    <rect x="10" y="8" width="108" height="108" rx="26" fill="#faf9f7" filter="url(#soft)"/>
    <g transform="translate(12.8 12.8) scale(1.6)">
      <path d="M11 13 L32 32 L11 51 Z" fill="#1c1917"/>
      <path d="M53 13 L32 32 L53 51 Z" fill="none" stroke="#1c1917" stroke-width="8" stroke-linejoin="round"/>
    </g>`,
};

function svg(variant, withShadow = true) {
  // 每个变体自带 shadow 定义; 小尺寸 (16/32) 整个 defs 里的 filter 也要跟着去掉
  let body = VARIANTS[variant];
  if (!withShadow) {
    body = body.replace(/<filter id="soft"[\s\S]*?<\/filter>/, "").replace(/ filter="url\(#soft\)"/g, "");
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="128" height="128">
  <!-- AI Hunter 品牌符号: 严格轴对称双三角 (左实心"宜" / 右描边"有")
       几何与 src/app/login/page.tsx 的 BrandMark 完全一致; 底色用品牌蓝 (设计系统 ds-accent-brand = #2563eb),
       与登录页 logo 方块同色, 外加柔和投影。变体 ${variant} -->
${body}
</svg>
`;
}

function exportPng(variant, size) {
  // 小尺寸 (16/32) 不画投影 —— 投影在那个尺寸只会把标志糊成一团
  const withShadow = size >= 48;
  const tmp = path.join("/tmp", `ai-hunter-icon-${variant}-${size}.svg`);
  fs.writeFileSync(tmp, svg(variant, withShadow).replace('width="128" height="128"', `width="${size}" height="${size}"`));
  const out = path.join(OUT, `icon${size}.png`);
  execFileSync(EDGE, [
    "--headless", "--disable-gpu", "--hide-scrollbars",
    "--default-background-color=00000000",
    `--screenshot=${out}`, `--window-size=${size},${size}`, `file://${tmp}`,
  ], { stdio: "ignore" });
  return out;
}

const variant = process.argv[2] || "B";
const sizes = [16, 32, 48, 128];

// 1) 矢量源文件 (采用版)
fs.writeFileSync(path.join(OUT, "icon.svg"), svg(variant));
console.log(`✓ icons/icon.svg (变体 ${variant})`);

// 2) 各尺寸 PNG
for (const s of sizes) {
  const f = exportPng(variant, s);
  console.log(`✓ ${path.basename(f)} ${fs.statSync(f).size}B`);
}

// 3) 预览用: 三版各 128 + 48
for (const v of Object.keys(VARIANTS)) {
  fs.writeFileSync(path.join("/tmp", `cmp-${v}.svg`), svg(v));
  for (const s of [48, 128]) {
    const tmp = path.join("/tmp", `cmp-${v}-${s}.svg`);
    fs.writeFileSync(tmp, svg(v).replace('width="128" height="128"', `width="${s}" height="${s}"`));
    execFileSync(EDGE, [
      "--headless", "--disable-gpu", "--hide-scrollbars",
      "--default-background-color=00000000",
      `--screenshot=${path.join("/tmp", `cmp-${v}-${s}.png`)}`,
      `--window-size=${s},${s}`, `file://${tmp}`,
    ], { stdio: "ignore" });
  }
}
console.log("✓ 预览图 /tmp/cmp-{A,B,C}-{48,128}.png");
