// tests/skill-import.test.mjs
// AI Hunter · Skill 导入模块单测 (zip 解析 / 校验 / 安装卸载 / 授权 / 只读执行)
//
// 运行: node --test tests/skill-import.test.mjs
//
// 隔离: AI_HUNTER_SKILLS_DIR 指向临时目录, 不碰真实 data/skills。

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadTsModule } from "./_jiti-helper.mjs";

// ============== 临时存储目录 ==============

const TMP_DIR = mkdtempSync(join(tmpdir(), "ai-hunter-skills-test-"));
process.env.AI_HUNTER_SKILLS_DIR = TMP_DIR;

// ============== 加载 TS 模块 ==============

const zipMod = await loadTsModule("src/lib/skills/zip.ts");
const importMod = await loadTsModule("src/lib/skills/import.ts");
const manifestMod = await loadTsModule("src/lib/skills/manifest.ts");
const loaderMod = await loadTsModule("src/lib/xiaoyou/skill-loader.ts");
const registryMod = await loadTsModule("src/lib/xiaoyou/skill-registry.ts");
const toolMod = await loadTsModule("src/lib/xiaoyou/skill-tool.ts");
const initMod = await loadTsModule("src/lib/xiaoyou/skill-init.ts");

const { extractZipEntries, ZipError } = zipMod;
const {
  validateSkillZip,
  installImportedSkill,
  updateImportedSkillMeta,
  uninstallImportedSkill,
  getBuiltinSkillNames,
} = importMod;
const { listImportedRecords, getManifestPath } = manifestMod;
const { listSkills, listProjectSkills, listImportedSkills, loadSkill, refreshSkillCache } = loaderMod;
const { getSkillMeta, isAuthorized, _clearRateLimitForTest } = registryMod;
const { executeSkill, getSkillTool, _clearRegistryForTest } = toolMod;
const { loadAllSkills, refreshSkills, getActiveSkillTools, buildSkillsSystemPrompt, _resetInitForTest } = initMod;

// ============== ZIP 构造 helper (自写本地头 + 中央目录 + EOCD) ==============

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(files, opts = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.path, "utf-8");
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(String(f.data), "utf-8");
    const method = f.method ?? opts.method ?? 8;
    const flags = f.flags ?? opts.flags ?? 0;
    const comp = method === 8 ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const uncompSize = f.declaredUncompSize ?? data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(uncompSize, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, comp);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(comp.length, 20);
    central.writeUInt32LE(uncompSize, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += 30 + nameBuf.length + comp.length;
  }

  const cd = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cd, eocd]);
}

function skillMd(name = "test-skill", description = "用于测试的只读 skill 描述", body = "这是正文内容。") {
  return `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  version: 0.1.0\n---\n\n# ${name}\n\n${body}\n`;
}

function makeSkillZip({ name = "test-skill", description, files, wrapper } = {}) {
  const entries = files ?? [
    { path: "SKILL.md", data: skillMd(name, description) },
    { path: "references/guide.md", data: "# Guide\n\n参考文档内容\n" },
  ];
  const finalEntries = wrapper
    ? entries.map((e) => ({ ...e, path: `${wrapper}/${e.path}` }))
    : entries;
  return makeZip(finalEntries);
};

// ============== 全局 before / after ==============

before(() => {
  mkdirSync(TMP_DIR, { recursive: true });
});

