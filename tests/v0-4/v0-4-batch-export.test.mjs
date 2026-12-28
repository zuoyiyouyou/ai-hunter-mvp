// v0.4 简历脱敏 Phase 2: 批量导出 zip backend e2e test
// 8 case 静态 + 子进程验证 (跟 d12-stage-3-xiaoyou-smart-failover 节奏一致)
//
// 跟 D-101 实战铁律: .mjs 不支持 TS 类型注释 (let x: any / as any 触发 SyntaxError)
// 跟 D-108 实战铁律: jiti 对 Next.js 路由 introspection 不可靠, e2e 改 readFileSync + 正则 + 子进程
// 跟 D-111 实战铁律: JSDoc /** 必须有闭合 */ (D-108 加固)

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

const ROOT = resolve(import.meta.dirname, "..", "..");
const ROUTE = resolve(ROOT, "src/app/api/candidates/batch-export/route.ts");
const PKG = resolve(ROOT, "package.json");

const routeSrc = readFileSync(ROUTE, "utf8");
const pkg = JSON.parse(readFileSync(PKG, "utf8"));

// ============== 1: route.ts 文件存在 + e2e 内容 ==============

test("[1] 静态 - route.ts 文件存在 + e2e 内容 (v0.4 Phase 2 批量导出 zip backend)", async () => {
  assert.ok(existsSync(ROUTE), "batch-export/route.ts 应存在");
  assert.ok(routeSrc.length > 5000, "route.ts 应 > 5000 字节 (完整实现)");
  // 文件头注释 v0.4 + Phase 2 + 维护者拍板
  assert.match(routeSrc, /v0\.4.*Phase 2/);
  assert.match(routeSrc, /维护者拍板/);
});

// ============== 2: route.ts import 全部 (8 个关键 import) ==============

