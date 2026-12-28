#!/usr/bin/env node
// AI Hunter · macOS 本地安装包构建脚本 (2026-12-16)
//
// 产物:
//   dist-local/AI-Hunter-macOS-<arch>-v<version>.dmg   拖拽安装 (内含下面 3 项 + Applications 快捷方式)
//   dist-local/AI-Hunter-macOS-<arch>-v<version>.zip   解压即用 (同内容)
//   ├── AI Hunter.app              双击启动 (内置 Node 运行时 + Next standalone + 首次设置向导)
//   ├── 停止 AI Hunter.app          双击停止后台服务
//   └── 使用说明.txt
//
// 用法:
//   node scripts/package-local-mac.mjs            # 完整构建 (prisma generate + standalone build + 打包)
//   node scripts/package-local-mac.mjs --skip-build  # 复用已有 .next/standalone (只重打包)
//
// 设计要点:
//   - 不需要用户电脑装 Node / pnpm / Docker / 数据库
//   - 首次启动由 launcher.sh 弹系统原生对话框设置称呼/手机号/密码
//   - 数据库模板用 prisma db push 按 schema 生成 (完整 59 张表, 不含任何演示/假人数据)
//   - 不把仓库 .env / dev.db / 密钥 打入安装包
//
// 平台: 目前只支持 macOS (Intel/Apple Silicon 跟随构建机架构)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(ROOT, "dist-local");
const SKIP_BUILD = process.argv.includes("--skip-build");
const ARCH = process.arch === "arm64" ? "arm64" : "x64";
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version || "0.1.0";

function log(msg) {
  console.log(`[package-local-mac] ${msg}`);
}

function fail(msg) {
  console.error(`[package-local-mac] 失败: ${msg}`);
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  log(`$ ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    encoding: "utf8",
    env: { ...process.env, ...(opts.env || {}) },
    maxBuffer: 50 * 1024 * 1024,
  });
  if (r.error) fail(`${cmd} 无法执行: ${r.error.message}`);
  if (r.status !== 0) {
    if (opts.capture) {
      console.error(r.stdout);
      console.error(r.stderr);
    }
    fail(`${cmd} 退出码 ${r.status}`);
  }
  return r.stdout || "";
}

function dirSizeKb(p) {
  const r = spawnSync("du", ["-sk", p], { encoding: "utf8" });
  if (r.status !== 0) return 0;
  return parseInt(r.stdout.trim().split(/\s+/)[0] || "0", 10);
}

function copyTree(src, dest, filter) {
  fs.cpSync(src, dest, {
    recursive: true,
    force: true,
    filter,
    // 保留 pnpm 的相对 symlink 原样 (默认会把相对链接改写成指向源目录的绝对路径 ⇒ 泄露构建机路径且在客户机断链)
    verbatimSymlinks: true,
  });
}

// ============== 1. 构建 Next standalone ==============
const nodeDir = path.dirname(process.execPath);
const baseEnv = { ...process.env, PATH: `${nodeDir}:${process.env.PATH || ""}` };

if (!SKIP_BUILD) {
  log("1/4 prisma generate");
  run(path.join(ROOT, "node_modules/.bin/prisma"), ["generate", "--schema", path.join(ROOT, "prisma/schema.prisma")], {
    env: { PRISMA_HIDE_UPDATE_MESSAGE: "1", ...baseEnv },
  });

  log("2/4 next build (NEXT_OUTPUT_STANDALONE=1)");
  run(path.join(ROOT, "node_modules/.bin/next"), ["build"], {
    env: { ...baseEnv, NEXT_OUTPUT_STANDALONE: "1" },
  });
} else {
  log("跳过构建 (--skip-build), 复用 .next/standalone");
}

const standaloneDir = path.join(ROOT, ".next/standalone");
if (!fs.existsSync(path.join(standaloneDir, "server.js"))) {
  fail("未找到 .next/standalone/server.js, 请去掉 --skip-build 重新构建");
}
if (!fs.existsSync(path.join(ROOT, ".next/static"))) {
  fail("未找到 .next/static");
}

// ============== 2. 生成完整空库模板 ==============
log("3/4 生成完整空库模板 (prisma db push → template.db)");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "aihunter-template-"));
const templateDb = path.join(tmpDir, "template.db");
try {
  run(
    path.join(ROOT, "node_modules/.bin/prisma"),
    [
      "db",
      "push",
      "--force-reset",
      "--skip-generate",
      "--accept-data-loss",
      "--schema",
      path.join(ROOT, "prisma/schema.prisma"),
    ],
    { env: { ...baseEnv, PRISMA_HIDE_UPDATE_MESSAGE: "1", DATABASE_URL: `file:${templateDb}` } },
  );

  const db = new DatabaseSync(templateDb);
  const tables = db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`)
    .all()
    .map((r) => r.name);
  const requiredTables = [
    "User",
    "Workspace",
    "Project",
    "ProjectMember",
    "Candidate",
    "Recommendation",
    "FcgRecommendReport",
    "ReportTemplate",
    "AuditLog",
  ];
  for (const t of requiredTables) {
    if (!tables.includes(t)) fail(`模板库缺少关键表: ${t}`);
  }
  const userCount = db.prepare(`SELECT COUNT(*) AS c FROM "User"`).get().c;
  if (userCount !== 0) fail(`模板库不应包含任何用户, 实际 ${userCount}`);
  const recCols = db
    .prepare(`PRAGMA table_info("Recommendation")`)
    .all()
    .map((r) => r.name);
  if (!recCols.includes("reviewStatus")) fail("模板库 Recommendation 缺少 reviewStatus 列");
  db.close();
  log(`模板库校验通过: ${tables.length} 张表, 0 个用户, ${(fs.statSync(templateDb).size / 1024).toFixed(0)} KB`);
} catch (e) {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  throw e;
}