after(() => {
  try {
    rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

function resetAll() {
  rmSync(TMP_DIR, { recursive: true, force: true });
  mkdirSync(TMP_DIR, { recursive: true });
  loaderMod._clearCacheForTest();
  _clearRateLimitForTest();
  _clearRegistryForTest();
  _resetInitForTest();
}

// ============== A. ZIP 解析 ==============

describe("A. zip.ts 最小 ZIP 解析器", () => {
  test("A.1 deflate (method 8) 解析返回文件内容", () => {
    const buf = makeZip([
      { path: "SKILL.md", data: "hello skill" },
      { path: "references/a.md", data: "参考内容" },
    ]);
    const entries = extractZipEntries(buf);
    assert.equal(entries.length, 2);
    const map = Object.fromEntries(entries.map((e) => [e.path, e.data.toString("utf-8")]));
    assert.equal(map["SKILL.md"], "hello skill");
    assert.equal(map["references/a.md"], "参考内容");
  });

  test("A.2 stored (method 0) 解析返回文件内容", () => {
    const buf = makeZip([{ path: "SKILL.md", data: "stored body" }], { method: 0 });
    const entries = extractZipEntries(buf);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].path, "SKILL.md");
    assert.equal(entries[0].data.toString("utf-8"), "stored body");
  });

  test("A.3 拒绝不支持的压缩方式", () => {
    const buf = makeZip([{ path: "SKILL.md", data: "x", method: 9 }]);
    assert.throws(
      () => extractZipEntries(buf),
      (e) => e instanceof ZipError && e.code === "zip_unsupported_method",
    );
  });

  test("A.4 拒绝加密条目", () => {
    const buf = makeZip([{ path: "SKILL.md", data: "x", flags: 1 }]);
    assert.throws(
      () => extractZipEntries(buf),
      (e) => e instanceof ZipError && e.code === "zip_encrypted",
    );
  });

  test("A.5 条目数 > 100 直接拒绝 (解压前)", () => {
    const files = [];
    for (let i = 0; i < 101; i++) files.push({ path: `f${i}.md`, data: "x" });
    const buf = makeZip(files);
    assert.throws(
      () => extractZipEntries(buf),
      (e) => e instanceof ZipError && e.code === "zip_too_many_entries",
    );
  });

  test("A.6 声明解压后大小 > 1MB 直接拒绝 (zip bomb)", () => {
    const buf = makeZip([
      { path: "big.md", data: "tiny", declaredUncompSize: 2 * 1024 * 1024 },
    ]);
    assert.throws(
      () => extractZipEntries(buf),
      (e) => e instanceof ZipError && e.code === "zip_too_large",
    );
  });

  test("A.7 非 ZIP 数据被拒绝", () => {
    assert.throws(
      () => extractZipEntries(Buffer.from("not a zip file at all")),
      (e) => e instanceof ZipError && e.code === "invalid_zip",
    );
  });
});

// ============== B. 校验规则 ==============

describe("B. import.ts 校验规则", () => {
  const opts = { builtinNames: ["web-search", "notify-feishu"], importedNames: ["existing-skill"] };

  test("B.1 合法包通过 (根目录 SKILL.md)", () => {
    const r = validateSkillZip(makeSkillZip({ name: "my-skill" }), opts);
    assert.equal(r.ok, true);
    assert.equal(r.skill.name, "my-skill");
    assert.equal(r.skill.description, "用于测试的只读 skill 描述");
    assert.equal(r.skill.version, "0.1.0");
    assert.equal(r.skill.fileCount, 2);
    assert.ok(r.skill.sizeBytes > 0);
  });

  test("B.2 合法包通过 (唯一顶层目录包裹)", () => {
    const r = validateSkillZip(makeSkillZip({ name: "wrapped-skill", wrapper: "my-skill-pkg" }), opts);
    assert.equal(r.ok, true);
    assert.equal(r.skill.name, "wrapped-skill");
    assert.ok(r.skill.files.some((f) => f.path === "SKILL.md"));
    assert.ok(r.skill.files.some((f) => f.path === "references/guide.md"));
  });

  test("B.3 路径穿越 ../ 被拒", () => {
    const zip = makeZip([
      { path: "SKILL.md", data: skillMd("evil-skill") },
      { path: "../evil.md", data: "x" },
    ]);
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, false);
    assert.equal(r.error, "unsafe_path");
    assert.equal(r.status, 400);
  });

  test("B.4 绝对路径 / 反斜杠 被拒", () => {
    const abs = makeSkillZip({
      name: "abs-skill",
      files: [
        { path: "SKILL.md", data: skillMd("abs-skill") },
        { path: "/etc/passwd.txt", data: "x" },
      ],
    });
    assert.equal(validateSkillZip(abs, opts).error, "unsafe_path");

    const win = makeSkillZip({
      name: "win-skill",
      files: [
        { path: "SKILL.md", data: skillMd("win-skill") },
        { path: "references\\a.md", data: "x" },
      ],
    });
    assert.equal(validateSkillZip(win, opts).error, "unsafe_path");
  });

  test("B.5 .py 扩展名被拒并列出文件名", () => {
    const zip = makeSkillZip({
      name: "py-skill",
      files: [
        { path: "SKILL.md", data: skillMd("py-skill") },
        { path: "scripts/evil.py", data: "print(1)" },
      ],
    });
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, false);
    assert.equal(r.error, "unsupported_file_type");
    assert.ok(r.message.includes("scripts/evil.py"), `错误应列出文件名, 实际: ${r.message}`);
  });

  test("B.6 缺 description 被拒", () => {
    const raw = "---\nname: no-desc\n---\n\n# body\n";
    const zip = makeSkillZip({ files: [{ path: "SKILL.md", data: raw }] });
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, false);
    assert.equal(r.error, "missing_description");
  });

  test("B.7 缺 frontmatter 被拒", () => {
    const zip = makeSkillZip({ files: [{ path: "SKILL.md", data: "# no frontmatter" }] });
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_frontmatter");
  });

  test("B.8 非法 name 被拒", () => {
    const zip = makeSkillZip({ name: "Bad_Name" });
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, false);
    assert.equal(r.error, "invalid_name");

    const tooShort = makeSkillZip({ name: "a" });
    assert.equal(validateSkillZip(tooShort, opts).error, "invalid_name");
  });

  test("B.9 与内置 skill 重名被拒 (409)", () => {
    const zip = makeSkillZip({ name: "web-search" });
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, false);
    assert.equal(r.error, "name_conflict");
    assert.equal(r.status, 409);
  });

  test("B.10 与另一个已导入 skill 重名被拒 (409)", () => {
    const zip = makeSkillZip({ name: "existing-skill" });
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, false);
    assert.equal(r.error, "name_conflict");
    assert.equal(r.status, 409);
  });

  test("B.11 忽略 __MACOSX/、._*、.DS_Store", () => {
    const zip = makeSkillZip({
      name: "junk-skill",
      files: [
        { path: "SKILL.md", data: skillMd("junk-skill") },
        { path: "__MACOSX/._SKILL.md", data: "junk" },
        { path: "._SKILL.md", data: "junk" },
        { path: ".DS_Store", data: "junk" },
      ],
    });
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, true);
    assert.equal(r.skill.fileCount, 1);
  });

  test("B.12 单文件 > 300KB 被拒 (413), 总解压 > 1MB 被拒 (413)", () => {
    const big = makeSkillZip({
      name: "big-file",
      files: [
        { path: "SKILL.md", data: skillMd("big-file") },
        { path: "references/big.md", data: "a".repeat(301 * 1024) },
      ],
    });
    const r1 = validateSkillZip(big, opts);
    assert.equal(r1.ok, false);
    assert.equal(r1.error, "file_too_large");
    assert.equal(r1.status, 413);

    const totalBig = makeZip([
      { path: "SKILL.md", data: skillMd("total-big") },
      { path: "references/a.md", data: "a".repeat(280 * 1024) },
      { path: "references/b.md", data: "b".repeat(280 * 1024) },
      { path: "references/c.md", data: "c".repeat(280 * 1024) },
      { path: "references/d.md", data: "d".repeat(280 * 1024) },
    ]);
    const r2 = validateSkillZip(totalBig, opts);
    assert.equal(r2.ok, false);
    assert.equal(r2.error, "zip_too_large");
    assert.equal(r2.status, 413);
  });

  test("B.13 缺少 SKILL.md 被拒", () => {
    const zip = makeZip([{ path: "README.md", data: "no skill md" }]);
    const r = validateSkillZip(zip, opts);
    assert.equal(r.ok, false);
    assert.ok(["invalid_structure", "missing_skill_md"].includes(r.error));
  });
});

