#!/usr/bin/env node
// AI Hunter · 品牌图标生成脚本 (2026-12-16)
//
// 从登录页 BrandMark / 扩展 icon.svg 的「轴对称双三角」品牌符号 (左实心 / 右描边)
// 用纯 Node 光栅化生成:
//   - desktop/mac/AppIcon.icns   macOS 应用图标 (1024 母版 -> iconset -> iconutil)
//   - src/app/favicon.ico        网站 favicon (256 PNG-in-ICO)
//
// 无第三方依赖 (zlib + 自写 PNG/ICO 编码), 可重复执行。
// 用法: node scripts/build-app-icon.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIZE = 1024;

// ---------- 品牌几何 (与 extension/ai-hunter-connector/icons/icon.svg 一致, 128 坐标系) ----------
const TILE128 = { x: 10, y: 8, w: 108, h: 108, r: 26 };
const GLYPH_LEFT = [
  [11, 13],
  [32, 32],
  [11, 51],
];
const GLYPH_RIGHT = [
  [53, 13],
  [32, 32],
  [53, 51],
];
const STROKE_W128 = 8;

// 1024 画布: 磁贴 824x824 居中 (Apple 风格留边), 圆角按比例放大
const TILE = { x: 100, y: 100, w: 824, h: 824, r: 185 };
const S = TILE.w / TILE128.w;
// icon.svg 里品牌符号点多边形在 64 坐标系, 经 <g transform="translate(12.8 12.8) scale(1.6)"> 放到 128 坐标
const mapPoint = ([x, y]) => {
  const x128 = 12.8 + x * 1.6;
  const y128 = 12.8 + y * 1.6;
  return [(x128 - TILE128.x) * S + TILE.x, (y128 - TILE128.y) * S + TILE.y];
};
const L = GLYPH_LEFT.map(mapPoint);
const R = GLYPH_RIGHT.map(mapPoint);
const STROKE_W = STROKE_W128 * 1.6 * S;

// ---------- 光栅化 ----------
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// 圆角矩形 SDF (像素中心)
function roundedRectCoverage(px, py) {
  const cx = TILE.x + TILE.w / 2;
  const cy = TILE.y + TILE.h / 2;
  const hx = TILE.w / 2 - TILE.r;
  const hy = TILE.h / 2 - TILE.r;
  const qx = Math.abs(px - cx) - hx;
  const qy = Math.abs(py - cy) - hy;
  const d = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - TILE.r;
  return clamp01(0.5 - d);
}

function pointInTri(px, py, [a, b, c]) {
  const s = (p1, p2) => (px - p2[0]) * (p1[1] - p2[1]) - (p1[0] - p2[0]) * (py - p2[1]);
  const d1 = s(a, b);
  const d2 = s(b, c);
  const d3 = s(c, a);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

// 4x4 超采样覆盖率
function triFillCoverage(px, py, tri) {
  const N = 4;
  let hit = 0;
  for (let sy = 0; sy < N; sy++) {
    for (let sx = 0; sx < N; sx++) {
      const x = px - 0.5 + (sx + 0.5) / N;
      const y = py - 0.5 + (sy + 0.5) / N;
      if (pointInTri(x, y, tri)) hit++;
    }
  }
  return hit / (N * N);
}

function distToSegment(px, py, a, b) {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const wx = px - a[0];
  const wy = py - a[1];
  const t = clamp01((wx * vx + wy * vy) / (vx * vx + vy * vy));
  return Math.hypot(px - (a[0] + t * vx), py - (a[1] + t * vy));
}

// 闭合折线描边 (round join == 到折线距离 <= 半线宽)
function strokeCoverage(px, py, pts, width) {
  let d = Infinity;
  for (let i = 0; i < pts.length; i++) {
    d = Math.min(d, distToSegment(px, py, pts[i], pts[(i + 1) % pts.length]));
  }
  return clamp01(width / 2 + 0.5 - d);
}

function render() {
  const buf = Buffer.alloc(SIZE * SIZE * 4);
  const top = [41, 37, 36]; // #292524
  const bot = [28, 25, 23]; // #1c1917
  for (let y = 0; y < SIZE; y++) {
    const py = y + 0.5;
    for (let x = 0; x < SIZE; x++) {
      const px = x + 0.5;
      const tc = roundedRectCoverage(px, py);
      if (tc <= 0) continue;
      const t = clamp01((py - TILE.y) / TILE.h);
      let r = top[0] + (bot[0] - top[0]) * t;
      let g = top[1] + (bot[1] - top[1]) * t;
      let b = top[2] + (bot[2] - top[2]) * t;
      // 白色品牌符号: 左实心三角 + 右描边三角
      const wl = triFillCoverage(px, py, L);
      const wr = strokeCoverage(px, py, R, STROKE_W);
      const w = Math.max(wl, wr);
      if (w > 0) {
        r = r * (1 - w) + 255 * w;
        g = g * (1 - w) + 255 * w;
        b = b * (1 - w) + 255 * w;
      }
      const i = (y * SIZE + x) * 4;
      buf[i] = Math.round(r);
      buf[i + 1] = Math.round(g);
      buf[i + 2] = Math.round(b);
      buf[i + 3] = Math.round(tc * 255);
    }
  }
  return buf;
}

// ---------- PNG 编码 ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function encodePng(rgba, w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- ICO 编码 (256x256 PNG-in-ICO) ----------
function encodeIco256(pngBuf) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry[0] = 0; // 0 = 256
  entry[1] = 0;
  entry[2] = 0;
  entry[3] = 0;
  entry.writeUInt16LE(1, 4);
  entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(pngBuf.length, 8);
  entry.writeUInt32LE(22, 12);
  return Buffer.concat([header, entry, pngBuf]);
}