// ============== 3. 组装 .app ==============
log("4/4 组装 AI Hunter.app");
const stageRoot = path.join(DIST, ".stage");
const folderName = `AI-Hunter-macOS-${ARCH}-v${VERSION}`;
const stageDir = path.join(stageRoot, folderName);
fs.rmSync(stageRoot, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

const appBundle = path.join(stageDir, "AI Hunter.app");
const contentsDir = path.join(appBundle, "Contents");
const resDir = path.join(contentsDir, "Resources");
const appDir = path.join(resDir, "app");
fs.mkdirSync(path.join(contentsDir, "MacOS"), { recursive: true });
fs.mkdirSync(appDir, { recursive: true });
fs.mkdirSync(path.join(resDir, "node/bin"), { recursive: true });
fs.mkdirSync(path.join(resDir, "scripts"), { recursive: true });

// 3.1 standalone 应用主体 (排除 webpack 缓存 / 环境变量 / sqlite 文件)
const j = path.join;
copyTree(standaloneDir, appDir, (src) => {
  const rel = path.relative(standaloneDir, src);
  if (!rel) return true;
  const parts = rel.split(path.sep);
  if (parts.includes("cache") && parts[parts.indexOf("cache") - 1] === ".next") return false;
  if (rel === j(".next", "trace")) return false;
  if (parts[0] === ".cache") return false;
  const base = path.basename(src);
  if (base === ".env" || base.startsWith(".env.")) return false;
  if (base === "dev.db" || base.startsWith("dev.db-")) return false;
  if (rel === j("node_modules", ".prisma")) return false;
  return true;
});

// 3.2 静态资源
const staticSrc = path.join(ROOT, ".next/static");
const staticDest = path.join(appDir, ".next/static");
fs.mkdirSync(path.dirname(staticDest), { recursive: true });
copyTree(staticSrc, staticDest);

const publicSrc = path.join(ROOT, "public");
if (fs.existsSync(publicSrc)) {
  copyTree(publicSrc, path.join(appDir, "public"));
}

// 3.3 Prisma 运行时 (@prisma/client + .prisma/client + 当前平台查询引擎)
const prismaClientSrc = fs.realpathSync(path.join(ROOT, "node_modules/@prisma/client"));
copyTree(prismaClientSrc, path.join(appDir, "node_modules/@prisma/client"), (src) => {
  const parts = path.relative(prismaClientSrc, src).split(path.sep);
  if (parts.includes(".bin")) return false; // CLI shims, 含构建机路径且运行时不需要
  if (parts[0] === "node_modules") return false; // 内嵌 node_modules (含 .bin) 运行时不需要
  return true;
});

// pnpm 下 prisma generate 实际输出到 <@prisma/client 真实路径>/../../.prisma/client
// (即 node_modules/.pnpm/@prisma+client@.../node_modules/.prisma/client)，
// 根 node_modules/.prisma/client 可能是很久以前残留的旧版本，优先取真实路径旁的生成产物。
const prismaClientReal = fs.realpathSync(path.join(ROOT, "node_modules/@prisma/client"));
const prismaGenCandidate = path.join(path.dirname(prismaClientReal), "..", ".prisma", "client");
const prismaGenSrc = fs.existsSync(path.join(prismaGenCandidate, "index.js"))
  ? prismaGenCandidate
  : path.join(ROOT, "node_modules/.prisma/client");
{
  const genIndex = fs.readFileSync(path.join(prismaGenSrc, "index.js"), "utf8");
  const genSchema = fs.readFileSync(path.join(prismaGenSrc, "schema.prisma"), "utf8");
  for (const must of ["phone", "reviewStatus", "mustChangePassword"]) {
    if (!genIndex.includes(must) || !genSchema.includes(must)) {
      fail(`Prisma Client 生成产物过旧/不完整 (${prismaGenSrc}), 缺少字段: ${must}`);
    }
  }
  log(`Prisma Client 来源: ${path.relative(ROOT, prismaGenSrc)} (${(fs.statSync(path.join(prismaGenSrc, "index.js")).size / 1024).toFixed(0)} KB)`);
}
const prismaGenDest = path.join(appDir, "node_modules/.prisma/client");
fs.mkdirSync(prismaGenDest, { recursive: true });
const wantEngine = ARCH === "arm64" ? "libquery_engine-darwin-arm64.dylib.node" : "libquery_engine-darwin.dylib.node";
let engineCopied = false;
for (const entry of fs.readdirSync(prismaGenSrc)) {
  const full = path.join(prismaGenSrc, entry);
  if (fs.statSync(full).isDirectory()) {
    if (entry === "runtime") copyTree(full, path.join(prismaGenDest, entry));
    continue;
  }
  if (entry.startsWith("libquery_engine-")) {
    if (entry === wantEngine) {
      fs.copyFileSync(full, path.join(prismaGenDest, entry));
      fs.chmodSync(path.join(prismaGenDest, entry), 0o755);
      engineCopied = true;
    }
    continue;
  }
  if (entry.endsWith(".d.ts")) continue;
  if (entry === "index-browser.js") continue;
  fs.copyFileSync(full, path.join(prismaGenDest, entry));
}
if (!engineCopied) fail(`未找到 Prisma 查询引擎 ${wantEngine} (可用: ${fs.readdirSync(prismaGenSrc).join(", ")})`);

// 3.4 内置 Node 运行时
const nodeDest = path.join(resDir, "node/bin/node");
fs.copyFileSync(process.execPath, nodeDest);
fs.chmodSync(nodeDest, 0o755);

// 3.5 模板库 & 首次初始化脚本
fs.copyFileSync(templateDb, path.join(resDir, "template.db"));
copyTree(path.join(ROOT, "scripts/local-db-seed.mjs"), path.join(resDir, "scripts/local-db-seed.mjs"));

// 3.6 启动器 & Info.plist
const launcherDest = path.join(contentsDir, "MacOS", "AI Hunter");
fs.copyFileSync(path.join(ROOT, "desktop/mac/launcher.sh"), launcherDest);
fs.chmodSync(launcherDest, 0o755);
fs.copyFileSync(path.join(ROOT, "desktop/mac/stop.sh"), path.join(resDir, "scripts/stop.sh"));
fs.chmodSync(path.join(resDir, "scripts/stop.sh"), 0o755);

function plist(name, exec, bundleId) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>${name}</string>
  <key>CFBundleDisplayName</key><string>${name}</string>
  <key>CFBundleIdentifier</key><string>${bundleId}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleExecutable</key><string>${exec}</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSUIElement</key><true/>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
`;
}
fs.writeFileSync(path.join(contentsDir, "Info.plist"), plist("AI Hunter", "AI Hunter", "local.aihunter.desktop"), "utf8");

// 3.6.1 应用图标 (品牌双三角; 用 scripts/build-app-icon.mjs 生成)
const appIconSrc = path.join(ROOT, "desktop/mac/AppIcon.icns");
if (!fs.existsSync(appIconSrc)) fail("缺少 desktop/mac/AppIcon.icns, 请先运行 node scripts/build-app-icon.mjs");
fs.copyFileSync(appIconSrc, path.join(resDir, "AppIcon.icns"));

// 停止 .app
const stopBundle = path.join(stageDir, "停止 AI Hunter.app");
const stopContents = path.join(stopBundle, "Contents");
fs.mkdirSync(path.join(stopContents, "MacOS"), { recursive: true });
fs.mkdirSync(path.join(stopContents, "Resources"), { recursive: true });
const stopExec = path.join(stopContents, "MacOS", "停止 AI Hunter");
fs.copyFileSync(path.join(ROOT, "desktop/mac/stop.sh"), stopExec);
fs.chmodSync(stopExec, 0o755);
fs.copyFileSync(appIconSrc, path.join(stopContents, "Resources", "AppIcon.icns"));
fs.writeFileSync(path.join(stopContents, "Info.plist"), plist("停止 AI Hunter", "停止 AI Hunter", "local.aihunter.stop"), "utf8");

// 3.7 使用说明 (首行写入版本号与构建日期)
const nowD = new Date();
const pad2 = (n) => String(n).padStart(2, "0");
const buildDate = `${nowD.getFullYear()}-${pad2(nowD.getMonth() + 1)}-${pad2(nowD.getDate())}`;
const instrBody = fs.readFileSync(path.join(ROOT, "desktop/mac/instructions.txt"), "utf8");
fs.writeFileSync(
  path.join(stageDir, "使用说明.txt"),
  `AI Hunter · macOS 本地版 v${VERSION}（构建日期 ${buildDate}）\n\n${instrBody}`,
  "utf8",
);

// ============== 3.8 去构建痕迹 ==============
// 产物 (.next/server/**.js 等) 里的 webpack 模块路径会带构建机绝对路径; 统一替换为中性的 /app。
// 注: 若运行时真的依赖这些绝对路径, 打成 /app 后在本机也找不到 ⇒ 冒烟测试会立刻暴露。
{
  // 原始路径 + URL 编码形式 (webpack loader query 里是 %2FUsers%2F...) 都替换
  const variants = [
    [ROOT, "/app"],
    [encodeURIComponent(ROOT), encodeURIComponent("/app")],
  ].map(([a, b]) => [Buffer.from(a, "utf8").toString("latin1"), Buffer.from(b, "utf8").toString("latin1")]);
  let scrubbed = 0;
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(js|json|cjs|mjs|txt|html|css)$/.test(ent.name)) continue;
      const buf = fs.readFileSync(full);
      let text = buf.toString("latin1");
      let changed = false;
      for (const [from, to] of variants) {
        if (text.includes(from)) {
          text = text.split(from).join(to);
          changed = true;
        }
      }
      if (changed) {
        fs.writeFileSync(full, Buffer.from(text, "latin1"));
        scrubbed++;
      }
    }
  })(appDir);
  log(`去构建痕迹: 已清理 ${scrubbed} 个文件中的构建机路径`);
}

// ============== 4. 安全自检 + 压缩 ==============
// 安装包里绝不能出现环境变量 / 本地库 / 密钥
const badNames = [];
(function walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(full);
    else if (
      ent.name === ".env" ||
      ent.name.startsWith(".env.") ||
      ent.name === "dev.db" ||
      ent.name.startsWith("dev.db-")
    ) {
      badNames.push(path.relative(stageDir, full));
    }
  }
})(stageDir);
if (badNames.length > 0) fail(`安装包包含敏感/本地文件: ${badNames.join(", ")}`);

// 隐私/构建痕迹门禁: 安装包内不得出现构建机路径、占位个人信息、飞书内部 ID
{
  const needles = Array.from(
    new Set([ROOT, os.homedir(), os.userInfo().username].filter((s) => s && s.length >= 3)),
  );
  const patterns = [
    { label: "飞书 open_id", re: /ou_[a-z0-9]{20,}/ },
    { label: "飞书 app_id", re: /cli_[a-z0-9]{16,}/ },
    { label: "飞书 chat_id", re: /oc_[a-z0-9]{20,}/ },
    { label: "示例姓名", re: /张伟|刘洋|陈杰|孙梦|周强|徐华/ },
    { label: "示例手机号", re: /1390000000\d/ },
  ];
  const hits = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        walk(full);
        continue;
      }
      if (fs.statSync(full).size > 8 * 1024 * 1024) continue;
      const buf = fs.readFileSync(full);
      if (buf.subarray(0, 8192).includes(0)) continue; // 二进制跳过
      const text = buf.toString("latin1");
      const rel = path.relative(stageDir, full);
      for (const n of needles) {
        if (text.includes(n)) hits.push(`${rel}: 含 "${n}"`);
      }
      for (const p of patterns) {
        if (p.re.test(text)) hits.push(`${rel}: ${p.label}`);
      }
    }
  })(stageDir);
  if (hits.length > 0) {
    fail(
      `安装包包含隐私/构建痕迹 (${hits.length} 处): ${hits.slice(0, 12).join("; ")}${hits.length > 12 ? " …" : ""}`,
    );
  }
  log(`隐私/构建痕迹自检通过 (${needles.length} 个路径关键字 + ${patterns.length} 类敏感模式, 0 命中)`);
}

// 去除扩展属性 (避免携带构建机 quarantine 等标记)
spawnSync("xattr", ["-cr", stageDir], { stdio: "ignore" });

fs.mkdirSync(DIST, { recursive: true });
const zipName = `${folderName}.zip`;
const zipPath = path.join(DIST, zipName);
fs.rmSync(zipPath, { force: true });
run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", stageDir, zipPath]);

// ============== 5. DMG (拖拽安装: 挂载后把两个 .app 拖进「应用程序」) ==============
// zip 已压好后再往 stage 里加 /Applications 符号链接, 避免把链接打进 zip。
const dmgName = `${folderName}.dmg`;
const dmgPath = path.join(DIST, dmgName);
fs.rmSync(dmgPath, { force: true });
const appsLink = path.join(stageDir, "Applications");
fs.rmSync(appsLink, { recursive: true, force: true });
fs.symlinkSync("/Applications", appsLink, "dir");
// UDZO = 压缩只读; HFS+ 兼容旧版 macOS 的挂载方式
run("hdiutil", [
  "create",
  "-volname",
  `AI Hunter v${VERSION}`,
  "-srcfolder",
  stageDir,
  "-ov",
  "-format",
  "UDZO",
  "-fs",
  "HFS+",
  dmgPath,
]);
run("hdiutil", ["verify", dmgPath]);

const appSizeKb = dirSizeKb(appBundle);
const zipSizeKb = dirSizeKb(zipPath);
const dmgSizeKb = dirSizeKb(dmgPath);
fs.rmSync(stageRoot, { recursive: true, force: true });
fs.rmSync(tmpDir, { recursive: true, force: true });

log("========== 打包完成 ==========");
log(`DMG: ${dmgPath}`);
log(`ZIP: ${zipPath}`);
log(`版本: v${VERSION}（构建日期 ${buildDate}）`);
log(`体积: app ${(appSizeKb / 1024).toFixed(0)} MB / dmg ${(dmgSizeKb / 1024).toFixed(0)} MB / zip ${(zipSizeKb / 1024).toFixed(0)} MB`);
log(`内容: AI Hunter.app + 停止 AI Hunter.app + 使用说明.txt + Applications 快捷方式 (仅 dmg)`);
log(`数据目录: ~/.ai-hunter (首次启动自动创建)`);