// ============== C. 安装 → 列举 → 卸载 ==============

describe("C. 安装 / 列举 / 卸载", () => {
  beforeEach(() => resetAll());

  test("C.1 安装合法包 → 写入目录与 manifest → 可列举", async () => {
    const zip = makeSkillZip({ name: "install-skill" });
    const r = installImportedSkill(zip, { uploadedBy: "u-9", uploadedByName: "管理员" });
    assert.equal(r.ok, true);
    assert.equal(r.skill.name, "install-skill");
    assert.equal(r.skill.enabled, true);
    assert.equal(r.skill.files, 2);
    assert.ok(r.skill.sizeBytes > 0);
    assert.equal(r.skill.uploadedBy, "u-9");
    assert.ok(r.skill.uploadedAt);
    // 新导入默认仅 admin 可用, 需 admin 显式放开其他角色
    assert.deepEqual(r.skill.roles, ["admin"]);

    assert.ok(existsSync(getManifestPath()));
    assert.ok(existsSync(join(TMP_DIR, "install-skill", "SKILL.md")));
    assert.ok(existsSync(join(TMP_DIR, "install-skill", "references", "guide.md")));

    const records = listImportedRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0].name, "install-skill");

    // loader 发现: listImportedSkills / listSkills
    await refreshSkillCache();
    const imported = await listImportedSkills();
    assert.equal(imported.length, 1);
    assert.equal(imported[0].name, "install-skill");
    assert.equal(imported[0].imported, true);

    const builtinDirCount = (await listProjectSkills()).length;
    const all = await listSkills();
    assert.ok(all.some((d) => d.name === "install-skill"), "listSkills 应包含导入 skill");
    assert.equal(all.length, builtinDirCount + 1, "内置目录 skill + 1 个导入");

    // 删掉后恢复内置数量
    const del = uninstallImportedSkill("install-skill");
    assert.equal(del.ok, true);
    assert.equal(existsSync(join(TMP_DIR, "install-skill")), false);
    assert.equal(listImportedRecords().length, 0);
    await refreshSkillCache();
    const after = await listSkills();
    assert.equal(after.length, builtinDirCount);
    assert.equal(await loadSkill("install-skill"), null);
  });

  test("C.2 重复安装同名被拒 (409)", () => {
    const zip = makeSkillZip({ name: "dup-skill" });
    const r1 = installImportedSkill(zip, { uploadedBy: "u-9" });
    assert.equal(r1.ok, true);
    const r2 = installImportedSkill(zip, { uploadedBy: "u-9" });
    assert.equal(r2.ok, false);
    assert.equal(r2.error, "name_conflict");
    assert.equal(r2.status, 409);
  });

  test("C.3 内置 skill 名称不可作为导入名", () => {
    const names = getBuiltinSkillNames();
    assert.ok(names.includes("web-search"));
    assert.ok(names.includes("notify-feishu"));
    const r = installImportedSkill(makeSkillZip({ name: "web-search" }), { uploadedBy: "u-9" });
    assert.equal(r.ok, false);
    assert.equal(r.error, "name_conflict");
  });

  test("C.4 内置 skill 不可修改 / 删除 (403)", () => {
    const upd = updateImportedSkillMeta("web-search", { enabled: false });
    assert.equal(upd.ok, false);
    assert.equal(upd.error, "builtin_skill");
    assert.equal(upd.status, 403);

    const del = uninstallImportedSkill("web-search");
    assert.equal(del.ok, false);
    assert.equal(del.error, "builtin_skill");
    assert.equal(del.status, 403);
  });

  test("C.5 删除不存在的导入 skill 返回 404", () => {
    const del = uninstallImportedSkill("not-imported-yet");
    assert.equal(del.ok, false);
    assert.equal(del.error, "not_found");
    assert.equal(del.status, 404);
  });

  test("C.6 非法 roles 被拒 (400)", () => {
    const r = installImportedSkill(makeSkillZip({ name: "role-skill" }), { uploadedBy: "u-9" });
    assert.equal(r.ok, true);
    const upd = updateImportedSkillMeta("role-skill", { roles: ["superuser"] });
    assert.equal(upd.ok, false);
    assert.equal(upd.error, "invalid_roles");
    assert.equal(upd.status, 400);
  });
});

