#!/usr/bin/env node
// AI Hunter Connector · CRX3 打包器 (2026-12-10)
//
// 干什么: 把扩展目录打成 Chromium 能装的 .crx (crx3 格式, 自签名)。
//
// 为什么要自己写:
//   - 官方 crx 打包工具链要么装全局依赖 (污染项目), 要么要 Chromium 开发者身份
//   - crx3 结构不复杂, 用 Node 内置 crypto 就够, **零新依赖**
//
// crx3 文件结构:
//   "Cr24"                      4 字节魔数
//   version = 3                 uint32 LE
//   header_length               uint32 LE
//   header (protobuf)           CrxFileHeader { sha256_with_rsa = field 2 }
//   zip                         扩展包本体
//
// 签名材料: "CRX3 SignedData\x00" + zip 字节 → sha256 → RSA-SHA256 (PKCS#1 v1.5)
// 公钥以 DER (SubjectPublicKeyInfo) 形式附在 header 里, Chromium 用它验签。
//
// ⚠️ 重要限制 (必须知道再用):
//   **正式版 Chrome 只允许安装 Chrome Web Store 上的扩展**, 自签 .crx 拖进去会被拒。
//   Chromium 系发行版 (如 ego lite) 是否放行未上架的 .crx 取决于其打包策略 —— 未实测。
//   ⇒ 最可靠的装法仍然是: 开发者模式 → 「加载已解压的扩展程序」(选解压后的目录)。
//      本工具生成的 .crx 主要是给"想直接拖进去"的场景留一条路。

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");
const crypto = require("crypto");

// ---------- 固定密钥 (决定扩展 ID) ----------
//
// Chromium 用公钥 SHA256 的前 16 字节算扩展 ID (每 nibble 映射到 a-p)。
// ⇒ **密钥一变, 扩展 ID 就变** ⇒ chrome.storage.local 里存的令牌会跟着丢、
//    已授予的站点权限也要重新给。所以密钥必须落盘复用, 不能每次重打包重新生成。
//
// 密钥文件: extension/.crx-key.pem (在**包外**: tools/ 的上上级, 不随扩展分发; 不存在时自动生成, 请勿提交到公开仓库)
const KEY_PATH = path.join(__dirname, "..", "..", ".crx-key.pem");

function loadOrCreateKey() {
  if (fs.existsSync(KEY_PATH)) {
    return crypto.createPrivateKey(fs.readFileSync(KEY_PATH, "utf8"));
  }
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  fs.writeFileSync(KEY_PATH, privateKey.export({ type: "pkcs8", format: "pem" }), {
    mode: 0o600,
  });
  console.log(`  新建密钥: ${KEY_PATH} (已固定, 后续打包复用它)`);
  return privateKey;
}

/** 算 Chromium 扩展 ID */
function extensionId(privateKey) {
  const pubDer = crypto.createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const hash = crypto.createHash("sha256").update(pubDer).digest();
  return [...hash.subarray(0, 16)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .replace(/[0-9a-f]/g, (c) => String.fromCharCode("a".charCodeAt(0) + parseInt(c, 16)));
}

// ---------- 最小 protobuf 编码 (只用到 bytes 字段) ----------
function encodeVarint(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return Buffer.from(out);
}
function encodeBytesField(fieldNo, buf) {
  return Buffer.concat([
    encodeVarint((fieldNo << 3) | 2),
    encodeVarint(buf.length),
    buf,
  ]);
}

// ---------- crx3 header ----------
function buildCrx3Header(zipBuf, privateKey) {
  const signedData = Buffer.concat([
    Buffer.from("CRX3 SignedData\x00", "binary"),
    zipBuf,
  ]);
  const digest = crypto.createHash("sha256").update(signedData).digest();
  const signature = crypto.sign("sha256", digest, privateKey);
  const pubDer = crypto.createPublicKey(privateKey).export({
    type: "spki",
    format: "der",
  });
  // sha256_with_rsa = 公钥 DER || 签名
  const sha256WithRsa = Buffer.concat([pubDer, signature]);
  return encodeBytesField(2, sha256WithRsa);
}

// ---------- 主流程 ----------
function main() {
  const srcDir = process.argv[2];
  const outFile = process.argv[3];
  if (!srcDir || !outFile) {
    console.error("用法: node make-crx.js <扩展目录> <输出 .crx>");
    process.exit(1);
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "crx-"));
  const zipPath = path.join(tmp, "ext.zip");
  // zip 必须在扩展目录的**父目录**里执行, 保证包内第一层是扩展目录名
  // 注意排除 tools/ —— 打包器与私钥都不该随扩展分发
  const parent = path.dirname(path.resolve(srcDir));
  const base = path.basename(path.resolve(srcDir));
  execFileSync(
    "zip",
    ["-r", "-q", zipPath, base, "-x", "*.DS_Store", "__MACOSX/*", `${base}/tools/*`],
    { cwd: parent, stdio: "inherit" },
  );
  const zipBuf = fs.readFileSync(zipPath);

  const { privateKey } = { privateKey: loadOrCreateKey() };
  const header = buildCrx3Header(zipBuf, privateKey);

  const out = Buffer.concat([
    Buffer.from("Cr24", "binary"),
    (() => { const b = Buffer.alloc(4); b.writeUInt32LE(3, 0); return b; })(),
    (() => { const b = Buffer.alloc(4); b.writeUInt32LE(header.length, 0); return b; })(),
    header,
    zipBuf,
  ]);

  fs.writeFileSync(outFile, out);
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`✓ 已生成 ${outFile} (${out.length} 字节)`);
  console.log(`  crx3 版本=3  header=${header.length}B  zip=${zipBuf.length}B`);
  console.log(`  扩展 ID: ${extensionId(privateKey)}  (密钥固定在 ${KEY_PATH}, 重打包 ID 不变)`);
  console.log("  注意: 自签 crx 装不上 (2026-12-10 实测)。");
  console.log("        正式版 Chrome 只认 Chrome Web Store; ego lite 也不收自签 crx。");
  console.log("        ⇒ 唯一可行装法: chrome://extensions → 开发者模式 → 加载未打包的扩展程序。");
}

main();