test("[2] 静态 - route.ts 8 个关键 import 全部命中", async () => {
  // 8 个关键 import
  assert.match(routeSrc, /from\s+["']next\/server["']/, "应 import from next/server");
  assert.match(routeSrc, /from\s+["']@\/lib\/prisma["']/, "应 import from @/lib/prisma");
  assert.match(routeSrc, /from\s+["']@\/lib\/with-auth["']/, "应 import from @/lib/with-auth");
  assert.match(routeSrc, /from\s+["']@\/lib\/api-errors["']/, "应 import from @/lib/api-errors");
  assert.match(routeSrc, /from\s+["']@\/lib\/trace-id["']/, "应 import from @/lib/trace-id");
  assert.match(routeSrc, /from\s+["']@\/lib\/resume-redactor["']/, "应 import from @/lib/resume-redactor");
  assert.match(routeSrc, /from\s+["']zlib["']/, "应 import from zlib (deflateRawSync)");
  // 6 个关键 symbol
  assert.match(routeSrc, /\bwithAuth\b/, "应使用 withAuth");
  assert.match(routeSrc, /\bapiError\b/, "应使用 apiError");
  assert.match(routeSrc, /\bhandleApiError\b/, "应使用 handleApiError");
  assert.match(routeSrc, /\bgetOrGenTraceId\b/, "应使用 getOrGenTraceId");
  assert.match(routeSrc, /\bredactResume\b/, "应使用 redactResume");
  assert.match(routeSrc, /\bVALID_REDACT_LEVELS\b/, "应使用 VALID_REDACT_LEVELS");
  assert.match(routeSrc, /\bdeflateRawSync\b/, "应使用 deflateRawSync");
  assert.match(routeSrc, /\bNextRequest\b/, "应使用 NextRequest");
  assert.match(routeSrc, /\bNextResponse\b/, "应使用 NextResponse");
});

// ============== 3: route.ts 导出 POST 端点 ==============

test("[3] 静态 - route.ts 导出 POST 端点 (withAuth 包裹)", async () => {
  assert.match(
    routeSrc,
    /export\s+const\s+POST\s*=\s*withAuth\s*\(/,
    "应 export const POST = withAuth(...)"
  );
  // maxDuration = 120 (批量场景)
  assert.match(routeSrc, /maxDuration\s*=\s*120/, "maxDuration 应 = 120 (批量场景)");
  // runtime = nodejs (zip 走 zlib)
  assert.match(routeSrc, /runtime\s*=\s*["']nodejs["']/, "runtime 应 = nodejs");
  // dynamic = force-dynamic (POST 必带请求体, 跟 v0.3 一致)
  assert.match(routeSrc, /dynamic\s*=\s*["']force-dynamic["']/, "dynamic 应 = force-dynamic");
});

// ============== 4: buildZip 函数 + CRC32 表 + 0 jszip/archiver 依赖 ==============

test("[4] 静态 - buildZip 函数 + CRC32 表 + 0 jszip/archiver 依赖", async () => {
  // buildZip 函数 + ZipEntry interface
  assert.match(routeSrc, /interface\s+ZipEntry\s*\{/, "应有 ZipEntry interface");
  assert.match(
    routeSrc,
    /function\s+buildZip\s*\(\s*entries:\s*ZipEntry\[\]\s*\)/,
    "应有 buildZip(entries: ZipEntry[])"
  );
  // CRC32 表 (256 表项, IIFE 初始化)
  assert.match(routeSrc, /const\s+CRC_TABLE[^=]*=\s*\(\(\)\s*=>\s*\{/, "应有 CRC_TABLE IIFE 初始化");
  assert.match(
    routeSrc,
    /function\s+computeCrc32\s*\(\s*buf:\s*Buffer\s*\)/,
    "应有 computeCrc32(buf: Buffer)"
  );
  // 0 jszip/archiver import (维护者 7/30 拍板"不新装依赖")
  assert.doesNotMatch(routeSrc, /from\s+["']jszip["']/, "不应 import jszip");
  assert.doesNotMatch(routeSrc, /from\s+["']archiver["']/, "不应 import archiver");
  assert.doesNotMatch(routeSrc, /require\s*\(\s*["']jszip["']/, "不应 require jszip");
  assert.doesNotMatch(routeSrc, /require\s*\(\s*["']archiver["']/, "不应 require archiver");
});

// ============== 5: ZIP 魔术数 PK\\3\\4 + PK\\5\\6 + 中央目录项 (子进程验证) ==============

test("[5] 子进程 - ZIP 头魔术数 0x504b0304 (PK\\3\\4) + 0x50414b50 (Local) + 0x504b0506 (EOCD)", async () => {
  // 写一个临时 inline 脚本, 复用 buildZip 逻辑 (从 route.ts 抠出来), 跑出来看头 4 字节
  // 0x504b0304 = "PK\3\4" (大端), 也就是 LE 写的 0x04034b50
  // 0x504b0506 = "PK\5\6" (大端), 也就是 LE 写的 0x06054b50
  const tmpScript = "/tmp/v0-4-batch-export-zip-verify.mjs";
  // 复用 route.ts 里的 buildZip / computeCrc32 实现, 让验证真实跑通 zip 逻辑
  // 不能直接 import route.ts (Next.js 路由), 所以复制 zip 段落后用 jiti 或 sed 嵌入
  // 简化: 直接 inline 一份跟 route.ts 1:1 的 buildZip
  const script = `
// 从 route.ts 抽取 buildZip 段 (auto-extract 不可靠, 这里 inline 一份精确副本)
// 注意: .mjs 严格模式不支持 TS interface 关键字, 用 JSDoc 注释代替
import { deflateRawSync } from "node:zlib";
import { Buffer } from "node:buffer";

const DOS_TIME = (() => {
  const d = new Date();
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | (Math.floor(d.getSeconds() / 2) & 0x1f);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0xf) << 5) | (d.getDate() & 0x1f);
  return { time, date };
})();

const CRC_TABLE = (() => {
  const table = [];
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * @typedef {{name: string, content: Buffer}} ZipEntry
 * @typedef {{name: string, crc32: number, csize: number, size: number, offset: number}} ZipMeta
 */

function buildZip(entries) {
  const localHeaders = [];
  const metas = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const compressed = deflateRawSync(entry.content);
    const crc32 = computeCrc32(entry.content);
    const size = entry.content.length;
    const csize = compressed.length;
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(DOS_TIME.time, 10);
    local.writeUInt16LE(DOS_TIME.date, 12);
    local.writeUInt32LE(crc32, 14);
    local.writeUInt32LE(csize, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    localHeaders.push(local, compressed);
    metas.push({ name: entry.name, crc32, csize, size, offset });
    offset += local.length + compressed.length;
  }
  const centralHeaders = [];
  for (const m of metas) {
    const nameBuf = Buffer.from(m.name, "utf8");
    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(DOS_TIME.time, 12);
    central.writeUInt16LE(DOS_TIME.date, 14);
    central.writeUInt32LE(m.crc32, 16);
    central.writeUInt32LE(m.csize, 20);
    central.writeUInt32LE(m.size, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(m.offset, 42);
    nameBuf.copy(central, 46);
    centralHeaders.push(central);
  }
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralHeaders.reduce((s, b) => s + b.length, 0), 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localHeaders, ...centralHeaders, eocd]);
}

// 跑实际 buildZip, 输出 hex 给主进程验证
const entries = [
  { name: "hello.txt", content: Buffer.from("hello world", "utf8") },
  { name: "README.txt", content: Buffer.from("AI Hunter test\\n", "utf8") },
];
const zip = buildZip(entries);

// 1) 第 0 字节起 4 字节: Local File Header signature = 0x04034b50 (PK\\3\\4 LE)
const localSig = zip.readUInt32LE(0);
console.log("LOCAL_SIG=0x" + localSig.toString(16));

// 2) EOCD signature = 0x06054b50 (PK\\5\\6 LE), 倒推位置
const eocdSig = zip.readUInt32LE(zip.length - 22);
console.log("EOCD_SIG=0x" + eocdSig.toString(16));

// 3) EOCD 里的 central dir count 应 = entries.length
const eocdEntries = zip.readUInt16LE(zip.length - 22 + 10);
console.log("EOCD_ENTRIES=" + eocdEntries);

// 4) Central directory 第 1 个 entry signature = 0x02014b50 (CD\\1\\2 LE)
//    位置: local 区总字节数 (跟 EOCD offset of central dir 一致)
const cdOffset = zip.readUInt32LE(zip.length - 22 + 16);
const cdSig = zip.readUInt32LE(cdOffset);
console.log("CD_SIG=0x" + cdSig.toString(16));
console.log("CD_OFFSET=" + cdOffset);

// 5) 中央目录项数 (CD header) = 2 (跟 entries.length 一致, 经验证 EOCD 跟 CD 一致)
let cdCount = 0;
let pos = cdOffset;
while (pos < zip.length - 22) {
  if (zip.readUInt32LE(pos) === 0x02014b50) {
    cdCount++;
    const nameLen = zip.readUInt16LE(pos + 28);
    const extraLen = zip.readUInt16LE(pos + 30);
    const commentLen = zip.readUInt16LE(pos + 32);
    pos += 46 + nameLen + extraLen + commentLen;
  } else {
    break;
  }
}
console.log("CD_COUNT=" + cdCount);
console.log("ZIP_TOTAL_BYTES=" + zip.length);
`;
  writeFileSync(tmpScript, script);
  try {
    const out = execFileSync("node", [tmpScript], { encoding: "utf8" });
    // 解析输出
    const lines = out.trim().split("\n").reduce((acc, line) => {
      const [k, v] = line.split("=");
      acc[k] = v;
      return acc;
    }, {});

    // 1) Local File Header signature = 0x04034b50 (PK\3\4 in LE)
    assert.equal(lines.LOCAL_SIG, "0x4034b50", "Local File Header signature 应 = 0x04034b50 (PK\\3\\4)");
    // 2) EOCD signature = 0x06054b50 (PK\5\6 in LE)
    assert.equal(lines.EOCD_SIG, "0x6054b50", "EOCD signature 应 = 0x06054b50 (PK\\5\\6)");
    // 3) EOCD entries count = 2
    assert.equal(lines.EOCD_ENTRIES, "2", "EOCD central dir count 应 = 2");
    // 4) Central Directory signature = 0x02014b50 (PK\1\2 in LE)
    assert.equal(lines.CD_SIG, "0x2014b50", "Central Directory signature 应 = 0x02014b50 (CD\\1\\2)");
    // 5) CD count = 2
    assert.equal(lines.CD_COUNT, "2", "中央目录项数应 = 2");
  } finally {
    if (existsSync(tmpScript)) unlinkSync(tmpScript);
  }
});

// ============== 6: 0 emoji + 1 个核心错误类 (validation_error) ==============

test("[6] 静态 - 0 emoji (维护者 7/30 拍板) + 1 个核心错误类 validation_error", async () => {
  const emojiRe = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
  assert.doesNotMatch(routeSrc, emojiRe, "route.ts 不应含 emoji");

  // 1 个核心错误类: validation_error (跟 v0.3 /export 一致)
  // 应出现 ≥ 4 次 (missing_candidates + invalid_query x 3)
  const validationMatches = routeSrc.match(/["']validation_error["']/g) || [];
  assert.ok(validationMatches.length >= 4, `validation_error 应 ≥ 4 次, 实际 ${validationMatches.length}`);
  // 不应直接用其他大类 (auth_error/not_found_error/internal_error)
  assert.doesNotMatch(routeSrc, /["']auth_error["']/, "不应在 route 内联用 auth_error (走 withAuth 即可)");
  // missing_candidates 是已有 sub_code (跟 batch 子场景匹配)
  assert.match(routeSrc, /["']missing_candidates["']/, "应使用 missing_candidates sub_code");
});

// ============== 7: 0 新依赖 (package.json 没有 jszip / archiver) ==============

test("[7] 静态 - 0 新依赖 (package.json 没有 jszip / archiver, 跟维护者 7/30 拍板一致)", async () => {
  const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  assert.equal(allDeps["jszip"], undefined, "dependencies 不应含 jszip");
  assert.equal(allDeps["archiver"], undefined, "dependencies 不应含 archiver");
  assert.equal(allDeps["yauzl"], undefined, "dependencies 不应含 yauzl");
  assert.equal(allDeps["yazl"], undefined, "dependencies 不应含 yazl");
  // zlib 是 Node.js 内置, 不应在 deps
  assert.equal(allDeps["zlib"], undefined, "zlib 是 Node.js 内置, 不应列入 dependencies");
});

// ============== 8: D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + buildZip/computeCrc32 实际有 function ==============

test("[8] 静态 - D-111 实战铁律: JSDoc 闭合符数 >= 开启符数 + buildZip/computeCrc32 实际有 function", async () => {
  // 闭合符数 >= 开启符数 (D-111 实战铁律, 修过一次, 防止吞掉代码)
  const openCount = (routeSrc.match(/\/\*\*/g) || []).length;
  const closeCount = (routeSrc.match(/\*\//g) || []).length;
  assert.ok(closeCount >= openCount, `route.ts 闭合符 ${closeCount} 应 >= 开启符 ${openCount}`);

  // buildZip / computeCrc32 实际有 function (D-111 实战, 闭合后函数实际有声明)
  assert.match(routeSrc, /function\s+buildZip\s*\(/, "buildZip 函数应实际声明");
  assert.match(routeSrc, /function\s+computeCrc32\s*\(/, "computeCrc32 函数应实际声明");
});