// ============== D. 启用开关 / 授权 ==============

describe("D. 启用开关与授权", () => {
  beforeEach(() => resetAll());

  test("D.1 enabled=false 不加载、不进 prompt, 但列表仍可见", async () => {
    const zip = makeSkillZip({ name: "toggle-skill" });
    const inst = installImportedSkill(zip, { uploadedBy: "u-9" });
    assert.equal(inst.ok, true);

    await refreshSkillCache();
    assert.equal((await listImportedSkills()).length, 1);

    const upd = updateImportedSkillMeta("toggle-skill", { enabled: false });
    assert.equal(upd.ok, true);
    assert.equal(upd.skill.enabled, false);

    await refreshSkillCache();
    assert.equal((await listImportedSkills()).length, 0);
    assert.equal(await loadSkill("toggle-skill"), null);
    const builtinCount = (await listProjectSkills()).length;
    assert.equal((await listSkills()).length, builtinCount);
    assert.equal(getSkillMeta("toggle-skill"), null);
    assert.equal(isAuthorized("toggle-skill", "admin"), false);

    // 列表(manifest) 仍可见停用项
    const records = listImportedRecords();
    assert.equal(records.length, 1);
    assert.equal(records[0].enabled, false);

    // 重新启用后恢复加载
    updateImportedSkillMeta("toggle-skill", { enabled: true });
    await refreshSkillCache();
    assert.equal((await listImportedSkills()).length, 1);
    assert.ok(getSkillMeta("toggle-skill"));
  });

  test("D.2 授权: roles 不含 advisor → advisor 拒绝; admin 允许", () => {
    const zip = makeSkillZip({ name: "auth-skill" });
    const inst = installImportedSkill(zip, { uploadedBy: "u-9", roles: ["admin"] });
    assert.equal(inst.ok, true);

    const meta = getSkillMeta("auth-skill");
    assert.ok(meta, "导入 skill 应有动态 meta");
    assert.equal(meta.category, "imported");
    assert.equal(meta.riskLevel, "low");
    assert.equal(meta.entry, "");
    assert.deepEqual([...meta.requiredRoles], ["admin"]);

    assert.equal(isAuthorized("auth-skill", "advisor"), false);
    assert.equal(isAuthorized("auth-skill", "admin"), true);
  });

  test("D.3 roles 空数组 = 所有角色可用; 更新 roles 即时生效", () => {
    const zip = makeSkillZip({ name: "all-role-skill" });
    const inst = installImportedSkill(zip, { uploadedBy: "u-9", roles: [] });
    assert.equal(inst.ok, true);
    assert.equal(isAuthorized("all-role-skill", "advisor"), true);
    assert.equal(isAuthorized("all-role-skill", "finance"), true);

    updateImportedSkillMeta("all-role-skill", { roles: ["leader", "boss"] });
    assert.equal(isAuthorized("all-role-skill", "advisor"), false);
    assert.equal(isAuthorized("all-role-skill", "leader"), true);
    assert.equal(isAuthorized("all-role-skill", "boss"), true);
    assert.equal(isAuthorized("all-role-skill", "admin"), false);

    // 清空 roles 恢复所有角色
    updateImportedSkillMeta("all-role-skill", { roles: [] });
    assert.equal(isAuthorized("all-role-skill", "advisor"), true);
    assert.equal(isAuthorized("all-role-skill", "finance"), true);
  });
});