// ---------- 生成 ----------
const rgba = render();
const png1024 = encodePng(rgba, SIZE, SIZE);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aihunter-icon-"));
const masterPng = path.join(tmp, "AppIcon-1024.png");
fs.writeFileSync(masterPng, png1024);

// iconset -> icns
const iconset = path.join(tmp, "AppIcon.iconset");
fs.mkdirSync(iconset);
const variants = [
  ["icon_16x16.png", 16],
  ["icon_16x16@2x.png", 32],
  ["icon_32x32.png", 32],
  ["icon_32x32@2x.png", 64],
  ["icon_128x128.png", 128],
  ["icon_128x128@2x.png", 256],
  ["icon_256x256.png", 256],
  ["icon_256x256@2x.png", 512],
  ["icon_512x512.png", 512],
  ["icon_512x512@2x.png", 1024],
];
for (const [name, px] of variants) {
  const out = path.join(iconset, name);
  if (px === 1024) {
    fs.copyFileSync(masterPng, out);
  } else {
    const r = spawnSync("sips", ["-z", String(px), String(px), masterPng, "--out", out], { encoding: "utf8" });
    if (r.status !== 0) throw new Error(`sips 失败: ${r.stderr}`);
  }
}
const icnsOut = path.join(ROOT, "desktop/mac/AppIcon.icns");
const r = spawnSync("iconutil", ["-c", "icns", iconset, "-o", icnsOut], { encoding: "utf8" });
if (r.status !== 0) throw new Error(`iconutil 失败: ${r.stderr}`);

// favicon: 256 PNG-in-ICO
const png256 = path.join(tmp, "favicon-256.png");
const r2 = spawnSync("sips", ["-z", "256", "256", masterPng, "--out", png256], { encoding: "utf8" });
if (r2.status !== 0) throw new Error(`sips favicon 失败: ${r2.stderr}`);
const ico = encodeIco256(fs.readFileSync(png256));
const icoOut = path.join(ROOT, "src/app/favicon.ico");
fs.writeFileSync(icoOut, ico);

// 预览图 (方便人工核对, 不入安装包)
const previewOut = path.join(ROOT, "desktop/mac/AppIcon-512.png");
spawnSync("sips", ["-z", "512", "512", masterPng, "--out", previewOut], { encoding: "utf8" });

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`[build-app-icon] ${icnsOut} (${(fs.statSync(icnsOut).size / 1024).toFixed(0)} KB)`);
console.log(`[build-app-icon] ${icoOut} (${(fs.statSync(icoOut).size / 1024).toFixed(0)} KB)`);
console.log(`[build-app-icon] ${previewOut}`);