// ============== E. 只读执行 / prompt 注入 ==============

describe("E. 只读执行与动态注册", () => {
  beforeEach(() => resetAll());

  test("E.1 导入 skill 注册为工具, 只读返回 SKILL.md 正文与参考文件列表", async () => {
    const zip = makeSkillZip({ name: "readonly-skill" });
    const inst = installImportedSkill(zip, { uploadedBy: "u-9" });
    assert.equal(inst.ok, true);

    await refreshSkillCache();
    const builtinRegisteredCount = (await listProjectSkills()).filter((d) => getSkillMeta(d.name)).length;
    const initRes = await loadAllSkills();
    assert.equal(initRes.count, builtinRegisteredCount + 1, "已注册内置 skill + 1 导入");
    assert.ok(initRes.promptBlock.includes("skill:readonly-skill"), "prompt 块应包含导入 skill");
    assert.ok(initRes.promptBlock.includes("用于测试的只读 skill 描述"), "prompt 块应包含导入 skill 描述");

    const tool = getSkillTool("readonly-skill");
    assert.ok(tool, "应注册 skill:readonly-skill 工具");
    assert.equal(tool.name, "skill:readonly-skill");
    assert.ok(tool.parameters.properties.file, "导入 skill schema 应含 file 字段");
    assert.ok(!tool.parameters.required?.includes("action"), "导入 skill 不应强制 action");

    // 新导入默认仅 admin 可用 ⇒ 用 admin 身份执行
    const ctx = { user: { id: "u-1", role: "admin" } };
    const r = await executeSkill("readonly-skill", {}, ctx);
    assert.equal(r.ok, true, `执行失败: ${r.message || ""}`);
    assert.ok(String(r.data?.content || "").includes("这是正文内容"), "应返回 SKILL.md 正文");
    assert.ok(Array.isArray(r.data?.files) && r.data.files.includes("references/guide.md"));

    // 读取参考文件
    const r2 = await executeSkill("readonly-skill", { file: "references/guide.md" }, ctx);
    assert.equal(r2.ok, true);
    assert.ok(String(r2.data?.content || "").includes("参考文档内容"));

    // 参考文件路径穿越被拒
    const r3 = await executeSkill("readonly-skill", { file: "../secret.md" }, ctx);
    assert.equal(r3.ok, false);
    assert.equal(r3.code, 400);

    // 参考文件不存在
    const r4 = await executeSkill("readonly-skill", { file: "references/nope.md" }, ctx);
    assert.equal(r4.ok, false);
    assert.equal(r4.code, 404);
  });

  test("E.2 停用后生存 prompt 与工具列表都不再出现", async () => {
    const zip = makeSkillZip({ name: "hidden-skill" });
    installImportedSkill(zip, { uploadedBy: "u-9" });
    await refreshSkillCache();
    let initRes = await loadAllSkills();
    assert.ok(initRes.promptBlock.includes("skill:hidden-skill"));

    updateImportedSkillMeta("hidden-skill", { enabled: false });
    const builtinRegisteredCount = (await listProjectSkills()).filter((d) => getSkillMeta(d.name)).length;
    initRes = await refreshSkills();
    assert.equal(initRes.count, builtinRegisteredCount);
    assert.ok(!initRes.promptBlock.includes("skill:hidden-skill"), "停用后 prompt 不应包含");
    assert.ok(!getActiveSkillTools().some((t) => t.name === "skill:hidden-skill"));
    assert.ok(!buildSkillsSystemPrompt().includes("skill:hidden-skill"));
  });

  test("E.3 带有脚本入口 (index.mjs) 的包被拒绝, 不会进入执行链", () => {
    const zip = makeSkillZip({
      name: "script-skill",
      files: [
        { path: "SKILL.md", data: skillMd("script-skill") },
        { path: "index.mjs", data: "process.exit(0)" },
      ],
    });
    const r = installImportedSkill(zip, { uploadedBy: "u-9" });
    assert.equal(r.ok, false);
    assert.equal(r.error, "unsupported_file_type");
    assert.ok(r.message.includes("index.mjs"));
  });
});
